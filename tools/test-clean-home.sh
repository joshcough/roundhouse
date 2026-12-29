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
# One suite at a time per repo (to-do #562): every run first takes a lock in the git common dir, shared by all worktrees
# (tools/suite-lock.mjs). A run that is not limited to named files (the whole suite, a shard, a name filter) takes
# live/suite.lock, the one tools/live-suite.mjs holds; a file-limited run (the fast tier) takes live/suite-files.lock, a
# separate limit of one. A second run prints "waiting for the other test suite (pid N)" and waits, up to 60 min
# (RH_SUITE_LOCK_WAIT_MS), then fails with exit 75; a lock whose holder died is taken over.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
node_bin=$(command -v node)
cd "$root"
whole=yes
files=no
for a in "$@"; do
  case "$a" in --test-shard*|--test-name-pattern*|--test-skip-pattern*|--test-only) whole=no ;; *.test.mjs) whole=no; files=yes ;; esac
done
# The lock: run again under tools/suite-lock.mjs, unless one of this process's ancestors holds it (tools/suite-lock.mjs
# re-running this script, or tools/live-suite.mjs, which takes suite.lock and then runs this script: waiting for it would
# wait for our own parent). No environment variable is needed, so a holder of any version is recognized.
# Outside a git repo there is no lock to share.
held_by_ancestor() {
  holder=$(sed -n 's/.*"pid":\([0-9][0-9]*\).*/\1/p' "$1" 2>/dev/null | head -n 1)
  [ -n "$holder" ] || return 1
  p=$$
  while [ -n "$p" ] && [ "$p" -gt 1 ]; do
    [ "$p" = "$holder" ] && return 0
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  done
  return 1
}
if common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null); then
  kind=whole lock="$common/live/suite.lock"
  [ "$files" = no ] || { kind=files lock="$common/live/suite-files.lock"; }
  if ! held_by_ancestor "$lock"; then
    exec "$node_bin" "$root/tools/suite-lock.mjs" "$kind" -- /bin/sh "$root/tools/test-clean-home.sh" "$@"
  fi
fi
tmp=$(mktemp -d "${TMPDIR:-/tmp}/rh-clean-home.XXXXXX")
# Tests leave read-only folders behind (tests/sim-silent.test.mjs): make them writable first, and never let the clean-up's
# own failure become the run's exit code (under set -e it did: every test passed and the run was red, to-do #3626).
trap 'chmod -R u+w "$tmp" 2>/dev/null || true; rm -rf "$tmp" || true' EXIT
mkdir "$tmp/home" "$tmp/claude" "$tmp/tmp"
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
