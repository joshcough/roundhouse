// views/todos.mjs: how the To do rows are ordered, which tab each one is on, and its tag, hand actions and status chip
// (thin bridge, audit M2). Pure functions of what GET /v1/todos serves for a row, so the board (Bridge/Types/Todo.js, by
// FFI) makes them itself, and the bridge (bridge/todos.mjs todosView) uses the same functions for the clients that still
// read the served `tag`, `actions`, `ord`, `tab`, `status`, `depth` and the served order (the CLI's --todo-list, the
// terminal board, the app's Siri count and the legacy Swift panels: docs/plans/2026-12-22-thin-m2-todo-views.md).
// The bridge keeps `turn` (whose move it is: push, the badge and the queue read it), `blocked`, the waits and the chips.

// --- the tag (convention audit B1): the small source word on a row

export const TODO_SOURCE_TAGS = {quick: "Quick", issue: "Issue", plan: "Plan", ci: "CI", review: "Review", question: "Question"};
/** A row's tag: Jira for a Jira issue, Follow-up for an answered question's follow-up (to-do #1052), else its source's. */
export const todoTag = r => r.source === "issue" && String(r.ext || "").startsWith("issue:jira:") ? "Jira" : r.followUpOf && (r.source || "quick") === "quick" ? "Follow-up" : TODO_SOURCE_TAGS[r.source || "quick"] || "Unknown";

// --- the tab (convention audit B1/B2; to-do #179; lanes): from whose move it is

export const TODO_TABS = ["forYou", "forClaude", "open", "catchUp", "done"];
/** catchUp (done, unseen), done, forClaude (Claude's move), open (Later) or forYou (his move). `turn` is the bridge's;
 *  a row with none (an older bridge) goes by its kind; a turn or kind this file does not know goes on Later, never his. */
export const todoTab = r => {
  if (r.done) return r.unseen ? "catchUp" : "done";
  switch (r.turn) {
    case "you": return "forYou";
    case "claude": return "forClaude";
    case "later": return "open";
    case undefined: case null: case "": // an older bridge: its own tab when it served one (one this file does not know: Later), else the kind
      if (r.tab) return TODO_TABS.includes(r.tab) ? r.tab : "open";
      return r.kind === "for-claude" ? "forClaude" : r.kind === "for-you" || r.kind === "result" ? "forYou" : "open";
    default: return "open";
  }
};
/** Story #253: a parked row's tag, by whose it stays ("claude" or "you"). */
export const laterTag = home => home === "claude" ? "For Claude" : "For you";

// --- the hand actions (the taps his hand may ask for; the bridge refuses the rest with these same sentences)

export const TODO_HAND_ACTIONS = ["done", "undo", "delete", "foryou", "dismiss", "later", "back", "pause", "resume", "drop"]; // pause / resume / drop: a recurring row only (story #324) // done, undo, foryou refused on an external row (undo of a dismissed one apart); dismiss only on one; later / back (story #253) on any for-you or for-claude row but a question
export const TODO_LATER_KINDS = ["for-you", "for-claude"];
export const TODO_EXTERNAL_SOURCES = ["issue", "plan", "ci", "review"];
const external = f => TODO_EXTERNAL_SOURCES.includes(f.source);
// The facts the rule reads: {id, source, kind, done, later, repeats, paused, notDue, runOf (the recurring row's id or
// null), dismissedAt, ask, repo}. The bridge makes them from a stored row (bridge/todos.mjs handFacts), the board from a
// served one (servedFacts below): the two are the same row at the same moment.
/** From a served row: `repeat` is served on a recurring open row, `notBefore` while its time is ahead or it is paused. */
export const servedFacts = r => ({id: r.id, source: r.source, kind: r.kind, done: !!r.done, later: !r.done && !!r.later, repeats: !r.done && !!r.repeat, paused: !r.done && !!(r.repeat && r.repeat.paused), notDue: !r.done && !!r.repeat && r.notBefore != null, runOf: r.runOf && typeof r.runOf === "object" ? r.runOf.todo : r.runOf || null, dismissedAt: r.dismissedAt || 0, ask: r.ask || "", repo: r.repo});
/** The one check of a hand action: the refusal sentence, or "" when it is allowed. */
export function todoHandRefusal(f, action) {
  if (!TODO_HAND_ACTIONS.includes(action)) return "";
  if (action === "pause" || action === "resume" || action === "drop") return f.repeats ? "" : "#" + f.id + " does not repeat" + (f.runOf ? ": it is a finished run of #" + f.runOf : ""); // story #324
  if (f.runOf && action !== "delete") return "#" + f.id + " is a finished run of #" + f.runOf + ", a record; to run #" + f.runOf + " again now: --todo-not-before " + f.runOf + " none (or Move to ready)"; // story #324: an un-tick would make a twin row
  if (action === "dismiss") return external(f) ? "" : "#" + f.id + " is not from a source (issue, plan, ci); only a source's row is dismissed: mark it done instead";
  if (action === "later" || action === "back") { // story #253: parking moves no outcome, so a source's row may be parked too
    if (f.source === "question") return "#" + f.id + " is a question: answer it (or let it expire); it does not move to Later";
    if (f.source === "review") return "#" + f.id + " is a review comment: tick it (done) to mark it handled";
    if (action === "later" && !TODO_LATER_KINDS.includes(f.kind)) return "#" + f.id + " is " + (f.kind === "open" ? "already in Later" : "a " + f.kind + " row: only a for-you or for-claude row moves to Later");
    return "";
  }
  if (external(f) && action === "undo" && f.dismissedAt) return "";
  if (f.source === "review" && action === "done") return ""; // story #178: his tick on a review row is a dismiss (todosActOne): the same comment never comes back
  if (external(f) && !(f.source === "ci" && action === "delete")) return "#" + f.id + " comes from its " + f.source + " (" + (f.repo || "?") + "); it is done when the " + f.source + " says so, not by hand (dismiss it to hide it until the " + f.source + " reports something new: --todo-dismiss " + f.id + ")";
  if (f.source === "question" && f.ask) return "#" + f.id + " is a question card: answer it in the chat card (or on the row); it leaves the list when the card closes";
  if (!Object.hasOwn(TODO_SOURCE_TAGS, f.source || "quick")) return "#" + f.id + " comes from an unknown source (" + String(f.source).slice(0, 40) + ")";
  return "";
}
/** The hand actions that would change the row now, each one the bridge accepts. */
export function todoActions(f) {
  const now = f.source === "review" ? {done: !f.done, undo: !!f.done} // story #178: one tick box (a dismiss underneath), no second button
    : {done: !f.done && !f.notDue, undo: !!f.done, delete: true, foryou: !f.done && f.kind !== "for-you", dismiss: !f.done, later: !f.done && !f.later && TODO_LATER_KINDS.includes(f.kind), back: !f.done && !!f.later,
      pause: f.repeats && !f.paused, resume: f.paused, drop: f.repeats}; // story #324
  return TODO_HAND_ACTIONS.filter(a => now[a] && !todoHandRefusal(f, a));
}

// --- the status chip (convention audit B1; to-do #179): on every done question row (how it ended), and on a done row
// of any other source while it is in Catch up. tone: ok (his answer or tick), claude (Claude closed it itself), info
// (finished by someone else; nothing missed), miss (the rest).

export const TODO_STATUS_TONES = ["ok", "claude", "info", "miss"];
const QUESTION_STATUS = {answered: ["Answered", "ok"], "timed out": ["Timed out", "miss"], withdrawn: ["Withdrawn", "miss"], closed: ["Closed", "miss"], superseded: ["Superseded", "miss"], "decided by Claude": ["Claude decided", "claude"]};
export function todoStatus(r) {
  if (!r.done) return null;
  const st = (text, tone) => ({text, tone});
  if (r.dismissedAt) return r.source === "review" ? st("Handled", r.dismissedBy === "user" ? "ok" : "claude") : st("Dismissed", r.dismissedBy === "user" ? "ok" : "claude");
  if (r.source === "question") {
    if (r.outcome) return QUESTION_STATUS[r.outcome] ? st(...QUESTION_STATUS[r.outcome]) : st(String(r.outcome), "miss");
    return r.ask || r.doneNote === "answered in the chat" ? st("Answered", "ok") : st("Done", "ok"); // a row ticked before `outcome` existed: a card row was only ever ticked by its answer
  }
  if (!r.unseen) return null;
  switch (r.doneBy) {
    case undefined: case null: case "": return st("Done", "ok");
    case "auto": return st("Auto-closed", "info");
    case "claude": return st("Done by Claude", "info");
    case "source": return r.source === "plan" ? st("Plan done", "info") : r.source === "ci" ? st("CI green", "info") : r.source === "review" ? st("Answered", "info") : st("Issue closed", "info");
    default: return st(String(r.doneBy), "miss");
  }
}

// --- the order: ready open rows (high priority first, then by hand-set order, then newest), then blocked ones by depth
// (then the same), then done ones by newest tick.

const PRIORITY_RANK = {high: 0, low: 2}; // absent or "normal": 1
export const todoPriorityRank = r => r && Object.hasOwn(PRIORITY_RANK, r.priority) ? PRIORITY_RANK[r.priority] : 1;
const waitsOf = r => !r.done && Array.isArray(r.waits) ? r.waits : [];
/** The rows that wait (a Map id → depth): 1 + the deepest to-do it waits on that itself waits; a cycle cannot hang it.
 *  Each row: {id, done?, waits: [{todo?}, ...]} (a served row, or the bridge's own waits before it serves them). A row
 *  outside a cycle gets the same depth however the rows are ordered; inside one, the depths come from the lowest id. */
export function todoDepths(rows) {
  const waits = new Map();
  for (const r of rows) { const w = waitsOf(r); if (w.length) waits.set(r.id, w); }
  const depths = new Map();
  const depth = (id, seen = new Set()) => {
    if (depths.has(id)) return depths.get(id);
    if (seen.has(id)) return 1;
    seen.add(id);
    let d = 1;
    for (const x of waits.get(id) || []) if (x.todo != null && waits.has(x.todo)) d = Math.max(d, 1 + depth(x.todo, seen));
    depths.set(id, d);
    return d;
  };
  for (const id of [...waits.keys()].sort((a, b) => a - b)) depth(id); // lowest id first: a cycle's depths are the same whatever order the rows come in
  return depths;
}
/** The rows in the order drawn (a new array; the rows themselves untouched). */
export function sortTodos(rows) {
  const depths = todoDepths(rows);
  const newest = (a, b) => b.created - a.created || b.id - a.id; // a row with no created (hand-edited): NaN, so by id
  const step = (a, b) => (a.order || Infinity) - (b.order || Infinity) || 0; // rows with an order first, ascending (Infinity - Infinity is NaN: 0)
  const prio = (a, b) => todoPriorityRank(a) - todoPriorityRank(b); // high, normal, low
  const open = rows.filter(r => !r.done);
  const ready = open.filter(r => !depths.has(r.id)).sort((a, b) => prio(a, b) || step(a, b) || newest(a, b));
  const blocked = open.filter(r => depths.has(r.id)).sort((a, b) => depths.get(a.id) - depths.get(b.id) || prio(a, b) || step(a, b) || newest(a, b));
  const done = rows.filter(r => r.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0) || b.id - a.id);
  return [...ready, ...blocked, ...done];
}

// --- the time words in the chips (to-do #2167; thin bridge M5). A time is drawn in a time zone: the bridge serves its
// chips, a wait's label and a run's words in the Mac's zone (no zone: the process's own) for the CLI and the legacy
// Swift panels; the board makes them at draw time in the device's (no zone in the browser: the device's own), so on an
// iPad in another zone a start time reads by the iPad's clock. `zone`: an IANA name (tests; "Asia/Manila"), else local.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const p2 = n => String(n).padStart(2, "0");
const ZONED = new Map();
function partsIn(ms, zone) {
  const d = new Date(+ms);
  if (!zone) return {y: d.getFullYear(), mo: d.getMonth(), day: d.getDate(), h: d.getHours(), mi: d.getMinutes()};
  if (!ZONED.has(zone)) ZONED.set(zone, new Intl.DateTimeFormat("en-US", {timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23"}));
  const o = {};
  for (const x of ZONED.get(zone).formatToParts(d)) o[x.type] = x.value;
  return {y: +o.year, mo: +o.month - 1, day: +o.day, h: +o.hour % 24, mi: +o.minute};
}
/** "Dec 14 21:00" (the year too when it is not this year's), in `zone`. */
export function notBeforeText(ms, now = Date.now(), zone = undefined) {
  const a = partsIn(ms, zone);
  return MONTHS[a.mo] + " " + a.day + (a.y !== partsIn(now, zone).y ? " " + a.y : "") + " " + p2(a.h) + ":" + p2(a.mi);
}
/** A recurring row's chip ({text, next?, due?, paused?} as served): "daily 07:00 · next Dec 19 07:00" | "· due since …" |
 *  "· paused" | "· due now" (no time: moved to ready by hand). The schedule's own words (`text`) are the bridge's. */
export const todoRepeatText = (rp, now = Date.now(), zone = undefined) => rp.text + " · " + (rp.paused ? "paused" : rp.next ? "next " + notBeforeText(rp.next, now, zone) : rp.due ? "due since " + notBeforeText(rp.due, now, zone) : "due now");
/** A start time's chip and its wait's label: "from Dec 14 21:00"; on a recurring row "next …" or "paused". */
export const startText = (ms, repeats, paused, now = Date.now(), zone = undefined) => repeats ? (paused ? "paused" : "next " + notBeforeText(ms, now, zone)) : "from " + notBeforeText(ms, now, zone);
/** "Jan 10" (the year too when it is not this year's; the time too when it is today's), in `zone`: a closed row's date. */
export function dayText(ms, now = Date.now(), zone = undefined) {
  const a = partsIn(ms, zone), b = partsIn(now, zone);
  if (a.y === b.y && a.mo === b.mo && a.day === b.day) return p2(a.h) + ":" + p2(a.mi);
  return MONTHS[a.mo] + " " + a.day + (a.y !== b.y ? " " + a.y : "");
}

// --- why a row waits (to-do #2195): the words on a blocked row, closed (`short`, one line) and opened (`lines`, one per
// wait, each with where a tap jumps). From the served `waits`: {notBefore}, {todo, title}, {agent, label, problem?},
// {change, label (its ref), problem?}; a change's title is never served on the row (the privacy rule), so the board
// passes its changes ({id, ref, title}) and `one`, its word for one change ("PR"). `dated`: it waits on a date only
// (the board draws those under Scheduled, not Blocked). null for a row that waits on nothing.
// `parts` (to-do #2204): `short` in pieces, each wait with the words before it ({sep, text}; joined they are `short`), so
// the board can count the waits a cut line did not show ("+2 more").
/** {dated, until (the latest date's ms, 0: none), short, parts: [{sep, text}], lines: [{text, target ("todo:3" | "agent:x" | "change:y" | ""), warn}]}, or null. */
export function blockedWhy(r, {now = Date.now(), zone = undefined, changes = [], one = "Change"} = {}) {
  const ws = !r || r.done || !Array.isArray(r.waits) ? [] : r.waits.filter(w => w && typeof w === "object");
  if (!ws.length) return null;
  const noun = String(one || "Change");
  const problem = w => w.problem ? String(w.problem) : "";
  const change = id => (Array.isArray(changes) ? changes : []).find(c => c && c.id === id);
  const changeRef = w => { const c = change(w.change); return noun + " " + ((c && c.ref) || w.label || w.change); };
  const times = ws.filter(w => w.notBefore != null).map(w => +w.notBefore || 0);
  const rows = ws.filter(w => w.todo != null), agents = ws.filter(w => w.todo == null && w.agent != null);
  const chs = ws.filter(w => w.todo == null && w.agent == null && w.change != null);
  const other = ws.filter(w => w.notBefore == null && w.todo == null && w.agent == null && w.change == null && w.label);
  const lines = [
    ...rows.map(w => ({text: "Waits on #" + w.todo + (w.title ? " " + w.title : ""), target: "todo:" + w.todo, warn: false})),
    ...chs.map(w => { const c = change(w.change); return {text: "Waits on " + changeRef(w) + (c && c.title ? " " + c.title : "") + (problem(w) ? " · " + problem(w) : ""), target: "change:" + w.change, warn: !!problem(w)}; }),
    ...agents.map(w => ({text: "Waits on agent " + (w.label || w.agent) + (problem(w) ? " · " + problem(w) : ""), target: "agent:" + w.agent, warn: !!problem(w)})),
    ...other.map(w => ({text: "Waits on " + w.label, target: "", warn: false})),
    ...times.map(ms => ({text: "Waits until " + notBeforeText(ms, now, zone), target: "", warn: false})),
  ];
  const tail = w => problem(w) ? " (" + problem(w) + ")" : "";
  const on = [
    ...rows.map(w => "#" + w.todo + (w.title ? " " + w.title : "")), // UI review: the titles too, as far as the line goes
    ...chs.map(w => changeRef(w) + tail(w)),
    ...agents.map(w => "agent " + (w.label || w.agent) + tail(w)),
    ...other.map(w => w.label),
  ];
  const until = times.length ? dayText(Math.max(...times), now, zone) : "";
  const parts = on.length ? [...on.map((text, i) => ({sep: i ? ", " : "Waits on ", text})), ...(until ? [{sep: " · ", text: "until " + until}] : [])] : [{sep: "Waits until ", text: until}];
  const short = parts.map(p => p.sep + p.text).join("");
  return {dated: !on.length, until: times.length ? Math.max(...times) : 0, short, parts, lines};
}

/** A finished run of a recurring row (story #324): "Run 3 · Dec 19 07:12", at when it was ticked. */
export const runText = (n, at, now = Date.now(), zone = undefined) => "Run " + (+n || 0) + " · " + notBeforeText(+at || 0, now, zone);
