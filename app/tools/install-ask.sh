# install-ask.sh: sourced by every script that puts an app on a device. Roundhouse lets its owner choose when new versions
# go on (Settings, New versions), so a script asks right before the install and says afterwards that it is done.
# THE SAME TEXT in every app repo: change one, copy it to the others.
#
#   install_ask  "<App>" "<device id>" "<path to the .app>" || exit $?     exits 75: the version waits for a tap, no failure
#   ... the install ...
#   install_done "<App>" "<device id>" "<path to the .app>"                only after an install that worked
#
# A 4th word, iPad or iPhone, is used when devicectl does not know the device. The app's name must always be the same one:
# it is what Roundhouse lists. NR_DRY=1 asks nothing and prints what it would ask.
# Roundhouse is $ROUNDHOUSE_DIR when that is set, else a checkout around this repo or ~/src/roundhouse. With no Roundhouse
# on this Mac, or none that answers, the install goes ahead as if this file were not here.

INSTALL_ASK_HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# sets INSTALL_ASK_CLI, empty when there is none
install_ask_find() {
  INSTALL_ASK_CLI=""
  local dir up=""
  if [ -n "${ROUNDHOUSE_DIR:-}" ]; then
    if [ -f "$ROUNDHOUSE_DIR/tools/bridge.mjs" ]; then INSTALL_ASK_CLI="$ROUNDHOUSE_DIR/tools/bridge.mjs"
    else echo "ROUNDHOUSE_DIR has no Roundhouse in it: installing without asking" >&2; fi
    return 0
  fi
  # this repo itself, then beside it; a git worktree (<repo>-wt/<name>) lies one folder deeper. bridge/installs.mjs: a
  # Roundhouse that knows the question, not an older one or another tool with a bridge.mjs
  for up in .. ../.. ../../.. ../../../..; do
    for dir in "$INSTALL_ASK_HERE/$up" "$INSTALL_ASK_HERE/$up/home-bridge/roundhouse" "$INSTALL_ASK_HERE/$up/roundhouse"; do
      if [ -f "$dir/bridge/installs.mjs" ] && [ -f "$dir/tools/bridge.mjs" ]; then INSTALL_ASK_CLI="$dir/tools/bridge.mjs"; return 0; fi
    done
  done
  dir="$HOME/src/roundhouse"
  if [ -f "$dir/bridge/installs.mjs" ] && [ -f "$dir/tools/bridge.mjs" ]; then INSTALL_ASK_CLI="$dir/tools/bridge.mjs"; fi
  return 0
}

# (a variable, not inline: bash 3.2 misparses quotes inside a command substitution)
INSTALL_ASK_KIND_JS='
  let devices = [];
  try { devices = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).result.devices || []; } catch {}
  const d = devices.find(d => [d.identifier, d.hardwareProperties?.udid, d.deviceProperties?.name].includes(process.argv[2]));
  const kind = d?.hardwareProperties?.deviceType;
  if (kind === "iPad" || kind === "iPhone") console.log(kind);
'

# sets INSTALL_ASK_DEVICE (iPad or iPhone) and INSTALL_ASK_VERSION ("1.4 (Jan 02 10:15)": the version and when it was built)
install_ask_names() {
  local json plist="$3/Info.plist" short=""
  if [ "${INSTALL_ASK_ID:-}" != "$2" ]; then   # looked up once per device: it may be gone after the install
    json="$(mktemp -t install-ask)"
    xcrun devicectl list devices --json-output "$json" >/dev/null 2>&1 || true
    INSTALL_ASK_DEVICE="$(node -e "$INSTALL_ASK_KIND_JS" "$json" "$2" 2>/dev/null || true)"
    rm -f "$json"
    INSTALL_ASK_DEVICE="${INSTALL_ASK_DEVICE:-${4:-device}}"; INSTALL_ASK_ID="$2"
  fi
  short="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist" 2>/dev/null || true)"
  INSTALL_ASK_VERSION="${short:-new} ($(date -r "$plist" '+%b %d %H:%M' 2>/dev/null || date '+%b %d %H:%M'))"
}

install_ask() {
  local rc=0
  if [ "${NR_DRY:-0}" = 1 ]; then echo "would ask Roundhouse: may $1 go on now?"; return 0; fi
  install_ask_find
  [ -n "$INSTALL_ASK_CLI" ] || return 0
  install_ask_names "$@"
  node "$INSTALL_ASK_CLI" --install-ask "$1" --device "$INSTALL_ASK_DEVICE" --version "$INSTALL_ASK_VERSION" >/dev/null || rc=$?
  if [ $rc = 75 ]; then
    echo "$1 $INSTALL_ASK_VERSION is built and waits for a tap in Roundhouse before it goes on the $INSTALL_ASK_DEVICE."
    return 75
  fi
  [ $rc = 0 ] || echo "Roundhouse could not be asked (exit $rc): installing $1 as usual" >&2
  return 0
}

install_done() {
  if [ "${NR_DRY:-0}" = 1 ]; then return 0; fi
  install_ask_find 2>/dev/null
  [ -n "$INSTALL_ASK_CLI" ] || return 0
  install_ask_names "$@"
  node "$INSTALL_ASK_CLI" --install-done "$1" --device "$INSTALL_ASK_DEVICE" --version "$INSTALL_ASK_VERSION" >/dev/null || true
}
