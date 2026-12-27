#!/usr/bin/env node
// tools/nightly-suites.mjs: the whole test suite of every repo, once a night on this Mac, one repo after another
// (docs/setup.md "The nightly run"). Workers run only the tests they wrote; this run finds what they broke elsewhere.
// tools/install-nightly-suites.sh installs its launch agent and its switch (Settings > Watchers > Nightly tests).
//   node tools/nightly-suites.mjs                 tonight's run (what the launch agent starts)
//   node tools/nightly-suites.mjs --dry-run       print what a run would do now, and start nothing
//   node tools/nightly-suites.mjs --now --only x  run x (a repo's name; may repeat) at once: no hours, no idle or power rule
//   node tools/nightly-suites.mjs --report        the watcher's pass: one WATCHER-RESULT line from the last results
//   --config <file>   default <bridge state>/nightly-suites.json; docs/examples/nightly-suites.json shows every key
//   --state <dir>     where the results go (nightly-suites-state.json, nightly-suites-logs/); default the bridge state folder
// What a night does:
//   - it waits for the Mac to be on power and untouched (config "quiet") and stops as soon as somebody touches it, the
//     power goes, the switch goes off or "end" comes. A stopped suite is not red; it runs again the next night.
//   - each repo is fetched and its default branch tested in a detached worktree of its own under "root", beside
//     worktrees of the repos it needs ("beside"), so no checkout is ever touched. They are removed afterwards.
//   - a repo with nothing new since its last green run is skipped. The ones tried longest ago go first.
//   - each suite runs through tools/light.sh (low priority, one slot). Simulators stay silent because each repo's own test
//     script starts them through sim-silent.sh; one that is not silent (exit 70) ends the night.
//   - when a suite ends, however it ends: its processes are gone, a test lock they held is freed, and the simulators
//     it created (its output says "created simulator <name> (<udid>)") are deleted. No other simulator is touched.
//   - a red repo is one For Claude row, made by the watcher's pass: updated while it stays red, ticked when it is green.
//     No chat note and no mail.
// Exit: 0 nothing red, 1 something is red, 2 a mistake in the config or the arguments.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {acquireLock, alive} from "./file-lock.mjs";
import {resolveBridge} from "./bridge-target.mjs";
import {watcherResultLine} from "../bridge/watchers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const STATE_FILE = "nightly-suites-state.json", CONFIG_NAME = "nightly-suites.json", LOGS_DIR = "nightly-suites-logs";
export const REPOS_MAX = 20; // a watcher's result holds at most 20 rows
const LOG_KEEP = 10; // logs kept per repo
const SETUP_FAILED = 97;
const UDID = "[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const home = p => p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
const readJson = f => { try { const j = JSON.parse(fs.readFileSync(f, "utf8")); return isObj(j) ? j : {}; } catch { return {}; } };
function writeJson(f, j) { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f + ".tmp", JSON.stringify(j, null, 1) + "\n", {mode: 0o600}); fs.renameSync(f + ".tmp", f); }
const run = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, {encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts}); return {ok: r.status === 0, out: String(r.stdout || "").trim(), err: String(r.stderr || (r.error && r.error.message) || "").trim()}; };
const git = (repo, ...args) => run("git", ["-C", repo, ...args], {timeout: 10 * 60 * 1000, env: {...process.env, GIT_TERMINAL_PROMPT: "0"}});

// ---------------------------------------------------------------- the config
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/, DAY = /^\d{4}-\d{2}-\d{2}$/, NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/, BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
/** The config, checked and filled in; throws naming the first mistake. */
export function configCheck(j) {
  const bad = m => { throw new Error(m); };
  if (!isObj(j)) bad("the config is not a JSON object");
  const keys = (o, known, where) => { for (const k of Object.keys(o)) if (!known.includes(k)) bad(`${where}: unknown key "${k}" (it takes ${known.join(", ")})`); };
  keys(j, ["start", "end", "quiet", "root", "locks", "repos"], "the config");
  const c = {start: j.start ?? "02:00", end: j.end ?? "07:00", root: home(j.root ?? "~/.cache/nightly-suites"), locks: (j.locks ?? []).map(home), quiet: null};
  for (const k of ["start", "end"]) if (!HHMM.test(c[k])) bad(`"${k}" is a time like "02:00"`);
  if (!path.isAbsolute(c.root)) bad('"root" is an absolute or ~/ path');
  if (j.quiet != null) {
    if (!isObj(j.quiet)) bad('"quiet" is {"idleMinutes": 30, "power": true, "until": "2030-01-31"}');
    keys(j.quiet, ["idleMinutes", "power", "until"], '"quiet"');
    const q = c.quiet = {idleMinutes: j.quiet.idleMinutes ?? 0, power: j.quiet.power === true, until: j.quiet.until ?? null};
    if (!(q.idleMinutes >= 0)) bad('"idleMinutes" is a number of minutes');
    if (q.until !== null && !DAY.test(q.until)) bad('"until" is a day like "2030-01-31" (its last day)');
  }
  if (!Array.isArray(j.repos) || !j.repos.length || j.repos.length > REPOS_MAX) bad(`"repos" is a list of 1 to ${REPOS_MAX} repos`);
  const names = new Set();
  const place = (p, where) => { const at = typeof p === "string" ? home(p) : ""; if (!path.isAbsolute(at)) bad(`${where} is an absolute or ~/ path`); return at; };
  const branchOf = (b, where) => { if (b !== undefined && !(typeof b === "string" && BRANCH.test(b))) bad(`${where} is a branch name`); return b ?? "main"; };
  c.repos = j.repos.map((r, i) => {
    if (!isObj(r) || typeof r.name !== "string" || !NAME.test(r.name)) bad(`repo ${i + 1} needs a "name" (letters, digits, . _ -)`);
    keys(r, ["name", "path", "branch", "command", "prepare", "dir", "env", "beside", "timeoutMinutes", "lane"], r.name);
    if (names.has(r.name)) bad(`two repos are named "${r.name}"`);
    names.add(r.name);
    if (typeof r.command !== "string" || !r.command.trim()) bad(`${r.name} needs a "command": its whole suite, from its CLAUDE.md`);
    if (r.timeoutMinutes !== undefined && !(r.timeoutMinutes > 0)) bad(`${r.name}: "timeoutMinutes" is a number of minutes`);
    if (r.lane !== undefined && !["big", "small"].includes(r.lane)) bad(`${r.name}: "lane" is "big" (builds an app or starts a simulator) or "small"`);
    if (r.dir !== undefined && (typeof r.dir !== "string" || path.isAbsolute(r.dir) || r.dir.split("/").includes(".."))) bad(`${r.name}: "dir" is a folder inside the repo`);
    const beside = (r.beside ?? []).map(b => {
      const o = typeof b === "string" ? {path: b} : b;
      if (!isObj(o)) bad(`${r.name}: "beside" lists paths, or {"path", "branch", "watch"}`);
      keys(o, ["path", "branch", "watch"], `${r.name}: "beside"`);
      return {path: place(o.path, `${r.name}: a "beside" path`), branch: branchOf(o.branch, `${r.name}: a "beside" branch`), watch: o.watch !== false};
    });
    return {name: r.name, path: place(r.path, `${r.name}: "path"`), branch: branchOf(r.branch, `${r.name}: "branch"`), command: r.command, prepare: r.prepare ?? "", dir: r.dir ?? "", env: Object.fromEntries(Object.entries(r.env ?? {}).map(([k, v]) => [k, String(v)])), beside, timeoutMinutes: r.timeoutMinutes ?? 60, lane: r.lane ?? "big"};
  });
  return c;
}

// ---------------------------------------------------------------- when it may run
const pad = n => String(n).padStart(2, "0");
const dayOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const minutesOf = s => +s.slice(0, 2) * 60 + +s.slice(3);
/** The end of tonight's hours as a Date when now is inside them, else null. Hours over midnight work too. */
export function hoursEnd(c, now) {
  const m = now.getHours() * 60 + now.getMinutes(), s = minutesOf(c.start), e = minutesOf(c.end), over = e <= s;
  if (!(over ? m >= s || m < e : m >= s && m < e)) return null;
  const end = new Date(now); end.setHours(Math.floor(e / 60), e % 60, 0, 0);
  if (over && m >= s) end.setDate(end.getDate() + 1);
  return end;
}
/** The quiet rules in force on now's day ("until" is their last day), or null. */
export const quietOn = (c, now) => c.quiet && (!c.quiet.until || dayOf(now) <= c.quiet.until) ? c.quiet : null;
/** Seconds since the last key, click or touch; null when it cannot be read (counted as touched just now). */
function idleSeconds() {
  if (process.env.NIGHTLY_IDLE_CMD) { const r = run("/bin/sh", ["-c", process.env.NIGHTLY_IDLE_CMD]), n = parseFloat(r.out); return r.ok && Number.isFinite(n) ? n : null; }
  const m = /"HIDIdleTime" = (\d+)/.exec(run("ioreg", ["-r", "-d", "1", "-c", "IOHIDSystem"], {timeout: 10000}).out);
  return m ? Number(m[1]) / 1e9 : null;
}
function onPower() {
  if (process.env.NIGHTLY_POWER_CMD) return run("/bin/sh", ["-c", process.env.NIGHTLY_POWER_CMD]).ok;
  return /'AC Power'/.test(run("pmset", ["-g", "batt"], {timeout: 10000}).out);
}
/** The watcher's switch: "" when on (or when no watcher was named), else why not. */
export function switchOff(stateDir, id) {
  if (!id) return "";
  const own = readJson(path.join(stateDir, "watchers.json")).own, w = Array.isArray(own) ? own.find(x => x && x.id === id) : null;
  return !w ? `the watcher ${id} is gone from Settings > Watchers` : w.on === true ? "" : "switched off in Settings > Watchers";
}
/** Why nothing may start now, or "". */
function notNow(c, now) {
  const q = quietOn(c, now);
  if (!q) return "";
  if (q.power && !onPower()) return "the Mac is not on power";
  const idle = q.idleMinutes ? idleSeconds() : Infinity;
  return idle === null || idle < q.idleMinutes * 60 ? `the Mac was used less than ${q.idleMinutes} minutes ago` : "";
}

// ---------------------------------------------------------------- one repo's worktrees
// The commit to test: origin's branch after a fetch; with no network, the newest one already here (said in the log).
function headOf(repo, branch, log) {
  const f = git(repo, "fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
  if (!f.ok) log(`${path.basename(repo)}: could not fetch (${f.err.split("\n")[0]}); using the newest commit already here`);
  const r = git(repo, "rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}^{commit}`);
  if (!r.ok) throw new Error(`${repo} has no origin/${branch}`);
  return r.out;
}
/** What decides "unchanged": the repo's commit, the watched ones beside it, and what is run. */
export function heads(r, log = () => {}) {
  const own = {path: r.path, sha: headOf(r.path, r.branch, log)};
  const beside = r.beside.map(b => ({path: b.path, watch: b.watch, sha: headOf(b.path, b.branch, log)}));
  return {sha: own.sha, all: [own, ...beside], key: [own.sha, ...beside.filter(b => b.watch).map(b => path.basename(b.path) + "@" + b.sha), r.dir, r.prepare, r.command].join("\n")};
}
const treeOf = (c, r, p) => path.join(c.root, r.name, path.basename(p));
function removeTrees(c, r, log) {
  for (const p of [r.path, ...r.beside.map(b => b.path)]) {
    const wt = treeOf(c, r, p);
    if (fs.existsSync(wt)) {
      const x = git(p, "worktree", "remove", "--force", "--force", wt);
      if (!x.ok) log(`could not remove ${wt}: ${x.err.split("\n")[0]}`);
    }
    git(p, "worktree", "prune");
  }
  try { fs.rmdirSync(path.join(c.root, r.name)); } catch { /* not there, or something is left in it */ }
}
// Locked, so the worktree cleanup watcher leaves them alone during a long suite; removeTrees takes the lock away with them.
function makeTrees(c, r, h, log) {
  removeTrees(c, r, log);
  fs.mkdirSync(path.join(c.root, r.name), {recursive: true});
  for (const t of h.all) {
    const x = git(t.path, "worktree", "add", "-q", "--detach", "--lock", "--reason", "the nightly run is testing here", treeOf(c, r, t.path), t.sha);
    if (!x.ok) throw new Error(`no worktree of ${path.basename(t.path)}: ${x.err.split("\n")[0]}`);
  }
}

// ---------------------------------------------------------------- one suite
// Every process under pid, and every one in a process group that one of them (or pid) leads or is in.
function family(pid, groups = new Set([pid])) {
  const rows = run("ps", ["-A", "-o", "pid=,ppid=,pgid="]).out.split("\n").map(l => l.trim().split(/\s+/).map(Number)).filter(x => x.length === 3);
  const mine = new Map(rows.map(x => [x[0], x[2]])).get(process.pid), pids = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [p, pp, g] of rows) if (!pids.has(p) && p !== process.pid && (pids.has(pp) || groups.has(g))) { pids.add(p); grew = true; if (g !== mine) groups.add(g); }
  }
  return {pids: [...pids].filter(p => rows.some(x => x[0] === p)), groups};
}
// TERM first: the repo's own test script then frees its lock and shuts its simulator down. What is left after the grace: KILL.
async function endFamily(pid, graceMs) {
  const f = family(pid), seen = new Set(f.pids), send = (ps, s) => { for (const p of ps) try { process.kill(p, s); } catch { /* gone */ } };
  send(f.pids, "SIGTERM");
  for (const until = Date.now() + graceMs; Date.now() < until;) {
    const left = family(pid, f.groups).pids; left.forEach(p => seen.add(p));
    if (!left.length) return seen;
    await sleep(100);
  }
  const left = family(pid, f.groups).pids; left.forEach(p => seen.add(p));
  send(left, "SIGKILL");
  return seen;
}
// A test lock folder (a repo's test script makes it: <lock>/pid) whose holder was one of ours and is dead: freed.
function freeLocks(locks, pids, log) {
  for (const l of locks) {
    let pid = 0; try { pid = parseInt(fs.readFileSync(path.join(l, "pid"), "utf8"), 10); } catch { continue; }
    if (pids.has(pid) && !alive(pid)) { fs.rmSync(l, {recursive: true, force: true}); log(`freed ${l}`); }
  }
}
/** The simulators a suite's output says it created: full ids only. */
export const madeSims = text => [...new Set([...String(text).matchAll(new RegExp(`^created simulator .*\\((${UDID})\\)`, "gm"))].map(m => m[1].toUpperCase()))];
function deleteSims(text, log) {
  const made = madeSims(text);
  if (!made.length) return;
  const there = run("xcrun", ["simctl", "list", "devices"], {timeout: 60000}).out.toUpperCase();
  for (const u of made.filter(x => there.includes(x))) {
    const r = run(process.env.NIGHTLY_SIM_SILENT || path.join(HERE, "sim-silent.sh"), ["delete", u], {timeout: 5 * 60 * 1000});
    log(r.ok ? `deleted simulator ${u}` : `could not delete simulator ${u}: ${r.err.split("\n").pop()}`);
  }
}
/** What broke, by name: failing tests and error lines of XCTest, swift-testing, node --test and the repos' own scripts. */
export function whatBroke(text, max = 25) {
  const out = [], rx = [/^\s*(?:Test Case .*' failed)/, /^\s*FAILED: /, /^\s*✘ .*failed/, /^\s*✖ (?!failing tests)/, /^\s*not ok \d+ - /, /\berror: /, /^\s*FAIL\b/];
  for (const l of String(text).replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    if (!rx.some(x => x.test(l)) || /# (?:SKIP|TODO)\b/.test(l)) continue;
    const s = l.trim().replace(/ \([\d.]+ ?(?:ms|s|seconds)\)\.?$/, "").slice(0, 200);
    if (!out.includes(s)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

// Runs one suite. stopWhy(startedAt) says why it must stop now, or "". Answers {result, why?, exit?, text}; result: green,
// red, stopped (touched, power, hours, switch) or waiting (another job had the slot or the test lock all along).
async function suite(c, r, h, logFile, {stateDir, stopWhy, waitSecs, log}) {
  const cwd = path.join(treeOf(c, r, r.path), r.dir), mark = logFile + ".started", dir = path.join(c.root, r.name);
  const fill = s => s.replaceAll("{root}", dir).replaceAll("{run}", String(process.pid));
  // the marker tells waiting for the slot from running: the time limit counts only the second
  const script = `: > "$NIGHTLY_STARTED"\nunset NIGHTLY_STARTED\n${r.prepare ? `( ${fill(r.prepare)}\n) || exit ${SETUP_FAILED}\n` : ""}${fill(r.command)}\n`;
  const env = {...process.env, LIGHT_LANE: r.lane, LIGHT_NOT_SERVER: "1", LIGHT_WAIT_SECS: String(waitSecs), LIGHT_DIR: process.env.LIGHT_DIR || path.join(stateDir, "light"),
    ...Object.fromEntries(Object.entries(r.env).map(([k, v]) => [k, fill(v)])), NIGHTLY_STARTED: mark};
  for (const k of ["NODE_TEST_CONTEXT", "LIGHT_HELD", "LIGHT_TIMEOUT_SECS", "LIGHT_SILENT_SECS", "NIGHTLY_WATCHER"]) delete env[k];
  fs.rmSync(mark, {force: true});
  const fd = fs.openSync(logFile, "a"), from = Date.now(), poll = Number(process.env.NIGHTLY_POLL_MS) || 5000;
  const child = spawn(path.join(HERE, "light.sh"), ["/bin/bash", "-c", script], {cwd, env, detached: true, stdio: ["ignore", fd, fd]});
  fs.closeSync(fd);
  let exit = null, why = "", timedOut = false;
  const ended = new Promise(res => { child.once("error", e => { exit = 127; log(e.message); res(); }); child.once("exit", (code, sig) => { exit = code ?? 128 + (os.constants.signals[sig] || 0); res(); }); });
  while (exit === null) {
    await Promise.race([ended, sleep(poll)]);
    if (exit !== null) break;
    why = stopWhy(from);
    let began = 0; try { began = fs.statSync(mark).mtimeMs; } catch { /* still in line */ }
    timedOut = !why && began > 0 && Date.now() - began > r.timeoutMinutes * 60000;
    if (why || timedOut) break;
  }
  const pids = await endFamily(child.pid, exit === null ? Number(process.env.NIGHTLY_GRACE_MS) || 120000 : 2000);
  await ended;
  freeLocks(c.locks, pids, log);
  const text = fs.readFileSync(logFile, "utf8"), started = fs.existsSync(mark);
  fs.rmSync(mark, {force: true});
  deleteSims(text, log);
  if (why) return {result: "stopped", why, text};
  if (timedOut) return {result: "red", why: `ran longer than its ${r.timeoutMinutes} minutes and was stopped`, text};
  if (exit === 0) return {result: "green", text};
  if (exit === 75 || !started || /gave up waiting for the test lock/.test(text)) return {result: "waiting", why: started ? "another job held the test lock" : "other jobs held this Mac's slots", text};
  if (exit === SETUP_FAILED && r.prepare) return {result: "red", why: `could not be set up (${r.prepare})`, exit, text};
  return {result: "red", why: exit === 70 ? "a simulator was not silent (exit 70)" : `exit ${exit}`, exit, text};
}

// ---------------------------------------------------------------- the night
const TITLE = name => `Nightly tests red: ${name}`;
// Is the row of this repo still open? null when the bridge gives no answer. A row somebody ticked while the repo was
// still red needs a new period, or it would stay ticked for ever (bridge/todos.mjs watcherRowsApply).
function rowOpen(name) {
  const cli = process.env.NIGHTLY_CLI || path.join(HERE, "bridge.mjs"), r = run(process.execPath, [cli, "--todo-list", "--short"], {timeout: 30000});
  return r.ok ? r.out.split("\n").some(l => (l + " ").includes(TITLE(name) + " ") || l.includes(TITLE(name) + "·")) : null;
}
const stampOf = d => dayOf(d) + "T" + pad(d.getHours()) + pad(d.getMinutes());
function newCommits(r, from, to) { // what landed since the last green run, newest first
  const g = from ? git(r.path, "log", "--oneline", "--no-decorate", "--first-parent", "-n", "12", `${from}..${to}`) : {ok: false};
  return g.ok && g.out ? g.out.split("\n").map(l => l.slice(0, 120)) : [];
}
function pruneLogs(dir, name) {
  const mine = fs.readdirSync(dir).filter(f => f.startsWith(name + "@")).sort();
  for (const f of mine.slice(0, Math.max(0, mine.length - LOG_KEEP))) fs.rmSync(path.join(dir, f), {force: true});
}
// A run that died with no goodbye (a restart of the Mac): its worktrees and simulators go now.
function clearDead(c, st, log) {
  const cur = st.current;
  if (!cur) return;
  const r = c.repos.find(x => x.name === cur.name);
  log(`the last run ended in the middle of ${cur.name}; clearing what it left`);
  if (r) removeTrees(c, r, log);
  try { deleteSims(fs.readFileSync(cur.log, "utf8"), log); } catch { /* no log */ }
  delete st.current;
}
/** The order: tried longest ago first (never tried before all), else as listed. */
export const inOrder = (repos, st) => repos.map((r, i) => [r, i, ((st.repos || {})[r.name] || {}).triedAt || 0]).sort((a, b) => a[2] - b[2] || a[1] - b[1]).map(x => x[0]);

export async function night(c, {stateDir, only = [], now = false, dry = false, log = console.log, watcher = process.env.NIGHTLY_WATCHER || ""}) {
  const file = path.join(stateDir, STATE_FILE), logs = path.join(stateDir, LOGS_DIR);
  const st = readJson(file); if (!isObj(st.repos)) st.repos = {};
  const repos = inOrder(only.length ? c.repos.filter(r => only.includes(r.name)) : c.repos, st);
  if (dry) {
    const q = quietOn(c, new Date());
    log(`hours ${c.start} to ${c.end}${q ? `; only${q.power ? " on power" : ""}${q.idleMinutes ? ` after ${q.idleMinutes} minutes untouched` : ""}${q.until ? `, up to ${q.until}` : ""}` : ""}. Right now: ${switchOff(stateDir, watcher) || (hoursEnd(c, new Date()) ? notNow(c, new Date()) || "it may run" : "outside its hours")}`);
    for (const r of repos) {
      let h; try { h = heads(r, log); } catch (e) { log(`${r.name}: cannot run: ${e.message}`); continue; }
      const good = (st.repos[r.name] || {}).good, same = good && good.key === h.key;
      log(`${r.name}: ${same ? "skip, nothing new since its green run at" : "would test"} ${h.sha.slice(0, 9)} (${r.branch})`);
      if (!same) {
        log(`    in ${path.join(treeOf(c, r, r.path), r.dir)}${r.beside.length ? `, beside ${r.beside.map(b => path.basename(b.path)).join(", ")}` : ""}; at most ${r.timeoutMinutes} minutes`);
        if (r.prepare) log("    first: " + r.prepare);
        log("    " + r.command);
      }
    }
    return 0;
  }
  let signalled = "";
  const onSignal = s => { signalled = `asked to stop (${s})`; };
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, onSignal);
  const release = acquireLock(path.join(stateDir, "nightly-suites.lock"), "nightly suites", {waitMs: 0, name: "nightly run"});
  const startedAt = Date.now(), ran = [];
  let ended = "";
  const finish = () => { st.last = {startedAt, endedAt: Date.now(), ended, ran, notRun: repos.map(r => r.name).filter(n => !ran.some(x => x.name === n))}; writeJson(file, st); };
  try {
    clearDead(c, st, log);
    // keep the Mac from going to sleep under a suite (it does not count as a touch); it ends with this process
    if (process.platform === "darwin") spawn("caffeinate", ["-i", "-w", String(process.pid)], {stdio: "ignore"}).once("error", () => {}).unref();
    const end = now ? null : hoursEnd(c, new Date());
    if (!now && !end) { ended = `started outside its hours (${c.start} to ${c.end})`; log(ended); return 0; }
    const always = () => signalled || (now ? "" : switchOff(stateDir, watcher)) || (end && Date.now() >= end.getTime() ? `it was ${c.end}` : "");
    // from: when this suite began. Touched: the last key or click came after that.
    const stopWhy = from => {
      const a = always(); if (a || now) return a;
      const q = quietOn(c, new Date()); if (!q) return "";
      if (q.power && !onPower()) return "the Mac went off power";
      if (!q.idleMinutes) return "";
      const idle = idleSeconds();
      return idle === null || Date.now() - idle * 1000 > from + 1000 ? "somebody used the Mac" : "";
    };
    for (let told = ""; !now;) { // wait for a quiet Mac, up to the end of the hours
      ended = always(); if (ended) break;
      const w = notNow(c, new Date()); if (!w) break;
      if (w !== told) { log(`waiting: ${w}`); told = w; }
      await sleep(Number(process.env.NIGHTLY_POLL_MS) || 30000);
    }
    for (const r of repos) {
      if (ended || (ended = always())) break;
      const was = st.repos[r.name] || {}, at = new Date(), logFile = path.join(logs, `${r.name}@${stampOf(at)}-${process.pid}.log`);
      const from = Date.now();
      let h = null, x;
      try {
        h = heads(r, log);
        if (was.good && was.good.key === h.key) { ran.push({name: r.name, result: "unchanged"}); log(`${r.name}: nothing new since its green run; skipped`); delete was.red; st.repos[r.name] = was; continue; }
        fs.mkdirSync(logs, {recursive: true});
        fs.writeFileSync(logFile, `${r.name} at ${h.sha} (${at.toISOString()})\n`, {mode: 0o600});
        st.current = {name: r.name, log: logFile}; writeJson(file, st);
        log(`${at.toISOString()} ${r.name}: ${h.sha.slice(0, 9)}, log ${logFile}`);
        makeTrees(c, r, h, log);
        x = await suite(c, r, h, logFile, {stateDir, stopWhy, log, waitSecs: end ? Math.max(1, Math.round((end - Date.now()) / 1000)) : 3600});
      } catch (e) { x = {result: "red", why: "could not be set up: " + e.message, text: ""}; }
      removeTrees(c, r, log);
      delete st.current;
      const minutes = Math.round((Date.now() - from) / 60000);
      ran.push({name: r.name, result: x.result, minutes, ...(x.why ? {why: x.why} : {})});
      log(`${r.name}: ${x.result}${x.why ? ` (${x.why})` : ""}, ${minutes} min`);
      const e = st.repos[r.name] = {...was, triedAt: from, result: x.result};
      if (x.result === "green") { e.good = {key: h.key, sha: h.sha, at: from}; delete e.red; }
      if (x.result === "red") {
        const since = was.red && rowOpen(r.name) !== false ? was.red.since : stampOf(at);
        e.red = {since, at: from, sha: h ? h.sha : "", why: x.why, what: whatBroke(x.text), commits: h ? newCommits(r, (was.good || {}).sha, h.sha) : [], command: r.command, log: logFile, nights: was.red && since === was.red.since ? (was.red.nights || 1) + 1 : 1};
      }
      if (fs.existsSync(logs)) pruneLogs(logs, r.name);
      writeJson(file, st);
      if (x.result === "stopped") ended = x.why;
      if (x.exit === 70) ended = "a simulator was not silent";
    }
    if (!ended) ended = "all done";
    log(`ended: ${ended}`);
    return ran.some(x => x.result === "red") ? 1 : 0;
  } finally { finish(); release(); for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.off(s, onSignal); }
}

// ---------------------------------------------------------------- the watcher's pass
/** {rows, note} for the watcher: a row per red repo still in the config, and one line on the last run. */
export function report(c, st, now = Date.now()) {
  const rows = [];
  for (const r of c.repos) {
    const e = (st.repos || {})[r.name] || {}, x = e.red;
    if (!x) continue;
    const cut = (list, n) => list.length > n ? [...list.slice(0, n), `… and ${list.length - n} more`] : list;
    const detail = [
      `The whole suite of ${r.name} is red${x.sha ? ` at ${x.sha.slice(0, 9)}` : ""}: ${x.why}${x.nights > 1 ? `; ${x.nights} nights in a row` : ""}.`,
      "", "What broke:", ...cut(x.what && x.what.length ? x.what.map(s => s.slice(0, 160)) : ["no failing test or error line in the output; read the log"], 7),
      ...(x.commits && x.commits.length ? ["", `New since it was last green (${e.good.sha.slice(0, 9)}):`, ...cut(x.commits.map(s => s.slice(0, 80)), 5)] : []),
      "", `Command: ${x.command.slice(0, 200)}`, `Log: ${x.log}`, "This row ticks itself after the next green night.",
    ].join("\n");
    rows.push({key: r.name, title: TITLE(r.name), detail, period: x.since, kind: "for-claude"});
  }
  const l = st.last;
  if (!l) return {rows, note: "no night has run yet"};
  const n = k => l.ran.filter(x => x.result === k).length;
  const parts = [["green", n("green")], ["red", n("red")], ["unchanged", n("unchanged")], ["not finished", n("stopped") + n("waiting")], ["not run", (l.notRun || []).length]].filter(x => x[1]).map(x => x[1] + " " + x[0]);
  const d = new Date(l.startedAt), old = now - l.startedAt > 36 * 3600 * 1000;
  return {rows, note: `${old ? "nothing ran last night; before that, " : ""}${dayOf(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}: ${parts.join(", ") || "nothing ran"}${l.ended && l.ended !== "all done" ? `; stopped because ${l.ended}` : ""}`};
}

async function main(argv) {
  const only = [], flags = new Set(), val = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (["--dry-run", "--now", "--report"].includes(a)) flags.add(a);
    else if (["--only", "--config", "--state"].includes(a) && argv[i + 1]) { if (a === "--only") only.push(argv[++i]); else val[a] = path.resolve(argv[++i]); }
    else if (a === "-h" || a === "--help") { const l = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1); console.log(l.slice(0, l.findIndex(x => !x.startsWith("//"))).map(x => x.replace(/^\/\/ ?/, "")).join("\n")); return 0; }
    else throw new Error(`unknown argument ${a} (--help lists them)`);
  }
  const stateDir = val["--state"] || process.env.NR_HOOK_STATE || resolveBridge({env: process.env, need: ["state"]}).stateDir;
  if (!stateDir) throw new Error("this profile names no bridge state folder: pass --state <dir>");
  const cf = val["--config"] || path.join(stateDir, CONFIG_NAME);
  let j; try { j = JSON.parse(fs.readFileSync(cf, "utf8")); } catch (e) { throw new Error(`cannot read ${cf}: ${e.message}`); }
  let c; try { c = configCheck(j); } catch (e) { throw new Error(`${cf}: ${e.message}`); }
  for (const n of only) if (!c.repos.some(r => r.name === n)) throw new Error(`no repo named ${n} in ${cf}`);
  if (flags.has("--report")) { console.log(watcherResultLine(report(c, readJson(path.join(stateDir, STATE_FILE))))); return 0; }
  return night(c, {stateDir, only, now: flags.has("--now"), dry: flags.has("--dry-run")});
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).then(c => process.exit(c), e => { console.error("nightly-suites: " + e.message); process.exit(2); });
