#!/bin/sh
# tools/update-live.sh <checkout> <source repo>: point a bridge checkout at the source repo's local `live` branch
# (docs/setup.md "The live branch"). Fetches `live` from the source repo (a path on this Mac, never GitHub) and checks it
# out as the checkout's own `live`. When the source has no `live`, it goes back to main and pulls origin/main
# (fast-forward only). Never pushes and never discards uncommitted work: git refuses the checkout instead and this
# exits non-zero. Restart the bridge afterwards.
set -eu
if [ $# -ne 2 ]; then echo "usage: update-live.sh <checkout> <source repo>" >&2; exit 2; fi
checkout=$1
src=$2
if git -C "$src" rev-parse -q --verify refs/heads/live >/dev/null; then
  git -C "$checkout" fetch -q "$src" "+refs/heads/live:refs/remotes/local/live"
  git -C "$checkout" checkout -q -B live refs/remotes/local/live
  echo "$checkout: live at $(git -C "$checkout" rev-parse --short HEAD)"
else
  git -C "$checkout" fetch -q origin
  git -C "$checkout" checkout -q main
  git -C "$checkout" merge -q --ff-only origin/main
  echo "$checkout: no live in $src; main at $(git -C "$checkout" rev-parse --short HEAD)"
fi
