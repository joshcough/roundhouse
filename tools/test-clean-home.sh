#!/bin/sh
# tools/test-clean-home.sh [node --test options...]   Runs the node suite the way a bare machine sees it: an empty env (no
# BRIDGE_*, JIRA_*, CLAUDE_* variables), HOME and CLAUDE_CONFIG_DIR fresh empty folders, PATH only the system folders, node by
# absolute path. A test that needs the real HOME, a per-user install or node on PATH fails here, on any machine, and in CI.
#   tools/test-clean-home.sh                      the whole suite
#   tools/test-clean-home.sh --test-shard=1/3     what CI runs per shard
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/rh-clean-home.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/home" "$tmp/claude" "$tmp/tmp"
node_bin=$(command -v node)
cd "$root"
env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$tmp/home" CLAUDE_CONFIG_DIR="$tmp/claude" TMPDIR="$tmp/tmp" \
  "$node_bin" --import ./tests/helpers/node-on-path.mjs --test "$@" "tests/*.test.mjs"
