#!/bin/sh
# install.sh: install Roundhouse on this Mac. Plain git over HTTPS; no GitHub CLI, no login for a public repo.
#   ./install.sh [--dry-run] [--yes] [installer options]       from a clone
#   sh -c "$(curl -fsSL https://raw.githubusercontent.com/joshcough/roundhouse/main/install.sh)" -- --dry-run
# Where the clone goes: $ROUNDHOUSE_DIR (default ~/src/roundhouse). Where it comes from: $ROUNDHOUSE_REPO_URL
# (default https://github.com/joshcough/roundhouse.git). Everything else is tools/install-agent-console.sh, which shows
# every change and asks before it (--dry-run changes nothing; --help lists the options; tools/uninstall-agent-console.sh
# takes it all out again).
set -eu
URL="${ROUNDHOUSE_REPO_URL:-https://github.com/joshcough/roundhouse.git}"
DEST="${ROUNDHOUSE_DIR:-$HOME/src/roundhouse}"
case "$DEST" in */roundhouse) ;; *) echo "ROUNDHOUSE_DIR must end in /roundhouse (got $DEST). Nothing was changed." >&2; exit 2 ;; esac
command -v git >/dev/null 2>&1 || { echo "Missing: git (xcode-select --install). Nothing was changed." >&2; exit 1; }

# Run from a clone: use it. Only when $0 really is this script: under `sh -c "$(curl ...)" -- args` $0 is "--", and
# dirname of that would hand back the current folder, which may be some other checkout.
HERE=""
case "$0" in
  *install.sh) if [ -f "$0" ]; then HERE="$(cd "$(dirname -- "$0")" 2>/dev/null && pwd || true)"; fi ;;
esac
if [ -n "$HERE" ] && [ -f "$HERE/tools/install-agent-console.sh" ]; then
  exec "$HERE/tools/install-agent-console.sh" "$@"
fi
# Already cloned where it goes: use that.
if [ -f "$DEST/tools/install-agent-console.sh" ]; then
  exec "$DEST/tools/install-agent-console.sh" --src "$(dirname "$DEST")" "$@"
fi
# Not cloned yet: fetch the installer into a temporary folder and let it ask before it clones into $DEST.
TMP="$(mktemp -d "${TMPDIR:-/tmp}/roundhouse-install.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT INT TERM
git clone -q --depth 1 "$URL" "$TMP/roundhouse" || { echo "git clone $URL failed. Nothing was changed." >&2; exit 1; }
ROUNDHOUSE_REPO_URL="$URL" "$TMP/roundhouse/tools/install-agent-console.sh" --src "$(dirname "$DEST")" "$@"
