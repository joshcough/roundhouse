// views/parts.mjs: how a job in parts reads (story #460; the bridge stores the parts and ticks them, bridge/todo-job-parts.mjs).
// Pure functions of what GET /v1/todos serves for a row (`parts`), so the board (Bridge/Types/Todo.js, by FFI) and any
// other client word them the same way. A state is never colour alone: every part has its word.

// One part's state: done, running (a worker on it), merge (its worker finished, its PR waits to merge), problem (its
// worker failed, stopped or ended without proof), parked (not doing it now), waiting (not started).
export function jobPartState(p) {
  if (!p || typeof p !== "object") return "waiting";
  if (p.done) return "done";
  if (p.parked) return "parked";
  if (!p.agent) return "waiting";
  if (p.st === "failed" || p.st === "stopped" || p.st === "reported") return "problem";
  if (p.st === "done") return "merge";
  return "running";
}

const WORDS = {done: "Done", running: "Running", merge: "Waiting to merge", problem: "Needs a look", parked: "Parked", waiting: "Not started"};
const TONES = {done: "ok", running: "accent", merge: "accent", problem: "warn", parked: "dim", waiting: "plain"};
const MARKS = {done: "✓", running: "●", merge: "●", problem: "!", parked: "–", waiting: "○"};

// "#12" from a Changes row id ("o/r#12", "group/proj!7"); the id itself when it has no number.
export const prRef = id => { const m = /[!#]\d+$/.exec(String(id || "")); return m ? m[0] : String(id || ""); };

// A part as drawn: {n, title, state, word, tone, mark, worker, agent, pr, url, note}. `pr` "PR #12" ("" with none); `url` only an
// http(s) link; `worker` the worker's label ("" with none); `note` how it was ticked ("" while open).
export function jobPartView(p) {
  const state = jobPartState(p);
  const url = /^https?:\/\//.test(String(p && p.url || "")) ? String(p.url) : "";
  const pr = p && p.change ? (/!\d+$/.test(p.change) ? "MR " : "PR ") + prRef(p.change) : "";
  return {n: +(p && p.n) || 0, title: String(p && p.title || ""), state, word: WORDS[state], tone: TONES[state], mark: MARKS[state],
    worker: String(p && (p.label || p.agent) || ""), agent: String(p && p.agent || ""), pr, url, note: p && p.done ? String(p.doneNote || "") : ""};
}

// "2 of 5 done · 1 running · 1 parked" (zero counts left out; "running" counts the merge and problem parts too, a worker
// is on each). "" for no parts.
export function jobPartsSummary(parts) {
  const ps = Array.isArray(parts) ? parts : [];
  if (!ps.length) return "";
  const n = s => ps.filter(p => jobPartState(p) === s).length;
  const on = n("running") + n("merge") + n("problem"), parked = n("parked");
  return [n("done") + " of " + ps.length + " done", on ? on + " running" : "", parked ? parked + " parked" : ""].filter(Boolean).join(" · ");
}

// Whether the row's card stays under Working (AC2, AC4): it is open, its job has started (a part done, or a worker on
// one), and a part it is doing now is still open. Every open part parked: it leaves Working (doing only one part of a
// job is then not confusing) and stays in To do.
export function jobPartsWorking(row) {
  if (!row || row.done || !Array.isArray(row.parts) || !row.parts.length) return false;
  const st = row.parts.map(jobPartState);
  const started = st.some(s => s !== "waiting" && s !== "parked");
  return started && st.some(s => s === "running" || s === "merge" || s === "problem" || s === "waiting");
}
