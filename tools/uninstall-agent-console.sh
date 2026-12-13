#!/bin/sh
# tools/uninstall-agent-console.sh: remove exactly what tools/install-agent-console.sh added (it records that in
# <Claude config dir>/agent-console-install.json). Each removal is shown and asked; --yes, --dry-run, --keep-state
# (keep the bridge's chat and To do folder), --config-dir DIR (when the install was given one).
exec "$(cd "$(dirname "$0")" && pwd)/install-agent-console.sh" --uninstall "$@"
