// views/work-order.mjs: the Plan tab's Up next and Later (story #399), in words. A pure function of what GET /v1/stories
// serves as `work` (bridge/queue.mjs workOrderServed: the order itself is the bridge's, the one QUEUE READY and the Stop
// hook read); the board (Bridge/Types/WorkOrder.js, by FFI) draws what this answers and builds no words of its own.
import {notBeforeText} from "./todos.mjs";

const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const str = v => typeof v === "string" ? v : v == null ? "" : String(v);
// "owner/repo#12" → "repo#12"
export const shortRef = ref => { const s = str(ref), i = s.lastIndexOf("/"); return i >= 0 ? s.slice(i + 1) : s; };
const PRIO = {high: "High priority", normal: "Normal priority", low: "Low priority"};
const AGENT_STATE = {running: "Working now", waiting: "Waiting on an answer", paused: "Paused"};
// A Later row's state word: a story with an open blocker is Blocked (as in the story list); the owner's mark, his go.
const laterWord = x => (x.waits || []).some(w => isObj(w) && w.owner) ? "Waits for your go" : x.kind === "story" && (x.waits || []).some(w => isObj(w) && w.story != null) ? "Blocked" : "Waiting";

function agoText(ms, now) {
  const m = Math.max(0, Math.round((now - ms) / 60000));
  return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.floor(m / 60) + " h ago" : Math.floor(m / 1440) + " d ago";
}

// One wait in one short line: what it waits on and until when ("Starts Dec 24 10:12", "After to-do #12 Fix CI is done").
export function waitWords(w, now = Date.now(), zone = undefined) {
  if (!isObj(w)) return null;
  if (w.notBefore != null) return "Starts " + notBeforeText(+w.notBefore || 0, now, zone);
  if (w.todo != null) return "After to-do #" + w.todo + " is done" + (w.title ? ": " + str(w.title) : "");
  if (w.story != null) return "After story " + shortRef(w.story) + " is closed" + (w.title ? ": " + str(w.title) : "");
  if (w.agent != null) return w.problem ? "Waits on agent " + str(w.label || w.agent) + " (" + str(w.problem) + "): someone needs to look at it" : "After agent " + str(w.label || w.agent) + " finishes";
  if (w.change != null) return w.problem ? "Waits on " + str(w.label || w.change) + " (" + str(w.problem) + "): someone needs to look at it" : "After " + str(w.label || w.change) + " merges";
  if (w.owner) return "Waits for your go";
  if (w.label) return "Waits until " + str(w.label) + " is lifted";
  return null;
}

const kindRow = (x, now) => {
  if (x.kind === "agent") {
    const bits = [+x.since > 0 ? "started " + agoText(+x.since, now) : "", x.story ? "story " + shortRef(x.story) : "", Array.isArray(x.todos) && x.todos.length ? "to-do " + x.todos.map(n => "#" + n).join(", ") : ""];
    return {key: "agent:" + str(x.id), kind: "agent", title: str(x.title || x.id), tag: "Worker", ref: "", todo: 0, prio: "", level: "",
      state: AGENT_STATE[x.state] || "Working now", about: bits.filter(Boolean).join(" · ")};
  }
  if (x.kind === "todo") return {key: "todo:" + str(x.id), kind: "todo", title: str(x.title), tag: "To-do #" + str(x.id), ref: str(x.story || ""), todo: Number.isInteger(x.id) ? x.id : +x.id || 0,
    prio: PRIO[x.priority] || PRIO.normal, level: PRIO[x.priority] ? x.priority : "normal", state: "", about: x.story ? "story " + shortRef(x.story) : ""};
  if (x.kind === "story") return {key: "story:" + str(x.ref), kind: "story", title: str(x.title), tag: "Story " + shortRef(x.ref), ref: str(x.ref), todo: 0,
    prio: "", level: "", state: "", about: ""};
  return null;
};

/** {has, running: [Row], next: [Row], later: [Row]}; Row: {key, kind ("agent"|"todo"|"story"), n ("1", "2", …; "" in
 *  Later), title, tag ("Worker" | "To-do #12" | "Story repo#3"), ref (a story to open, ""), todo (a to-do id, 0), prio,
 *  level (a to-do's priority, "high" | "normal" | "low", for the board's drag, to-do #2496; "" on other rows),
 *  state (a Later row's word), about, waits: [line]}. A story's priority is its place in the story order: the board's. Running and next share one count: running are 1..k, the ready ones go on. */
export function workOrderView(j, now = Date.now(), zone = undefined) {
  const out = {has: false, running: [], next: [], later: []};
  if (!isObj(j)) return out;
  const list = k => Array.isArray(j[k]) ? j[k].filter(isObj) : [];
  let n = 0;
  const rowOf = (x, numbered) => {
    const r = kindRow(x, now);
    if (!r) return null;
    const state = numbered || r.kind === "agent" ? r.state : laterWord(x);
    const waits = (Array.isArray(x.waits) ? x.waits : []).map(w => waitWords(w, now, zone)).filter(w => w && w !== state); // a line that only repeats the state word is left out
    return {...r, n: numbered ? String(++n) : "", waits, state};
  };
  out.running = list("running").map(x => rowOf(x, true)).filter(Boolean);
  out.next = list("next").map(x => rowOf(x, true)).filter(Boolean);
  out.later = list("later").map(x => rowOf(x, false)).filter(Boolean);
  out.has = true;
  return out;
}
