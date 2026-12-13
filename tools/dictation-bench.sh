#!/bin/zsh
# tools/dictation-bench.sh — step 0 bench (tools/dictation-bench.mjs). Same flags; makes clips with `say -o` (files only,
# never played). Examples:
#   tools/dictation-bench.sh                              # against the bridge on this Mac (127.0.0.1:8787)
#   tools/dictation-bench.sh --bridge http://<mac>.ts.net:8787 --token "$TOKEN"   # over Tailscale
#   tools/dictation-bench.sh --direct --no-long           # no bridge, the short sentences only
#   tools/dictation-bench.sh --throttle                   # how to run once over a slow link
set -eu
exec node "${0:A:h}/dictation-bench.mjs" "$@"
