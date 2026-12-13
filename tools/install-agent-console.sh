#!/bin/sh
# tools/install-agent-console.sh: install Roundhouse on this Mac in one command (docs/install.md, "The one command").
# Checks the two things node needs (macOS, node 18+), then runs install-agent-console.mjs, which shows every change and
# asks before making it. --dry-run shows everything and changes nothing; --help lists the options.
# Undo: tools/uninstall-agent-console.sh (removes exactly what this added).
HERE="$(cd "$(dirname "$0")" && pwd)"
if [ "$(uname -s)" != "Darwin" ]; then echo "This installer is for macOS (it uses launchd). Nothing was changed." >&2; exit 1; fi
if ! command -v node >/dev/null 2>&1; then
  echo "Missing: node (18 or newer). Install Homebrew (https://brew.sh), then: brew install node. Nothing was changed." >&2; exit 1
fi
major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$major" -lt 18 ]; then echo "Missing: node 18 or newer (this is $(node --version)): brew install node (or brew upgrade node). Nothing was changed." >&2; exit 1; fi
exec node "$HERE/install-agent-console.mjs" "$@"
