#!/bin/sh
# tools/live.sh <repo> --passed|--try <branch> <sha> [--worktree <path>] [--step <n>] | --drop <branch> | --build | --list
# The local `live` branch: origin/main + the PR branches that passed the repo's tests on this Mac (tools/live.mjs;
# docs/setup.md "The live branch"). Never pushes; never merges a PR.
exec node "$(dirname "$0")/live.mjs" "$@"
