#!/usr/bin/env bash
# Pre-push repository check. Fails on any hit.
# Usage: scripts/check-repo.sh            (working tree + commit messages + authors)
#        FULL=1 scripts/check-repo.sh     (also every patch in the full history)
# Optional: CRASHTEST_BLOCKLIST=/path/to/file.txt, one case-insensitive word or phrase per line,
# kept outside the repository.
set -u
cd "$(git rev-parse --show-toplevel)"
fail=0
bad() { echo "FAIL: $1"; fail=1; }

SELF="scripts/check-repo.sh"
files=$( (git ls-files; git diff --cached --name-only --diff-filter=AM) | sort -u | grep -v "^$SELF$" | while read -r f; do [ -f "$f" ] && echo "$f"; done)

# 1. .env files and key material files
while read -r f; do
  case "$(basename "$f")" in
    .env.example) ;;
    .env|.env.*|*.env|*.pem|id_rsa*|*.key) bad "secret-looking file tracked: $f" ;;
  esac
done <<< "$files"

scan() { # pattern, label, extra grep flags
  local hits
  hits=$(echo "$files" | xargs -r grep -nE ${3:-} -e "$1" -- 2>/dev/null | grep -v 'test-key' | head -5)
  [ -n "$hits" ] && { bad "$2"; echo "$hits" | sed 's/^\(.\{0,160\}\).*/  \1/' ; }
  return 0
}

# 2. secrets in content
XF2=$files; files=$(echo "$files" | grep -v "^deployments/.*\.json$")
scan '0x[0-9a-fA-F]{64}([^0-9a-fA-F]|$)' 'possible 32-byte hex key (mark real test fixtures with "test-key" on the same line)'
files=$XF2
scan '302e020100300506032b6570|3030020100300706052b8104000a|3054020101' 'DER encoded private key'
scan 'sk-or-[A-Za-z0-9_-]{8,}' 'OpenRouter key'
scan 'PRIVATE_KEY=[^[:space:]$"<]+' 'PRIVATE_KEY with a value'
scan '-----BEGIN [A-Z ]*PRIVATE KEY-----' 'PEM private key'

# 3. internal words in the tree
XFILES=$files; files=$(echo "$files" | grep -v '^\.gitignore$')
scan '\bSPEC\b|\bHANDOFF\b|TODO-internal' 'internal document words'
files=$XFILES
scan 'Co-Authored-By' 'Co-Authored-By in tree'
echo "$files" | grep -v '^README.md$' | xargs -r grep -nE -e '\bClaude\b' -- 2>/dev/null | head -3 | while read -r l; do echo "FAIL: Claude mention: $l"; done | grep -q FAIL && { bad "Claude mention outside README.md"; }

# 4. optional private blocklist
if [ -n "${CRASHTEST_BLOCKLIST:-}" ] && [ -f "$CRASHTEST_BLOCKLIST" ]; then
  while IFS= read -r w; do
    [ -z "$w" ] && continue
    hits=$(echo "$files" | xargs -r grep -niF -e "$w" -- 2>/dev/null | head -2)
    [ -n "$hits" ] && bad "blocklisted term in tree"
  done < "$CRASHTEST_BLOCKLIST"
fi

# 5. commit messages and identity
if git rev-parse HEAD >/dev/null 2>&1; then
  msgs=$(git log --format='%H%n%B%n----' )
  echo "$msgs" | grep -qiE 'co-authored-by|claude|anthropic|generated with' && bad "AI attribution in a commit message"
  echo "$msgs" | grep -qE '\b[MGP][0-9]+\b|\bmilestone\b|\bstep [0-9]+\b|\bspec\b|\baudit\b' && bad "internal label in a commit message"
  ident=$(git log --format='%an <%ae> | %cn <%ce>' | sort -u)
  want='jennycruzy <103373316+Jennycruzy@users.noreply.github.com> | jennycruzy <103373316+Jennycruzy@users.noreply.github.com>'
  [ "$ident" = "$want" ] || bad "commit identity is not jennycruzy: $ident"
  if [ -n "${CRASHTEST_BLOCKLIST:-}" ] && [ -f "$CRASHTEST_BLOCKLIST" ]; then
    while IFS= read -r w; do [ -z "$w" ] && continue; echo "$msgs" | grep -qiF -e "$w" && bad "blocklisted term in a commit message"; done < "$CRASHTEST_BLOCKLIST"
  fi
fi

# 6. full history patches
if [ "${FULL:-0}" = "1" ] && git rev-parse HEAD >/dev/null 2>&1; then
  patches=$(git log --all -p --format= -- . ":(exclude)$SELF" ":(exclude).gitignore")
  hexp=$(git log --all -p --format= -- . ":(exclude)$SELF" ":(exclude).gitignore" ":(exclude)deployments/*.json")
  echo "$hexp" | grep -E '^\+' | grep -v 'test-key' | grep -viE '7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0|FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141' | grep -qE '0x[0-9a-fA-F]{64}([^0-9a-fA-F]|$)' && bad "hex key pattern in history"
  echo "$patches" | grep -E '^\+' | grep -v 'test-key' | grep -qE 'sk-or-[A-Za-z0-9_-]{8,}|PRIVATE_KEY=[^[:space:]$"<]+|BEGIN [A-Z ]*PRIVATE KEY' && bad "secret pattern in history"
  echo "$patches" | grep -E '^\+' | grep -qE '\bSPEC\b|\bHANDOFF\b' && bad "internal word in history"
fi

[ $fail -eq 0 ] && echo "check-repo: OK" || { echo "check-repo: FAILED"; exit 1; }
