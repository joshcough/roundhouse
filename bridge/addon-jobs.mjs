// bridge/addon-jobs.mjs: an add-on's install, update, uninstall and check, as background jobs (docs/add-ons.md
// "Installing"). The bridge runs the script the add-on's manifest names, from the add-on's own folder, and shows its
// progress at GET /v1/addons and as a row on the Work view.
//
// Rules this file keeps:
// - One add-on job at a time on the Mac, and it holds the add-ons' heavy slot while it runs.
// - The script is spawned detached (its own process group), under taskpolicy -c utility (it gives way to whoever is
//   at the Mac; -b would also throttle the network, and a 3 GB download would crawl), with a minimal env (no token, no
//   BRIDGE_* but the state folder and the add-on's data folder). Every kill is a group kill.
// - Progress is one line per step on stdout: `ADDON {"step": "Downloading the note model", "pct": 0.42}`. The last
//   such line is `ADDON {"done": true}` or `ADDON {"error": "…"}`; with no last line the exit code decides.
// - All output goes to <dataDir>/install.log (0600, cut to its last 256 KB when a job starts).
// - No output for 15 minutes ends the job as an error. A bridge restart ends it as "interrupted: press Install again"
//   (the installers skip what is already there, so the second run goes on from where the first stopped).
// - An install that would not fit is refused before it starts: the manifest's download.bytes against free disk.
// - The bridge, not the script, writes <dataDir>/installed.json {installVersion, at} after a good install or update,
//   and removes it after a good uninstall: state "update" is that file against the manifest's installVersion.
import fs from "node:fs";
import path from "node:path";
import {spawn as nodeSpawn, execFile} from "node:child_process";
import {onText} from "./whole-text.mjs";

export const ADDONS_STATE_FILE = "addons-state.json";
export const ADDON_ACTIONS = ["install", "update", "uninstall", "check"];
export const QUIET_MS = 15 * 60 * 1000;
export const LOG_MAX = 256 * 1024;
export const SIZE_EVERY_MS = 10 * 60 * 1000;
export const KILL_AFTER_MS = 5000;
export const INTERRUPTED = "interrupted: press Install again";
const TASKPOLICY = "/usr/sbin/taskpolicy";
const fail = (code, message) => Object.assign(new Error(message), {code});
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);

// One line of a script's stdout → {step?, pct?, done?, error?}, or null for a line that is not a progress line.
export function addonLine(line) {
  const m = /^ADDON (\{.*\})\s*$/.exec(String(line));
  if (!m) return null;
  let j; try { j = JSON.parse(m[1]); } catch { return null; }
  if (!isObj(j)) return null;
  const out = {};
  if (typeof j.step === "string" && j.step.trim()) out.step = j.step.trim().slice(0, 120);
  if (Number.isFinite(j.pct)) out.pct = Math.max(0, Math.min(1, j.pct));
  if (j.done === true) out.done = true;
  if (typeof j.error === "string" && j.error.trim()) out.error = j.error.trim().slice(0, 300);
  return Object.keys(out).length ? out : null;
}
// "3 GB", "1.2 GB", "550 MB": the words for a size (decimal units, as Finder shows them).
export function sizeWords(bytes) {
  const b = Number(bytes) || 0;
  if (b >= 1e9) return (b >= 1e10 ? Math.round(b / 1e9) : Math.round(b / 1e8) / 10) + " GB";
  if (b >= 1e6) return Math.round(b / 1e6) + " MB";
  return Math.max(b > 0 ? 1 : 0, Math.round(b / 1e3)) + " KB";
}
const VERB = {install: "Installing", update: "Updating", uninstall: "Removing", check: "Checking"};
// The Work row's words: "Installing Write part: downloading the note model, 42%".
export function jobRowLabel(name, job) {
  const step = job.step ? ": " + job.step.charAt(0).toLowerCase() + job.step.slice(1) : "";
  return `${VERB[job.action] || "Running"} ${name}${step}${job.pct != null && job.step ? ", " + Math.round(job.pct * 100) + "%" : ""}`;
}

export function createAddonJobs({addons, stateDir, spawn = nodeSpawn, agentEvent = () => {}, log = () => {}, now = Date.now, quietMs = QUIET_MS, killAfterMs = KILL_AFTER_MS,
  freeBytes = null, noTaskpolicy = false, env = process.env, du = duBytes}) {
  const file = path.join(stateDir, ADDONS_STATE_FILE);
  const load = () => { try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return {job: isObj(j.job) ? j.job : null, last: isObj(j.last) ? j.last : {}, sizes: isObj(j.sizes) ? j.sizes : {}}; } catch { return {job: null, last: {}, sizes: {}}; } };
  const save = st => { try { fs.mkdirSync(stateDir, {recursive: true}); const tmp = file + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(st) + "\n", {mode: 0o600}); fs.renameSync(tmp, file); } catch (err) { log("add-ons: could not save " + file + ": " + err.message); } };
  const change = fn => { const st = load(); fn(st); save(st); return st; };
  let run = null; // the running job: {id, action, child, pgid, lines, quiet, killTimer, cancelled, final, release, logFd}
  const agent = body => { try { agentEvent(body); } catch (err) { log("add-ons: work row: " + err.message); } };
  const killGroup = (pgid, sig) => { try { process.kill(-pgid, sig); return true; } catch { return false; } };
  const free = () => { if (typeof freeBytes === "function") return freeBytes(); try { const s = fs.statfsSync(stateDir); return Number(s.bavail) * Number(s.bsize); } catch { return null; } };
  const installedFile = e => path.join(e.dataDir, "installed.json");
  const installedInfo = e => { try { const j = JSON.parse(fs.readFileSync(installedFile(e), "utf8")); return isObj(j) ? j : null; } catch { return null; } };

  // At bridge start: a job the last bridge left is over. Its script (still alive, and still ours by its command line) is
  // stopped; the add-on's last result says it was interrupted.
  function startup() {
    const st = load();
    if (!st.job) return;
    const j = st.job;
    if (j.pid > 1) {
      execFile("/bin/ps", ["-o", "command=", "-p", String(j.pid)], {timeout: 3000}, (err, out) => { if (!err && j.script && String(out).includes(j.script)) { killGroup(j.pid, "SIGKILL"); log(`add-ons: stopped the ${j.action} of ${j.id} a previous bridge left (pid ${j.pid})`); } });
    }
    change(s => { s.last[j.id] = {action: j.action, status: "error", error: INTERRUPTED, ended: now(), log: []}; s.job = null; });
    agent({id: "addon-" + j.id, event: "done", state: "failed"});
  }

  // Start one. → the job as the list shows it; throws {code, message}.
  function start(id, action, {data = false} = {}) {
    const e = addons.get(id);
    if (!e) throw fail(404, "no add-on " + JSON.stringify(String(id).slice(0, 40)));
    if (!ADDON_ACTIONS.includes(action)) throw fail(404, "no such action");
    const m = e.manifest;
    if (e.error || !e.inst) throw fail(409, `${m.name} is not loaded: ${e.error || "no code"}`);
    if (!m[action]) throw fail(400, `${m.name} has nothing to ${action}`);
    if (run) throw fail(409, run.id === id ? `${m.name}: ${VERB[run.action].toLowerCase()} already` : `one add-on job at a time: ${VERB[run.action].toLowerCase()} ${addons.get(run.id).manifest.name} now`);
    const installed = addons.statusOf(e).installed;
    if ((action === "install" || action === "update") && !installed && m.download) {
      const have = free();
      if (have != null && have < m.download.bytes) throw fail(409, `needs ${sizeWords(m.download.bytes)} free; this Mac has ${sizeWords(have)}`);
    }
    const release = addons.heavy.claim(`${VERB[action].toLowerCase()} ${m.name}`);
    if (!release) throw fail(409, `the Mac is running another heavy job (${addons.heavy.busy()}); try again when it ends`);
    const argv = m[action], script = path.join(e.dir, argv[0]);
    if (!fs.existsSync(script)) { release(); throw fail(500, `${m.name}: ${argv[0]} is missing from its folder`); }
    const base = /\.m?js$/.test(script) ? [process.execPath, script] : [script];
    const full = [...base, ...argv.slice(1), ...(action === "uninstall" && data ? ["--data"] : [])];
    const [cmd, ...args] = !noTaskpolicy && fs.existsSync(TASKPOLICY) ? [TASKPOLICY, "-c", "utility", ...full] : full;
    const childEnv = {PATH: [...new Set([...String(env.PATH || "").split(":").filter(Boolean), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":"),
      BRIDGE_STATE_DIR: stateDir, ADDON_DATA_DIR: e.dataDir, ADDON_ID: id, ...(m.dataDirEnv ? {[m.dataDirEnv]: e.dataDir} : {})};
    for (const k of ["HOME", "TMPDIR", "LANG", "LC_ALL", "USER", "LOGNAME"]) if (env[k]) childEnv[k] = env[k];
    for (const k of Object.keys(env)) if (k.startsWith("ADDON_TEST_")) childEnv[k] = env[k]; // the tests' fake installer
    let logFd = null;
    try {
      fs.mkdirSync(e.dataDir, {recursive: true});
      const lf = path.join(e.dataDir, "install.log");
      try { const st = fs.statSync(lf); if (st.size > LOG_MAX) { const buf = fs.readFileSync(lf); fs.writeFileSync(lf, buf.subarray(buf.length - LOG_MAX), {mode: 0o600}); } } catch { /* no log yet */ }
      logFd = fs.openSync(lf, "a", 0o600); fs.fchmodSync(logFd, 0o600);
      fs.writeSync(logFd, `\n== ${action} ${new Date(now()).toISOString()}\n`);
    } catch (err) { log(`add-ons: ${id}: install.log: ${err.message}`); }
    let child;
    try { child = spawn(cmd, args, {cwd: e.dir, detached: true, stdio: ["ignore", "pipe", "pipe"], env: childEnv}); }
    catch (err) { release(); if (logFd != null) fs.closeSync(logFd); throw fail(500, `${m.name}: could not start ${argv[0]}: ${err.message}`); }
    const r = run = {id, action, name: m.name, child, pgid: child.pid, lines: [], final: null, cancelled: false, release, logFd, started: now(), step: "", pct: null, quiet: null, killTimer: null, timedOut: false};
    const view = () => ({action, status: "running", step: r.step, ...(r.pct == null ? {} : {pct: r.pct}), started: r.started});
    change(s => { s.job = {id, action, pid: child.pid, script, started: r.started}; });
    agent({id: "addon-" + id, event: "start", label: jobRowLabel(m.name, r), model: "add-on"});
    const quiet = () => { if (r.quiet) clearTimeout(r.quiet); r.quiet = setTimeout(() => { r.timedOut = true; stop(r); }, quietMs); r.quiet.unref && r.quiet.unref(); };
    quiet();
    const onLine = (line, isOut) => {
      if (r.logFd != null) try { fs.writeSync(r.logFd, line + "\n"); } catch { /* the log is a convenience */ }
      const p = isOut ? addonLine(line) : null;
      if (!p) { if (line.trim()) { r.lines.push(line.slice(0, 300)); if (r.lines.length > 30) r.lines.shift(); } return; }
      if (p.done || p.error) r.final = p;
      if (p.step || p.pct != null) {
        const was = jobRowLabel(m.name, r);
        if (p.step) { if (p.step !== r.step && p.pct == null) r.pct = null; r.step = p.step; }
        if (p.pct != null) r.pct = p.pct;
        if (jobRowLabel(m.name, r) !== was) agent({id: "addon-" + id, event: "status", text: jobRowLabel(m.name, r)});
      }
    };
    const feed = isOut => { let buf = ""; return s => { quiet(); buf += s; const parts = buf.split("\n"); buf = parts.pop(); for (const l of parts) onLine(l, isOut); if (buf.length > 4096) { onLine(buf, isOut); buf = ""; } }; };
    onText(child.stdout, feed(true)); onText(child.stderr, feed(false));
    child.on("error", err => { r.lines.push("could not run: " + err.message); end(r, null); });
    child.on("close", code => end(r, code));
    log(`add-ons: ${VERB[action].toLowerCase()} ${id} (pid ${child.pid})`);
    return view();
  }
  function end(r, code) {
    if (run !== r) return;
    run = null;
    if (r.quiet) clearTimeout(r.quiet);
    if (r.killTimer) clearTimeout(r.killTimer);
    if (r.logFd != null) try { fs.closeSync(r.logFd); } catch { /* closed */ }
    r.release();
    const lastLine = r.lines.length ? r.lines[r.lines.length - 1] : "";
    let status = "done", error = null;
    if (r.cancelled) status = "cancelled";
    else if (r.timedOut) { status = "error"; error = `no output for ${Math.round(quietMs / 60000) || 1} minute${Math.round(quietMs / 60000) > 1 ? "s" : ""}: stopped`; }
    else if (r.final && r.final.error) { status = "error"; error = r.final.error; }
    else if (!(r.final && r.final.done) && code !== 0) { status = "error"; error = (lastLine || "the script failed") + (code == null ? "" : ` (exit ${code})`); }
    const e = addons.get(r.id);
    if (status === "done" && e) {
      try {
        if (r.action === "install" || r.action === "update") { fs.mkdirSync(e.dataDir, {recursive: true}); fs.writeFileSync(installedFile(e), JSON.stringify({installVersion: e.manifest.installVersion || "", at: now(), action: r.action}) + "\n", {mode: 0o600}); }
        if (r.action === "uninstall") fs.rmSync(installedFile(e), {force: true});
      } catch (err) { log(`add-ons: ${r.id}: installed.json: ${err.message}`); }
    }
    change(s => { s.job = null; s.last[r.id] = {action: r.action, status, ...(error ? {error} : {}), ended: now(), log: r.lines.slice(-30)}; delete s.sizes[r.id]; });
    if (status === "error") agent({id: "addon-" + r.id, event: "status", text: error.slice(0, 200)});
    agent({id: "addon-" + r.id, event: "done", state: status === "done" ? "done" : status === "cancelled" ? "stopped" : "failed"});
    log(`add-ons: ${r.action} ${r.id}: ${status}${error ? ": " + error : ""}`);
    if (e) measure(e);
  }
  function stop(r) {
    killGroup(r.pgid, "SIGTERM");
    if (!r.killTimer) { r.killTimer = setTimeout(() => killGroup(r.pgid, "SIGKILL"), killAfterMs); r.killTimer.unref && r.killTimer.unref(); }
  }
  function cancel(id) {
    if (!run || run.id !== id) throw fail(404, "nothing is running for this add-on");
    run.cancelled = true; stop(run);
    return {ok: true};
  }
  // The bridge is going: the script goes with it (its last result will say interrupted at the next start).
  function shutdown() { if (run) killGroup(run.pgid, "SIGKILL"); }

  // Sizes: du of the asset paths status() names, off the request path, kept in the state file, measured again after a
  // job and when older than 10 minutes.
  const measuring = new Set();
  function measure(e) {
    if (measuring.has(e.id)) return;
    const assets = addons.statusOf(e).assets.filter(a => a.present && a.path);
    measuring.add(e.id);
    Promise.all(assets.map(a => du(a.path).then(b => [a.id, b], () => [a.id, 0]))).then(pairs => {
      const by = Object.fromEntries(pairs);
      change(s => { s.sizes[e.id] = {at: now(), bytes: pairs.reduce((n, p) => n + p[1], 0), assets: by}; });
    }).catch(() => {}).finally(() => measuring.delete(e.id));
  }

  // What the add-on list adds for one add-on (bridge/addons.mjs extend): its state while a job runs or an update
  // waits, the job, the last result, the sizes and which buttons make sense.
  function extra(e, st) {
    const s = load(), m = e.manifest, out = {};
    const size = s.sizes[e.id];
    if (!size || now() - size.at > SIZE_EVERY_MS) measure(e);
    if (size) { out.bytes = size.bytes; out.assetBytes = size.assets; }
    if (s.last[e.id]) out.last = s.last[e.id];
    const mine = run && run.id === e.id ? run : null;
    if (mine) { out.state = "installing"; out.job = {action: mine.action, status: "running", step: mine.step, ...(mine.pct == null ? {} : {pct: mine.pct}), started: mine.started}; out.actions = ["cancel"]; return out; }
    const info = st.installed ? installedInfo(e) : null;
    const stale = !!(st.installed && m.installVersion && info && info.installVersion !== m.installVersion);
    if (stale) out.state = "update";
    const want = !st.installed ? ["install"] : stale ? ["update", "check", "uninstall"] : ["check", "uninstall"];
    out.actions = addons.isOn(e.id) ? want.filter(a => m[a]) : [];
    return out;
  }
  addons.extend(extra);
  return {start, cancel, startup, shutdown, running: () => run ? {id: run.id, action: run.action} : null, extra};
}

// A file's or a folder's size on disk, in bytes (du -sk, following a link at the top: a linked setup is measured where it is).
export function duBytes(p) {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/du", ["-skH", p], {timeout: 60000}, (err, out) => { const n = parseInt(String(out), 10); if (err && !Number.isFinite(n)) return reject(err); resolve((Number.isFinite(n) ? n : 0) * 1024); });
  });
}
