#!/bin/bash
# tools/install-swift-nightly.sh [--checkout <dir>] [--label <label>] [--hour 0-23] [--print] [--no-load] [--uninstall]
# Installs a launch agent that runs tools/swift-nightly.sh every night at 3:00: the swift package's `swift test` under
# light.sh, one for-claude to-do on the bridge when it is red.
# Run it from the session whose profile it serves: it copies CLAUDE_CONFIG_DIR, BRIDGE_PORT, BRIDGE_URL and NR_HOOK_STATE
# from this environment into the agent (BRIDGE_TOKEN is NOT copied), and SWIFT_NIGHTLY_DIR / SWIFT_NIGHTLY_CLI when set
# (default: the checkout's swift/ and tools/bridge.mjs).
#   --checkout  the checkout whose script runs each night (default: this one). Point it at a checkout that stays put
#               (the bridge's own), not a worktree.
#   label:      com.nrchat.swiftnightly, or com.nrchat.swiftnightly.<x> when CLAUDE_CONFIG_DIR is ~/.claude-<x>
#   --hour      launchd's Hour (default 3), minute 0, local time; --print: print the plist and stop;
#   --no-load   write the plist but do not (re)load it; --uninstall: unload it, remove the plist and the copy
# The script can vanish from a checkout (another branch checked out, the checkout moved), so the installer also keeps a
# copy of swift-nightly.sh and light.sh in ~/Library/Application Support/<label>/: the agent runs the checkout's script
# when it is there (the newest) and that copy when it is not. Output: ~/Library/Logs/<label>.log; the last run's whole
# output: ~/Library/Logs/<label>.last-run.log. A Mac asleep at 3:00 runs it on wake. Low priority.
# LAUNCH_AGENTS_DIR overrides ~/Library/LaunchAgents (the tests).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CHECKOUT="$(cd "$HERE/.." && pwd)"
label="" hour=3 print=0 load=1 uninstall=0
while [ $# -gt 0 ]; do
  case "$1" in
    --checkout) CHECKOUT="$(cd "${2:?--checkout needs a folder}" && pwd)" || exit 2; shift ;;
    --label) label="${2:?--label needs a value}"; shift ;;
    --hour) hour="${2:?--hour needs 0-23}"; shift ;;
    --print) print=1 ;;
    --no-load) load=0 ;;
    --uninstall) uninstall=1 ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done
if [ -z "$label" ]; then
  label=com.nrchat.swiftnightly
  base="$(basename "${CLAUDE_CONFIG_DIR:-.claude}")"
  case "$base" in .claude-*) label="$label.${base#.claude-}" ;; esac
fi
case "$label" in *[!A-Za-z0-9._-]*|"") echo "a label is letters, digits, . _ -" >&2; exit 2 ;; esac
case "$hour" in [0-9]|1[0-9]|2[0-3]) ;; *) echo "--hour is 0-23" >&2; exit 2 ;; esac
DIR="${LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
PLIST="$DIR/$label.plist"
DOMAIN="gui/$(id -u)"
COPY="$HOME/Library/Application Support/$label"
RUNNER="$CHECKOUT/tools/swift-nightly.sh"

if [ "$uninstall" = 1 ]; then
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  rm -f "$PLIST"; rm -rf "$COPY"
  echo "removed $label"
  exit 0
fi

NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "node not found on PATH" >&2; exit 1; }
# sed, not ${s//</&lt;}: bash 5.2 (Linux, Homebrew) turns & in a replacement into the match (patsub_replacement)
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
envline() { [ -n "${2:-}" ] && printf '\t\t<key>%s</key><string>%s</string>\n' "$1" "$(xml "$2")"; return 0; }
LOG="$HOME/Library/Logs/$label.log"
SWIFT_DIR="${SWIFT_NIGHTLY_DIR:-$CHECKOUT/swift}"
SWIFT_CLI="${SWIFT_NIGHTLY_CLI:-$CHECKOUT/tools/bridge.mjs}"
# the first of its arguments that is a file runs; the second is the installed copy
LAUNCH='for f in "$@"; do [ -f "$f" ] && exec /bin/bash "$f"; done; echo "swift-nightly: no script at $*" >&2; exit 127'
plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>$label</string>
	<key>EnvironmentVariables</key>
	<dict>
$(envline HOME "$HOME")
$(envline PATH "$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
$(envline CLAUDE_CONFIG_DIR "${CLAUDE_CONFIG_DIR:-}")
$(envline BRIDGE_PORT "${BRIDGE_PORT:-}")
$(envline BRIDGE_URL "${BRIDGE_URL:-}")
$(envline NR_HOOK_STATE "${NR_HOOK_STATE:-}")
$(envline SWIFT_NIGHTLY_DIR "$SWIFT_DIR")
$(envline SWIFT_NIGHTLY_CLI "$SWIFT_CLI")
$(envline SWIFT_NIGHTLY_LOG "$HOME/Library/Logs/$label.last-run.log")
	</dict>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/bash</string>
		<string>-c</string>
		<string>$(xml "$LAUNCH")</string>
		<string>swift-nightly</string>
		<string>$(xml "$RUNNER")</string>
		<string>$(xml "$COPY/swift-nightly.sh")</string>
	</array>
	<key>StartCalendarInterval</key>
	<dict>
		<key>Hour</key><integer>$hour</integer>
		<key>Minute</key><integer>0</integer>
	</dict>
	<key>RunAtLoad</key><false/>
	<key>LowPriorityIO</key><true/>
	<key>Nice</key><integer>15</integer>
	<key>WorkingDirectory</key><string>$(xml "$HOME")</string>
	<key>StandardErrorPath</key><string>$(xml "$LOG")</string>
	<key>StandardOutPath</key><string>$(xml "$LOG")</string>
</dict>
</plist>
EOF
}
# The CLI finds its bridge from the variables copied above or <config dir>/bridge.json; say now, not at 3 a.m., when
# this profile names none.
if ! why=$(node "$(dirname "$0")/bridge-target.mjs" --need url,state --get url 2>&1 >/dev/null); then
  echo "warning: the agent will reach no bridge: ${why#bridge-target: }" >&2
fi
if [ "$print" = 1 ]; then plist | grep -v '^$'; exit 0; fi
[ -f "$RUNNER" ] || echo "warning: no $RUNNER yet; the agent runs its copy until there is" >&2
mkdir -p "$DIR"
mkdir -p "$COPY" && cp "$HERE/swift-nightly.sh" "$HERE/light.sh" "$COPY/"
plist | grep -v '^$' > "$PLIST.tmp" && mv "$PLIST.tmp" "$PLIST"
echo "wrote $PLIST (daily $hour:00)"
if [ "$load" = 1 ]; then
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "loaded $label (log: $LOG)"
fi
