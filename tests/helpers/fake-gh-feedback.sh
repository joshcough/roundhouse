#!/bin/sh
# Fake gh for tests/feedback.test.mjs: logs each call's arguments (one line) to $FAKE_GH_LOG; `issue list` answers $FAKE_GH_ISSUES (JSON);
# `issue create` prints a URL; FAKE_GH_FAIL makes every call fail.
echo "$*" | tr '\n' ' ' >> "$FAKE_GH_LOG"; echo >> "$FAKE_GH_LOG"
[ -n "$FAKE_GH_FAIL" ] && { echo "$FAKE_GH_FAIL" >&2; exit 1; }
case "$1 $2" in
  "issue list") echo "${FAKE_GH_ISSUES:-[]}";;
  "issue create") echo "https://github.com/joshcough/roundhouse/issues/777";;
esac
exit 0
