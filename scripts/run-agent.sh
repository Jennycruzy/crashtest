#!/bin/sh
# Starts one agent: run-agent.sh <plain|holdfast> [run|fingerprint|pin]
set -eu
export GIT_COMMIT="$(git -c safe.directory=/opt/crashtest -C /opt/crashtest rev-parse HEAD)"
exec /opt/crashtest/node_modules/.bin/tsx /opt/crashtest/agent/src/main.ts "$1" "${2:-run}"
