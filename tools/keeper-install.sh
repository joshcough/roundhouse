#!/bin/sh
# tools/keeper-install.sh — install the keeper (tools/keeper.mjs) as launchd agent com.roundhouse.claude-keeper:
# one pass every 120 s that brings the one AI back when it has been gone 5 min (#1854). Plan:
# docs/plans/2026-12-04-claude-keeper.md.
#   sh tools/keeper-install.sh              write ~/Library/LaunchAgents/com.roundhouse.claude-keeper.plist and load it
#   sh tools/keeper-install.sh --uninstall  unload and remove it
# Pause without uninstalling: touch ~/.roundhouse-bridge/keeper.off (rm to resume). Log: ~/Library/Logs/roundhouse-keeper.log.
# Login token for unattended weeks: sh tools/keeper-token.sh (types it himself).
set -e
LABEL=com.roundhouse.claude-keeper
OLD_LABEL=com.nightroll.claude-keeper   # its name before the rename: moved to LABEL once (below)
DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
OLD_DEST="$HOME/Library/LaunchAgents/$OLD_LABEL.plist"
# An agent under the old label is ours to stop or move only when its plist runs this checkout's keeper.mjs.
old_is_ours() { [ -f "$OLD_DEST" ] && grep -qF -- "$(cd "$(dirname "$0")" && pwd)/keeper.mjs" "$OLD_DEST"; }
if [ "$1" = "--uninstall" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$DEST"
  if old_is_ours; then
    launchctl bootout "gui/$(id -u)/$OLD_LABEL" 2>/dev/null || true
    rm -f "$OLD_DEST"
  fi
  echo "keeper: $LABEL removed"
  exit 0
fi
HERE="$(cd "$(dirname "$0")" && pwd)"
# The keeper starts a full Claude session by itself (work-ready plan B4): it installs as before in the home layout
# (night-roll-daw beside it); anywhere else only with --i-want-auto-restart AND KEEPER_REPO naming the repo it serves.
HOME_REPO="$HOME/work/night-roll/night-roll-daw"
if [ ! -f "$HOME_REPO/tools/claude-bridge.mjs" ] && { [ "$1" != "--i-want-auto-restart" ] || [ -z "$KEEPER_REPO" ]; }; then
  echo "keeper install: refused. The keeper starts a full Claude session by itself whenever the AI stops listening, and this is not the home layout ($HOME_REPO/tools/claude-bridge.mjs is missing). At work, leave it off. To install it anyway: KEEPER_REPO=<the repo it serves> sh tools/keeper-install.sh --i-want-auto-restart. Nothing was installed." >&2
  exit 3
fi
NODE="$(command -v node)"; [ -n "$NODE" ] || { echo "keeper install: node not on PATH" >&2; exit 1; }
CLAUDE="$(command -v claude)"; [ -n "$CLAUDE" ] || { echo "keeper install: claude not on PATH" >&2; exit 1; }
REPO="${KEEPER_REPO:-$HOME_REPO}"
[ -f "$REPO/tools/claude-bridge.mjs" ] || { echo "keeper install: $REPO/tools/claude-bridge.mjs missing" >&2; exit 1; }
x() { printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g'; }
# Names from before the rename, moved once when the new one is missing and the old one is there (and said).
if [ -f "$OLD_DEST" ] && [ ! -f "$DEST" ]; then
  if old_is_ours; then
    launchctl bootout "gui/$(id -u)/$OLD_LABEL" 2>/dev/null || true
    rm -f "$OLD_DEST"
    echo "keeper: moved the launch agent $OLD_LABEL to $LABEL (the name changed with the rename to Roundhouse)"
  else
    echo "keeper: left the launch agent $OLD_LABEL as it is: its plist runs another checkout's keeper"
  fi
fi
if [ -d "$HOME/.night-roll-bridge" ] && [ ! -e "$HOME/.roundhouse-bridge" ]; then
  # Never take a folder another checkout's bridge (a launch agent running other code) uses.
  rc=0; "$NODE" "$HERE/legacy.mjs" in-use "$HOME/.night-roll-bridge" || rc=$?
  if [ "$rc" -ne 3 ]; then
    echo "keeper: left ~/.night-roll-bridge where it is; the keeper uses ~/.roundhouse-bridge, fresh" >&2
  else
    mv "$HOME/.night-roll-bridge" "$HOME/.roundhouse-bridge"
    echo "keeper: moved ~/.night-roll-bridge to ~/.roundhouse-bridge (the name changed with the rename to Roundhouse)"
  fi
fi
if [ -f "$HOME/Library/Logs/nightroll-keeper.log" ] && [ ! -e "$HOME/Library/Logs/roundhouse-keeper.log" ]; then
  mv "$HOME/Library/Logs/nightroll-keeper.log" "$HOME/Library/Logs/roundhouse-keeper.log"
  echo "keeper: moved the log nightroll-keeper.log to roundhouse-keeper.log"
fi
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs" "$HOME/.roundhouse-bridge"
cat > "$DEST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(x "$NODE")</string>
    <string>$(x "$HERE/keeper.mjs")</string>
  </array>
  <key>WorkingDirectory</key><string>$(x "$HERE")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(x "$PATH")</string>
    <key>HOME</key><string>$(x "$HOME")</string>
    <key>KEEPER_CLAUDE</key><string>$(x "$CLAUDE")</string>
    <key>KEEPER_REPO</key><string>$(x "$REPO")</string>
  </dict>
  <key>StartInterval</key><integer>120</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/roundhouse-keeper.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/roundhouse-keeper.log</string>
</dict>
</plist>
EOF
plutil -lint "$DEST" >/dev/null
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$DEST"
echo "keeper: installed as $LABEL (every 120 s; log ~/Library/Logs/roundhouse-keeper.log; pause: touch ~/.roundhouse-bridge/keeper.off)"
