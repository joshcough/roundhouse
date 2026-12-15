// bridge/watchers.mjs — Watchers (docs/plans/2026-12-15-watchers.md; to-dos #480, #483): jobs that run on a schedule, with
// no AI, and turn an outside event into a To do row. This file is pure: its imports are node:fs and node:path only (the
// scheduler's spawn, kill and clock are handed in by server.mjs).
// Phase 1, beats: a job OUTSIDE the bridge (the live merger, the nightly tests, an old launch agent) reports each pass, so
// one that fails or stops running shows on the board instead of looking like a quiet one.
//   - written only from a process on this Mac: `--service-beat <id> --label "<words>" [--every <seconds>] [--error "<text>"]`
//     → POST /v1/watchers {id, label, everySec?, error?} (server.mjs localCallerError)
//   - read: GET /v1/watchers → {watchers: [{id, label, at, everySec, nextAt, state, error?}]}. The boards read it (the Mac's
//     and, through the app's relay, the app's) for the Watchers line on the Work view.
// watchers-state.json: {watchers: {<id>: {label, at, everySec, error?, okAt?}}}. A beat replaces that watcher's entry
// (an error is kept only while the newest beat carries one); okAt is the last beat with no error.
// state, decided here and served (the board draws it): "error" when the newest beat carries one; "late" when no beat
// came for LATE_INTERVALS intervals (missed two runs); else "ok".
// Bounded: WATCHERS_MAX watchers (a new id past it drops the one heard from longest ago); id, label and error are capped;
// every is 10 s to 7 days (default 300 s). A bad field refuses the beat (400) and changes nothing.
// Phase 3, the bridge runs them (watcherScheduler below): the built-in watchers (WATCHER_TABLE: CI failures, issues and
// plans) are turned on in <state>/watchers.json (the board's Settings > Watchers, POST /v1/watchers/<id>), and the
// bridge runs each one's `--once` pass on its interval. Their entries in watchers-state.json are the bridge's own
// (by "bridge"); a beat under their id is refused.
import fs from "node:fs";
import path from "node:path";

export const WATCHERS_MAX = 20, WATCHER_LABEL_MAX = 60, WATCHER_ERROR_MAX = 200;
export const WATCHER_EVERY_MIN_S = 10, WATCHER_EVERY_MAX_S = 7 * 24 * 3600, WATCHER_EVERY_DEFAULT_S = 300;
export const LATE_INTERVALS = 2;
export const WATCHERS_BODY_MAX = 4096;
export const WATCHER_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const WATCHER_STATES = ["ok", "late", "error"];

const fail = (code, message) => Object.assign(new Error(message), {code});
// One line, at most max characters (an ellipsis marks the cut).
function line(v, max) {
  const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim(), chars = [...s];
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : s;
}

// watchers-state.json → {watchers: {id: entry}}; no file or one that does not parse → none (the next beat rewrites it).
// A beat's entry: {label, at, everySec, error?, okAt?}. A watcher the bridge runs (phase 3, by "bridge") also keeps
// {nextAt, startedAt?, pid?, exit?, fails?, failTodo?} and may have no `at` yet (never ran).
export function watchersLoad(file) {
  let j; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {watchers: {}}; }
  const out = {};
  const w = j && typeof j.watchers === "object" && !Array.isArray(j.watchers) ? j.watchers : {};
  const num = v => Number.isFinite(+v) && +v > 0 ? +v : 0;
  for (const [id, e] of Object.entries(w)) {
    if (!WATCHER_ID.test(id) || !e || typeof e.label !== "string") continue;
    const by = e.by === "bridge";
    if (!by && !Number.isFinite(+e.at)) continue;
    const x = {label: line(e.label, WATCHER_LABEL_MAX), ...(num(e.at) || !by ? {at: +e.at} : {}), everySec: everyOf(e.everySec), ...(e.error ? {error: line(e.error, WATCHER_ERROR_MAX)} : {}), ...(num(e.okAt) ? {okAt: +e.okAt} : {})};
    if (by) {
      x.by = "bridge";
      for (const k of ["nextAt", "startedAt", "pid", "fails", "failTodo"]) if (num(e[k])) x[k] = Math.floor(+e[k]);
      if (Number.isInteger(e.exit)) x.exit = e.exit;
    }
    out[id] = x;
  }
  return {watchers: out};
}

export function watchersSave(file, box) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(box, null, 1), {mode: 0o600});
  fs.renameSync(tmp, file);
}

const everyOf = v => { const n = Math.floor(+v); return Number.isFinite(n) && n >= WATCHER_EVERY_MIN_S && n <= WATCHER_EVERY_MAX_S ? n : WATCHER_EVERY_DEFAULT_S; };

// POST /v1/watchers's body → the checked beat, or throws a 400.
export function watcherParse(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw fail(400, "a beat is {id, label, everySec?, error?}");
  const id = String(b.id == null ? "" : b.id);
  if (!WATCHER_ID.test(id)) throw fail(400, "id is lower case letters, digits, . _ or -, at most 40 (like ci-watch)");
  const label = line(b.label, WATCHER_LABEL_MAX);
  if (!label) throw fail(400, "a beat needs a label (the words the board shows)");
  let everySec = WATCHER_EVERY_DEFAULT_S;
  if (b.everySec != null) {
    const n = +b.everySec;
    if (!Number.isInteger(n) || n < WATCHER_EVERY_MIN_S || n > WATCHER_EVERY_MAX_S) throw fail(400, `every is whole seconds, ${WATCHER_EVERY_MIN_S} to ${WATCHER_EVERY_MAX_S}`);
    everySec = n;
  }
  const error = b.error == null ? "" : line(b.error, WATCHER_ERROR_MAX);
  return {id, label, everySec, ...(error ? {error} : {})};
}

// One beat into the box (at: the bridge's clock). Answers the stored entry.
export function watcherBeat(box, body, now) {
  const b = watcherParse(body);
  if (tableOf(b.id)) throw fail(400, b.id + " is a watcher the bridge runs itself; its passes are recorded by the bridge");
  const old = box.watchers[b.id];
  const e = {label: b.label, at: now, everySec: b.everySec, ...(b.error ? {error: b.error} : {})};
  const okAt = b.error ? old && old.okAt : now;
  if (okAt) e.okAt = okAt;
  if (!old) { // a new watcher past the cap: drop the one heard from longest ago
    const ids = Object.keys(box.watchers);
    if (ids.length >= WATCHERS_MAX) {
      const oldest = ids.sort((x, y) => box.watchers[x].at - box.watchers[y].at).slice(0, ids.length - WATCHERS_MAX + 1);
      for (const x of oldest) delete box.watchers[x];
    }
  }
  box.watchers[b.id] = e;
  return {id: b.id, ...e};
}

// The served state of one entry at now.
export function watcherState(e, now) {
  if (e.error) return "error";
  return now - e.at > LATE_INTERVALS * e.everySec * 1000 ? "late" : "ok";
}

// GET /v1/watchers: every watcher with its served state, newest beat first.
export function watchersView(box, now) {
  const list = Object.entries((box && box.watchers) || {}).map(([id, e]) => ({id, label: e.label, at: e.at, everySec: e.everySec, nextAt: e.at + e.everySec * 1000, state: watcherState(e, now), ...(e.error ? {error: e.error} : {}), ...(e.okAt ? {okAt: e.okAt} : {})}));
  list.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  return {watchers: list};
}

// The CLI's one line for a beat's answer.
export const watcherBeatText = w => "watcher " + (w && w.id) + ": " + (w && w.error ? "error noted" : "ok") + (w && Number.isFinite(w.everySec) ? ", next due in " + Math.round(w.everySec / 60 * 10) / 10 + " min" : "");

// ---------------------------------------------------------------- phase 3: the watchers the bridge runs itself
// The table: each built-in watcher is one plain-Node script in tools/ whose `--once` makes ONE pass (no AI, the user's own
// `gh` login). `legacy`: the id its launch agent beat under before (that entry is hidden while this one is on).
export const WATCHER_TABLE = [
  {id: "ci", label: "CI failures", script: "ci-watch.mjs", everySec: 300, timeoutSec: 600, legacy: "ci-watch"},
  {id: "issues", label: "Issues and plans", script: "todo-sources-poll.mjs", everySec: 300, timeoutSec: 600, legacy: "todo-sources"},
];
export const WATCHER_RUN_EVERY_MIN_S = 120, WATCHER_RUN_EVERY_MAX_S = 24 * 3600;
export const WATCHER_FAILS_ROW = 3; // failed passes in a row → one For You row (ticked by the next good pass)
export const WATCHER_BACKOFF_MAX_S = 3600;
export const WATCHER_KILL_GRACE_MS = 5000;
export const WATCHERS_CONFIG_FILE = "watchers.json";
export const WATCHERS_CONFIG_BODY_MAX = 64 * 1024;
const tableOf = id => WATCHER_TABLE.find(w => w.id === id);
const OWNER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const REPO = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);

// One watcher's settings, checked (a bad one throws a 400 naming the key). ci: {on, everySec, owners, repos, exclude,
// branches "all" | "default", errorLines}; issues: {on, everySec} plus its sources (github, gitlab, plans, jira: checked
// by tools/todo-sources-poll.mjs itself, kept here as they are).
export function watcherConfigCheck(id, c) {
  const t = tableOf(id);
  if (!t) throw fail(404, "no watcher " + JSON.stringify(String(id).slice(0, 40)) + " (" + WATCHER_TABLE.map(w => w.id).join(", ") + ")");
  if (c != null && !isObj(c)) throw fail(400, id + ": the settings are an object");
  c = c || {};
  const out = {on: c.on === true, everySec: t.everySec};
  if (c.on != null && typeof c.on !== "boolean") throw fail(400, id + ": on is true or false");
  if (c.everySec != null) {
    const n = +c.everySec;
    if (!Number.isInteger(n) || n < WATCHER_RUN_EVERY_MIN_S || n > WATCHER_RUN_EVERY_MAX_S) throw fail(400, `${id}: every is whole seconds, ${WATCHER_RUN_EVERY_MIN_S} to ${WATCHER_RUN_EVERY_MAX_S}`);
    out.everySec = n;
  }
  if (id === "ci") {
    const list = (k, rx, what) => {
      const v = c[k] == null ? [] : c[k];
      if (!Array.isArray(v) || v.length > 200 || v.some(x => typeof x !== "string" || !rx.test(x) || x.includes(".."))) throw fail(400, "ci: " + k + " is a list of " + what);
      return [...new Set(v)];
    };
    out.owners = list("owners", OWNER, "GitHub owners");
    out.repos = list("repos", REPO, "owner/repo");
    out.exclude = list("exclude", REPO, "owner/repo");
    if (c.branches != null && c.branches !== "all" && c.branches !== "default") throw fail(400, "ci: branches is \"all\" or \"default\"");
    out.branches = c.branches || "all";
    if (c.errorLines != null && typeof c.errorLines !== "boolean") throw fail(400, "ci: errorLines is true or false");
    out.errorLines = c.errorLines !== false;
  } else {
    for (const k of ["github", "gitlab", "plans"]) {
      if (c[k] == null) continue;
      if (!Array.isArray(c[k]) || c[k].length > 200) throw fail(400, "issues: " + k + " is a list");
      out[k] = c[k];
    }
    if (c.jira != null) { if (!isObj(c.jira)) throw fail(400, "issues: jira is an object"); out.jira = c.jira; }
  }
  return out;
}

// The whole file, checked: every watcher of the table, each with its defaults (off).
export function watchersConfigCheck(j) {
  const out = {};
  for (const t of WATCHER_TABLE) out[t.id] = watcherConfigCheck(t.id, isObj(j) ? j[t.id] : null);
  if (isObj(j) && isObj(j.migrated)) out.migrated = {from: Array.isArray(j.migrated.from) ? j.migrated.from.filter(x => typeof x === "string").slice(0, 4) : [], at: Number.isFinite(+j.migrated.at) ? +j.migrated.at : 0};
  return out;
}

// The one-time step from the launch-agent days: <state>/ci-watch.json {owners, repos, exclude} and <state>/todo-sources.json
// {github, gitlab, plans, jira, ci, ciOrg} folded into watchers.json (both on, as they were running). The old files are
// left as they are. Answers the folded config, or null when there is nothing to fold.
export function watchersMigrate(dir) {
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { return undefined; } };
  const cw = read("ci-watch.json"), ts = read("todo-sources.json");
  if (!isObj(cw) && !isObj(ts)) return null;
  const from = [], j = {};
  const strs = v => Array.isArray(v) ? v.filter(x => typeof x === "string") : [];
  if (isObj(cw)) { from.push("ci-watch.json"); j.ci = {on: true, owners: strs(cw.owners).filter(x => OWNER.test(x)), repos: strs(cw.repos).filter(x => REPO.test(x)), exclude: strs(cw.exclude).filter(x => REPO.test(x)), branches: "all"}; }
  if (isObj(ts)) {
    from.push("todo-sources.json");
    const issues = {};
    for (const k of ["github", "gitlab", "plans"]) if (Array.isArray(ts[k]) && ts[k].length) issues[k] = ts[k];
    if (isObj(ts.jira)) issues.jira = ts.jira;
    if (Object.keys(issues).length) j.issues = {on: true, ...issues};
    const ciOwners = ts.ci === "all" && typeof ts.ciOrg === "string" && OWNER.test(ts.ciOrg) ? [ts.ciOrg] : [];
    const ciRepos = Array.isArray(ts.ci) ? strs(ts.ci).filter(x => REPO.test(x)) : [];
    if (ciOwners.length || ciRepos.length) {
      // the poll watched main only: alone, it stays that way ("default"); next to ci-watch.json, the union on every branch
      const c = j.ci || {on: true, owners: [], repos: [], exclude: [], branches: "default"};
      c.owners = [...new Set([...c.owners, ...ciOwners])]; c.repos = [...new Set([...c.repos, ...ciRepos])];
      j.ci = c;
    }
  }
  try { return {...watchersConfigCheck(j), migrated: {from, at: Date.now()}}; } catch { return {...watchersConfigCheck({}), migrated: {from, at: Date.now()}}; }
}

// <state>/watchers.json, read; absent → the one-time migration (written at once, so it runs once), else every watcher off.
// A file that does not parse or check is read as all off (and left for him to see), never a crash.
export function watchersConfigLoad(dir) {
  const f = path.join(dir, WATCHERS_CONFIG_FILE);
  let raw; try { raw = fs.readFileSync(f, "utf8"); } catch {
    const m = watchersMigrate(dir);
    if (m) { try { watchersSave(f, m); } catch { /* read-only: asked again next time */ } return m; }
    return watchersConfigCheck({});
  }
  try { return watchersConfigCheck(JSON.parse(raw)); } catch { return {...watchersConfigCheck({}), bad: true}; }
}

// A change from the board: {on?, everySec?, owners?, repos?, exclude?, branches?, errorLines?} merged into that watcher's
// settings, checked, written. Answers the new config.
export function watchersConfigPatch(dir, id, patch) {
  if (!isObj(patch)) throw fail(400, "a change is {on?, everySec?, ...}");
  const cfg = watchersConfigLoad(dir);
  if (!tableOf(id)) throw fail(404, "no watcher " + JSON.stringify(String(id).slice(0, 40)));
  const allowed = id === "ci" ? ["on", "everySec", "owners", "repos", "exclude", "branches", "errorLines"] : ["on", "everySec"];
  for (const k of Object.keys(patch)) if (!allowed.includes(k)) throw fail(400, id + ": " + JSON.stringify(k.slice(0, 40)) + " is not a setting here (" + allowed.join(", ") + ")");
  const next = {...cfg, [id]: watcherConfigCheck(id, {...cfg[id], ...patch})};
  delete next.bad;
  watchersSave(path.join(dir, WATCHERS_CONFIG_FILE), next);
  return next;
}

// GET /v1/watchers with the bridge-run table: each built-in watcher (on or off) first, then the beats of jobs outside the
// bridge (a legacy launch agent's beat hidden while the bridge runs that watcher). A run watcher's state: off, running,
// error (its last pass failed), late (the scheduler missed two intervals), new (on, never ran yet), else ok.
export function watchersViewAll(box, cfg, now, {running = null} = {}) {
  const beats = watchersView({watchers: Object.fromEntries(Object.entries((box && box.watchers) || {}).filter(([id, e]) => e.by !== "bridge" && !tableOf(id)))}, now).watchers;
  const hidden = new Set(WATCHER_TABLE.filter(t => cfg[t.id] && cfg[t.id].on).map(t => t.legacy));
  const run = WATCHER_TABLE.map(t => {
    const c = cfg[t.id] || {on: false, everySec: t.everySec}, e = (box && box.watchers && box.watchers[t.id]) || {};
    const at = e.at || 0, nextAt = e.nextAt || (at ? at + c.everySec * 1000 : now);
    const state = !c.on ? "off" : running === t.id ? "running" : e.error ? "error" : !at ? "new" : now - nextAt > LATE_INTERVALS * c.everySec * 1000 ? "late" : "ok";
    return {id: t.id, label: t.label, ...(at ? {at} : {}), everySec: c.everySec, nextAt, state, ...(e.error ? {error: e.error} : {}), ...(e.okAt ? {okAt: e.okAt} : {}), by: "bridge", on: !!c.on, ...(e.fails ? {fails: e.fails} : {})};
  });
  return {watchers: [...run, ...beats.filter(w => !hidden.has(w.id))]};
}

// The board's settings for one watcher (no secrets: issues' Jira block is reduced to its host and the counts).
export function watcherSettingsView(cfg) {
  const out = {};
  for (const t of WATCHER_TABLE) {
    const c = cfg[t.id];
    out[t.id] = t.id === "ci" ? {...c} : {on: c.on, everySec: c.everySec, sources: {github: (c.github || []).length, gitlab: (c.gitlab || []).length, plans: (c.plans || []).length, jira: !!c.jira}};
  }
  return out;
}

// The scheduler: each watcher that is on gets ONE pass (`node tools/<script> --once`) when due, as a detached child in
// its own process group, niced, one watcher at a time; a pass longer than its timeout is killed by group. After each
// pass its entry in watchers-state.json says how it went: {at, startedAt, exit, error?, okAt?, nextAt, fails}. A failed
// pass backs off (every, 2x, 4x, ... at most an hour); WATCHER_FAILS_ROW in a row call onFailing once (a For You row),
// the next good pass calls onRecovered. nextAt is in the file, so a bridge restart neither runs a watcher early nor
// twice: a pass still running when the bridge stopped (its pid in the file) is killed at start and tried a minute on.
// Everything outside is injected (spawn, kill, the clock, the files), so the tests drive it with fakes.
//   deps: {stateFile, configDir, toolsDir, node, env, spawn, kill, now, log, onFailing(id, label, error) → todo id,
//          onRecovered(id, todoId), setTimer, clearTimer}
export function watcherScheduler(deps) {
  const {stateFile, configDir, toolsDir, node = process.execPath, env = {}, spawn, kill, now = Date.now, log = () => {}, onFailing = () => 0, onRecovered = () => {}, setTimer = setTimeout, clearTimer = clearTimeout} = deps;
  let running = null; // {id, pid, timer, killTimer, out, err, startedAt}
  const load = () => watchersLoad(stateFile), save = box => watchersSave(stateFile, box);
  const entryOf = (box, t) => box.watchers[t.id] || (box.watchers[t.id] = {label: t.label, everySec: t.everySec, by: "bridge"});
  const alive = pid => { try { kill(pid, 0); return true; } catch (err) { return err.code === "EPERM"; } };
  const killGroup = (pid, sig) => { try { kill(-pid, sig); } catch { /* gone */ } };

  // At bridge start: a pass the last bridge left running is stopped (its result would never be read); nothing runs at
  // once: each watcher keeps its nextAt, a new one starts a staggered half minute on.
  function start() {
    const box = load(), cfg = watchersConfigLoad(configDir), t0 = now();
    WATCHER_TABLE.forEach((t, i) => {
      const e = box.watchers[t.id];
      if (e && e.pid) {
        if (alive(e.pid)) { killGroup(e.pid, "SIGKILL"); log(`watcher ${t.id}: stopped the pass the last bridge left running`); }
        e.at = t0; e.exit = -1; e.error = "stopped by a bridge restart"; e.nextAt = t0 + 60000;
        delete e.pid; delete e.startedAt;
      }
      if (cfg[t.id].on) { const x = entryOf(box, t); if (!x.nextAt) x.nextAt = t0 + 30000 * (i + 1); }
    });
    save(box);
  }

  function due(t, cfg, e, at) { return cfg[t.id].on && (!e || !e.nextAt || e.nextAt <= at); }

  // One look: start the first due watcher, if none is running. Answers the id started, or null.
  function tick() {
    if (running) return null;
    const cfg = watchersConfigLoad(configDir), box = load(), at = now();
    const t = WATCHER_TABLE.find(x => due(x, cfg, box.watchers[x.id], at));
    if (!t) return null;
    return runOne(t, cfg, box, at);
  }

  function argsOf(t) {
    const script = path.join(toolsDir, t.script);
    return t.id === "issues" ? [script, "--once", "--watchers", path.join(configDir, WATCHERS_CONFIG_FILE)] : [script, "--once"];
  }

  function runOne(t, cfg, box, at) {
    const e = entryOf(box, t);
    let child;
    try {
      child = spawn("/usr/bin/nice", ["-n", "15", node, ...argsOf(t)], {detached: true, stdio: ["ignore", "pipe", "pipe"], env: {...env, WATCHER_BY_BRIDGE: "1"}});
    } catch (err) { finish(t, {exit: -1, error: "could not start: " + err.message}); return null; }
    running = {id: t.id, pid: child.pid, out: "", err: "", startedAt: at};
    e.startedAt = at; e.pid = child.pid; e.label = t.label; e.everySec = cfg[t.id].everySec;
    save(box);
    const keep = (k, d) => { running[k] = (running[k] + d).slice(-4096); };
    if (child.stdout) child.stdout.on("data", d => running && keep("out", String(d)));
    if (child.stderr) child.stderr.on("data", d => running && keep("err", String(d)));
    const me = running;
    me.timer = setTimer(() => {
      me.timedOut = true; killGroup(me.pid, "SIGTERM");
      me.killTimer = setTimer(() => killGroup(me.pid, "SIGKILL"), WATCHER_KILL_GRACE_MS);
    }, (t.timeoutSec || 600) * 1000);
    child.on("error", err => { if (running === me) end(t, me, -1, "could not start: " + err.message); });
    child.on("exit", (code, sig) => { if (running === me) end(t, me, code == null ? -1 : code, sig && !me.timedOut ? "stopped (" + sig + ")" : ""); });
    log(`watcher ${t.id}: pass started`);
    return t.id;
  }

  function end(t, me, code, why) {
    clearTimer(me.timer); clearTimer(me.killTimer);
    running = null;
    const lastLine = s => String(s).split("\n").map(l => l.trim()).filter(Boolean).pop() || "";
    const error = me.timedOut ? `took longer than ${Math.round((t.timeoutSec || 600) / 60)} min; stopped` : code === 0 ? "" : why || lastLine(me.err).replace(/^[a-z-]+: /, "") || "exit " + code;
    finish(t, {exit: code, error, startedAt: me.startedAt});
  }

  function finish(t, {exit, error, startedAt}) {
    const box = load(), e = entryOf(box, t), cfg = watchersConfigLoad(configDir), at = now();
    const every = (cfg[t.id] && cfg[t.id].everySec) || t.everySec;
    e.at = at; e.exit = exit; e.everySec = every; delete e.pid; delete e.startedAt;
    if (startedAt) e.startedAt = startedAt;
    if (!error) {
      delete e.error; e.okAt = at;
      if (e.failTodo) { try { onRecovered(t.id, e.failTodo); } catch (err) { log("watcher " + t.id + ": " + err.message); } delete e.failTodo; }
      delete e.fails;
      e.nextAt = at + every * 1000;
    } else {
      e.error = line(error, WATCHER_ERROR_MAX);
      e.fails = (e.fails || 0) + 1;
      e.nextAt = at + Math.max(every, Math.min(WATCHER_BACKOFF_MAX_S, every * 2 ** (e.fails - 1))) * 1000;
      if (e.fails >= WATCHER_FAILS_ROW && !e.failTodo) { try { const id = onFailing(t.id, t.label, e.error); if (id) e.failTodo = id; } catch (err) { log("watcher " + t.id + ": " + err.message); } }
    }
    save(box);
    log(`watcher ${t.id}: pass ${error ? "failed" : "ok"}`); // the id only: the error is on the board
  }

  // Run now (the board's button): due at once; started on this call when nothing else runs.
  function runNow(id) {
    const t = tableOf(id);
    if (!t) throw fail(404, "no watcher " + JSON.stringify(String(id).slice(0, 40)));
    if (running && running.id === id) return {started: false, running: true};
    const box = load(), e = entryOf(box, t);
    e.nextAt = now(); save(box);
    if (running) return {started: false, queued: true};
    const cfg = watchersConfigLoad(configDir);
    return {started: !!runOne(t, cfg, load(), now())};
  }

  // The bridge stopping: the running pass goes with it (its group), so nothing is left behind.
  function stop() { if (running) { clearTimer(running.timer); clearTimer(running.killTimer); killGroup(running.pid, "SIGTERM"); } }

  return {start, tick, runNow, stop, running: () => running && running.id};
}
