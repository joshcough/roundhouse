#!/bin/bash
# tools/install-changes-poll.sh [--label <label>] [--print] [--no-load] [--uninstall]
# Installs a launch agent that keeps tools/github-changes-poll.mjs (this checkout's copy) running, so the bridge's Changes
# (MRs) panel fills from GitHub whether or not a coordinator session is open. Run it from the session whose bridge it
# should fill: it copies CLAUDE_CONFIG_DIR, BRIDGE_PORT, BRIDGE_URL and NR_HOOK_STATE from this environment into the agent (the poll
# reads the config's `bridge_cli:` line and `watch:` line; the bridge command reads the port), and nothing else.
#   label: com.roundhouse.changes, or com.roundhouse.changes.<x> when CLAUDE_CONFIG_DIR is ~/.claude-<x> (~/.claude-home:
#          com.roundhouse.changes.home)
#   --print      print the plist and stop (nothing written, nothing loaded)
#   --no-load    write the plist but do not (re)load it
#   --uninstall  unload it and remove the plist
# The poll uses gh's own stored login (`gh auth status`); the plist holds no token. Its output (one line, only after 6
# failed rounds in a row) goes to ~/Library/Logs/<label>.log; launchd starts it again 5 minutes after it stops that way.
# LAUNCH_AGENTS_DIR overrides ~/Library/LaunchAgents (the tests).
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
POLL="$REPO/tools/github-changes-poll.mjs"
label="" print=0 load=1 uninstall=0
while [ $# -gt 0 ]; do
  case "$1" in
    --label) label="${2:?--label needs a value}"; shift ;;
    --print) print=1 ;;
    --no-load) load=0 ;;
    --uninstall) uninstall=1 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done
if [ -z "$label" ]; then
  label=com.roundhouse.changes
  base="$(basename "${CLAUDE_CONFIG_DIR:-.claude}")"
  case "$base" in .claude-*) label="$label.${base#.claude-}" ;; esac
fi
case "$label" in *[!A-Za-z0-9._-]*|"") echo "a label is letters, digits, . _ -" >&2; exit 2 ;; esac
DIR="${LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
PLIST="$DIR/$label.plist"
DOMAIN="gui/$(id -u)"

# The label before the rename (com.nrchat.changes[.x]); moved to the new one once, below, but only when its plist runs
# this checkout's poll: the same old label may be another checkout's poll still in use on this Mac, never ours to stop.
old_label="com.nrchat.${label#com.roundhouse.}"
OLD_PLIST="$DIR/$old_label.plist"
old_is_ours() { [ -f "$OLD_PLIST" ] && grep -qF -- "<string>$POLL</string>" "$OLD_PLIST"; }
if [ "$uninstall" = 1 ]; then
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  rm -f "$PLIST"
  if old_is_ours; then
    launchctl bootout "$DOMAIN/$old_label" 2>/dev/null || true
    rm -f "$OLD_PLIST"
  fi
  echo "removed $label"
  exit 0
fi

NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "node not found on PATH" >&2; exit 1; }
GH="$(command -v gh || true)"
[ -n "$GH" ] || echo "warning: gh not found on PATH (the poll uses gh and its stored login)" >&2
xml() { local s="$1"; s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"; printf '%s' "$s"; }
envline() { [ -n "${2:-}" ] && printf '\t\t<key>%s</key><string>%s</string>\n' "$1" "$(xml "$2")"; return 0; }
LOG="$HOME/Library/Logs/$label.log"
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
$(envline PATH "$(dirname "$NODE"):${GH:+$(dirname "$GH"):}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
$(envline CLAUDE_CONFIG_DIR "${CLAUDE_CONFIG_DIR:-}")
$(envline BRIDGE_PORT "${BRIDGE_PORT:-}")
$(envline BRIDGE_URL "${BRIDGE_URL:-}")
$(envline NR_HOOK_STATE "${NR_HOOK_STATE:-}")
	</dict>
	<key>ProgramArguments</key>
	<array>
		<string>$(xml "$NODE")</string>
		<string>$(xml "$POLL")</string>
	</array>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
	<key>ThrottleInterval</key><integer>300</integer>
	<key>WorkingDirectory</key><string>$(xml "$HOME")</string>
	<key>StandardErrorPath</key><string>$(xml "$LOG")</string>
	<key>StandardOutPath</key><string>$(xml "$LOG")</string>
</dict>
</plist>
EOF
}
# The agent finds its bridge through the one resolver (tools/bridge-target.mjs → the bridge) from the variables copied
# above or <config dir>/bridge.json; say now, not at 3 a.m., when this profile names none (never a default port).
if ! why=$(node "$(dirname "$0")/bridge-target.mjs" --need url,state --get url 2>&1 >/dev/null); then
  echo "warning: the agent will reach no bridge: ${why#bridge-target: }" >&2
fi
if [ "$print" = 1 ]; then plist | grep -v '^$'; exit 0; fi
mkdir -p "$DIR"
if [ -f "$OLD_PLIST" ] && [ ! -f "$PLIST" ]; then
  if old_is_ours; then
    launchctl bootout "$DOMAIN/$old_label" 2>/dev/null || true
    rm -f "$OLD_PLIST"
    echo "moved the launch agent $old_label to $label (the name changed with the rename to Roundhouse)"
  else
    echo "left the launch agent $old_label as it is: its plist runs another checkout's poll, not $POLL"
  fi
fi
plist | grep -v '^$' > "$PLIST.tmp" && mv "$PLIST.tmp" "$PLIST"
echo "wrote $PLIST"
if [ "$load" = 1 ]; then
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "loaded $label (log: $LOG)"
fi
echo "coordinator.md poll line (so the coordinator sees this copy running and starts no second one):"
echo "poll: node $POLL"
