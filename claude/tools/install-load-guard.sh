#!/bin/bash
# Installs the load guard hook (hooks/no-load-gen.sh, plan item 8) into $CLAUDE_CONFIG_DIR/hooks (default ~/.claude)
# and prints the settings.json PreToolUse block. With --write [SETTINGS] it merges the entry into SETTINGS
# (default $CLAUDE_CONFIG_DIR/settings.json), keeping a dated backup; running it again changes nothing.
# Not run by install.sh: a person chooses to turn it on.
#   tools/install-load-guard.sh            copy + print
#   tools/install-load-guard.sh --write    copy + merge into settings.json
# Limits (in the hook's environment, e.g. settings.json "env"): LOAD_GUARD_MAX_BG (default 3), LOAD_GUARD_MAX_PROCS (4).
set -e
SRC="$(cd "$(dirname "$0")/../hooks" && pwd)"
CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
DEST="$CFG/hooks"
WRITE=0; SETTINGS="$CFG/settings.json"
if [ "$1" = "--write" ]; then WRITE=1; [ -n "$2" ] && SETTINGS="$2"; fi
mkdir -p "$DEST"
cp "$SRC/no-load-gen.sh" "$DEST/"
chmod +x "$DEST/no-load-gen.sh"
echo "hook copied to $DEST"
DEST="$DEST" SETTINGS="$SETTINGS" WRITE="$WRITE" node -e '
const fs = require("fs");
const {DEST, SETTINGS, WRITE} = process.env;
const HOME = process.env.HOME || "", norm = p => String(p || "").replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, HOME); // ~ and $HOME count as the absolute home path
const cmd = DEST + "/no-load-gen.sh";
const entry = {matcher: "Bash", hooks: [{type: "command", command: cmd}]};
if (WRITE !== "1") { console.log(JSON.stringify({hooks: {PreToolUse: [entry]}}, null, 2)); process.exit(0); }
let cfg = {};
if (fs.existsSync(SETTINGS)) cfg = JSON.parse(fs.readFileSync(SETTINGS, "utf8"));
cfg.hooks = cfg.hooks || {}; cfg.hooks.PreToolUse = cfg.hooks.PreToolUse || [];
if (cfg.hooks.PreToolUse.some(m => (m.hooks || []).some(h => norm(h.command) === norm(cmd)))) { console.log("settings already has the load guard: " + SETTINGS); process.exit(0); }
if (fs.existsSync(SETTINGS)) {
  const d = new Date().toISOString().slice(0, 10);
  let b = SETTINGS + ".bak-" + d, i = 1;
  while (fs.existsSync(b)) b = SETTINGS + ".bak-" + d + "-" + (++i);
  fs.copyFileSync(SETTINGS, b); console.log("backup: " + b);
}
cfg.hooks.PreToolUse.push(entry);
fs.writeFileSync(SETTINGS, JSON.stringify(cfg, null, 2) + "\n");
console.log("merged the load guard into " + SETTINGS);
'
