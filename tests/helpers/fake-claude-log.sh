#!/bin/sh
# tests/helpers/fake-claude-log.sh — a CLAUDE_BIN that logs every call, --version included, one line per call to
# $FAKE_CLAUDE_LOG, then answers like a quiet `claude -p` turn. The helper-off test (work-ready plan B1) counts the lines.
printf '%s\n' "$*" >> "${FAKE_CLAUDE_LOG:-/dev/null}"
[ "$1" = "--version" ] && { echo "9.9.9 (fake)"; exit 0; }
cat >/dev/null
echo '{"type":"result","subtype":"success","result":"NEEDS_AI","is_error":false,"total_cost_usd":0}'
