#!/bin/bash
# Installs the git guard hooks (hooks/no-var-git.sh, hooks/no-cd-git.sh) into $CLAUDE_CONFIG_DIR/hooks (default ~/.claude)
# and prints the settings.json PreToolUse block. With --write [SETTINGS] it merges the entries into SETTINGS
# (default $CLAUDE_CONFIG_DIR/settings.json), keeping a dated backup; running it again changes nothing.
#   tools/install-git-guards.sh            copy + print
#   tools/install-git-guards.sh --write    copy + merge into settings.json
set -e
SRC="$(cd "$(dirname "$0")/../hooks" && pwd)"
CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
DEST="$CFG/hooks"
WRITE=0; SETTINGS="$CFG/settings.json"
if [ "$1" = "--write" ]; then WRITE=1; [ -n "$2" ] && SETTINGS="$2"; fi
mkdir -p "$DEST"
cp "$SRC/no-var-git.sh" "$SRC/no-cd-git.sh" "$SRC/git-guard.mjs" "$DEST/"   # the two hooks run git-guard.mjs from their own folder
chmod +x "$DEST/no-var-git.sh" "$DEST/no-cd-git.sh"
echo "hooks copied to $DEST"
DEST="$DEST" SETTINGS="$SETTINGS" WRITE="$WRITE" node -e '
const fs = require("fs");
const {DEST, SETTINGS, WRITE} = process.env;
const HOME = process.env.HOME || "", norm = p => String(p || "").replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, HOME); // ~ and $HOME count as the absolute home path
const cmds = ["no-var-git.sh", "no-cd-git.sh"].map(n => DEST + "/" + n);
const entry = {matcher: "Bash", hooks: cmds.map(c => ({type: "command", command: c}))};
if (WRITE !== "1") { console.log(JSON.stringify({hooks: {PreToolUse: [entry]}}, null, 2)); process.exit(0); }
let cfg = {};
if (fs.existsSync(SETTINGS)) cfg = JSON.parse(fs.readFileSync(SETTINGS, "utf8"));
cfg.hooks = cfg.hooks || {}; cfg.hooks.PreToolUse = cfg.hooks.PreToolUse || [];
const have = new Set();
for (const m of cfg.hooks.PreToolUse) for (const h of m.hooks || []) have.add(norm(h.command));
const missing = cmds.filter(c => !have.has(norm(c)));
if (!missing.length) { console.log("settings already has both guards: " + SETTINGS); process.exit(0); }
if (fs.existsSync(SETTINGS)) {
  const d = new Date().toISOString().slice(0, 10);
  let b = SETTINGS + ".bak-" + d, i = 1;
  while (fs.existsSync(b)) b = SETTINGS + ".bak-" + d + "-" + (++i);
  fs.copyFileSync(SETTINGS, b); console.log("backup: " + b);
}
cfg.hooks.PreToolUse.push({matcher: "Bash", hooks: missing.map(c => ({type: "command", command: c}))});
fs.writeFileSync(SETTINGS, JSON.stringify(cfg, null, 2) + "\n");
console.log("merged " + missing.length + " guard(s) into " + SETTINGS);
'
