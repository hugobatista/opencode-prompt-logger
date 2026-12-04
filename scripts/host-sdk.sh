#!/usr/bin/env bash
set -euo pipefail

tag="${1:?usage: host-sdk.sh <opencode-tag>}"
version="${tag#v}"

for pkg in @opencode/plugin @opencode/theme; do
  if jq -e --arg pkg "$pkg" '.devDependencies[$pkg] // .dependencies[$pkg]' package.json >/dev/null; then
    bun add --no-save --exact "$pkg@$version"
  fi
done
