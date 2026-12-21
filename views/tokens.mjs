// views/tokens.mjs: the token report's words (thin bridge, audit M11). The bridge counts (bridge/tokens.mjs) and serves
// each part and item by its id; the names, the parts' help and the method's sentences are made here, so the board
// (Bridge/Types/Tokens.js, by FFI) and the CLI (tools/token-report.mjs) say the same thing. An id with no words here
// shows as the id.
const PART_WORDS = {
  main: {label: "Main session", help: "The one Claude session you talk to (the coordinator): it answers you, relays for workers and runs bridge commands."},
  workers: {label: "Workers", help: "Background agents that do the jobs: write code, fix bugs, research, write plans."},
  reviewers: {label: "Reviewers", help: "Agents that check a worker's code, plan or screen before it lands."},
  watchers: {label: "Watchers", help: "Main-session turns woken by a bridge line when you did not write anything."},
};
const BRIDGE_ONLY = "Calls that only ran bridge commands (step ticks, receipts)";
const POLL = "Warm-wait check-ins: calls that only waited again on a running command or helper";
const REBUILD_IDLE = "Cache rebuilt after going idle (5+ min pause)", REBUILD_WAIT = "Cache rebuilt after a slow command or wait (5+ min)";
const ITEM_LABELS = {
  "main.answer": "Answering you: calls in your turns that do work",
  "main.relay": "Relaying in your turns: calls that only ran bridge commands, the watcher or a wait",
  "main.reports": "Relaying: reading worker reports and waits",
  "main.jobs": "Background commands finishing",
  "main.start": "Session start and compactions",
  "main.other": "Other main-session work",
  "main.plain": "Sessions that never ran Roundhouse",
  "workers.build": "Building",
  "workers.fix": "Fixing bugs",
  "workers.test": "Testing",
  "workers.docs": "Docs",
  "workers.research": "Research",
  "workers.other": "Other jobs",
  "workers.plan": "Writing plans",
  "workers.extra": "Helpers a worker started",
  "workers.chat": "The bridge's own chat helper",
  "workers.cli": BRIDGE_ONLY,
  "workers.poll": POLL,
  "workers.rebuild-idle": REBUILD_IDLE,
  "workers.rebuild-wait": REBUILD_WAIT,
  "reviewers.code": "Code review, first round",
  "reviewers.rounds": "Extra review rounds",
  "reviewers.plan": "Plan reviews",
  "reviewers.ui": "UI reviews",
  "reviewers.cli": BRIDGE_ONLY,
  "reviewers.poll": POLL,
  "reviewers.rebuild-idle": REBUILD_IDLE,
  "reviewers.rebuild-wait": REBUILD_WAIT,
  "watchers.ready": "Ready to-dos (TODO READY, QUEUE READY)",
  "watchers.idle": "Idle and stalled work (TODO IDLE, STALLED)",
  "watchers.workcheck": "Work check (WORK CHECK)",
  "watchers.peer": "Messages from another bridge (PEER MSG)",
  "watchers.upkeep": "Watcher restarts (when its wait runs out)",
};
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export const itemLabel = id => own(ITEM_LABELS, id) ? ITEM_LABELS[id] : id;
export const partLabel = id => own(PART_WORDS, id) ? PART_WORDS[id].label : id;
export const partHelp = id => own(PART_WORDS, id) ? PART_WORDS[id].help : "";
export const itemIds = () => Object.keys(ITEM_LABELS);

export const METHOD = {
  measured: [
    "Tokens of every API call, from the usage Claude Code records in this profile's transcripts (input, cache writes, cache reads, output).",
    "Cost: those tokens at list prices per model (bridge/token-prices.json).",
    "Which session or agent made each call, which tools each call ran, the pause before it and how much cache it rewrote.",
  ],
  estimated: [
    "Which wake a main-session call belongs to: the last message or line before it (a long turn may also finish earlier work).",
    "Whether an agent is a worker, a reviewer or a plan writer, and its kind of job: from the words of its description.",
    "How much of each item is overhead: the low, best and high estimates weigh the coordinator's answering, rebuilds and helpers differently.",
  ],
};
export const methodMeasured = () => METHOD.measured;
export const methodEstimated = () => METHOD.estimated;

/** A served report with its words put in (a word the report already has, from an older bridge, is kept). */
export function wordedReport(r) {
  if (!r || !Array.isArray(r.parts)) return r;
  const m = r.method || {};
  return {...r,
    parts: r.parts.map(p => ({...p, label: p.label || partLabel(p.id), help: p.help || partHelp(p.id), items: (p.items || []).map(i => ({...i, label: i.label || itemLabel(i.id)}))})),
    method: {measured: (m.measured || []).length ? m.measured : METHOD.measured, estimated: (m.estimated || []).length ? m.estimated : METHOD.estimated}};
}
