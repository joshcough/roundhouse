#!/usr/bin/env node
// tools/bridge-doctor.mjs (work-ready plan B5): one screen, read-only, about this Mac's bridge setup. Each line ends "ok"
// or says in one sentence what to change. It writes nothing, starts nothing and never posts to the bridge (one GET of
// /v1/doctor and /v1/status).
//   node tools/bridge-doctor.mjs [--url http://127.0.0.1:<port>] [--state DIR] [--token T]   (default: this profile's, tools/bridge-target.mjs)
// Test knobs: NR_DOCTOR_HOME (stands in for ~: settings and plugins when CLAUDE_CONFIG_DIR is unset, launch agents), NR_DOCTOR_CWD (the project whose
// .claude/settings*.json are read), NR_DOCTOR_TAILSCALE (the tailscale CLI; "" skips the check).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveOrExit } from "./bridge-target.mjs";

const argv = process.argv.slice(2);
const flag = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt; };
const HOME = process.env.NR_DOCTOR_HOME || os.homedir();
// Which bridge, state folder and Claude config folder: tools/bridge-target.mjs (audit A1), so the doctor reads THIS
// profile's settings and bridge, never the other profile's. A profile that names no bridge is refused (exit 2).
const T = resolveOrExit({home: HOME, url: flag("--url", null), state: flag("--state", null), token: flag("--token", null), need: ["url", "state"]}, {who: "bridge-doctor"});
const URL_ = T.url, STATE = T.stateDir, TOKEN = T.token, CONFIG = T.configDir;
const CWD = process.env.NR_DOCTOR_CWD || process.cwd();
const TS = process.env.NR_DOCTOR_TAILSCALE != null ? process.env.NR_DOCTOR_TAILSCALE : "tailscale";

const lines = [];
const line = (what, fact, fix) => lines.push(`${what}: ${fact}${fix ? ". " + fix : ", ok"}`);
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return undefined; } };
async function get(p) {
  try {
    const r = await fetch(URL_ + p, {headers: TOKEN ? {authorization: "Bearer " + TOKEN} : {}, signal: AbortSignal.timeout(3000)});
    let j = null; try { j = await r.json(); } catch {}
    return {status: r.status, json: j};
  } catch { return null; }
}

// ---- the hook's profile: no hook.json is the home Mac
const hj = readJson(path.join(STATE, "hook.json"));
const hjExists = fs.existsSync(path.join(STATE, "hook.json"));
const profile = !hjExists ? "home" : hj && typeof hj === "object" && ["generic", "home", undefined].includes(hj.profile) ? (hj.profile || "home") : "unreadable";
const work = profile === "generic"; // the checks below judge a second Mac by the work-ready plan; home answers as it always has

// ---- the bridge
const doc = await get("/v1/doctor"), st = await get("/v1/status");
if (!doc && !st) line("bridge", `not answering on ${URL_}`, "Start it: node tools/bridge-agent.mjs --install (or tools/bridge.mjs in a terminal).");
else if ((doc && doc.status === 401) || (st && st.status === 401)) line("bridge", `answers on ${URL_} but wants a token`, "Pass --token (or BRIDGE_TOKEN) to read the rest.");
else {
  const d = doc && doc.status === 200 && doc.json ? doc.json : null, s = st && st.status === 200 && st.json ? st.json : {};
  if (!d) line("bridge", `answers on ${URL_} (an older bridge: no /v1/doctor)`, "Update Roundhouse for the full report.");
  else {
    const loop = ["127.0.0.1", "localhost", "::1"].includes(d.host);
    line("address", `listens on ${d.host}:${d.port}${loop ? " (this Mac only)" : " (reachable beyond this Mac)"}`, loop ? "" : work ? "Bind it to 127.0.0.1 (--host 127.0.0.1) unless another device must reach it." : "");
    line("helper", d.claude === "off" ? "off (starts no Claude session)" : `on (${d.claude}: one claude -p per offline answer, Front Desk one-off, song chat)`, d.claude !== "off" && work ? "Turn it off: --no-claude (the chat launcher's default)." : "");
    line("decisions", d.decisions === "tailnet" ? "taken from a device on the tailnet" : d.decisions === "local" ? "taken from Roundhouse on this Mac (signed)" : d.macConfirm ? "taken on the board, an Allow only after a confirmation dialog on this Mac (BRIDGE_MAC_CONFIRM)" : "off (permission prompts stay at the terminal)", "");
    line("browser lock", d.web === "none" ? "on (web pages refused)" : "off (any web page open on this Mac can read the chat and post to the session)", d.web !== "none" && work ? "Turn it on: --web none (the chat launcher's default)." : "");
    if (d.board != null) line("board", d.board ? `on at http://127.0.0.1:${d.port}/board/ (a browser on this Mac only)` : "off (--board-page off)", "");
    if (d.testsPeerHeader) line("tests peer header", "BRIDGE_TESTS_PEER_HEADER is set: any caller can claim to be this Mac or the approver's device", "Unset it and restart the bridge: it is for tests only.");
    line("token", d.token ? "set" : "not set", !d.token && work && !loop ? "Set --token: the bridge is reachable beyond this Mac." : "");
    line("push", d.push ? "Apple Push key present" : "no Apple Push key (no notifications)", "");
  }
  const t = s.transcribe;
  const aw = s.awake;
  if (aw) line("keep awake", !aw.enabled ? "off (--awake off, BRIDGE_AWAKE=off, or a second Mac's default)"
    : (aw.on ? `holding the Mac awake now (${aw.reasons} reason${aw.reasons === 1 ? "" : "s"})` : "on (holds the Mac awake while a worker runs or a card waits, and 10 min after)") + "; a closed laptop on battery still sleeps", "");
  if (t) line("whisper", t.installed ? "installed (dictation stays on this Mac)" : "not installed", t.installed ? "" : "Optional: Settings > Add-ons > Dictation on the board (or bridge/transcribe/install.sh) for dictation that never leaves this Mac.");
}

// ---- the keeper
const keeperPlist = path.join(HOME, "Library/LaunchAgents/com.roundhouse.claude-keeper.plist");
if (!fs.existsSync(keeperPlist)) line("keeper", "not installed (nothing restarts Claude by itself)", "");
else line("keeper", fs.existsSync(path.join(STATE, "keeper.off")) ? "installed, paused (keeper.off)" : "installed and running: it starts a full Claude session by itself when the AI stops listening", work ? "Remove it at work: launchctl bootout gui/$(id -u)/com.roundhouse.claude-keeper, then delete " + keeperPlist + "." : "");

// ---- hooks: ours, and every other hook on the same events (user, project, local settings, plugins)
const sources = [["user", path.join(CONFIG, "settings.json")], ["project", path.join(CWD, ".claude/settings.json")], ["local", path.join(CWD, ".claude/settings.local.json")]];
const pluginDir = path.join(CONFIG, "plugins");
// …/cache/<marketplace>/<plugin>/<version>/hooks: the nearest folder above hooks/ that is not a version number
const pluginName = hooksDir => { let d = path.dirname(hooksDir); while (/^v?\d+(\.\d+)*([-+].*)?$/.test(path.basename(d)) && d !== pluginDir) d = path.dirname(d); return path.basename(d); };
(function walk(dir, depth) {
  if (depth > 5) return;
  let names; try { names = fs.readdirSync(dir, {withFileTypes: true}); } catch { return; }
  for (const n of names) {
    const p = path.join(dir, n.name);
    if (n.isDirectory() && n.name !== "node_modules" && !n.name.startsWith(".")) walk(p, depth + 1);
    else if (n.name === "hooks.json" && path.basename(dir) === "hooks") sources.push(["plugin " + pluginName(dir), p]);
  }
})(pluginDir, 0);
const ours = [], others = {};
for (const [where, file] of sources) {
  const j = readJson(file);
  const hooks = j && typeof j === "object" ? (j.hooks || {}) : {};
  for (const [ev, groups] of Object.entries(hooks)) for (const g of Array.isArray(groups) ? groups : []) for (const h of Array.isArray(g && g.hooks) ? g.hooks : []) {
    const cmd = String(h && h.command || "");
    if (/bridge-hook\.mjs/.test(cmd)) ours.push({where, ev, matcher: g.matcher || "", wait: /--wait\b/.test(cmd)});
    else (others[ev] || (others[ev] = [])).push(`${where}: ${cmd.replace(/\s+/g, " ").slice(0, 70)}`);
  }
}
if (!ours.length) line("hook", "not registered (no bridge-hook.mjs in user, project, local or plugin settings)", "Run node tools/hook-install.mjs --profile generic --root ~/work, then --write.");
else {
  const evs = [...new Set(ours.map(o => o.ev))];
  const where = [...new Set(ours.map(o => o.where))].join(", ");
  line("hook", `registered (${where}) on ${evs.length} events, profile ${profile}${hjExists ? "" : " (no hook.json)"}`, profile === "unreadable" ? "Fix " + path.join(STATE, "hook.json") + ": while it cannot be read the hook does nothing." : "");
  const askMode = work ? (hj.askUserQuestion || "card") : null;
  if (work && askMode === "card") line("question cards", ours.some(o => o.wait) ? "on (the --wait entry is registered)" : "off: the --wait entry is missing", ours.some(o => o.wait) ? "" : "Re-run hook-install --write to add it (questions show at the terminal until then).");
  const shared = evs.filter(e => others[e]);
  if (!shared.length) line("other hooks on the same events", "none", "");
  else for (const e of shared) line(`other ${e} hooks`, others[e].join(" | "), "");
}
if (fs.existsSync(path.join(STATE, "ear.off"))) line("ear", "off on purpose (ear.off: you are at the terminal)", "");

// ---- tailscale serve
if (TS) {
  const r = spawnSync(TS, ["serve", "status", "--json"], {encoding: "utf8", timeout: 4000});
  if (r.error || r.status !== 0) line("tailscale serve", "no tailscale here (or it is not running)", "");
  else {
    const port = T.port;
    const points = new RegExp(`(127\\.0\\.0\\.1|localhost):${port}\\b`).test(r.stdout);
    line("tailscale serve", points ? `points at port ${port}: devices on your tailnet reach the bridge` : `does not point at port ${port}`, points && work ? "At work, remove it unless you mean your own devices to reach this bridge: tailscale serve reset." : "");
  }
}

console.log(lines.join("\n"));
