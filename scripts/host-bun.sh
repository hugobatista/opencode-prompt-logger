#!/usr/bin/env bash
set -euo pipefail

repo="${OPENCODE_REPO:-sst/opencode}"
explicit_tag="${1:-}"

# Resolve the Bun version and package version a host release was built with.
# With an explicit tag (for example `v2.6.0`), read that tag directly so the
# CI compatibility job can test the oldest supported 2.6 host.
if [ -n "$explicit_tag" ]; then
  tag="$explicit_tag"
  if ! body=$(curl -fsSL --retry 3 --max-time 30 --max-filesize 1048576 "https://raw.githubusercontent.com/$repo/$tag/package.json"); then
    echo "could not read package.json for $tag" >&2
    exit 1
  fi
  pkg_version=$(jq -er '.version // empty' <<<"$body" 2>/dev/null) || {
    echo "could not read version from $tag/package.json" >&2
    exit 1
  }
  if [ "$pkg_version" != "${tag#v}" ]; then
    echo "tag $tag does not match package.json version $pkg_version" >&2
    exit 1
  fi
  version="$pkg_version"
  pkg="$body"
else
  # The repo also publishes companion packages (`process-daemon-v…`,
  # `cli-rs-v…`), which can become the newest release. Scan stable releases and
  # accept the newest tag whose version matches the root package.json version.
  releases=$(gh api "repos/$repo/releases?per_page=100" --jq '
    .[] | select((.draft | not) and (.prerelease | not)) | .tag_name
  ') || { echo "could not list releases for $repo" >&2; exit 1; }

  tag=""
  version=""
  pkg=""
  tried=0
  while IFS= read -r candidate; do
    [[ "$candidate" =~ ^([A-Za-z0-9][A-Za-z0-9._-]*-)?v?([0-9]+\.[0-9]+\.[0-9]+)$ ]] || continue
    tried=$((tried + 1))
    if (( tried > 10 )); then break; fi
    extracted="${BASH_REMATCH[2]}"
    if body=$(curl -fsSL --retry 3 --max-time 30 --max-filesize 1048576 "https://raw.githubusercontent.com/$repo/$candidate/package.json"); then
      pkg_version=$(jq -er '.version // empty' <<<"$body" 2>/dev/null) || continue
      if [ "$pkg_version" = "$extracted" ]; then
        tag="$candidate"
        version="$extracted"
        pkg="$body"
        break
      fi
    else
      status=$?
      if [ "$status" -ne 22 ]; then
        echo "could not read package.json for $candidate" >&2
        exit 1
      fi
    fi
  done <<<"$releases"

  if [ -z "$tag" ]; then
    echo "no matching OpenCode release in $repo" >&2
    exit 1
  fi
fi

bun_version=$(printf '%s' "$pkg" | jq -r '.packageManager // empty' | sed -n 's/^bun@//p')
[[ "$bun_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "could not resolve Bun for $tag" >&2; exit 1; }

echo "OpenCode $tag -> Bun $bun_version" >&2

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf 'opencode=%s\nbun=%s\n' "$version" "$bun_version" >> "$GITHUB_OUTPUT"
else
  printf 'opencode=%s\nbun=%s\n' "$version" "$bun_version"
fi
