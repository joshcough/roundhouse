#!/bin/bash
# The UI tests a run lost to the simulator, not to the app: prints "Class/test" lines when EVERY error in the log is
# kAXErrorServerNotFound (the simulator's accessibility server went away), else nothing. Used by uitest.sh.
#   tools/ax-lost.sh <test.log> <xcodebuild's exit status>
set -eo pipefail
log="${1:?usage: ax-lost.sh <test.log> <exit status>}"
[ "${2:-0}" -eq 65 ] || exit 0   # 65: tests ran and some failed; anything else is not a test's failure
errors=$(grep -E ": error: " "$log" || true)
[ -n "$errors" ] || exit 0
if grep -qv "kAXErrorServerNotFound" <<<"$errors"; then exit 0; fi
lost=$(sed -nE "s/.*: error: -\[[A-Za-z0-9_]+\.([A-Za-z0-9_]+) ([A-Za-z0-9_]+)\] : .*kAXErrorServerNotFound.*/\1\/\2/p" <<<"$errors" | sort -u)
failed=$({ grep -oE "Test Case '-\[[A-Za-z0-9_.]+ [A-Za-z0-9_]+\]' failed \(" "$log" || true; } | sed -E "s/.*\.([A-Za-z0-9_]+) ([A-Za-z0-9_]+)\].*/\1\/\2/" | sort -u)
[ "$lost" = "$failed" ] || exit 0   # a test that failed without that error: a real failure
echo "$lost"
