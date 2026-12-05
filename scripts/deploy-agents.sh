#!/bin/sh
# Installs the agent services, pins each agent's fingerprint to the checked-out code and restarts them.
# Pinning is the operator's statement that this configuration is the intended one.
# Run as root from /opt/crashtest after pulling.
set -eu
cd /opt/crashtest
cp deploy/systemd/crashtest-agent@.service deploy/systemd/crashtest-agent-pin@.service /etc/systemd/system/
systemctl daemon-reload
for a in "$@"; do
  systemctl stop "crashtest-agent@$a" 2>/dev/null || true
  systemctl start "crashtest-agent-pin@$a"
  systemctl enable "crashtest-agent@$a" >/dev/null 2>&1
  systemctl start "crashtest-agent@$a"
  echo "$a: started"
done
