// bridge/workcheck.mjs — the Work check (story #170, docs/plans/2026-12-16-work-check.md): every 10 minutes the "work"
// watcher (bridge/watchers.mjs WATCHER_TABLE, tools/watch-work.mjs) judges each row in Now and names the stuck ones.
// Plain code, no AI. Pure: every fact about the machine is handed in.
//   workCheck(box, facts, mem, now)              → {rows: [{key: <row id>, title: <why>, detail: <reason>}], mem}
//   workCheckApply(box, rows, now, {mainSession}) → {out, fresh, changed}   (the bridge, after the pass)
//   workCheckLine(n)                             → 'WORK CHECK job <id> "<label>": <why> (started by ...)'
// Reasons: "dead" (a dead process), "ended-wait" (a wait on something already ended), "deadline" (a job past its own
// deadline: `timeout N`, `--timeout N`, a counted poll loop), "hung" (a job, not a wait, with no output and no work for
// hours), "idle" (an agent that has not moved and has no live child). A stuck row carries `check: {reason, why, since,
// at}` (store and served); agentShow says "Claude was told: <why>" in grey while it is fresh (to-do #1054: the row is
// Claude's, never his). One watcher line per row per reason, naming the action (stop it, retry it, answer it): a pass
// that finds nothing new adds nothing, so a quiet Work column costs no tokens. A healthy wait is never named.
//   workCheckWakes(mem, box, rows, now)          → the per-week tally of wakes, real and false (the watcher's own file)
import path from "node:path";
import {timerEndOf, sameRun, lifeOf, liveChildOf, jobLife, jobWaitOn, waitedOutputOf, cleanText, agentsLabelOf, agentEndByCheck, AGENT_FINISHED_STATES, AGENT_STUCK_MS} from "./agents.mjs";
import {taskOutputOf} from "../tools/job-label.mjs";
export {checkNow, WORK_CHECK_FRESH_MS, waitedOutputOf} from "./agents.mjs"; // the mark is said on the row while fresh (agents.mjs agentShow)

export const WORK_CHECK_GRACE_MS = 10 * 60 * 1000; // a row younger than this is not judged
export const WORK_CHECK_ENDED_MS = 2 * 60 * 1000; // a job ended at least this long ago: a line it wrote before its end has ended its waiter
export const WORK_CHECK_DEAD_MS = 2 * 60 * 1000; // dead on two passes this far apart (the reconcile ends most such rows in a minute)
export const WORK_CHECK_IDLE_MS = 9 * 60 * 1000; // an agent's last sign of life unchanged this long, over at least two passes
export const WORK_CHECK_QUIET_MS = AGENT_STUCK_MS; // a file nothing holds and nothing changed this long: its writer is gone
export const WORK_CHECK_ROWS_MAX = 20; // bridge/watchers.mjs WATCHER_ROWS_MAX
export const WORK_CHECK_HUNG_MS = 3 * 60 * 60 * 1000; // a job (not a wait) with no new output and no work this long: hung
export const WORK_CHECK_DEADLINE_SLACK_MS = 2 * 60 * 1000; // past its own deadline by more than this
export const WORK_CHECK_REASONS = ["dead", "ended-wait", "deadline", "hung", "idle"];
// The reasons the bridge acts on itself (#1421: three such rows sat in Now for hours while their WORK CHECK lines went
// unread): the row is ended, no line. "idle" too when the agent's own transcript shows its run is over (finished, or
// interrupted). "deadline" and "hung" need judgment: they stay a line for Claude.
export const WORK_CHECK_ENDS = ["dead", "ended-wait"];
// Ends the rows a pass named for an unambiguous reason. agentEnd(a) → agents.mjs agentTranscriptEnd's answer (or null).
// → {rows: the rest (for workCheckApply), ended: [{id, why, reason}], changed}.
export function workCheckEnd(box, rows, now = Date.now(), {agentEnd = null} = {}) {
  const all = [...(box.agents || []), ...(box.young || [])], rest = [], ended = [];
  for (const r of rows || []) {
    const a = all.find(x => x.id === r.key);
    let why = "";
    if (a && WORK_CHECK_ENDS.includes(r.detail)) why = r.title;
    else if (a && r.detail === "idle" && !a.task && typeof agentEnd === "function") {
      const e = agentEnd(a);
      if (e && (e.finished || e.interrupted)) why = e.interrupted ? "its run was interrupted, then idle" : "its run finished, then idle";
    }
    if (why && agentEndByCheck(box, a, why, now)) ended.push({id: a.id, why: cleanText(why, 200, true), reason: r.detail});
    else rest.push(r);
  }
  return {rows: rest, ended, changed: ended.length > 0};
}
// What Claude does about each (to-do #1054: every wake line names the action).
export const WORK_CHECK_ACTION = {dead: "retry it", "ended-wait": "stop it", deadline: "stop it", hung: "stop it", idle: "answer it"};
export const WORK_CHECK_WEEKS = 12; // weeks of wake counts kept
const ROW_KEY = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,99}$/;
const ID_RE = /^[\w.:-]{1,64}$/;

const finished = a => AGENT_FINISHED_STATES.includes(a && a.state);
const label = (s, n = 80) => cleanText(s, n, true).replace(/["“”{}]/g, "'");
const min = ms => Math.max(1, Math.round(ms / 60000));
const known = v => v === true || v === false ? v : null;
const ask = (facts, k, x) => facts && typeof facts[k] === "function" && x != null && x !== "" ? facts[k](x) : null;
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);

// A job's own deadline from its command (ms), or 0: `timeout|gtimeout <n>[smhd]`, `--timeout[= ]<n>[smh]` or
// `--deadline`/`--max-wait` (a bare number is seconds), or a counted poll loop `for i in $(seq [1] N) ... sleep S` (N*S).
const UNIT = {s: 1, m: 60, h: 3600, d: 86400};
const secs = (n, u) => +n * (UNIT[(u || "s").toLowerCase()] || 1);
export function deadlineOf(cmd) {
  const c = String(cmd || "");
  let m = /(?:^|[\s;&|(])g?timeout\s+(?:-[sk]\s+\S+\s+)*(\d+(?:\.\d+)?)([smhd]?)\s/.exec(c + " ");
  if (m) return Math.round(secs(m[1], m[2]) * 1000);
  m = /--(?:timeout|deadline|max-wait)[\s=]+(\d+(?:\.\d+)?)([smh]?)\b/.exec(c);
  if (m) return Math.round(secs(m[1], m[2]) * 1000);
  m = /\bfor\s+\w+\s+in\s+\$\(seq\s+(?:\d+\s+)?(\d+)\)[\s\S]*?\bsleep\s+(\d+(?:\.\d+)?)([smh]?)\b/.exec(c);
  if (m) return Math.round(+m[1] * secs(m[2], m[3]) * 1000);
  return 0;
}

// The live rows the check judges: running or waiting, automatic (hook-made), not the Roundhouse's own plumbing, older
// than the grace. Services and Monitors are judged too: a Monitor on an until-loop is the waiter he hit (review R1).
function judged(a, now) {
  if (!a || !sameRun(a) || !(a.auto || a.aka) || !ID_RE.test(String(a.id || "")) || !ROW_KEY.test(String(a.id))) return false;
  if (a.task && a.task.system) return false;
  if (timerEndOf(a)) return false; // a bare `sleep N` is a timer (to-do #994)
  return now - (+a.startedAt || now) >= WORK_CHECK_GRACE_MS;
}
const endedAt = a => +a.finishedAt || +a.endedAt || +a.stateAt || 0;
const waitsOnUser = (a, now) => !!(a.prompt || (a.ask && now < (+a.ask.expiresAt || 0)));

// Is the row's process dead now? A job whose writer is gone, or a row whose Claude session has ended. Unknown: no.
function deadNow(box, a, facts) {
  if (a.task && a.task.held && a.task.out && known(ask(facts, "held", a.task.out)) === false) return "its process is gone";
  const s = box.sessions && a.session ? box.sessions[a.session] : null;
  if (s && +s.pid > 1 && known(ask(facts, "pidAlive", +s.pid)) === false) return "its Claude session has ended";
  return "";
}

// Does a job wait on something that already ended? Its why, or "".
function endedWait(box, a, facts, now) {
  const p = a.task ? waitedOutputOf(a.task.cmd) : "";
  if (!p) return "";
  const id = taskOutputOf(p);
  if (id) {
    if (id === a.id) return ""; // its own output
    const x = [...(box.agents || []), ...(box.young || [])].find(r => r !== a && r.id === id && r.task);
    if (x) {
      const gone = finished(x) ? now - endedAt(x) >= WORK_CHECK_ENDED_MS : x.task.held && known(ask(facts, "held", x.task.out || p)) === false;
      return gone ? `waits on a job that already ended ("${label(x.label, 60) || x.id}")` : "";
    }
    const archived = isObj(box.jobsEnded) && +box.jobsEnded[id] > 0 && now - +box.jobsEnded[id] >= WORK_CHECK_ENDED_MS;
    if (archived) return "waits on a job that already ended";
  }
  // no row (or not a task file): nothing holds it and nothing has written it for a long while (review R5, R6)
  if (known(ask(facts, "held", p)) !== false) return "";
  const age = ask(facts, "fileAge", p);
  if (!Number.isFinite(age) || age < WORK_CHECK_QUIET_MS) return "";
  return id ? "waits on a job that already ended" : `waits on a file nothing writes any more ("${label(path.basename(p), 60)}")`;
}

// One pass. mem: the last pass's {life: {<agent id>: {life, since}}, dead: {<row id>: first seen dead}} (the watcher's
// own file). Answers the stuck rows (key: the row id, title: why, detail: its reason) and the new mem.
export function workCheck(box, facts, mem, now = Date.now()) {
  const was = isObj(mem) ? mem : {}, wasLife = isObj(was.life) ? was.life : {}, wasDead = isObj(was.dead) ? was.dead : {};
  const rows = [], life = {}, dead = {};
  for (const a of [...(box.agents || []), ...(box.young || [])]) {
    if (!sameRun(a) || !ID_RE.test(String(a.id || ""))) continue;
    // every live agent's last sign of life, and since when it has been that (review R3: a time per agent, any cadence)
    let idle = false;
    if (!a.task) {
      const l = lifeOf(box, a, facts), m = isObj(wasLife[a.id]) ? wasLife[a.id] : null;
      const same = m && +m.life === l;
      life[a.id] = {life: l, since: same ? +m.since || now : now};
      idle = !!same && now - (+m.since || now) >= WORK_CHECK_IDLE_MS;
    }
    const d = deadNow(box, a, facts);
    if (d) dead[a.id] = +wasDead[a.id] > 0 ? +wasDead[a.id] : now;
    if (!judged(a, now) || rows.length >= WORK_CHECK_ROWS_MAX) continue;
    // 1. a dead process, seen on two passes (review R4: the reconcile ends most of them first)
    if (d && now - dead[a.id] >= WORK_CHECK_DEAD_MS) { rows.push({key: a.id, title: d, detail: "dead"}); continue; }
    // 2. a wait on something already ended
    const w = endedWait(box, a, facts, now);
    if (w) { rows.push({key: a.id, title: w, detail: "ended-wait"}); continue; }
    if (a.task && !a.task.service && a.task.type !== "monitor") {
      // 3. past its own deadline (to-do #1054)
      const dl = deadlineOf(a.task.cmd), ran = now - (+a.startedAt || now);
      if (dl && ran >= dl + WORK_CHECK_DEADLINE_SLACK_MS) { rows.push({key: a.id, title: `still running ${min(ran)} min, past its own ${min(dl)} min limit`, detail: "deadline"}); continue; }
      // 4. hung for hours: no new output and no work (a wait is quiet by design and never hung)
      const quiet = now - jobLife(a);
      if (!jobWaitOn(box, a) && quiet >= WORK_CHECK_HUNG_MS && !(+a.seenAt >= jobLife(a))) { rows.push({key: a.id, title: `no output and no work for ${Math.floor(quiet / 3600000)} h`, detail: "hung"}); continue; }
    }
    // 5. an agent that has not moved since the last check and has no live child (a job or helper of its own: it waits on
    // that, to-do #1054), and does not wait on his OK (his move). The silent stall no longer wakes Claude by itself: this is
    // the one line (server.mjs stallRows sends only permission stalls).
    if (idle && !waitsOnUser(a, now) && !liveChildOf(box, a)) rows.push({key: a.id, title: `has not moved since the last check (nothing for ${min(now - life[a.id].life)} min)`, detail: "idle"});
  }
  return {rows, mem: {at: now, life, dead}};
}

// Who started a row, in words for the line (review R7: the registered AI session, from the server).
export function startedBy(box, a, mainSession = "") {
  const all = [...(box.agents || []), ...(box.young || [])];
  const mine = s => !!mainSession && s === mainSession;
  if (a.parent && ID_RE.test(String(a.parent))) {
    const p = all.find(x => x.id === a.parent || x.aka === a.parent);
    return `${p && mine(p.session) ? "your agent" : "agent"} ${a.parent} "${agentsLabelOf(box, a.parent) || a.parent}"`;
  }
  return mine(a.session) ? "you" : "another session";
}

// The bridge applies a pass's rows to agents.json: each stuck live row gets (or keeps) its mark; a mark the pass did not
// name again goes. Fresh (one watcher line): a row new to the marks, or with a new reason (review R2: never for new words
// alone, an idle agent's minutes change every pass). Answers {out: {<id>: 1} (the scheduler's `rows` map), fresh: [{id,
// work, label, why, by}], changed (save)}.
export function workCheckApply(box, rows, now = Date.now(), {mainSession = ""} = {}) {
  const all = [...(box.agents || []), ...(box.young || [])];
  const out = {}, fresh = [], named = new Set();
  let changed = false;
  for (const r of rows || []) {
    const a = all.find(x => x.id === r.key);
    if (!a || !sameRun(a)) continue;
    const why = cleanText(r.title, 200, true), reason = WORK_CHECK_REASONS.includes(r.detail) ? r.detail : "dead";
    if (!why) continue;
    named.add(a.id); out[a.id] = 1; changed = true;
    if (a.check && a.check.reason === reason) {
      if (a.check.why !== why) a.rev = ++box.last;
      a.check = {...a.check, why, at: now};
      continue;
    }
    a.check = {reason, why, since: now, at: now}; a.rev = ++box.last;
    fresh.push({id: a.id, work: a.task ? "job" : "agent", label: agentsLabelOf(box, a.id) || a.id, why, reason, by: startedBy(box, a, mainSession)});
  }
  for (const a of all) if (a.check && !named.has(a.id)) { delete a.check; a.rev = ++box.last; changed = true; }
  return {out, fresh, changed};
}

// The ONE watcher line for a stuck row, from its fields: the id, the kind word, the label (no double quotes), the reason
// (the check's own words), who started it and the action to take (to-do #1054).
export function workCheckLine(n) {
  const id = ID_RE.test(String(n.id || "")) ? String(n.id) : "?";
  const act = WORK_CHECK_ACTION[n.reason] || (n.work === "job" ? "stop it" : "answer it");
  return `WORK CHECK ${n.work === "job" ? "job" : "agent"} ${id} "${label(n.label)}": ${cleanText(n.why, 200, true)} (started by ${cleanText(n.by, 120, true)}); action: ${act}`;
}

// The ISO week of a time, "2026-W51" (UTC).
export function weekOf(t) {
  const d = new Date(t); const day = (d.getUTCDay() + 6) % 7;
  const th = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const y = th.getUTCFullYear(), first = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((th - first) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}
// Wakes per week (to-do #1054, "so we can see the rate"): mem {weeks: {<week>: {wakes, real, false}}, woke: {<row id>:
// {reason, at, week}}}. A row named with a new reason is one wake (the bridge sends one line). When its mark goes: the
// row ended (stopped, failed, done, or gone from Work) → real (the work did need ending or redoing); the row is still
// running → false (it went on by itself). A mark replaced by another reason counts as neither (the new one is a wake).
export function workCheckWakes(mem, box, rows, now = Date.now()) {
  const was = isObj(mem) && isObj(mem.woke) ? mem.woke : {}, weeks = {};
  for (const [k, v] of Object.entries(isObj(mem) && isObj(mem.weeks) ? mem.weeks : {})) if (isObj(v)) weeks[k] = {wakes: +v.wakes || 0, real: +v.real || 0, false: +v.false || 0};
  const tally = k => weeks[k] || (weeks[k] = {wakes: 0, real: 0, false: 0});
  const named = new Map((rows || []).map(r => [String(r.key), String(r.detail || "")]));
  const all = [...(box && box.agents || []), ...(box && box.young || [])];
  const woke = {};
  for (const [id, w] of Object.entries(was)) {
    if (!isObj(w)) continue;
    if (named.get(id) === w.reason) { woke[id] = w; continue; }
    if (named.has(id)) continue; // a new reason: the new wake below
    const a = all.find(x => x.id === id);
    tally(String(w.week || weekOf(+w.at || now)))[!a || !sameRun(a) ? "real" : "false"]++;
  }
  for (const [id, reason] of named) if (!woke[id]) { woke[id] = {reason, at: now, week: weekOf(now)}; tally(weekOf(now)).wakes++; }
  const keep = Object.keys(weeks).sort().slice(-WORK_CHECK_WEEKS);
  return {weeks: Object.fromEntries(keep.map(k => [k, weeks[k]])), woke};
}
