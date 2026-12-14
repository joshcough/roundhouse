#!/bin/sh
# tools/update-live.sh <checkout> <source repo>: point a bridge checkout at the source repo's local `live` branch
# (docs/setup.md "The live branch"). Fetches `live` from the source repo (a path on this Mac, never GitHub) and checks it
# out as the checkout's own `live`. When the source has no `live`, it goes back to main and pulls origin/main
# (fast-forward only). Never pushes and never discards uncommitted work.
# It never switches a checkout a person works in (to-do #405): it refuses the source repo itself or any worktree of it
# (same git common dir: build or install from a detached worktree instead), a checkout with uncommitted changes, and one
# on a branch other than main or live. Restart the bridge afterwards.
set -eu
if [ $# -ne 2 ]; then echo "usage: update-live.sh <checkout> <source repo>" >&2; exit 2; fi
checkout=$1
src=$2
common() { (cd "$1" && cd "$(git rev-parse --git-common-dir)" && pwd -P); }
if [ "$(common "$checkout")" = "$(common "$src")" ]; then
  echo "update-live: $checkout is $src (or a worktree of it): never switched; build or install from a detached worktree (git -C <repo> worktree add --detach <path> live)" >&2
  exit 3
fi
if [ -n "$(git -C "$checkout" status --porcelain)" ]; then
  echo "update-live: $checkout has uncommitted changes: left as it is" >&2
  exit 3
fi
on=$(git -C "$checkout" rev-parse --abbrev-ref HEAD)
if [ "$on" != main ] && [ "$on" != live ]; then
  echo "update-live: $checkout is on $on, not main or live: left as it is" >&2
  exit 3
fi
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
