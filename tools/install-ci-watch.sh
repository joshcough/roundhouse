#!/bin/bash
# tools/install-ci-watch.sh [--checkout <dir>] [--label <label>] [--every <seconds>] [--print] [--no-load] [--uninstall]
# Installs a launch agent that runs one pass of tools/ci-watch.mjs every 5 minutes: GitHub Actions failures on any branch
# of the configured repos become For Claude to-dos on this profile's bridge. The repos: <bridge state>/ci-watch.json,
# {"owners": ["<GitHub owner>"], "repos": ["owner/repo"], "exclude": ["owner/repo"]} (the installer never writes it).
# Run it from the session whose profile it serves: it copies CLAUDE_CONFIG_DIR, BRIDGE_PORT, BRIDGE_URL and NR_HOOK_STATE
# from this environment into the agent (BRIDGE_TOKEN is NOT copied); gh uses its own stored login.
#   --checkout  the checkout whose script runs (default: this one). Point it at a checkout that stays put (the bridge's
#               own), not a worktree. Its tools/bridge.mjs is the CLI the agent files to-dos with.
#   label:      com.nrchat.ci-watch, or com.nrchat.ci-watch.<x> when CLAUDE_CONFIG_DIR is ~/.claude-<x>
#   --every     launchd's StartInterval in seconds (default 300, at least 120); --print: print the plist and stop;
#   --no-load   write the plist but do not (re)load it; --uninstall: unload it, remove the plist and the copy
# The script can vanish from a checkout (another branch checked out, the checkout moved), so the installer also keeps a
# copy of ci-watch.mjs and the modules it imports in ~/Library/Application Support/<label>/: the agent runs the
# checkout's script when it is there (the newest) and that copy when it is not. Output: ~/Library/Logs/<label>.log.
# Standard process type, Nice 15, low-priority IO. LAUNCH_AGENTS_DIR overrides ~/Library/LaunchAgents (the tests).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CHECKOUT="$(cd "$HERE/.." && pwd)"
label="" every=300 print=0 load=1 uninstall=0
while [ $# -gt 0 ]; do
  case "$1" in
    --checkout) CHECKOUT="$(cd "${2:?--checkout needs a folder}" && pwd)" || exit 2; shift ;;
    --label) label="${2:?--label needs a value}"; shift ;;
    --every) every="${2:?--every needs seconds}"; shift ;;
    --print) print=1 ;;
    --no-load) load=0 ;;
    --uninstall) uninstall=1 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done
if [ -z "$label" ]; then
  label=com.nrchat.ci-watch
  base="$(basename "${CLAUDE_CONFIG_DIR:-.claude}")"
  case "$base" in .claude-*) label="$label.${base#.claude-}" ;; esac
fi
case "$label" in *[!A-Za-z0-9._-]*|"") echo "a label is letters, digits, . _ -" >&2; exit 2 ;; esac
case "$every" in ''|*[!0-9]*) echo "--every is whole seconds" >&2; exit 2 ;; esac
[ "$every" -ge 120 ] || { echo "--every is at least 120 seconds" >&2; exit 2; }
case "$CHECKOUT" in *" "*) echo "the checkout's path has a space; the agent's bridge command cannot carry it" >&2; exit 2 ;; esac
DIR="${LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
PLIST="$DIR/$label.plist"
DOMAIN="gui/$(id -u)"
COPY="$HOME/Library/Application Support/$label"
RUNNER="$CHECKOUT/tools/ci-watch.mjs"
MODULES="ci-watch.mjs live.mjs live-regen.mjs bridge-target.mjs legacy.mjs"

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
# the first of its arguments that is a file runs; the second is the installed copy
LAUNCH='node=$1; shift; for f in "$@"; do [ -f "$f" ] && exec "$node" "$f" --once; done; echo "ci-watch: no script at $*" >&2; exit 127'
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
$(envline CI_WATCH_BRIDGE "$NODE $CHECKOUT/tools/bridge.mjs")
	</dict>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/bash</string>
		<string>-c</string>
		<string>$(xml "$LAUNCH")</string>
		<string>ci-watch</string>
		<string>$(xml "$NODE")</string>
		<string>$(xml "$RUNNER")</string>
		<string>$(xml "$COPY/ci-watch.mjs")</string>
	</array>
	<key>StartInterval</key><integer>$every</integer>
	<key>RunAtLoad</key><true/>
	<key>ProcessType</key><string>Standard</string>
	<key>LowPriorityIO</key><true/>
	<key>Nice</key><integer>15</integer>
	<key>WorkingDirectory</key><string>$(xml "$HOME")</string>
	<key>StandardErrorPath</key><string>$(xml "$LOG")</string>
	<key>StandardOutPath</key><string>$(xml "$LOG")</string>
</dict>
</plist>
EOF
}
# The watcher finds its bridge and state folder from the variables copied above or <config dir>/bridge.json; say now,
# not at the first failure, when this profile names none.
if ! why=$(node "$HERE/bridge-target.mjs" --need url,state --get state 2>&1); then
  echo "warning: the agent will reach no bridge: ${why#bridge-target: }" >&2
elif [ ! -f "$why/ci-watch.json" ]; then
  echo "warning: no $why/ci-watch.json yet; the agent watches nothing until there is one ({\"owners\": [...], \"repos\": [...]})" >&2
fi
if [ "$print" = 1 ]; then plist | grep -v '^$'; exit 0; fi
[ -f "$RUNNER" ] || echo "warning: no $RUNNER yet; the agent runs its copy until there is" >&2
mkdir -p "$DIR" "$HOME/Library/Logs"
mkdir -p "$COPY" && for m in $MODULES; do cp "$HERE/$m" "$COPY/"; done
plist | grep -v '^$' > "$PLIST.tmp" && mv "$PLIST.tmp" "$PLIST"
echo "wrote $PLIST (every ${every}s)"
if [ "$load" = 1 ]; then
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "loaded $label (log: $LOG)"
fi
