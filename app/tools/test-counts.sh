#!/bin/bash
# Counts the tests an xcodebuild test log ran: prints "<passed> <failed>". Used by unittest.sh and uitest.sh.
#   tools/test-counts.sh <test.log>
# Only a real result counts (to-do #890): "Test Case '-[Class test]' passed (0.01 seconds)." The app's own log lines
# reach the same stream, and one can cut a result line in two ("Test Case '-[Ro<log line> ... HTTP load failed"), so a
# loose "Test Case .*failed" counted a failure in a run xcodebuild called 0 failures. Results are counted as matches,
# not lines, since the other half of a cut line can carry a whole result after a log line.
# Failures: the larger of the real result lines and xcodebuild's own last summary ("Executed 76 tests, with 0 failures"),
# so a failure either one reports still counts.
set -eo pipefail
log="${1:?usage: test-counts.sh <test.log>}"
result="Test [Cc]ase '-?\[?[A-Za-z0-9_.]+[ .][A-Za-z0-9_]+(\(\))?\]?' (passed|failed)( on '[^']*')? \([0-9.]+ seconds\)"
count() { { grep -oE "$result" "$log" || true; } | grep -cE "' $1" || true; }
passed=$(count passed)
failed=$(count failed)
summary=$({ grep -oE "Executed [0-9]+ tests?, with ([0-9]+ tests? skipped and )?[0-9]+ failures?" "$log" || true; } | tail -1)
if [ -n "$summary" ]; then
  reported=$(sed -E 's/.* ([0-9]+) failures?$/\1/' <<<"$summary")
  [ "$reported" -gt "$failed" ] && failed=$reported
fi
echo "$passed $failed"
