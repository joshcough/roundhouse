// bridge/workcheck.mjs — the Work check (story #170, docs/plans/2026-12-16-work-check.md): every 10 minutes the "work"
// watcher (bridge/watchers.mjs WATCHER_TABLE, tools/watch-work.mjs) judges each row in Now and names the stuck ones.
// Plain code, no AI. Pure: every fact about the machine is handed in.
//   workCheck(box, facts, mem, now)              → {rows: [{key: <row id>, title: <why>, detail: <reason>}], mem}
//   workCheckApply(box, rows, now, {mainSession}) → {out, fresh, changed}   (the bridge, after the pass)
//   workCheckLine(n)                             → 'WORK CHECK job <id> "<label>": <why> (started by ...)'
// Reasons: "dead" (a dead process), "ended-wait" (a wait on something already ended), "idle" (an agent that has not
// moved). A stuck row carries `check: {reason, why, since, at}` (store and served); agentShow says "Stuck: <why>" while
// it is fresh. One watcher line per row per reason (like STALLED): a pass that finds nothing new adds nothing, so a quiet
// Work column costs no tokens.
import path from "node:path";
import {timerEndOf, sameRun, lifeOf, cleanText, agentsLabelOf, AGENT_FINISHED_STATES, AGENT_STUCK_MS} from "./agents.mjs";
import {taskOutputOf} from "../tools/job-label.mjs";
export {checkNow, WORK_CHECK_FRESH_MS} from "./agents.mjs"; // the mark is said on the row while fresh (agents.mjs agentShow)

export const WORK_CHECK_GRACE_MS = 10 * 60 * 1000; // a row younger than this is not judged
export const WORK_CHECK_ENDED_MS = 2 * 60 * 1000; // a job ended at least this long ago: a line it wrote before its end has ended its waiter
export const WORK_CHECK_DEAD_MS = 2 * 60 * 1000; // dead on two passes this far apart (the reconcile ends most such rows in a minute)
export const WORK_CHECK_IDLE_MS = 9 * 60 * 1000; // an agent's last sign of life unchanged this long, over at least two passes
export const WORK_CHECK_QUIET_MS = AGENT_STUCK_MS; // a file nothing holds and nothing changed this long: its writer is gone
export const WORK_CHECK_ROWS_MAX = 20; // bridge/watchers.mjs WATCHER_ROWS_MAX
export const WORK_CHECK_REASONS = ["dead", "ended-wait", "idle"];
const ROW_KEY = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,99}$/;
const ID_RE = /^[\w.:-]{1,64}$/;

const finished = a => AGENT_FINISHED_STATES.includes(a && a.state);
const label = (s, n = 80) => cleanText(s, n, true).replace(/["“”{}]/g, "'");
const min = ms => Math.max(1, Math.round(ms / 60000));
const known = v => v === true || v === false ? v : null;
const ask = (facts, k, x) => facts && typeof facts[k] === "function" && x != null && x !== "" ? facts[k](x) : null;
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);

// A wait loop's file: the absolute path a loop (`until` / `while`) tests, e.g. `until grep -q DONE <dir>/tasks/b1.output;
// do sleep 5; done`, `until [ -s <file> ]`, `while ! test -f <file>`. A task output file anywhere in the loop wins.
// "" when the command is no such loop (a path in a shell variable is unknown: "").
const LOOP = /(?:^|[\s;&|(])(?:until|while)\s/;
const TASK_FILE = /["']?(\/\S*\/tasks\/[\w-]{1,64}\.output)\b/;
const TESTED = /(?:\bgrep\b[^;|&]*?\s|\[\s+!?\s*-[sfe]\s+|\btest\s+!?\s*-[sfe]\s+)["']?(\/[^\s"';|&)]+)/;
export function waitedOutputOf(cmd) {
  const c = String(cmd || "");
  if (!LOOP.test(c)) return "";
  const m = TASK_FILE.exec(c) || TESTED.exec(c);
  return m ? m[1] : "";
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
    // 3. an agent that has not moved since the last check: not one waiting on his OK (his move), not one already
    // stalled silent (that has its own STALLED line, review R3b)
    if (idle && !waitsOnUser(a, now) && !a.stall) rows.push({key: a.id, title: `has not moved since the last check (nothing for ${min(now - life[a.id].life)} min)`, detail: "idle"});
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
    fresh.push({id: a.id, work: a.task ? "job" : "agent", label: agentsLabelOf(box, a.id) || a.id, why, by: startedBy(box, a, mainSession)});
  }
  for (const a of all) if (a.check && !named.has(a.id)) { delete a.check; a.rev = ++box.last; changed = true; }
  return {out, fresh, changed};
}

// The ONE watcher line for a stuck row, from its fields: the id, the kind word, the label (no double quotes), the reason
// (the check's own words) and who started it.
export function workCheckLine(n) {
  const id = ID_RE.test(String(n.id || "")) ? String(n.id) : "?";
  return `WORK CHECK ${n.work === "job" ? "job" : "agent"} ${id} "${label(n.label)}": ${cleanText(n.why, 200, true)} (started by ${cleanText(n.by, 120, true)})`;
}
