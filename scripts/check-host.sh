#!/usr/bin/env bash
set -euo pipefail

host=$(bash scripts/host-bun.sh | sed -n 's/^bun=//p')
local=$(bun --version)

if [ "$local" = "$host" ]; then
  echo "OK: Bun $local matches the OpenCode host"
else
  echo "WARNING: local Bun $local does not match host Bun $host" >&2
  exit 1
fi
