#!/bin/bash
# tools/regen-main.sh — main's built files, made on main only (CI's board job after a push to main, once `npm run build`
# has run; docs/setup.md "Generated files and the changelog"). Branches carry sources only, so a merge never makes the PRs
# still waiting conflict on bridge/board/ or app/vendor/ (tools/built-files.mjs guards that).
#   1. bridge/board/ as `cd board && npm run build` left it: committed when it changed;
#   2. app/vendor/ re-vendored from that commit (app/tools/bridgechat-sync.sh --ensure) when it differs: committed;
#   3. both checks pass (board/tools/stamp.mjs --check, bridgechat-sync.sh --check), then one plain push to main.
# Nothing changed: no commit, no push. HEAD by the bot itself: nothing (a push with GITHUB_TOKEN starts no workflow
# anyway). Main moved on meanwhile: the push is refused and nothing is forced; that newer push's own run rebuilds.
set -euo pipefail
cd "$(dirname "$0")/.."
BOT_NAME="github-actions[bot]"
BOT_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
REMOTE="${REGEN_REMOTE:-origin}"
if [ "$(git log -1 --format=%ae)" = "$BOT_EMAIL" ]; then echo "HEAD is the bot's own rebuild: nothing to do"; exit 0; fi
start=$(git rev-parse HEAD)
commit() { GIT_AUTHOR_NAME="$BOT_NAME" GIT_AUTHOR_EMAIL="$BOT_EMAIL" GIT_COMMITTER_NAME="$BOT_NAME" GIT_COMMITTER_EMAIL="$BOT_EMAIL" git commit -q -m "$1" -m "Built on main by CI (tools/regen-main.sh) after ${start:0:9}; branches never commit these files."; }
node board/tools/stamp.mjs --check   # the build step before this one must have made bridge/board/ from board/
git add -A bridge/board
if ! git diff --cached --quiet; then commit "Rebuild bridge/board from board/"; fi
app/tools/bridgechat-sync.sh --ensure
git add -A app/vendor
if ! git diff --cached --quiet; then commit "Re-vendor app/vendor from swift/, bridge/board and the test inputs"; fi
if [ "$(git rev-parse HEAD)" = "$start" ]; then echo "the built files already match their sources: nothing to commit"; exit 0; fi
app/tools/bridgechat-sync.sh --check
if git push "$REMOTE" HEAD:refs/heads/main; then
  echo "pushed $(git rev-parse --short HEAD): the rebuilt built files"
else
  echo "::warning::main moved on before this rebuild was pushed; nothing forced: the newer push's run rebuilds"
fi
