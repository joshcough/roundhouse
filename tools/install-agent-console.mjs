#!/usr/bin/env node
// tools/install-agent-console.mjs: Roundhouse's installer, docs/install.md as one command. Run it through tools/install-agent-console.sh (which
// checks macOS and node first); tools/uninstall-agent-console.sh runs it with --uninstall.
//   install:   [--src DIR] [--code DIR] [--config-dir DIR] [--port N] [--label L] [--state DIR] [--from BASE] [--token T] [--yes] [--dry-run] [--check-chat] [--with-home-bridge] [--no-dev-skills] [--answer-apps]
//   uninstall: --uninstall [--config-dir DIR] [--keep-state] [--yes] [--dry-run]
// Every change is shown first and waits for a yes (--yes answers yes); --dry-run shows every step and changes nothing.
// A second run finds what is done and changes nothing. What a run adds is written to <config-dir>/agent-console-install.json
// (before each step runs, then again after it), and --uninstall removes exactly that, nothing else.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { currentOf, migrateState, HOME_LABELS, isHomeLabel, currentLabel } from "./legacy.mjs";
import { DEFAULT_LABEL, HOME_LABEL, APP_PORT, LAST_PORT, choosePort, appsLine, pickLabel, pickState, portsIn, mergeSettings, unmergeSettings, settingsProblem, lineDiff, pretty } from "./install-lib.mjs";
import { configDir, resolveBridge, writeProfile, LEGACY_PORT, PROFILE_FILE as TARGET_FILE } from "./bridge-target.mjs";
import { PROFILE_FILE } from "../bridge/claude-profile.mjs";
import { newTemplateHeadings, manifestSum } from "../claude/tools/coordinator-config.mjs";

const argv = process.argv.slice(2);
const flag = name => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined; };
const has = name => argv.includes(name);
const HOME = os.homedir();
const tilde = p => p && path.resolve(String(p).replace(/^~(?=\/|$)/, HOME));
const YES = has("--yes"), DRY = has("--dry-run"), UNINSTALL = has("--uninstall");
// One repo. --src DIR is the folder that holds the roundhouse clone; by default, the folder this checkout is in (so
// running the installer from a clone uses that clone). A missing clone is made with plain git over HTTPS (no gh):
// $ROUNDHOUSE_REPO_URL, else <--from BASE>/roundhouse, else REPO_URL.
const REPOS = ["roundhouse"];
const REPO_URL = process.env.ROUNDHOUSE_REPO_URL || "https://github.com/joshcough/roundhouse.git";
const THIS_CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UID = process.getuid();
const DOMAIN = `gui/${UID}`;
const DEFAULT_CONFIG = configDir({env: {}, home: HOME}); // the default profile's config dir (tools/bridge-target.mjs)
const CONFIG = flag("--config-dir") ? tilde(flag("--config-dir")) : configDir({home: HOME});
const MANIFEST = path.join(CONFIG, "agent-console-install.json");
const KNOWN = new Set(["--src", "--code", "--config-dir", "--port", "--label", "--state", "--from", "--token", "--yes", "--dry-run", "--check-chat", "--with-home-bridge", "--no-dev-skills", "--answer-apps", "--uninstall", "--keep-state", "-h", "--help"]);

if (has("-h") || has("--help")) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 8).map(l => l.replace(/^\/\/ ?/, "")).join("\n")); process.exit(0); }
for (const a of argv) if (a.startsWith("-") && !KNOWN.has(a)) { console.error(`unknown option ${a} (--help lists them)`); process.exit(2); }

// ---- small helpers ----
// stdin is never handed to a child: a git fetch can wait on an open stdin forever, and the questions are ours to ask
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts});
const ok = (cmd, args, opts) => { const r = run(cmd, args, opts); return !r.error && r.status === 0; };
const exists = p => fs.existsSync(p);
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return undefined; } };
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const fileSha = f => { try { return sha(fs.readFileSync(f)); } catch { return null; } };
// install.sh's own checksum of a skill folder (names + contents, without its .installed-sum), so the two agree
const dirSum = d => run("bash", ["-c", 'cd "$1" && find . -type f ! -name .installed-sum ! -name .installed-from | LC_ALL=C sort | while IFS= read -r f; do shasum -a 256 "$f"; done | shasum -a 256 | cut -d" " -f1', "_", d]).stdout.trim();
const listening = port => new Promise(resolve => {
  const s = net.connect({host: "127.0.0.1", port});
  const done = v => { s.destroy(); resolve(v); };
  s.once("connect", () => done(true)); s.once("error", () => done(false)); s.setTimeout(1000, () => done(false));
});
const health = async port => { try { return (await fetch(`http://127.0.0.1:${port}/health`, {headers: authH, signal: AbortSignal.timeout(2000)})).status === 200; } catch { return false; } };
const loaded = label => ok("launchctl", ["print", `${DOMAIN}/${label}`], {stdio: "ignore"});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = s => console.log(s);
// every folder of p that is not there yet (what a mkdir -p of p would create), top first
const missingDirs = p => { const out = []; for (let d = path.resolve(p); !exists(d); d = path.dirname(d)) out.unshift(d); return out; };
const indent = s => String(s).trimEnd().split("\n").map(l => "    " + l).join("\n");

let rl = null, stdinDone = false;
// No terminal (a Claude's Bash tool, a pipe): nobody can answer, so stop at the first question and say how to go on.
const NO_TTY = "No terminal to answer in. Show your user the --dry-run, then run again with --yes after they OK it.";
function ask(q) {
  if (YES) { say(q + " yes (--yes)"); return Promise.resolve(true); }
  if (!process.stdin.isTTY) { say(`${q}\n  ${NO_TTY}`); stdinDone = true; return Promise.resolve(false); }
  if (stdinDone) return Promise.resolve(false);
  rl = rl || readline.createInterface({input: process.stdin, output: process.stdout});
  rl.once("close", () => { stdinDone = true; });
  return new Promise(resolve => {
    const onClose = () => resolve(false);
    rl.once("close", onClose);
    rl.question(q + " [y/N] ", a => { rl.off("close", onClose); resolve(/^y(es)?$/i.test(a.trim())); });
  });
}
const close = () => { if (rl) rl.close(); };

let manifest = readJson(MANIFEST) || null;
function saveManifest() {
  if (DRY) return;
  if (!exists(CONFIG)) { manifest.created = manifest.created || {}; manifest.created.dirs = manifest.created.dirs || []; for (const d of missingDirs(CONFIG)) if (!manifest.created.dirs.includes(d)) manifest.created.dirs.push(d); }
  const text = pretty(manifest);
  if (exists(MANIFEST) && fs.readFileSync(MANIFEST, "utf8") === text) return;
  fs.mkdirSync(CONFIG, {recursive: true});
  fs.writeFileSync(MANIFEST, text, {mode: 0o600});
}

// One change: show it, ask, do it. Returns true when done (or nothing to do), false when the person said no (the run stops).
let changes = 0, stopped = false;
async function change(title, details, doIt) {
  changes++;
  say(`\n* ${title}${details ? "\n" + indent(details) : ""}`);
  if (DRY) { say("  (dry run: not done)"); return true; }
  if (!(await ask("  Do it?"))) { stopped = true; say("  Not done. Stopping here: nothing after this step was changed. Run again to go on."); return false; }
  await doIt();
  return true;
}
const done = s => say(`  ok: ${s}`);
function fail(msg) { close(); console.error(`\nStopped: ${msg}`); process.exit(1); }

// The launch agents launchctl has, the ports their arguments name, and the labels under ~/Library/LaunchAgents.
function launchAgents() {
  const labels = new Set(), ports = new Map();
  const list = run("launchctl", ["list"]).stdout || "";
  for (const l of list.split("\n")) { const label = l.split("\t")[2]; if (label) labels.add(label.trim()); }
  const dir = path.join(HOME, "Library/LaunchAgents");
  if (exists(dir)) for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".plist"))) {
    const label = f.slice(0, -6); labels.add(label);
    for (const p of portsIn(fs.readFileSync(path.join(dir, f), "utf8"))) ports.set(p, label);
  }
  for (const label of labels) if (/bridge|nrchat|nightroll|roundhouse/i.test(label)) for (const p of portsIn(run("launchctl", ["print", `${DOMAIN}/${label}`]).stdout || "")) ports.set(p, label);
  return {labels, ports};
}

// ================================================================== uninstall
if (UNINSTALL) {
  if (!manifest) { say(`Nothing to remove: ${MANIFEST} is not there (this script records what it installs there).`); process.exit(0); }
  const m = manifest, kept = [];
  say(`Roundhouse uninstall (${DRY ? "dry run: nothing is changed" : "each change waits for a yes"}). Removing only what ${MANIFEST} records.`);
  const nr = m.src && path.join(m.src, "roundhouse");

  // 1. the launch agent, first, so the bridge stops writing into its state folder
  if (m.agent) {
    const plist = path.join(HOME, "Library/LaunchAgents", m.agent.label + ".plist");
    const text = exists(plist) ? fs.readFileSync(plist, "utf8") : "";
    const ours = !text || (portsIn(text).has(m.agent.port) && (!nr || text.includes(path.join(nr, "tools/bridge.mjs"))));
    if (isHomeLabel(m.agent.label) || !ours) { kept.push(`launch agent ${m.agent.label}: its plist no longer names port ${m.agent.port} and ${nr}; left alone`); }
    else if (exists(plist) || loaded(m.agent.label)) {
      if (!await change(`Stop and remove launch agent ${m.agent.label} (port ${m.agent.port})`, `launchctl bootout ${DOMAIN}/${m.agent.label}\nrm ${plist}\nrm ${m.agent.log}`, async () => {
        const script = path.join(nr, "tools/bridge-agent.mjs");
        if (exists(script)) run(process.execPath, [script, "--uninstall", "--label", m.agent.label], {stdio: ["ignore", "inherit", "inherit"]});
        else { run("launchctl", ["bootout", `${DOMAIN}/${m.agent.label}`]); fs.rmSync(plist, {force: true}); }
        fs.rmSync(m.agent.log, {force: true});
        delete m.agent; saveManifest();
      })) { close(); process.exit(1); }
    } else {
      done(`launch agent ${m.agent.label} is not there`);
      if (exists(m.agent.log)) { if (!await change(`Delete its log ${m.agent.log}`, "", async () => { fs.rmSync(m.agent.log, {force: true}); })) { close(); process.exit(1); } }
      if (!DRY) { delete m.agent; saveManifest(); }
    }
  }

  // 2. settings.json
  if (m.settings) {
    const f = m.settings.file, raw = exists(f) ? fs.readFileSync(f, "utf8") : null;
    let json; try { json = raw == null ? {} : JSON.parse(raw); } catch { json = undefined; }
    if (json === undefined || settingsProblem(json)) kept.push(`${f}: not a JSON object I can read; our entries are still in it`);
    else {
      const {next, kept: keys} = unmergeSettings(json, m.settings);
      for (const k of keys) kept.push(`${f}: env.${k} (changed since the install; kept)`);
      const backup = m.settings.backup && readJson(m.settings.backup);
      const restoreBytes = backup !== undefined && backup !== null && JSON.stringify(backup) === JSON.stringify(next);
      const removeFile = !m.settings.existed && !Object.keys(next).length;
      const after = removeFile ? "" : restoreBytes ? fs.readFileSync(m.settings.backup, "utf8") : pretty(next);
      if (raw === null || raw === after) { done(`${f} has none of our entries`); if (!DRY) { delete m.settings; saveManifest(); } }
      else if (!await change(removeFile ? `Delete ${f} (this script made it; only our entries are in it)` : `Take our hook entries and env keys out of ${f}`, removeFile ? "" : lineDiff(raw, after), async () => {
        if (removeFile) fs.rmSync(f); else fs.writeFileSync(f, after);
        if (m.settings.backup && restoreBytes) fs.rmSync(m.settings.backup, {force: true});
        else if (m.settings.backup && exists(m.settings.backup)) kept.push(`${m.settings.backup} (the backup from the install; the file changed since, so it is kept)`);
        delete m.settings; saveManifest();
      })) { close(); process.exit(1); }
    }
  }

  // 3. files the install created: skill, priorities.yml, coordinator.md, hook.json, claude-profile.json, bridge.json; each only while it is as installed
  for (const key of ["skill", "priorities", "coordinatorMd", "hookJson", "claudeProfile", "bridgeJson"]) {
    const it = m.created && m.created[key]; if (!it) continue;
    if (!exists(it.path)) { if (!DRY) { delete m.created[key]; saveManifest(); } continue; }
    const isDir = fs.statSync(it.path).isDirectory();
    const now = isDir ? dirSum(it.path) : fileSha(it.path);
    const untouched = now === it.sum || (isDir && exists(path.join(it.path, ".installed-sum")) && fs.readFileSync(path.join(it.path, ".installed-sum"), "utf8").trim() === now);
    if (!untouched) { kept.push(`${it.path} (edited since the install; kept)`); continue; }
    if (!await change(`Delete ${it.path}`, "", async () => { fs.rmSync(it.path, {recursive: true, force: true}); delete m.created[key]; saveManifest(); })) { close(); process.exit(1); }
  }
  // the dev skills and their agents (to-do #535), one entry each, under the same rule
  for (const key of ["skills", "agents"]) {
    for (const it of ((m.created && m.created[key]) || []).slice()) {
      const drop = () => { m.created[key] = m.created[key].filter(x => x.path !== it.path); saveManifest(); };
      if (!exists(it.path)) { if (!DRY) drop(); continue; }
      const isDir = fs.statSync(it.path).isDirectory(), now = isDir ? dirSum(it.path) : fileSha(it.path);
      const untouched = now === it.sum || (isDir && exists(path.join(it.path, ".installed-sum")) && fs.readFileSync(path.join(it.path, ".installed-sum"), "utf8").trim() === now);
      if (!untouched) { kept.push(`${it.path} (edited since the install; kept)`); continue; }
      if (!await change(`Delete ${it.path}`, "", async () => { fs.rmSync(it.path, {recursive: true, force: true}); drop(); })) { close(); process.exit(1); }
    }
  }
  // install.sh's checksum list for the agents goes once no agent is left beside it
  const agentsDir = path.join(CONFIG, "agents"), sums = path.join(agentsDir, ".roundhouse-installed");
  if (!DRY && exists(sums) && fs.readdirSync(agentsDir).every(f => f === ".roundhouse-installed") && ((m.created && m.created.dirs) || []).includes(agentsDir)) fs.rmSync(sums);
  if (m.created && m.created.hookJsonReplaced) {
    const r = m.created.hookJsonReplaced;
    if (exists(r.path) && fileSha(r.path) === r.sum) {
      if (!await change(`Put back the hook.json that was there before: ${r.path}`, lineDiff(fs.readFileSync(r.path, "utf8"), r.before), async () => { fs.writeFileSync(r.path, r.before); delete m.created.hookJsonReplaced; saveManifest(); })) { close(); process.exit(1); }
    } else if (exists(r.path)) kept.push(`${r.path} (edited since the install; kept)`);
  }

  // 4. the state folder the bridge made (its chat, to-dos, jobs)
  if (m.created && m.created.state && exists(m.created.state)) {
    const s = m.created.state, n = run("find", [s, "-type", "f"]).stdout.split("\n").filter(Boolean).length;
    if (has("--keep-state")) kept.push(`${s} (--keep-state)`);
    else if (!await change(`Delete the bridge's state folder ${s}`, `${n} file(s): the chat, the To do list and the job records of this bridge. (--keep-state keeps it.)`, async () => { fs.rmSync(s, {recursive: true, force: true}); delete m.created.state; saveManifest(); })) { close(); process.exit(1); }
  }

  // 5. clones this script made, only when nothing in them would be lost
  for (const name of (m.cloned || []).slice()) {
    const d = path.join(m.src, name); if (!exists(d)) { if (!DRY) { m.cloned = m.cloned.filter(x => x !== name); saveManifest(); } continue; }
    let gitFailed = false;
    const g = (...a) => { const r = run("git", ["-C", d, ...a]); if (r.error || r.status !== 0) gitFailed = true; return (r.stdout || "").trim(); };
    const top = g("rev-parse", "--show-toplevel");
    const real = p => { try { return fs.realpathSync(p); } catch { return p; } };
    const agentsDir = path.join(HOME, "Library/LaunchAgents");
    const usedBy = exists(agentsDir) ? fs.readdirSync(agentsDir).filter(f => f.endsWith(".plist") && f !== (m.agent ? m.agent.label + ".plist" : "")).filter(f => { try { return fs.readFileSync(path.join(agentsDir, f), "utf8").includes(d + "/"); } catch { return false; } }) : [];
    const why = [
      (gitFailed || real(top) !== real(d)) && "a git check that failed (not a clone of its own?)",
      usedBy.length && `launch agent(s) still running from it: ${usedBy.join(", ")}`,
      g("status", "--porcelain", "--ignored") && "changed, untracked or ignored files",
      g("stash", "list") && "stashes",
      g("log", "--branches", "--not", "--remotes", "--oneline") && "commits not on the remote",
      g("worktree", "list").split("\n").filter(Boolean).length > 1 && "other worktrees",
    ].filter(Boolean);
    if (why.length) { kept.push(`${d} (has ${why.join(", ")})`); continue; }
    if (!await change(`Delete the clone ${d}`, "this script cloned it; it holds nothing that is not on the remote", async () => { fs.rmSync(d, {recursive: true, force: true}); m.cloned = m.cloned.filter(x => x !== name); saveManifest(); })) { close(); process.exit(1); }
  }

  // 6. the manifest, once nothing it records is left; then the folders this script made, where they are empty now (a
  // folder that still holds anything is kept; only the folders it recorded, one by one, deepest first, never recursively)
  const c = m.created || {};
  const left = [m.agent && "the launch agent", m.settings && "settings.json entries",
    ...["skill", "priorities", "coordinatorMd", "hookJson", "hookJsonReplaced"].filter(k => c[k] && exists(c[k].path)).map(k => c[k].path),
    ...["skills", "agents"].flatMap(k => (c[k] || []).filter(x => exists(x.path)).map(x => x.path)),
    ...(c.state && exists(c.state) ? [c.state] : []),
    ...(m.cloned || []).filter(n => exists(path.join(m.src, n))).map(n => path.join(m.src, n))].filter(Boolean);
  const dirs = (c.dirs || []).filter(exists).sort((a, b) => b.length - a.length);
  if (DRY) say(`\n* Then delete ${MANIFEST}, and the folders this script made once they are empty: ${dirs.join(", ") || "none"}\n  (dry run: not done)`);
  else if (!left.length) {
    await change(`Delete ${MANIFEST}${dirs.length ? ` and the folders this script made, where empty: ${dirs.join(", ")}` : ""}`, "", async () => {
      fs.rmSync(MANIFEST, {force: true});
      for (const d of dirs) { try { if (fs.lstatSync(d).isDirectory() && !fs.readdirSync(d).length) fs.rmdirSync(d); } catch {} if (exists(d)) kept.push(`${d} (not empty)`); }
    });
  } else say(`\n${MANIFEST} is kept: it still records ${left.join(", ")}.`);
  if (kept.length) say(`\nKept (named so you can decide):\n${kept.map(k => "  - " + k).join("\n")}`);
  say(DRY ? `\nDry run: ${changes} change(s) shown, nothing changed.` : `\nUninstall finished.`);
  close(); process.exit(0);
}

// ================================================================== install
const prev = manifest || {};
// Names from before the rename (tools/legacy.mjs): an earlier run's state folder and launch agent label move to the new names, once.
if (prev.state && currentOf(prev.state)) {
  const cur = currentOf(prev.state);
  if (DRY) { if (exists(prev.state) && !exists(cur)) say(`Would move ${prev.state} to ${cur} (the name changed with the rename to Roundhouse).`); prev.state = cur; }
  else { try { migrateState(cur, {say}); } catch (err) { if (err.code !== "STATE_IN_USE") throw err; console.error("Stopped: " + err.message + " Nothing was changed."); process.exit(1); } prev.state = exists(cur) ? cur : prev.state; }
}
if (prev.label) prev.label = currentLabel(prev.label);
for (const [opt, key] of [["--src", "src"], ["--code", "code"], ["--state", "state"], ["--port", "port"], ["--label", "label"]]) {
  const v = flag(opt); if (v === undefined || prev[key] === undefined) continue;
  const given = key === "port" ? +v : key === "label" ? v : tilde(v);
  if (given !== prev[key]) { console.error(`Stopped: ${opt} ${v} differs from the earlier install (${prev[key]}, in ${MANIFEST}). Run tools/uninstall-agent-console.sh first, or leave ${opt} off. Nothing was changed.`); process.exit(1); }
}
const SRC = tilde(flag("--src") || prev.src || (path.basename(THIS_CHECKOUT) === "roundhouse" ? path.dirname(THIS_CHECKOUT) : path.join(HOME, "src")));
const ROOT = path.join(SRC, "roundhouse");
const CODE = tilde(flag("--code") || prev.code || SRC);
const FROM = flag("--from") || prev.from || "";
const CLI = path.join(ROOT, "tools/bridge.mjs");
const AGENT = path.join(ROOT, "tools/bridge-agent.mjs");
// --token T: the bridge's login token (for a Mac other people log in to). It goes to the launch agent (BRIDGE_TOKEN in the plist),
// to settings.json env (the hook, watcher and CLI read BRIDGE_TOKEN), and to the install's own health/chat checks. Never shown:
// every printed step masks it. It is not a GitHub token.
const TOKEN = flag("--token") || "";
const mask = t => TOKEN ? String(t).split(TOKEN).join("***") : String(t);
const authH = TOKEN ? {authorization: "Bearer " + TOKEN} : {};
const HOOK = path.join(ROOT, "tools/bridge-hook.mjs");
const SETTINGS = path.join(CONFIG, "settings.json");

say(`Roundhouse install (${DRY ? "dry run: nothing is changed" : YES ? "--yes: every change is shown and made" : "each change is shown and waits for a yes"}).`);

// ---- 0. prerequisites ----
{
  const missing = [];
  if (process.platform !== "darwin") missing.push("macOS: this installer is for a Mac (launchd).");
  const major = +process.versions.node.split(".")[0];
  if (major < 18) missing.push(`node 18 or newer (this is ${process.version}): brew install node`);
  if (!ok("git", ["--version"])) missing.push("git: xcode-select --install (or brew install git)");
  if (!ok("curl", ["--version"])) missing.push("curl: comes with macOS; check your PATH");
  if (!ok("claude", ["--version"])) missing.push("claude (Claude Code): install it (https://docs.claude.com/en/docs/claude-code/setup), then run `claude` once and log in");
  const homeHere = HOME_LABELS.find(l => exists(path.join(HOME, "Library/LaunchAgents", l + ".plist")) || loaded(l));
  if (!has("--with-home-bridge") && homeHere) missing.push(`a Mac without the home bridge: this Mac runs ${homeHere}, which is the bridge here, and this installer would put a second bridge beside it. To do that anyway, run again with --with-home-bridge: it picks its own port and launch agent and never touches ${homeHere}. Add --config-dir DIR (a separate Claude profile) so its hooks do not replace the home bridge's.`);
  if (missing.length) fail(`missing:\n${missing.map(m => "  - " + m).join("\n")}\nNothing was changed.`);
  say("  ok: macOS, node " + process.version + ", git, curl, claude");
  // optional (to-do #516, docs/compact.md): with tmux, bin/roundhouse-claude runs Claude inside it and the board can compact it
  say(ok("tmux", ["-V"]) ? "  ok: tmux (optional): start Claude with bin/roundhouse-claude and the board gets a Compact button"
    : "  optional: tmux is not installed. With it (brew install tmux) the board gets a Compact button; everything else works without it.");
}

// ---- the values (a second run reuses the first run's) ----
const agents = launchAgents();
const mine = prev.agent ? {...prev.agent, label: currentLabel(prev.agent.label)} : null; // a launch agent under its old label is moved to the new one by bridge-agent --install
if (prev.agent && mine.label !== prev.agent.label) say(`The launch agent ${prev.agent.label} of an earlier run moves to ${mine.label} (the name changed with the rename to Roundhouse).`); // the launch agent an earlier run of this script installed
const PORT = await choosePort({given: flag("--port"), installed: mine && mine.port, listening, reserved: new Set(agents.ports.keys())});
if (!PORT) fail(`no free port in ${APP_PORT}-${LAST_PORT}; pass --port N.`);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) fail(`--port must be 1024-65535 (got ${flag("--port")})`);
const takenLabels = new Set([...agents.labels].filter(l => !(mine && l === mine.label)));
const LABEL = flag("--label") || (mine && mine.label) || pickLabel(PORT, takenLabels);
if (!/^[\w.-]{3,100}$/.test(LABEL) || isHomeLabel(LABEL)) fail(`--label ${LABEL} is not allowed (letters, digits, . - _; never ${HOME_LABEL} or its old names).`);
const STATE = tilde(flag("--state") || prev.state || pickState(HOME, PORT, exists));
const USAGE = CONFIG === DEFAULT_CONFIG ? null : path.join(CONFIG, "improve/history.jsonl");
say(`
Values (${manifest ? "from " + MANIFEST + " and the command line" : "defaults unless given"}):
  repo (--src)                ${ROOT}
  code folder (--code)        ${CODE}     the folders whose Claude sessions the chat may reach
  Claude config (--config-dir) ${CONFIG}
  port (--port)               ${PORT}
  launch agent (--label)      ${LABEL}
  state folder (--state)      ${STATE}
  clone from (--from)         ${process.env.ROUNDHOUSE_REPO_URL || (FROM ? FROM.replace(/\/$/, "") + "/roundhouse" : REPO_URL)}`);

if (!manifest) manifest = {version: 1, created: {}, cloned: []};
manifest.src = SRC; manifest.code = CODE; manifest.state = STATE; manifest.port = PORT; manifest.label = LABEL; if (FROM) manifest.from = FROM;
manifest.created = manifest.created || {}; manifest.cloned = manifest.cloned || [];
manifest.created.dirs = manifest.created.dirs || [];
const noteDir = p => { for (const d of missingDirs(p)) if (!manifest.created.dirs.includes(d)) manifest.created.dirs.push(d); }; // call before the mkdir
// folders that are not there before this run: noted now, written with the first change

const pendingState = !exists(STATE);

// ---- 1. the repo ----
say("\n1. The repo");
let pulled = false;
for (const name of REPOS) {
  const d = path.join(SRC, name);
  if (!exists(d)) {
    const url = process.env.ROUNDHOUSE_REPO_URL || (FROM ? `${FROM.replace(/\/$/, "")}/${name}` : REPO_URL);
    const cmd = ["git", ["clone", "-q", url, d]];
    if (!await change(`Clone ${name} into ${d}`, `${cmd[0]} ${cmd[1].join(" ")}`, async () => {
      noteDir(SRC);
      fs.mkdirSync(SRC, {recursive: true});
      manifest.cloned.includes(path.basename(d)) || manifest.cloned.push(path.basename(d)); saveManifest(); // intent first: a clone cut short is still ours
      const r = run(cmd[0], cmd[1], {stdio: ["ignore", "inherit", "inherit"]});
      if (r.status !== 0) fail(`${cmd[0]} ${cmd[1].join(" ")} failed.`);
    })) break;
    continue;
  }
  const g = (...a) => run("git", ["-C", d, ...a]);
  if (g("rev-parse", "--is-inside-work-tree").status !== 0) fail(`${d} is there but is not a git clone. Move it away or pass another --src.`);
  if (!DRY) { const f = run("git", ["-C", d, "fetch", "-q"], {timeout: 60000}); if (f.status !== 0) say(`  (git fetch in ${name} ${f.error ? "took over a minute" : "failed"}; checking against what it last fetched)`); }
  const up = g("rev-parse", "--abbrev-ref", "@{u}").stdout.trim();
  if (!up) { done(`${name}: present (no upstream branch; not updated)`); continue; }
  const behind = +g("rev-list", "--count", "HEAD..@{u}").stdout.trim() || 0, ahead = +g("rev-list", "--count", "@{u}..HEAD").stdout.trim() || 0;
  const dirty = !!g("status", "--porcelain", "--untracked-files=no").stdout.trim();
  if (!behind) { done(`${name}: up to date with ${up}${DRY ? " (as of its last fetch; a dry run does not fetch)" : ""}`); continue; }
  if (dirty || ahead) { done(`${name}: ${behind} behind ${up} but ${dirty ? "has changes" : ahead + " commit(s) ahead"}; not updated (pull it yourself)`); continue; }
  if (!await change(`Update ${name} (${behind} new commit(s) on ${up})`, `git -C ${d} pull --ff-only`, async () => {
    if (g("pull", "--ff-only", "-q").status !== 0) fail(`git pull in ${d} failed.`);
    pulled = true;
  })) break;
}

// ---- 2. the launch agent ----
// --answer-apps: Claude (the read-only helper) answers what is asked in an app on this Mac. Off unless asked for: it uses the
// person's Claude plan. Once on, a later run without the flag keeps it.
const PLIST = path.join(HOME, "Library/LaunchAgents", LABEL + ".plist");
const ANSWERS = has("--answer-apps") || (!!mine && mine.label === LABEL && exists(PLIST) && fs.readFileSync(PLIST, "utf8").includes("<string>--claude</string>"));
const agentArgs = ["--port", String(PORT), "--label", LABEL, "--repo", CODE, "--state-dir", STATE, ...(USAGE ? ["--usage-file", USAGE] : []), ...(TOKEN ? ["--token", TOKEN] : []), ...(ANSWERS ? ["--answer-apps"] : [])];
const LOG = path.join(HOME, "Library/Logs", LABEL + ".log");
let freshBridge = false;
if (!stopped) {
  say("\n2. The bridge (launch agent)");
  const isMine = mine && mine.label === LABEL;
  const want = exists(AGENT) ? (run(process.execPath, [AGENT, "--print", ...agentArgs]).stdout || "").split("</plist>")[0] + "</plist>\n" : null;
  const have = exists(PLIST) ? fs.readFileSync(PLIST, "utf8") : null;
  const noPath = s => s && s.replace(/(<key>PATH<\/key><string>)[^<]*/, "$1…");
  const isLoaded = loaded(LABEL), up = await health(PORT);
  if ((have || isLoaded) && !isMine) fail(`launch agent ${LABEL} is already on this Mac and this script did not install it. Pass --label with another name (and --port).`);
  if (!isMine && await listening(PORT)) fail(`something already listens on 127.0.0.1:${PORT}. Pass --port with a free one.`);
  if (want && have && noPath(want) === noPath(have) && isLoaded && up) done(`${LABEL} is installed, loaded, and the bridge answers on ${PORT}`);
  else {
    const what = !have ? `Install launch agent ${LABEL}: the bridge on 127.0.0.1:${PORT}, starts at login, restarts if it stops`
      : `Re-install launch agent ${LABEL} (${!isLoaded ? "not loaded" : !up ? "the bridge does not answer" : "its plist changed"})`;
    const details = [`node ${AGENT} --install ${mask(agentArgs.join(" "))}`, `writes ${PLIST}, log ${LOG}, state in ${STATE}`, ANSWERS ? "Claude answers what you ask in an app on this Mac. It reads and never changes anything, and it uses your Claude plan." : "", have && want ? lineDiff(mask(have), mask(want)) : ""].filter(Boolean).join("\n");
    await change(what, details, async () => {
      if (pendingState && !manifest.created.state && !exists(STATE)) manifest.created.state = STATE;
      noteDir(path.dirname(PLIST)); noteDir(path.dirname(LOG));
      manifest.agent = {label: LABEL, port: PORT, plist: PLIST, log: LOG}; saveManifest(); // intent first
      const r = run(process.execPath, [AGENT, "--install", ...agentArgs], {stdio: ["ignore", "inherit", "inherit"]});
      if (r.status !== 0) fail(`bridge-agent --install failed (exit ${r.status}). ${LOG} may say why; --uninstall takes out what was recorded.`);
      freshBridge = true;
    });
  }
  if (!stopped && !freshBridge && pulled && isMine && !DRY) {
    await change(`Restart the bridge so it serves the code just pulled`, `launchctl kickstart -k ${DOMAIN}/${LABEL}`, async () => {
      run("launchctl", ["kickstart", "-k", `${DOMAIN}/${LABEL}`]);
      for (let i = 0; i < 40 && !(await health(PORT)); i++) await sleep(250);
    });
  }
}

// ---- 3. the coordinator and stories skills, and the dev skills with their agents (to-do #535; --no-dev-skills leaves those out) ----
if (!stopped) {
  const NODEV = has("--no-dev-skills");
  say(NODEV ? "\n3. The coordinator and stories skills" : "\n3. The coordinator and stories skills and the dev skills (build-loop, review-loop)");
  const skillsRepo = path.join(ROOT, "claude");
  const names = ["coordinator", "stories", ...(NODEV ? [] : ["build-loop", "review-loop", "_loop"])].filter(n => exists(path.join(skillsRepo, "skills", n)));
  const agentFiles = NODEV || !exists(path.join(skillsRepo, "agents")) ? [] : fs.readdirSync(path.join(skillsRepo, "agents")).filter(f => f.endsWith(".md"));
  const skillDir = path.join(CONFIG, "skills/coordinator"), prio = path.join(CONFIG, "priorities.yml"), coord = path.join(CONFIG, "coordinator.md");
  const sameDir = n => { const d = path.join(CONFIG, "skills", n), r = path.join(skillsRepo, "skills", n); return exists(d) && ok("diff", ["-rq", "-x", ".installed-sum", "-x", ".installed-from", r, d]); };
  const sameAgent = f => { const d = path.join(CONFIG, "agents", f); return exists(d) && fileSha(d) === fileSha(path.join(skillsRepo, "agents", f)); };
  const differing = names.filter(n => exists(path.join(CONFIG, "skills", n)) && !sameDir(n));
  // headings new in the template that an existing coordinator.md lacks: install.sh appends them (story #360)
  const newHeadings = newTemplateHeadings(coord, path.join(skillsRepo, "templates/coordinator.generic.md"));
  if (names.every(sameDir) && agentFiles.every(sameAgent) && exists(coord) && !newHeadings.length) done(`${names.filter(n => !n.startsWith("_")).join(", ")} ${names.length > 1 ? "skills" : "skill"}${agentFiles.length ? ", their agents" : ""} and coordinator.md are in ${CONFIG}`);
  else {
    const args = ["--config", "generic", ...(NODEV ? ["--no-dev-skills"] : []), ...names];
    const notes = [`CLAUDE_CONFIG_DIR=${CONFIG} ${skillsRepo}/tools/install.sh ${args.join(" ")}`];
    for (const n of differing) notes.push(`${path.join(CONFIG, "skills", n)} differs from the repo (- installed, + repo):\n` + (run("diff", ["-ru", "-x", ".installed-sum", "-x", ".installed-from", path.join(CONFIG, "skills", n), path.join(skillsRepo, "skills", n)]).stdout || "").trim());
    if (agentFiles.length) notes.push(`copies the agents ${agentFiles.join(", ")} to ${path.join(CONFIG, "agents")}`);
    if (newHeadings.length) notes.push(`adds to ${coord} the headings new in the template (your lines are kept): ${newHeadings.map(h => "## " + h).join(", ")}`);
    if (!exists(coord)) notes.push(`creates ${coord}, with bridge_cli: node ${CLI} --port ${PORT}; fill in its ## Repos and ## Dispatch`);
    await change((exists(skillDir) ? "Update" : "Install") + " the coordinator and stories skills" + (NODEV ? "" : " and the dev skills"), notes.join("\n"), async () => {
      const before = {skill: exists(skillDir), prio: exists(prio), coord: exists(coord), skills: exists(path.join(CONFIG, "skills"))};
      const coordSum = before.coord ? fileSha(coord) : null;
      const had = new Set([...names.map(n => path.join(CONFIG, "skills", n)), ...agentFiles.map(f => path.join(CONFIG, "agents", f))].filter(exists));
      noteDir(path.join(CONFIG, "skills"));
      if (agentFiles.length) noteDir(path.join(CONFIG, "agents"));
      saveManifest();
      const env = {...process.env, CLAUDE_CONFIG_DIR: CONFIG};
      delete env.CLAUDE_SKILLS_DIR; delete env.CLAUDE_PRIORITIES; delete env.CLAUDE_COORDINATOR_CONFIG; delete env.CLAUDE_AGENTS_DIR;
      const r = run("bash", [path.join(skillsRepo, "tools/install.sh"), ...args], {env, stdio: ["ignore", "inherit", "inherit"]});
      if (r.status !== 0) fail(`install.sh stopped (exit ${r.status}). If it says a skill or agent was edited by hand, bring that edit into the repo or move it away, then run again.`);
      if (!before.coord && exists(coord)) {
        const t = fs.readFileSync(coord, "utf8");
        fs.writeFileSync(coord, /^bridge_cli:.*$/m.test(t) ? t.replace(/^bridge_cli:.*$/m, `bridge_cli: node ${CLI} --port ${PORT}`) : t);
      }
      if (!before.skill) manifest.created.skill = {path: skillDir, sum: dirSum(skillDir)};
      for (const n of names.filter(n => n !== "coordinator")) {
        const d = path.join(CONFIG, "skills", n);
        if (!had.has(d) && exists(d)) (manifest.created.skills ||= []).push({path: d, sum: dirSum(d)});
      }
      for (const f of agentFiles) {
        const d = path.join(CONFIG, "agents", f);
        if (!had.has(d) && exists(d)) (manifest.created.agents ||= []).push({path: d, sum: fileSha(d)});
      }
      if (!before.prio && exists(prio)) manifest.created.priorities = {path: prio, sum: fileSha(prio)};
      if (!before.coord && exists(coord)) manifest.created.coordinatorMd = {path: coord, sum: fileSha(coord)};
      // the merge changed a coordinator.md this install created and the user never edited: it is still ours to remove
      const made = manifest.created.coordinatorMd;
      if (before.coord && made && made.path === coord && exists(coord)) made.sum = manifestSum(made.sum, coordSum, fileSha(coord));
      saveManifest();
    });
  }
}

// ---- 4. hook.json in the state folder ----
if (!stopped) {
  say("\n4. The hook's profile (hook.json)");
  const file = path.join(STATE, "hook.json");
  const text = pretty({profile: "generic", roots: [CODE], cli: CLI});
  const have = exists(file) ? fs.readFileSync(file, "utf8") : null;
  if (!exists(CODE) && !DRY) fail(`the code folder ${CODE} does not exist (pass --code DIR).`);
  if (have === text) done(`${file}`);
  else await change(have ? `Replace ${file}` : `Write ${file}`, have ? lineDiff(have, text) : text, async () => {
    if (pendingState && !manifest.created.state && !exists(STATE)) manifest.created.state = STATE;
    if (have != null && !manifest.created.hookJson && !manifest.created.hookJsonReplaced) manifest.created.hookJsonReplaced = {path: file, before: have};
    fs.mkdirSync(STATE, {recursive: true});
    fs.writeFileSync(file, text);
    if (have == null && !manifest.created.state) manifest.created.hookJson = {path: file, sum: fileSha(file)};
    if (manifest.created.hookJsonReplaced) manifest.created.hookJsonReplaced.sum = fileSha(file);
    if (manifest.created.hookJson) manifest.created.hookJson.sum = fileSha(file);
    saveManifest();
  });
}

// ---- 4b. claude-profile.json in the state folder: the Claude profile every Claude child of this bridge uses ----
// (bridge/claude-profile.mjs, to-do #2228). A launch agent has no CLAUDE_CONFIG_DIR; without this, a bridge on a Mac
// with two profiles starts no Claude at all rather than use the default profile's login.
if (!stopped) {
  say("\n4b. This bridge's Claude profile (claude-profile.json)");
  const file = path.join(STATE, PROFILE_FILE);
  const text = pretty({configDir: CONFIG});
  const have = exists(file) ? fs.readFileSync(file, "utf8") : null;
  if (have === text) done(`${file}`);
  else await change(have ? `Replace ${file}` : `Write ${file}`, have ? lineDiff(have, text) : text, async () => {
    if (pendingState && !manifest.created.state && !exists(STATE)) manifest.created.state = STATE;
    fs.mkdirSync(STATE, {recursive: true});
    fs.writeFileSync(file, text);
    if (have == null && !manifest.created.state) manifest.created.claudeProfile = {path: file, sum: fileSha(file)};
    else if (manifest.created.claudeProfile) manifest.created.claudeProfile.sum = fileSha(file);
    saveManifest();
  });
}

// ---- 5. settings.json: hook entries + env ----
if (!stopped) {
  say(`\n5. Claude Code settings (${SETTINGS})`);
  const raw = exists(SETTINGS) ? fs.readFileSync(SETTINGS, "utf8") : null;
  let json; try { json = raw == null ? {} : JSON.parse(raw); } catch { fail(`${SETTINGS} is not valid JSON; nothing was changed. Fix it by hand, then run again.`); }
  const problem = settingsProblem(json);
  if (problem) fail(`${SETTINGS}: ${problem}; nothing was changed. Fix it by hand, then run again.`);
  const {next, changed, record} = mergeSettings(json, {hook: HOOK, port: PORT, state: STATE, token: TOKEN}, manifest.settings || null);
  if (!changed) { done("the hook entries and the env block are there"); if (!manifest.settings && !DRY) { manifest.settings = {file: SETTINGS, existed: raw != null, backup: null, ...record}; saveManifest(); } }
  else {
    const after = pretty(next);
    const overwrites = Object.entries(record.env).filter(([k, e]) => e.had && e.before !== e.value && json.env[k] !== e.value).map(([k, e]) => mask(`env.${k}: ${JSON.stringify(e.before)} -> ${JSON.stringify(e.value)}`));
    const details = [raw == null ? `creates ${SETTINGS}` : `backup first: ${SETTINGS}.bak-<time>.agent-console`, overwrites.length ? "CHANGES existing keys:\n  " + overwrites.join("\n  ") : "", record.replaced.length ? `replaces ${record.replaced.length} older bridge-hook.mjs entr${record.replaced.length === 1 ? "y" : "ies"} (uninstall puts them back)` : "", "(- now, + after)", mask(lineDiff(raw == null ? "" : raw, after))].filter(Boolean).join("\n");
    await change(`Add the bridge hook and the env block to ${SETTINGS}`, details, async () => {
      let backup = manifest.settings ? manifest.settings.backup : null;
      if (raw != null && !backup) {
        backup = `${SETTINGS}.bak-${new Date().toISOString().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "")}.agent-console`;
        fs.writeFileSync(backup, raw, {flag: "wx", mode: fs.statSync(SETTINGS).mode & 0o777});
      }
      manifest.settings = {file: SETTINGS, existed: manifest.settings ? manifest.settings.existed : raw != null, backup, ...record}; saveManifest(); // intent first
      fs.mkdirSync(CONFIG, {recursive: true});
      fs.writeFileSync(SETTINGS, after);
    });
  }
}

// ---- 5b. bridge.json: this bridge's address for a command run outside Claude (a Terminal, a launch agent) ----
// It has no settings.json env. With no bridge.json the default profile's commands go to port 8787 (LEGACY_PORT), so an install there needs none.
if (!stopped && PORT !== LEGACY_PORT) {
  const file = path.join(CONFIG, TARGET_FILE), env = {CLAUDE_CONFIG_DIR: CONFIG, HOME};
  say(`\n5b. The bridge's address for commands (${file})`);
  const had = exists(file);
  let t = null; try { t = had ? resolveBridge({env, home: HOME, need: []}) : null; } catch (err) { t = {why: err.message}; }
  if (t && t.port === PORT && t.stateDir === STATE) done(file);
  else if (had) say(`  left alone: ${t.why || `it names ${t.url || "no address"} and ${t.stateDir || "no state folder"}`}. Commands in a Terminal use that; delete the file and run this again to change it.`);
  else await change(`Write ${file}`, pretty({url: `http://127.0.0.1:${PORT}`, state: STATE}), async () => {
    writeProfile({env, home: HOME, port: PORT, state: STATE});
    manifest.created.bridgeJson = {path: file, sum: fileSha(file)}; saveManifest();
  });
}

// ---- 6. checks ----
if (!stopped) {
  say("\n6. Checks");
  if (DRY) say("  (dry run: the checks run after a real install)");
  else {
    const st = run(process.execPath, [AGENT, "--status", "--port", String(PORT), "--label", LABEL], {env: {...process.env, ...(TOKEN ? {BRIDGE_TOKEN: TOKEN} : {})}});
    say(`  ${st.status === 0 ? "ok" : "PROBLEM"}: ${st.stdout.trim()}`);
    const doc = run(process.execPath, [path.join(ROOT, "tools/bridge-doctor.mjs"), "--url", `http://127.0.0.1:${PORT}`, "--state", STATE], {env: {...process.env, CLAUDE_CONFIG_DIR: CONFIG, ...(TOKEN ? {BRIDGE_TOKEN: TOKEN} : {})}});
    say("  doctor (read only):\n" + indent(doc.stdout || doc.stderr));
    if (st.status === 0 && (freshBridge || has("--check-chat"))) {
      await change("Send a test message through the chat and answer it", `POST a message to the chat as the board does, see it where the watcher looks, answer it with ${CLI} --done. Both stay in the chat.`, async () => {
        const B = `http://127.0.0.1:${PORT}`;
        const before = await (await fetch(`${B}/v1/inbox?app=chat&since=0`, {headers: authH})).json();
        const m = await (await fetch(`${B}/v1/terminal`, {method: "POST", headers: {"content-type": "application/json", ...authH}, body: JSON.stringify({text: "install check: hello", app: "chat"})})).json();
        const seen = await (await fetch(`${B}/v1/terminal?since=${m.id - 1}&app=chat`, {headers: authH})).json();
        const got = (seen.msgs || []).some(x => x.id === m.id);
        const ans = run(process.execPath, [CLI, "--done", String(m.id), "install check: answered", "--port", String(PORT)], {env: {...process.env, ...(TOKEN ? {BRIDGE_TOKEN: TOKEN} : {})}});
        let back = false;
        for (let i = 0; i < 20 && !back; i++) { const ib = await (await fetch(`${B}/v1/inbox?app=chat&since=${before.last || 0}`, {headers: authH})).json(); back = (ib.notes || []).some(n => /install check: answered/.test(n.text)); if (!back) await sleep(250); }
        say(`  ${got && ans.status === 0 && back ? "ok" : "PROBLEM"}: chat round-trip: message #${m.id} ${got ? "reached the watcher's queue" : "did NOT reach the watcher's queue"}, the answer ${back ? "is in the chat" : "did NOT arrive" + (ans.stderr ? " (" + ans.stderr.trim() + ")" : "")}`);
      });
    } else if (st.status === 0) say("  chat round-trip: ran when the bridge was installed (--check-chat runs it again)");
  }
}

close();
if (stopped) process.exit(1);
say(`
${DRY ? `Dry run: ${changes} change(s) shown, nothing changed.` : changes ? "Done." : "Nothing to change: everything was already in place."}
  Board:  http://127.0.0.1:${PORT}/board/   (type 127.0.0.1, not localhost)
  Apps:   ${appsLine(PORT)}
  Undo:   ${path.join(ROOT, "tools/uninstall-agent-console.sh")}${CONFIG !== DEFAULT_CONFIG ? " --config-dir " + CONFIG : ""}
Next (docs/install.md, "Check it works", steps 3-5):
  - Restart Claude Code${CONFIG !== DEFAULT_CONFIG ? ` (with CLAUDE_CONFIG_DIR=${CONFIG})` : ""} in ${CODE}; the hook's brief asks it to run the watcher:
      zsh ${path.join(ROOT, "tools/term-watch.sh")}
    Start it with ${path.join(ROOT, "bin/roundhouse-claude")} instead of claude (same arguments) to run it inside tmux when
    tmux is installed: the board's Compact button needs that (docs/compact.md). Without tmux it is plain claude.
  - Fill in ${path.join(CONFIG, "coordinator.md")} (## Repos, ## Dispatch).
  - On the board, open Chat and send "hello"; the answer comes within a minute.
  - Ask for a small job; a worker row shows on Work while it runs.`);
