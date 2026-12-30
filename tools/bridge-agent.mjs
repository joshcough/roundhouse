#!/usr/bin/env node
// Keeps a second Mac's bridge alive (#1969): a per-user launchd agent that runs tools/bridge.mjs with the work
// defaults spelled out (--no-claude, --web none, --host 127.0.0.1), started at login and restarted if it stops.
// It starts no Claude session of any kind: the helper is off, and the bridge never starts the keeper. Only --answer-apps
// turns the read-only helper on (--claude read): then a question asked in an app on this Mac is answered by Claude.
//   node tools/bridge-agent.mjs [--print]      show the plist it would write (the default; changes nothing)
//   node tools/bridge-agent.mjs --install      write ~/Library/LaunchAgents/<label>.plist and bootstrap it
//   node tools/bridge-agent.mjs --uninstall    boot it out and remove the plist
//   node tools/bridge-agent.mjs --status       exit 0 when a bridge answers on the port, 1 otherwise (a startup check)
// Options: --port N [8787] · --label L [com.roundhouse.bridge] · --repo DIR [~/work, else ~] · --state-dir DIR [the bridge's
// default, ~/.roundhouse-bridge; a second bridge on one Mac needs its own] · --usage-file FILE [the bridge's default,
// ~/.claude/improve/history.jsonl; a second Claude profile's is under its CLAUDE_CONFIG_DIR] · --token T (handed to the bridge as
// BRIDGE_TOKEN in the plist's environment, never on its command line, where `ps` would show it to every user).
// --install refuses while anything listens on the port (a bridge left running in a terminal), moves an agent installed under the old label com.nrchat.* to the new one, refuses the label
// a home label (tools/legacy.mjs), and refuses outright (exit 4) on a Mac that has the home bridge's launch agent, port free or not. A Claude session's own startup
// check calls `--status || --install` instead of starting a second bridge.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LEGACY_PORT } from "./bridge-target.mjs";
import { HOME_LABELS, isHomeLabel, migratableLabel } from "./legacy.mjs";

const argv = process.argv.slice(2);
const flag = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt; };
const has = name => argv.includes(name);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, "bridge.mjs");
const HOME = os.homedir();
const PORT = +flag("--port", String(LEGACY_PORT));
const LABEL = flag("--label", "com.roundhouse.bridge");
const work = path.join(HOME, "work");
const REPO = path.resolve(flag("--repo", fs.existsSync(work) ? work : HOME));
const TOKEN = flag("--token", "");
const HELPER = has("--answer-apps") ? ["--claude", "read"] : ["--no-claude"]; // never "full": an app asks, it changes nothing here
const tilde = p => p && p.replace(/^~(?=\/|$)/, HOME);
const STATE = flag("--state-dir", "") && path.resolve(tilde(flag("--state-dir")));
const USAGE = flag("--usage-file", "") && path.resolve(tilde(flag("--usage-file")));
const PLIST = path.join(HOME, "Library/LaunchAgents", LABEL + ".plist");
const LOG = path.join(HOME, "Library/Logs", LABEL + ".log");
const DOMAIN = `gui/${process.getuid()}`;

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) { console.error(`bridge-agent: --port must be 1-65535 (got ${flag("--port")})`); process.exit(2); }
if (!/^[\w.-]{3,100}$/.test(LABEL)) { console.error("bridge-agent: --label must be letters, digits, . - _"); process.exit(2); }

const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Homebrew's stable node link first (/opt/homebrew/bin/node on Apple silicon, /usr/local/bin/node on Intel): a version
// manager's node on PATH (nvm, fnm, asdf) moves or vanishes with its shell, and a Cellar path goes at the next `brew
// upgrade`. Else node as PATH names it, else this node.
const runnable = f => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } };
const NODE = [process.env.NR_AGENT_NODE_DIRS ? process.env.NR_AGENT_NODE_DIRS.split(":") : ["/opt/homebrew/bin", "/usr/local/bin"], (process.env.PATH || "").split(":")].flat().filter(Boolean).map(d => path.join(d, "node")).find(runnable) || process.execPath;
const programArgs = [NODE, ENTRY, "--repo", REPO, "--port", String(PORT), "--host", "127.0.0.1", ...HELPER, "--web", "none",
  ...(STATE ? ["--state-dir", STATE, "--jobs-dir", path.join(STATE, "jobs")] : [])];
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <!-- Roundhouse's bridge on this Mac, written by tools/bridge-agent.mjs. Helper off, web pages refused,
       127.0.0.1 only: it starts no Claude session. Remove with: node tools/bridge-agent.mjs --uninstall -->
  <key>Label</key><string>${esc(LABEL)}</string>
  <key>ProgramArguments</key>
  <array>
${programArgs.map(a => `    <string>${esc(a)}</string>`).join("\n")}
  </array>
  <key>WorkingDirectory</key><string>${esc(REPO)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${esc(process.env.PATH || "/usr/bin:/bin")}</string>
    <key>HOME</key><string>${esc(HOME)}</string>${TOKEN ? `
    <key>BRIDGE_TOKEN</key><string>${esc(TOKEN)}</string>` : ""}${USAGE ? `
    <key>BRIDGE_USAGE_FILE</key><string>${esc(USAGE)}</string>` : ""}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${esc(LOG)}</string>
  <key>StandardErrorPath</key><string>${esc(LOG)}</string>
</dict>
</plist>
`;

// Is anything listening on 127.0.0.1:PORT? A connect, not a bind: a bind test can pass beside a listener on another address.
const listening = () => new Promise(resolve => {
  const s = net.connect({host: "127.0.0.1", port: PORT});
  const done = v => { s.destroy(); resolve(v); };
  s.once("connect", () => done(true)); s.once("error", () => done(false)); s.setTimeout(1500, () => done(false));
});
const loaded = () => spawnSync("launchctl", ["print", `${DOMAIN}/${LABEL}`], {stdio: "ignore"}).status === 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// The home Mac (code review 2026-12-08): its bridge is the launch agent HOME_LABEL (or what it was called, HOME_LABELS), on the same port and state
// folder. A free port proves nothing there: that bridge is off the port for some seconds at every restart, and an agent
// installed in that gap keeps the port for good (the home bridge then fails to start, and this one refuses the web app).
const homeLabelHere = () => HOME_LABELS.find(l => fs.existsSync(path.join(HOME, "Library/LaunchAgents", l + ".plist")) || spawnSync("launchctl", ["print", `${DOMAIN}/${l}`], {stdio: "ignore"}).status === 0) || "";
const HOME_REFUSAL = l => `this Mac has the home bridge (launch agent ${l}), which is the bridge here: nothing was installed. bridge-agent is for a Mac without it.`;
// An agent this script installed under its old label (com.nrchat.bridge...): taken out before the new one goes in (same port, same state), once.
// Only when that plist runs this checkout's own tools/bridge.mjs: the same old label may be another bridge on this Mac,
// run from another checkout (tools/legacy.mjs migratableLabel), and that one is never booted out or removed.
function migrateLabel() {
  const m = migratableLabel(LABEL, ENTRY, {home: HOME});
  if (!m || fs.existsSync(PLIST)) return;
  const {old, plist: oldPlist} = m;
  if (!m.ours) { console.log(`bridge-agent: left the launch agent ${old} as it is: its plist runs another checkout's code, not ${ENTRY}`); return; }
  spawnSync("launchctl", ["bootout", `${DOMAIN}/${old}`], {stdio: "ignore"});
  try { fs.unlinkSync(oldPlist); } catch {}
  const oldLog = path.join(HOME, "Library/Logs", old + ".log");
  try { if (fs.existsSync(oldLog) && !fs.existsSync(LOG)) fs.renameSync(oldLog, LOG); } catch {}
  console.log(`bridge-agent: moved the launch agent ${old} to ${LABEL} (the name changed with the rename to Roundhouse)`);
}

if (has("--status")) {
  let up = false;
  try { const r = await fetch(`http://127.0.0.1:${PORT}/health`, {signal: AbortSignal.timeout(2000)}); up = r.status === 200 || r.status === 401; } catch {}
  console.log(`bridge on 127.0.0.1:${PORT}: ${up ? "up" : "not answering"}; launch agent ${LABEL}: ${fs.existsSync(PLIST) ? (loaded() ? "installed, loaded" : "installed, NOT loaded") : "not installed"}`);
  process.exit(up ? 0 : 1);
}

if (has("--uninstall")) {
  if (isHomeLabel(LABEL)) { console.error(`bridge-agent: ${LABEL} is the home Mac's bridge; this script never touches it.`); process.exit(2); }
  spawnSync("launchctl", ["bootout", `${DOMAIN}/${LABEL}`], {stdio: "ignore"});
  try { fs.unlinkSync(PLIST); } catch {}
  console.log(`bridge-agent: ${LABEL} removed (the log ${LOG} is kept)`);
  process.exit(0);
}

if (has("--install")) {
  if (isHomeLabel(LABEL)) { console.error(`bridge-agent: refusing the label ${LABEL}: that is the home Mac's bridge. Pick another --label.`); process.exit(2); }
  const homeHere = homeLabelHere();
  if (homeHere) { console.error("bridge-agent: " + HOME_REFUSAL(homeHere)); process.exit(4); }
  migrateLabel(); // before anything else: whatever the port says, whatever --port or --label was given
  if (!fs.existsSync(ENTRY)) { console.error(`bridge-agent: ${ENTRY} is missing`); process.exit(2); }
  if (loaded()) { spawnSync("launchctl", ["bootout", `${DOMAIN}/${LABEL}`], {stdio: "ignore"}); for (let i = 0; i < 20 && await listening(); i++) await sleep(250); } // our own agent: replaced, not fought
  if (await listening()) {
    console.error(`bridge-agent: something already listens on 127.0.0.1:${PORT}, so nothing was installed. If it is a bridge you started in a terminal, stop it (Ctrl-C) and run this again; if it is another bridge (the home Mac's bridge), leave it, or pick another --port.`);
    process.exit(3);
  }
  fs.mkdirSync(path.dirname(PLIST), {recursive: true}); fs.mkdirSync(path.dirname(LOG), {recursive: true});
  fs.writeFileSync(PLIST, plist, {mode: 0o600}); fs.chmodSync(PLIST, 0o600); // it may hold --token: this user only
  let b = spawnSync("launchctl", ["bootstrap", DOMAIN, PLIST], {encoding: "utf8"});
  // error 5 (Input/output error) is mostly the same label still on its way out after a bootout: once more after a moment
  if (b.status === 5) { spawnSync("launchctl", ["bootout", `${DOMAIN}/${LABEL}`], {stdio: "ignore"}); await sleep(1500); b = spawnSync("launchctl", ["bootstrap", DOMAIN, PLIST], {encoding: "utf8"}); }
  if (b.status !== 0) { console.error(`bridge-agent: launchctl bootstrap failed (${b.status}): ${(b.stderr || "").trim()}`); process.exit(1); }
  for (let i = 0; i < 40 && !(await listening()); i++) await sleep(250);
  const up = await listening();
  console.log(`bridge-agent: installed ${LABEL} (${PLIST}); bridge on 127.0.0.1:${PORT} ${up ? "is up" : "did not answer within 10 s: read " + LOG}`);
  process.exit(up ? 0 : 1);
}

// --print (the default): the plist, and whether --install would go ahead
process.stdout.write(plist);
const busy = await listening();
console.log(`\n# would write ${PLIST} and bootstrap ${DOMAIN}/${LABEL}; log ${LOG}`);
const homeHere = homeLabelHere();
if (homeHere) console.log("# --install would refuse: " + HOME_REFUSAL(homeHere));
else console.log(busy ? `# port ${PORT} is in use: --install would refuse (stop that bridge first, or pass another --port)` : `# port ${PORT} is free: --install would start it`);
