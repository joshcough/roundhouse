#!/bin/sh
# tools/test-clean-home.sh [node --test options...]   Runs the node suite the way a bare machine sees it: an empty env (no
# BRIDGE_*, JIRA_*, CLAUDE_* variables), HOME and CLAUDE_CONFIG_DIR fresh empty folders, PATH only the system folders, node by
# absolute path. A test that needs the real HOME, a per-user install or node on PATH fails here, on any machine, and in CI.
#   tools/test-clean-home.sh                      the whole suite
#   tools/test-clean-home.sh --test-shard=1/3     what CI runs per shard
#   tools/test-clean-home.sh tests/a.test.mjs ...  only those files (tools/live-fast.mjs, the fast tier; never stamps)
# A whole-suite pass (no shard, name or only filter) on a commit with no uncommitted change to a tracked file, the same
# before and after the run, stamps that commit: <git common dir>/live/tested/<sha>. tools/live.sh --passed refuses a
# commit of this repo with no stamp, so "passed locally" always means the suite CI runs, on exactly that commit.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/rh-clean-home.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/home" "$tmp/claude" "$tmp/tmp"
node_bin=$(command -v node)
cd "$root"
whole=yes
files=no
for a in "$@"; do
  case "$a" in --test-shard*|--test-name-pattern*|--test-skip-pattern*|--test-only) whole=no ;; *.test.mjs) whole=no; files=yes ;; esac
done
[ "$files" = yes ] || set -- "$@" "tests/*.test.mjs"
state() { git rev-parse HEAD 2>/dev/null && git status --porcelain --untracked-files=no 2>/dev/null; }
before=$(state || true)
status=0
env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$tmp/home" CLAUDE_CONFIG_DIR="$tmp/claude" TMPDIR="$tmp/tmp" \
  "$node_bin" --import ./tests/helpers/node-on-path.mjs --test "$@" || status=$?
if [ "$status" -eq 0 ] && [ "$whole" = yes ]; then
  after=$(state || true)
  sha=$(git rev-parse HEAD 2>/dev/null || true)
  if [ -n "$sha" ] && [ "$before" = "$after" ] && [ "$after" = "$sha" ]; then
    dir="$(git rev-parse --path-format=absolute --git-common-dir)/live/tested"
    mkdir -p "$dir" && : > "$dir/$sha"
    echo "test-clean-home: the whole suite passed on $sha (stamped for tools/live.sh --passed)" >&2
  else
    echo "test-clean-home: passed, but a tracked file was uncommitted or changed during the run: no stamp for tools/live.sh --passed" >&2
  fi
fi
exit "$status"
