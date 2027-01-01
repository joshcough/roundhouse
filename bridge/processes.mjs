// bridge/processes.mjs: the tests, builds, servers and simulators our scripts started, and whose job each one is
// (story #569: a finished job's test hung for 83 minutes and held a test slot while nobody noticed). Read-only: records in,
// plain facts out. The board words them; tools/watch-processes.mjs (the cleanup watcher) stops things.
//   - records: <state>/light/jobs/<id>, "name=value" lines, written when a thing starts: by tools/light.sh (a job in line or
//     in a slot, a server), tools/job-record.mjs (tools/warm-wait.mjs's runner) and tools/sim-silent.sh (a simulator).
//     What runs with no record (an older light.sh) is listed from the slots and the line, `known: false`, and never judged.
//   - a process is its pid AND its start time: a pid that was used again is another process. An unknown start time is never a match.
//   - whose it is, and how sure that is (`by`, `sure`):
//       environment  ROUNDHOUSE_AGENT_ID named the agent                                                     sure
//       call         the hook noted the Bash call of one agent (or of the main session: job.main), and the shell above
//                    this process runs exactly those words (<state>/light/calls.jsonl keeps a hash, never the words)  sure
//       parent       it runs under another recorded process: that one's answer                               as the parent
//       worktree     its folder or its command is inside the worktree of exactly one job that was at work then   likely
//     No answer: job null, "not known", and nothing may stop it but the person.
//   - seen.json: what the watcher's passes measured ({<id>: {agent?, cpu, cpuAt, outAt, kids, flagged...}}); it is the one writer.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const PROCESS_GRACE_MS = 5 * 60 * 1000;  // a finished job may be resumed: nothing of it is stopped before this
export const PROCESS_QUIET_MS = 15 * 60 * 1000; // no output and no CPU for this long: quiet
export const CALLS_FILE = "calls.jsonl", SEEN_FILE = "seen.json", CALLS_MAX_BYTES = 512 * 1024;
const FINISHED = ["done", "failed", "stopped"];
const START_SLACK_MS = 2000;
// a shell loop that only waits for something else ("until grep -q ... ; do sleep 5; done"): quiet by nature, never judged
// (also cut short in its record), or a script named for it (wait-ui.sh, waitui.sh)
const WAIT_LOOP = /\b(?:until|while)\b[\s\S]*\bdo\s+sleep\b|^(?:\S*sh -c )?(?:until|while)\s|^(?:\S*sh |\S*node )?(?:\S*\/)?wait[\w-]*\.\w+(?:\s|$)/;
const readText = f => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
const readObj = f => { try { const j = JSON.parse(fs.readFileSync(f, "utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : {}; } catch { return {}; } };
const mtime = f => { try { return Math.round(fs.statSync(f).mtimeMs); } catch { return 0; } };
const list = d => { try { return fs.readdirSync(d); } catch { return []; } };
export const lightDir = stateDir => path.join(stateDir, "light");

// ---- processes
export const PS_ARGS = ["-axww", "-o", "pid=,ppid=,pgid=,lstart=,time=,command="];
export const PS_ENV = {LC_ALL: "C", TZ: "UTC0"};
export const startMs = s => { const t = Date.parse(String(s || "").trim().replace(/\s+/g, " ") + " UTC"); return Number.isFinite(t) ? t : 0; };
// ps (PS_ARGS under PS_ENV) → Map pid → {ppid, pgid, start (ms), cpu (seconds), command}
export function psTable(text) {
  const m = new Map();
  for (const l of String(text || "").split("\n")) {
    const x = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d{4})\s+(?:(\d+)-)?([\d:.]+)(?:\s+(.*))?$/.exec(l);
    if (!x || /^(\[.*\] )?<defunct>$/.test((x[7] || "").trim())) continue; // <defunct>: it has ended, only its parent has not looked
    let cpu = 0; for (const p of x[6].split(":")) cpu = cpu * 60 + (+p || 0);
    m.set(+x[1], {ppid: +x[2], pgid: +x[3], start: startMs(x[4]), cpu: cpu + (+x[5] || 0) * 86400, command: (x[7] || "").trim()});
  }
  return m;
}
// The very process: this pid, started at this time.
export const isSame = (procs, pid, start) => { const p = procs.get(pid); return !!p && start > 0 && p.start > 0 && Math.abs(p.start - start) <= START_SLACK_MS; };

// ---- the records
export function recordParse(id, text) {
  const r = {id, chain: []};
  for (const l of String(text || "").split("\n")) {
    const i = l.indexOf("="); if (i < 1) continue;
    const k = l.slice(0, i), v = l.slice(i + 1).trim();
    if (k === "chain") r.chain.push(v.replace(/^\d+\s/, "")); else r[k] = v;
  }
  return {id, kind: r.state === "server" || r.state === "simulator" ? r.state : r.kind || "test", state: r.state === "waiting" ? "waiting" : "running", pid: +r.pid || 0, start: startMs(r.start), pgid: +r.pgid || 0,
    asked: Math.round((+r.asked || 0) / 1000), began: (+r.began || 0) * 1000, lane: r.lane || "", slot: r.slot ? path.basename(r.slot) : "", cwd: r.cwd || "", cmd: r.cmd || "", agent: r.agent || "", session: r.session || "",
    parent: r.parent || "", log: r.log || "", udid: r.udid || "", boot: r.boot || "", chain: r.chain};
}
export function recordsRead(dir) {
  const jobs = path.join(dir, "jobs");
  return list(jobs).filter(n => /^[\w-][\w.-]{0,99}$/.test(n)).sort().slice(0, 500).map(n => recordParse(n, readText(path.join(jobs, n)))).filter(r => r.pid || r.udid);
}

// ---- whose call it was. letters: a command's letters and digits only, the same for the hook's text and for what ps shows
// of the shell that runs it (quoted once more, newlines as \012).
const letters = s => String(s).replace(/[^A-Za-z0-9]/g, "");
const hash = s => crypto.createHash("sha256").update(s).digest("hex").slice(0, 24);
export const callNote = (command, {agent = "", session = "", at}) => { const t = letters(command).slice(0, 4000); return t.length < 8 ? null : {at, agent, session, n: t.length, h: hash(t)}; };
export function callNoteAdd(dir, note) {
  if (!note) return;
  const f = path.join(dir, CALLS_FILE);
  fs.mkdirSync(dir, {recursive: true});
  try { if (fs.statSync(f).size > CALLS_MAX_BYTES) fs.renameSync(f, f + ".1"); } catch { /* none yet */ }
  fs.appendFileSync(f, JSON.stringify(note) + "\n", {mode: 0o600});
}
export function callsRead(dir) {
  return [CALLS_FILE + ".1", CALLS_FILE].flatMap(n => readText(path.join(dir, n)).split("\n")).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(x => x && x.n > 0 && x.h);
}
function callOf(rec, calls) {
  const at = rec.start || rec.asked;
  for (const c of rec.chain) {
    const i = c.search(/\beval ['"]/); if (i < 0) continue;
    const said = letters(c.slice(i + 5).replace(/\\[0-7]{3}/g, " ").replace(/\\M[-^]\^?./g, " ")), by = new Map();
    const hit = calls.filter(x => (!rec.session || !x.session || x.session === rec.session) && x.at <= at + START_SLACK_MS && x.at > at - 24 * 3600 * 1000 && x.n <= said.length && (by.get(x.n) || by.set(x.n, hash(said.slice(0, x.n))).get(x.n)) === x.h);
    if (!hit.length) continue;
    const n = Math.max(...hit.map(x => x.n)), who = new Set(hit.filter(x => x.n === n).map(x => x.agent)); // the longest: a shorter one is only how this one begins
    return who.size === 1 ? {agent: [...who][0]} : null; // two agents ran the same words: not known from this
  }
  return null;
}

// ---- the jobs (agents.json)
const rowsOf = box => [...(Array.isArray(box && box.agents) ? box.agents : []), ...(Array.isArray(box && box.young) ? box.young : [])].filter(a => a && a.id);
// An agent that ended its turn with no report ("Stopped; background work may still be running", stopBy "auto") is not a
// finished job: it is often waiting for the very test that runs here, and goes on when that ends (2026-12-26: a healthy
// test was a minute from being stopped). Its quiet test is told of, never stopped.
const paused = a => a.state === "stopped" && a.stopBy === "auto" && !a.report && !a.ended;
const ended = a => FINISHED.includes(a.state) && !paused(a);
const jobFacts = a => ({id: a.id, label: String(a.label || a.id).slice(0, 120), state: a.state, finished: ended(a), ...(ended(a) ? {finishedAt: +a.finishedAt || +a.endedAt || +a.stateAt || 0} : {}), ...(a.story ? {story: a.story} : {}), ...(Array.isArray(a.todoIds) && a.todoIds.length ? {todos: a.todoIds.slice(0, 5)} : {})});
function jobById(box, id) {
  const rows = rowsOf(box), a = rows.find(x => !x.task && (x.id === id || x.aka === id));
  if (!a) { const t = box && box.ownerEnded && +box.ownerEnded[id]; return t ? {id, label: id, state: "done", finished: true, finishedAt: t} : null; }
  const j = jobFacts(a);
  // its helper (a reviewer, say) is still at work and may use what it started
  if (j.finished && rows.some(x => !x.task && !ended(x) && (x.parent === a.id || (a.aka && x.parent === a.aka)))) { delete j.finishedAt; return {...j, finished: false}; }
  return j;
}
const within = (text, dir) => { for (let i = text.indexOf(dir); i >= 0; i = text.indexOf(dir, i + 1)) if (!/[\w.-]/.test(text[i + dir.length] || " ")) return true; return false; };
function jobByPlace(rec, box) {
  const rows = rowsOf(box).filter(a => !a.task && typeof a.worktree === "string" && path.isAbsolute(a.worktree)), at = rec.start || rec.began || rec.asked;
  const trees = [...new Set(rows.map(a => a.worktree))], of = t => trees.filter(w => within(t, w));
  let hit = of(rec.cwd); if (!hit.length) hit = of(rec.cmd); if (!hit.length) hit = of(rec.chain.join("\n"));
  if (hit.length !== 1 || !at) return null;
  const here = rows.filter(a => a.worktree === hit[0]), then = here.filter(a => (+a.startedAt || 0) <= at + 5000 && (!ended(a) || jobFacts(a).finishedAt >= at - 5000));
  if (!then.length) return null; // nobody we know was at work there: the person's own, or the main session's
  const live = here.find(a => !ended(a));
  return jobFacts(live || then.sort((a, b) => (jobFacts(b).finishedAt || 0) - (jobFacts(a).finishedAt || 0))[0]);
}
// → {job: {id, label, state, finished, finishedAt?, story?, todos?} | {main: true} | null, by, sure}
export function ownerOf(rec, {box, calls = [], records = [], seen = {}}, depth = 0) {
  const none = {job: null, by: "", sure: ""}, known = (id, by) => { const job = jobById(box, id); return job ? {job, by, sure: "sure"} : {...none, agent: id}; };
  if (rec.agent) return known(rec.agent, "environment");
  const s = seen[rec.id];
  if (s && s.by === "call") return s.agent ? known(s.agent, "call") : {job: {main: true}, by: "call", sure: "sure"}; // found by an earlier pass
  const p = rec.parent && depth < 5 && records.find(x => x.id === rec.parent && x !== rec);
  if (p) { const o = ownerOf(p, {box, calls, records, seen}, depth + 1); if (o.job || o.agent) return {...o, by: o.by === "" ? "" : "parent", via: o.by}; }
  const c = callOf(rec, calls);
  if (c) return c.agent ? known(c.agent, "call") : {job: {main: true}, by: "call", sure: "sure"};
  const j = jobByPlace(rec, box);
  return j ? {job: j, by: "worktree", sure: "likely"} : none;
}

// ---- the line: Map pid → {place, asked, lane, cmd}. As light.sh serves it: the oldest number first, a line per lane when there is a small lane.
export function lineRead(dir, procs) {
  const lanes = /^small=0*[1-9]/m.test(readText(path.join(dir, "limits"))), n = {}, out = new Map();
  for (const f of list(path.join(dir, "queue")).sort()) {
    const x = /^(\d+)-(big|small)-(\d+)$/.exec(f); if (!x || !procs.has(+x[3])) continue;
    const k = lanes ? x[2] : "all", [cmd = "", why = ""] = readText(path.join(dir, "queue", f)).split("\n");
    n[k] = (n[k] || 0) + 1; out.set(+x[3], {place: n[k], asked: Math.round(+x[1] / 1000), lane: x[2], lanes, cmd, why});
  }
  return out;
}
const slotsRead = dir => list(dir).filter(n => /^(slot|small)\.\d+$/.test(n)).map(n => ({slot: n, pid: +readText(path.join(dir, n, "pid")) || 0, start: startMs(readText(path.join(dir, n, "start"))), cmd: readText(path.join(dir, n, "cmd")), at: mtime(path.join(dir, n, "pid"))}));

// A process and everything below it, and what the last pass saw below it that is still there: [{pid, start}].
export function familyOf(rec, procs, seenKids = []) {
  const roots = [...(isSame(procs, rec.pid, rec.start) ? [rec.pid] : []), ...seenKids.filter(([pid, start]) => isSame(procs, pid, start)).map(([pid]) => pid)];
  // one of its own process group that lost its parent (started after it, now a child of process 1)
  if (rec.pgid > 1 && rec.start && (roots.length || rec.pgid === rec.pid)) for (const [pid, p] of procs) if (p.pgid === rec.pgid && p.ppid === 1 && p.start >= rec.start && pid !== rec.pid) roots.push(pid);
  if (!roots.length) return [];
  const kids = new Map(), out = new Set(); // no import of agents.mjs for this: the hook loads this file at every call
  for (const [pid, p] of procs) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(pid); }
  for (const todo = [...roots]; todo.length;) { const pid = todo.pop(); if (pid <= 1 || out.has(pid)) continue; out.add(pid); todo.push(...(kids.get(pid) || [])); }
  return [...out].map(pid => ({pid, start: procs.get(pid).start}));
}

// GET /v1/processes: {at, graceMs, quietMs, processes: [...]}, the plain records with what is known of each. simUp(rec):
// is that simulator still in the boot the record names?
// waits(row): does the board call that background job a wait (agents.mjs jobWaits; handed in, the hook loads this file at
// every call)? The runner's record of such a job (its log is in the job's command) is quiet by nature. A test it starts
// through light.sh has a record of its own, which is judged.
// `last`: the last line of its output, when the record (or the one it runs under) names a log of its own.
export function processesView(dir, {procs, box, now = Date.now(), graceMs = PROCESS_GRACE_MS, quietMs = PROCESS_QUIET_MS, simUp = simUpDefault, lastOf = () => "", waits = () => false}) {
  const records = recordsRead(dir), seen = readObj(path.join(dir, SEEN_FILE)), calls = callsRead(dir), line = lineRead(dir, procs), out = [], pids = new Set();
  const waitLogs = rowsOf(box).filter(a => a.task && a.task.cmd && waits(a)).map(a => a.task.cmd.split(/[\s"'=]+/));
  for (const r of records) {
    const s = seen[r.id] || {}, up = r.udid ? simUp(r) : isSame(procs, r.pid, r.start), family = r.udid ? [] : familyOf(r, procs, s.kids);
    if (!up && !family.length) continue; // over
    if (up && r.pid) pids.add(r.pid);
    const w = r.state === "waiting" && line.get(r.pid), o = ownerOf(r, {box, calls, records, seen});
    const kid = records.some(x => x.parent === r.id && (x.udid ? simUp(x) : isSame(procs, x.pid, x.start)));
    const state = !up ? "left" : r.state, began = r.began || (r.udid ? r.asked : 0);
    const outAt = Math.max(s.outAt || 0, r.log ? mtime(r.log) : 0, r.slot ? mtime(path.join(dir, r.slot, "out")) : 0) || 0;
    const judged = r.kind === "test" && state !== "waiting" && !kid && !WAIT_LOOP.test(r.cmd) && !(r.log && !r.slot && waitLogs.some(w => w.includes(r.log))) && s.cpuAt; // a server or simulator is quiet by nature; a wait is on its own child
    const since = judged ? Math.max(began, s.cpuAt, Math.min(outAt, now)) : 0;
    const over = r.log ? r : records.find(x => x.id === r.parent && x.log), last = over && !r.udid ? lastOf(over.log) : "", name = r.udid ? simName(r) : "";
    out.push({id: r.id, known: true, kind: r.kind, state, pid: r.pid || null, cmd: r.cmd, cwd: r.cwd, lane: r.lane, slot: r.slot, ...(w ? {place: w.place, why: w.why} : {}), askedAt: r.asked || null, startedAt: began || null,
      ...(outAt ? {outAt} : {}), ...(last ? {last} : {}), ...(s.cpuAt ? {cpuAt: s.cpuAt, cpuSec: Math.round(s.cpu || 0)} : {}), ...(since ? {quietSince: since, quiet: now - since >= quietMs} : {}), ...(r.parent && records.some(x => x.id === r.parent) ? {parent: r.parent} : {}),
      ...(r.udid ? {udid: r.udid, ...(name ? {name} : {})} : {}), count: family.length, job: o.job, by: o.by, sure: o.sure, ...(o.job && o.job.finished ? {stopAt: o.job.finishedAt + graceMs} : {})});
  }
  for (const s of slotsRead(dir)) if (s.pid && !pids.has(s.pid) && procs.has(s.pid) && (!s.start || isSame(procs, s.pid, s.start))) { pids.add(s.pid); out.push({id: s.slot, known: false, kind: "test", state: "running", pid: s.pid, cmd: s.cmd, slot: s.slot, askedAt: null, startedAt: s.at, job: null, by: "", sure: ""}); }
  for (const [pid, w] of line) if (!pids.has(pid)) out.push({id: "line." + pid, known: false, kind: "test", state: "waiting", pid, cmd: w.cmd, lane: w.lane, place: w.place, why: w.why, askedAt: w.asked, startedAt: null, job: null, by: "", sure: ""});
  return {at: now, graceMs, quietMs, processes: out};
}
// The last line with words in a log, at most 200 characters, colours off; "" when it is no plain file. mask: takes secrets
// out, before the cut (half a secret would not be found).
export function lastLine(file, mask = s => s) {
  let fd = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const st = fs.fstatSync(fd); if (!st.isFile()) return "";
    const n = Math.min(st.size, 8192), buf = Buffer.alloc(n); if (n) fs.readSync(fd, buf, 0, n, st.size - n);
    const lines = buf.toString("utf8").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/[\r\n]+/).slice(st.size > n ? 1 : 0).map(l => l.replace(/[\x00-\x1f\x7f]+/g, " ").trim()).filter(l => /[\p{L}\p{N}]/u.test(l));
    const l = mask(lines[lines.length - 1] || ""); return l.length > 200 ? l.slice(0, 199) + "\u2026" : l;
  } catch { return ""; } finally { if (fd != null) try { fs.closeSync(fd); } catch { /* closed */ } }
}

// A reply on a row of the list (replyTo {kind: "process", process: "<id>"}): what is known of it as of that message, in
// words for Claude, one part each. It may have ended while he wrote. `view`: processesView's answer.
export function processFacts(view, id) {
  const p = view.processes.find(x => x.id === id); if (!p) return ["not running any more"];
  const ago = t => { const m = Math.max(0, Math.floor((view.at - t) / 60000)); return m < 60 ? m + "m" : Math.floor(m / 60) + "h " + m % 60 + "m"; }, j = p.job;
  const with_ = j && !j.main ? view.processes.filter(x => x !== p && x.job && x.job.id === j.id) : [];
  return [p.kind + (p.name ? ` "${p.name.replace(/"/g, "'")}"` : "") + (p.state === "waiting" ? ` waiting in line${p.place ? ", place " + p.place : ""}${p.askedAt ? ", for " + ago(p.askedAt) : ""}` : p.state === "left" ? " left behind by a test that ended" : p.startedAt ? ` running for ${ago(p.startedAt)}` : " running"),
    j ? j.main ? "started by the main session" : `job ${j.id} "${j.label.replace(/"/g, "'")}" (${j.finished ? "finished" + (j.finishedAt ? " " + ago(j.finishedAt) + " ago" : "") : j.state || "running"}${p.sure === "likely" ? ", by its folder" : ""})` : "job not known",
    ...(j && j.story ? ["story " + j.story] : []), ...(j && j.todos ? ["to-do " + j.todos.map(n => "#" + n).join(", ")] : []),
    ...(p.quiet ? [`quiet for ${ago(p.quietSince)}`] : []), ...(p.outAt ? [`last output ${ago(p.outAt)} ago`] : []), ...(p.last ? [`its last line "${p.last.replace(/"/g, "'")}"`] : []),
    ...(p.pid ? ["pid " + p.pid] : []), ...(with_.length ? ["also of this job: " + with_.slice(0, 5).map(x => `${x.id} (${x.kind})`).join(", ")] : []), "command: " + p.cmd];
}
// The boot time CoreSimulator writes into the simulator's own folder; a shut down one keeps the file, so `boot` alone is
// not "booted": the watcher asks simctl once a pass and takes the record of one that is off away (tools/watch-processes.mjs).
// Here only files are read: GET /v1/processes stays quick.
const simFile = (r, name) => readText(path.join(process.env.SIM_SILENT_DEVICES || path.join(process.env.HOME || "", "Library/Developer/CoreSimulator/Devices"), r.udid, name));
export const simUpDefault = r => { const m = /SIMULATOR_BOOT_TIME[\s\S]{0,80}?(\d{6,})/.exec(simFile(r, "data/var/run/launchd_bootstrap.plist")); return !!(m && r.boot && m[1] === r.boot); };
// The simulator's own name ("iPad Pro 13-inch"); "" when its file does not say.
const simName = r => { const m = /<key>name<\/key>\s*<string>([^<]{1,200})<\/string>/.exec(simFile(r, "device.plist")); return m ? m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim().slice(0, 80) : ""; };

// What the cleanup may do with one row of the view: "stop" (its job is finished and its grace time is over), "tell" (a
// running job's, quiet: never stopped), else "". The main session's, and what nobody knows, is left alone.
export function processVerdict(p, now) {
  if (!p.known || !p.job || p.job.main) return "";
  if (p.job.finished) return p.job.finishedAt > 0 && now >= p.stopAt ? "stop" : "";
  return p.quiet ? "tell" : "";
}
