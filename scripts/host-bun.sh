#!/usr/bin/env bash
set -euo pipefail

repo="${OPENCODE_REPO:-sst/opencode}"

tag=$(gh api "repos/$repo/releases/latest" --jq .tag_name)
[[ "$tag" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "invalid tag: $tag" >&2; exit 1; }

pkg=$(curl -fsSL --retry 3 "https://raw.githubusercontent.com/$repo/$tag/package.json")
bun_version=$(printf '%s' "$pkg" | jq -r '.packageManager // empty' | sed -n 's/^bun@//p')

[[ "$bun_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "could not resolve Bun for $tag" >&2; exit 1; }

echo "OpenCode $tag -> Bun $bun_version" >&2

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf 'opencode=%s\nbun=%s\n' "$tag" "$bun_version" >> "$GITHUB_OUTPUT"
else
  printf 'opencode=%s\nbun=%s\n' "$tag" "$bun_version"
fi
