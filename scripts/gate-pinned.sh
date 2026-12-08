#!/bin/bash
# CI-parity gate for this checkout's working tree, run beside mux-xr at the toolkit-release.json
# commit the way CI checks it out. A local `bun install` copies whatever the sibling ../mux-xr holds
# at HEAD, so it can carry a different @par/xr-workspace than CI installs.
# Usage: make gate-pinned   (MUX_XR_REPO=<path> names the mux-xr checkout when ../mux-xr is not one)
set -eu -o pipefail

app="$(cd "$(dirname "$0")/.." && pwd -P)"
mux="${MUX_XR_REPO:-$app/../mux-xr}"

sha="$(jq -er '.sha' "$app/toolkit-release.json")"
case "$sha" in
  *[!0-9a-f]* | "") echo "gate-pinned: toolkit-release.json sha is not lowercase hex: $sha" >&2; exit 1 ;;
esac
if [ "${#sha}" -ne 40 ]; then
  echo "gate-pinned: toolkit-release.json sha must be a full 40-character commit: $sha" >&2
  exit 1
fi
if ! git -C "$mux" rev-parse --git-dir > /dev/null 2>&1; then
  echo "gate-pinned: $mux is not a git repository; point MUX_XR_REPO at a mux-xr checkout" >&2
  exit 1
fi
if ! git -C "$mux" cat-file -e "$sha^{commit}" 2> /dev/null; then
  echo "gate-pinned: $mux has no commit $sha; fetch it or point MUX_XR_REPO at a checkout that has it" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
tree="$work/tower-defense-xr"
mkdir -p "$tree" "$work/mux-xr"

# What `git add -A` would stage, minus tracked files deleted in the working tree. COPYFILE_DISABLE
# keeps macOS tar from adding AppleDouble `._` sidecars.
git -C "$app" ls-files -z --cached --others --exclude-standard > "$work/staged"
: > "$work/present"
while IFS= read -r -d '' path; do
  if [ -e "$app/$path" ] || [ -L "$app/$path" ]; then printf '%s\0' "$path" >> "$work/present"; fi
done < "$work/staged"
(cd "$app" && COPYFILE_DISABLE=1 tar -c --null -T "$work/present") | tar -x -C "$tree"
git -C "$mux" archive "$sha" | tar -x -C "$work/mux-xr"

# Biome's VCS integration and gitleaks both need a repository.
for repo in "$tree" "$work/mux-xr"; do
  git -C "$repo" init -q
  git -C "$repo" add -A
  git -C "$repo" -c user.name=gate -c user.email=gate@localhost commit -q -m snapshot
done

version="$(jq -r '.version' "$work/mux-xr/packages/xr-workspace/package.json")"
echo "gate-pinned: mux-xr $sha, @par/xr-workspace $version"
(cd "$work/mux-xr" && bun install --frozen-lockfile)
(cd "$tree" && bun install --frozen-lockfile)
installed="$(jq -r '.version' "$tree/node_modules/@par/xr-workspace/package.json")"
if [ "$installed" != "$version" ]; then
  echo "gate-pinned: installed @par/xr-workspace $installed, but mux-xr $sha holds $version" >&2
  exit 1
fi

make -C "$tree" checkall-ci
