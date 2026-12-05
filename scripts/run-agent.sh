#!/bin/sh
# Starts one agent: run-agent.sh <plain|holdfast> [run|fingerprint|pin]
set -eu
exec /opt/crashtest/node_modules/.bin/tsx /opt/crashtest/agent/src/main.ts "$1" "${2:-run}"
