#!/bin/bash
# tools/install-nightly-suites.sh [--checkout <dir>] [--label <label>] [--print] [--no-load] [--uninstall]
# Installs the nightly run of every repo's whole suite (tools/nightly-suites.mjs; docs/setup.md "The nightly run"):
#   1. checks <bridge state>/nightly-suites.json (copy docs/examples/nightly-suites.json there and name your repos)
#   2. adds its watcher to the running bridge: Settings > Watchers > Nightly tests, with the switch. Off there, or deleted
#      there: the run does nothing. A second install keeps the switch as it is.
#   3. writes and loads the launch agent, at the config's "start". A Mac asleep then runs it on wake, if it is still
#      inside its hours.
#   4. retires the old 3:00 Swift run (tools/install-swift-nightly.sh): its agent goes, and its line under Outside jobs.
# Run it from the session whose profile it serves: it copies CLAUDE_CONFIG_DIR, BRIDGE_PORT, BRIDGE_URL, NR_HOOK_STATE and
# LIGHT_YIELD from this environment into the agent (BRIDGE_TOKEN is NOT copied).
#   --checkout  the checkout whose script runs each night (default: this one). Point it at a checkout that stays put
#               (the bridge's own), not a worktree.
#   label:      com.nrchat.nightlysuites, or com.nrchat.nightlysuites.<x> when CLAUDE_CONFIG_DIR is ~/.claude-<x>
#   --print:    print the plist and stop; --no-load: all but loading the agent (the old run is retired too);
#   --uninstall: the agent and the watcher go; the config and the results stay
# Output: ~/Library/Logs/<label>.log; each suite's own output: <bridge state>/nightly-suites-logs/.
# LAUNCH_AGENTS_DIR overrides ~/Library/LaunchAgents (the tests).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CHECKOUT="$(cd "$HERE/.." && pwd)"
label="" print=0 load=1 uninstall=0
while [ $# -gt 0 ]; do
  case "$1" in
    --checkout) CHECKOUT="$(cd "${2:?--checkout needs a folder}" && pwd)" || exit 2; shift ;;
    --label) label="${2:?--label needs a value}"; shift ;;
    --print) print=1 ;;
    --no-load) load=0 ;;
    --uninstall) uninstall=1 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done
suffix="" base="$(basename "${CLAUDE_CONFIG_DIR:-.claude}")"
case "$base" in .claude-*) suffix=".${base#.claude-}" ;; esac
[ -n "$label" ] || label="com.nrchat.nightlysuites$suffix"
case "$label" in *[!A-Za-z0-9._-]*|"") echo "a label is letters, digits, . _ -" >&2; exit 2 ;; esac
DIR="${LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
PLIST="$DIR/$label.plist"
DOMAIN="gui/$(id -u)"
OLD="com.nrchat.swiftnightly$suffix"
WATCHER=own-nightly-tests
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "node not found on PATH" >&2; exit 1; }
URL="$(node "$HERE/bridge-target.mjs" --need url,state --get url)" || exit 1
STATE="$(node "$HERE/bridge-target.mjs" --need url,state --get state)" || exit 1
RUNNER="$CHECKOUT/tools/nightly-suites.mjs"

# One POST to the bridge as a program on this Mac: prints the answer; fails with the bridge's own words, or silently
# with 44 when it answers 404.
post() {
  URL="$URL" "$NODE" -e '
    const [p, body] = process.argv.slice(1);
    fetch(process.env.URL + p, {method: "POST", headers: {"content-type": "application/json"}, body, signal: AbortSignal.timeout(20000)}).then(async r => {
      const t = await r.text(); if (r.ok) { console.log(t); return; }
      if (r.status !== 404) { let m = t; try { m = JSON.parse(t).error.message; } catch {} console.error("the bridge refused " + p + ": " + m); }
      process.exitCode = r.status === 404 ? 44 : 1;
    }, e => { console.error("no bridge at " + process.env.URL + ": " + ((e.cause && e.cause.message) || e.message)); process.exitCode = 1; });' "$1" "$2"
}

if [ "$uninstall" = 1 ]; then
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  rm -f "$PLIST"
  post "/v1/watchers/$WATCHER" '{"delete": true}' >/dev/null || [ $? = 44 ]
  echo "removed $label and its watcher"
  exit 0
fi

[ -f "$RUNNER" ] || { echo "no $RUNNER: update that checkout first" >&2; exit 1; }
"$NODE" "$RUNNER" --state "$STATE" --report >/dev/null || exit 1   # the config, checked
start="$("$NODE" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).start || "02:00")' "$STATE/nightly-suites.json")"
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
envline() { [ -n "${2:-}" ] && printf '\t\t<key>%s</key><string>%s</string>\n' "$1" "$(xml "$2")"; return 0; }
LOG="$HOME/Library/Logs/$label.log"
plist() {
  cat <<EOP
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
$(envline BRIDGE_URL "$URL")
$(envline NR_HOOK_STATE "$STATE")
$(envline LIGHT_YIELD "${LIGHT_YIELD:-}")
$(envline NIGHTLY_WATCHER "$WATCHER")
	</dict>
	<key>ProgramArguments</key>
	<array>
		<string>$(xml "$NODE")</string>
		<string>$(xml "$RUNNER")</string>
	</array>
	<key>StartCalendarInterval</key>
	<dict>
		<key>Hour</key><integer>$((10#${start%:*}))</integer>
		<key>Minute</key><integer>$((10#${start#*:}))</integer>
	</dict>
	<key>RunAtLoad</key><false/>
	<key>ProcessType</key><string>Standard</string>
	<key>ExitTimeOut</key><integer>180</integer>
	<key>WorkingDirectory</key><string>$(xml "$HOME")</string>
	<key>StandardErrorPath</key><string>$(xml "$LOG")</string>
	<key>StandardOutPath</key><string>$(xml "$LOG")</string>
</dict>
</plist>
EOP
}
if [ "$print" = 1 ]; then plist | grep -v '^$'; exit 0; fi

# The watcher: known by its name, so its id is always $WATCHER. There already: only its command is brought up to date.
body() { "$NODE" -e '
  const [node, runner, state, add] = process.argv.slice(1), q = s => /^[A-Za-z0-9_\/.:@%+=-]+$/.test(s) ? s : "\"" + s.replace(/["\\$`]/g, "\\$&") + "\"";
  console.log(JSON.stringify({command: [node, runner, "--state", state, "--report"].map(q).join(" "), everySec: 1800, timeoutSec: 60, ...(add ? {name: "Nightly tests", on: true} : {})}));' "$NODE" "$RUNNER" "$STATE" "${1:-}"; }
rc=0; post "/v1/watchers/$WATCHER" "$(body)" >/dev/null || rc=$?
if [ "$rc" = 44 ]; then
  answer="$(post /v1/watchers/own "$(body add)")" || exit 1
  case "$answer" in *"\"id\":\"$WATCHER\""*) echo "added the watcher Nightly tests (Settings > Watchers)" ;; *) echo "the bridge gave the watcher another id: $answer" >&2; exit 1 ;; esac
elif [ "$rc" != 0 ]; then exit 1
else echo "the watcher Nightly tests is there already; its switch stays as it is"; fi

mkdir -p "$DIR" "$HOME/Library/Logs"
plist | grep -v '^$' > "$PLIST.tmp" && mv "$PLIST.tmp" "$PLIST"
echo "wrote $PLIST (daily $start)"
if [ "$load" = 1 ]; then
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "loaded $label (log: $LOG)"
fi

if [ -f "$DIR/$OLD.plist" ]; then "$HERE/install-swift-nightly.sh" --uninstall --label "$OLD"; fi
rc=0; post /v1/watchers/swift-nightly '{"delete": true}' >/dev/null || rc=$?
case "$rc" in 0) echo "its line under Outside jobs is gone too" ;; 44) ;; *) echo "its line under Outside jobs stays until the bridge runs this version; run this again then" >&2 ;; esac
