#!/bin/bash
# tools/swift-nightly.sh   The nightly Swift test run on this Mac (installed by tools/install-swift-nightly.sh).
# `swift test` in the package's folder under tools/light.sh (one heavy job at a time, low priority). On a red or
# unrunnable run it files ONE for-claude to-do on the bridge (bridge.mjs --todo-add), and none when a to-do with the
# same title is already open. The to-do's detail starts with the failing tests and the compiler's `error:` lines, then
# the log's tail. Green: files nothing. Exit: 0 green, 1 when the run was red, 2 when the swift folder is missing.
# Every run that reaches swift test ends with one beat to the board's Watchers line (bridge.mjs --service-beat
# swift-nightly; --error when it was red); a beat that fails never changes the exit.
# Settings, all optional:
#   SWIFT_NIGHTLY_DIR           the swift package (default: this checkout's swift/)
#   SWIFT_NIGHTLY_CLI           the bridge CLI (default: this checkout's tools/bridge.mjs)
#   SWIFT_NIGHTLY_TIMEOUT_SECS  kill the run after this long (default 3600), via light.sh
#   SWIFT_NIGHTLY_LOG           also keep the whole run's output here (the launch agent sets it; default: not kept)
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="${SWIFT_NIGHTLY_DIR:-$HERE/../swift}"
CLI="${SWIFT_NIGHTLY_CLI:-$HERE/bridge.mjs}"
TITLE="Swift nightly tests red"
[ -d "$DIR" ] || { echo "swift-nightly: no folder $DIR" >&2; exit 2; }
rc=""
beat() { # the board's Watchers line (bridge/watchers.mjs, to-do #480): once, at the end
  [ -n "$rc" ] || return 0
  if [ "$rc" = 0 ]; then node "$CLI" --service-beat swift-nightly --label "Swift nightly tests" --every 86400 "--checked=swift test in $DIR" "--found=green" >/dev/null 2>&1
  else node "$CLI" --service-beat swift-nightly --label "Swift nightly tests" --every 86400 "--error=swift test exited $rc" "--checked=swift test in $DIR" "--found=red (exit $rc)" >/dev/null 2>&1; fi
  return 0
}
log=$(mktemp "${TMPDIR:-/tmp}/swift-nightly.XXXXXX"); trap 'rm -f "$log"; beat' EXIT
echo "swift-nightly: $(date '+%F %T') swift test in $DIR"
cd "$DIR" || exit 2
LIGHT_TIMEOUT_SECS="${SWIFT_NIGHTLY_TIMEOUT_SECS:-3600}" "$HERE/light.sh" swift test >"$log" 2>&1
rc=$?
[ -n "${SWIFT_NIGHTLY_LOG:-}" ] && cp "$log" "$SWIFT_NIGHTLY_LOG" 2>/dev/null
if [ "$rc" = 0 ]; then echo "swift-nightly: green"; exit 0; fi
# What failed, by name: XCTest's "Test Case '...' failed (" lines, swift-testing's "✘ Test ... failed" lines, and every
# "error:" line (an XCTAssert failure's file:line and message, or a build error). Capped so a broken build stays short.
failed=$(grep -E "' failed \(|^✘ .* failed|error:" "$log" | grep -v "^✘ Test run with" | awk '!seen[$0]++' | head -n 40)
[ -n "$failed" ] || failed="(no failing test or error: line in the output)"
echo "swift-nightly: RED (exit $rc)"; printf '%s\n' "$failed"; echo "--- last lines:"; tail -n 20 "$log"
if ! open=$(node "$CLI" --todo-list 2>&1); then
  echo "swift-nightly: cannot read the to-do list, so no to-do filed: $open" >&2; exit 1
fi
if printf '%s\n' "$open" | grep -qF "$TITLE"; then echo "swift-nightly: a to-do is already open; none added"; exit 1; fi
detail="swift test exited $rc on $(date '+%F %T') in $DIR (tools/swift-nightly.sh)${SWIFT_NIGHTLY_LOG:+; whole log: $SWIFT_NIGHTLY_LOG}.
Failed:
$failed
Last lines:
$(tail -n 15 "$log")"
node "$CLI" --todo-add "$TITLE" --kind for-claude --detail "$detail" || echo "swift-nightly: --todo-add failed" >&2
exit 1
