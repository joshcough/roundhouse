// bridge/queue.mjs — QUEUE READY (to-do #75, msg 200: "any time the last item comes out of the work column, then you
// could look"). The bridge wakes the main session when a worker slot frees up and ready for-claude to-dos are waiting, so
// the AI never has to remember to check its own queue.
//   - a drop: the count of live workers (agents.json rows that are agents, not jobs or services, not a worker's own
//     helpers, state running / waiting / paused) goes DOWN and ends under the limit (the coordinator config's `## Limits`
//     `- workers: N`, else QUEUE_LIMIT_DEFAULT). One line per drop: the next check sees the new count as the old one, so
//     a repeated settle never repeats it.
//   - the grace (to-do #221): a drop is said QUEUE_GRACE_MS later, not at once, and only if a slot is still free and rows
//     are still ready then. A worker's report reaches the coordinator as its slot frees, and the coordinator starts the
//     next rows from that report; a line said at once named those rows after their workers had started (#213, #218).
//   - the reminder: no worker live, ready rows waiting, and nothing has happened for QUEUE_REMIND_MS (no worker, no new
//     ready rows, no line): one more line, then again after another QUEUE_REMIND_MS.
//   - a raise (to-do #1952): the limit went up since the last check (a pacing rule changed, the pause lifted) with a slot
//     free and rows ready: one line for the new slots.
//   - the idle wake (#1421: the coordinator sat idle 2 h 25 min with a free slot and ready stories, the old reminder held
//     off by a dead row that still counted as a worker): the main thread's last hook was its Stop QUEUE_IDLE_MS ago, a
//     slot is free and work is ready. Once per idle stretch (a stretch starts at that Stop); the same list is not said
//     again for QUEUE_REPEAT_MS (a list the coordinator chose to leave is not news every turn). An empty queue: nothing.
// Ready work is the ready for-claude to-dos (queueReadyRows) and the ready stories with an open criterion that does not
// need the owner (queueReadyStories). The row WAKES the classic watcher (tools/ear-core.mjs WAKE_KINDS).
// The server adds the line as a terminal row of kind "queueready" (the bridge's own: never owed, never an outage);
// tools/term-watch.sh and tools/ear-core.mjs print it as `QUEUE READY: #12 Title (high); #9 Other (normal)`.
// Pure: no reads, no writes, no clock (the server passes now and the loaded stores).
import {todoReady, todoPriorityRank, todoTurn, todoWaits, todoStarted} from "./todos.mjs";
import {liveWorkerRows} from "./agents.mjs";
import {OWNER_ONLY_AC, claudeOpen} from "../tools/stories-format.mjs";

export const QUEUE_LIMIT_DEFAULT = 3;
export const QUEUE_TOP = 3;
export const QUEUE_REMIND_MS = 3600 * 1000;
export const QUEUE_GRACE_MS = 3 * 60 * 1000;
export const QUEUE_IDLE_MS = 10 * 60 * 1000; // the coordinator's main thread ended its turn this long ago: idle
export const QUEUE_REPEAT_MS = 3 * 3600 * 1000; // the same ready list is said again after this long at most once
export const QUEUE_IDS_MAX = 20; // the ready rows a line names (stored on the row as `queue`; the text shows QUEUE_TOP)
export const QUEUE_TITLE_MAX = 100;

// Live workers: agents.mjs liveWorkerRows, the rule the Work tab's "Now · N agents" counts by too.
const liveRows = liveWorkerRows;
export const queueLiveWorkers = rows => liveRows(rows).length;
// Their ids (queueStep's `live`): a drop is one worker's first exit, so a finished worker that a late notice wakes and that
// hands back again (to-do #89: a Monitor expiring, a background job's notice) frees no second slot.
export const queueLiveIds = rows => liveRows(rows).map(a => String(a.id || "")).filter(Boolean);
// THE worker count, for the Stop hook (GET /v1/queue-ready) and the QUEUE READY line alike. box: agents.json. A row waits
// apart in `young` until its young time is up (10 s by default, a setting) and only then joins `agents`: that is for the
// screen, the worker runs from its start (#417: turns ended seconds after a spawn were refused, "no worker is running").
// rows: listed and young ones; live: how many workers run; ids: the LISTED live ones, so a short helper that ends before
// it is listed is no drop (queueStep's `live`).
export function queueWorkers(box) {
  const listed = box && box.agents || [], rows = [...listed, ...(box && box.young || [])];
  return {rows, live: queueLiveWorkers(rows), ids: queueLiveIds(listed)};
}
const GONE_MAX = 200;

// `- workers: 4 (#1696)` under `## Limits` in coordinator.md; null when there is none.
export function queueLimitOf(text) {
  let inLimits = false;
  for (const line of String(text || "").split("\n")) {
    if (/^##\s/.test(line)) { inLimits = /^##\s+Limits\s*$/i.test(line.trim()); continue; }
    if (!inLimits) continue;
    const m = /^\s*[-*]\s*workers\s*:\s*(\d{1,3})\b/i.exec(line);
    if (m && +m[1] > 0) return +m[1];
  }
  return null;
}
// Story #364: `- pace by plan: on` under `## Limits` turns plan pacing on (the worker cap follows the plan's share left
// against the time left); `off` (or any other word) turns it off. No such line: null, and the board's switch decides
// (off by default, so the fixed `workers:` cap applies).
export function queuePaceOf(text) {
  let inLimits = false;
  for (const line of String(text || "").split("\n")) {
    if (/^##\s/.test(line)) { inLimits = /^##\s+Limits\s*$/i.test(line.trim()); continue; }
    if (!inLimits) continue;
    const m = /^\s*[-*]\s*pace by plan\s*:\s*(\w+)/i.exec(line);
    if (m) return /^(on|yes|true)$/i.test(m[1]);
  }
  return null;
}

// To-do #1952: `- pause new work at: 95%` under `## Limits`: the pacing rules' pause until the board saves one
// (bridge/pacing.mjs). No such line: null (never paused: a bridge that has not opted in is not newly limited).
export function queuePauseOf(text) {
  let inLimits = false;
  for (const line of String(text || "").split("\n")) {
    if (/^##\s/.test(line)) { inLimits = /^##\s+Limits\s*$/i.test(line.trim()); continue; }
    if (!inLimits) continue;
    const m = /^\s*[-*]\s*pause new work at\s*:\s*(\d{1,3})\s*%?/i.exec(line);
    if (m && +m[1] >= 1 && +m[1] <= 100) return +m[1];
  }
  return null;
}

// A row whose title starts "Hold:" records an install hold (installs to the iPad and iPhone wait), never work to start (#1092).
export const queueIsHold = t => /^\s*hold\s*:/i.test(String(t && t.title || ""));
// An install hold is on while an open "Hold:" row exists; a row about installs ("... when installs resume", "Install
// latest builds") then waits on it and is not ready (#1421).
export const queueHoldOn = box => (box.todos || []).some(t => !t.done && queueIsHold(t));
// A hold whose title says "no new workers" or "no new work" stops the wake entirely while it is open (#1394): no QUEUE
// READY line, no WORK AVAILABLE refusal, for to-dos and stories alike. Any other hold stops installs only.
export const queueHoldsWork = box => (box.todos || []).some(t => !t.done && queueIsHold(t) && /\bno new (?:workers?|work)\b/i.test(String(t.title || "")));
export const queueWaitsOnInstall = t => /\binstall/i.test(String(t && t.title || ""));
// Ready for-claude rows nobody is on: todos.mjs todoReady (open, not started, nothing to wait for: a not-before time still
// ahead is a wait, to-do #211). Priority first, then oldest first. now: the clock (the server's, or a test's).
export function queueReadyRows(box, now = Date.now()) {
  if (queueHoldsWork(box)) return [];
  const byId = new Map(box.todos.map(x => [x.id, x])), hold = queueHoldOn(box);
  return box.todos.filter(t => !queueIsHold(t) && !(hold && queueWaitsOnInstall(t)) && todoTurn(t) === "claude" && todoReady(box, t, byId, now)) // Claude's move (lanes): never a row waiting on his step
    .sort((a, b) => todoPriorityRank(a) - todoPriorityRank(b) || (a.created || 0) - (b.created || 0) || a.id - b.id);
}

// A story criterion only the owner can meet: its "(owner)" marker, else its text (tried or checked on his device, in
// TestFlight or the App Store, his say-so): tools/stories-format.mjs ownerOnly, the one rule `stories.mjs next` uses too.
// `owners` (tools/public-words.mjs ownerNamesLoad, the "@owner <name>" lines of <state>/private-words.txt) turns his name
// into "the owner" first.
export {OWNER_ONLY_AC};
// A story marked "waits-on-owner" (stories.mjs wait-owner; snapshot field waitsOnOwner) is never listed as work.
export const storyWorkable = (s, owners = []) => !!s && s.state === "ready" && !s.waitsOnOwner && !(Array.isArray(s.on) && s.on.length) &&
  claudeOpen(s.criteria, owners).length > 0;
// The ready stories Claude can work on now, in rank order: stories-store.mjs storiesView rows (state "ready": open,
// trusted, unblocked, no open PR or live agent; `on` empty: no to-do or agent carries it) with at least one open
// criterion that does not need the owner. → [{ref, title}]
export function queueReadyStories(stories, owners = []) {
  return (Array.isArray(stories) ? stories : []).filter(s => storyWorkable(s, owners)).map(s => ({ref: String(s.ref), title: String(s.title || ""), ...(Number.isInteger(s.rank) ? {rank: s.rank} : {})}));
}
// ---- the work order (story #399: "I can't tell what order we are planning to work on things") ----
// THE one answer to "what will Claude do next, and after that": the live workers (liveWorkerRows, oldest first), then the
// ready for-claude to-dos (queueReadyRows: priority, then oldest), then the ready stories with a criterion Claude can
// meet (queueReadyStories: rank order); `later`: Claude's to-dos and stories that wait (on a row, an agent, a change, a
// start time, a hold) or are marked for the owner, each with what it waits on. QUEUE READY, the Stop hook's work check
// (GET /v1/queue-ready) and the Plan tab's Up next (GET /v1/stories `work`) all read this, so they never disagree
// (tests/work-order.test.mjs pins it). Pure. agents: agents.json rows (young ones too); box: a settled todos.json;
// stories: storiesView rows (joined: state, on); owners: ownerNamesLoad. → {running, todos, stories, later}
export const WORK_ORDER_MAX = 50;
export function workQueue({agents = [], box = {todos: []}, stories = [], owners = [], now = Date.now()} = {}) {
  const tb = box && Array.isArray(box.todos) ? box : {todos: []};
  const running = liveRows(agents).slice().sort((a, b) => (+a.startedAt || 0) - (+b.startedAt || 0));
  const todos = queueReadyRows(tb, now), held = queueHoldsWork(tb);
  const ready = held ? [] : queueReadyStories(stories, owners);
  const byId = new Map(tb.todos.map(x => [x.id, x])), hold = queueHoldOn(tb), readyIds = new Set(todos.map(t => t.id));
  const laterTodos = tb.todos.filter(t => !t.done && !queueIsHold(t) && todoTurn(t) === "claude" && !todoStarted(t) && !readyIds.has(t.id))
    .map(t => {
      const w = todoWaits(tb, t, byId, now).map(x => x.notBefore != null ? {notBefore: x.notBefore} : x.todo != null ? {todo: x.todo, title: String((byId.get(x.todo) || {}).title || "")} :
        x.change != null ? {change: x.change, label: x.label || x.change, ...(x.st ? {problem: x.st} : {})} : {agent: x.agent, label: x.label || x.agent, ...(x.st ? {problem: x.st} : {})});
      if (held) w.push({label: "the hold on new work"});
      else if (hold && queueWaitsOnInstall(t)) w.push({label: "the install hold"});
      return w.length ? {t, waits: w} : null;
    }).filter(Boolean)
    .sort((a, b) => todoPriorityRank(a.t) - todoPriorityRank(b.t) || (a.t.created || 0) - (b.t.created || 0) || a.t.id - b.t.id);
  // stories nobody is on that Claude could work but for a wait: an open blocker, the owner's mark, or a hold on new work
  const laterStories = (Array.isArray(stories) ? stories : []).filter(s => s && s.trusted !== false && (s.state === "ready" || s.state === "blocked") && !(Array.isArray(s.on) && s.on.length) &&
    claudeOpen(s.criteria, owners).length > 0 && !(!held && storyWorkable(s, owners)))
    .map(s => ({s, waits: [...(s.blockedBy || []).filter(b => b && b.open).map(b => ({story: String(b.ref), title: String(b.title || "")})), ...(s.waitsOnOwner ? [{owner: true}] : []), ...(held ? [{label: "the hold on new work"}] : [])]}))
    .filter(x => x.waits.length);
  return {running, todos, stories: ready, later: [...laterTodos, ...laterStories]};
}
const storyOf = x => x && typeof x.story === "string" && x.story ? {story: x.story} : {};
// The served work order (GET /v1/stories `work`; the board draws it, words and all, with views/work-order.mjs).
//   running: [{kind: "agent", id, title, state, since, story?, todos?}]
//   next:    [{kind: "todo", id, title, priority, story?} | {kind: "story", ref, title, rank?}]
//   later:   the same with `waits`: a to-do's as GET /v1/todos serves them ({todo, title} | {agent, label, problem?} |
//            {change, label, problem?} | {notBefore} | {label}); a story's {story, title} | {owner: true} | {label}.
export function workOrderServed(q) {
  const todo = t => ({kind: "todo", id: t.id, title: String(t.title || ""), priority: PRIO_WORD[todoPriorityRank(t)], ...storyOf(t)});
  const story = s => ({kind: "story", ref: String(s.ref), title: String(s.title || ""), ...(Number.isInteger(s.rank) ? {rank: s.rank} : {})});
  return {
    running: q.running.slice(0, WORK_ORDER_MAX).map(a => ({kind: "agent", id: String(a.id), title: String(a.label || a.id), state: a.state, since: +a.startedAt || 0, ...storyOf(a), ...(Array.isArray(a.todoIds) && a.todoIds.length ? {todos: a.todoIds.slice(0, 10)} : {})})),
    next: [...q.todos.map(todo), ...q.stories.map(story)].slice(0, WORK_ORDER_MAX),
    later: q.later.slice(0, WORK_ORDER_MAX).map(x => ({...(x.t ? todo(x.t) : story(x.s)), waits: x.waits})),
  };
}
// The signature of a ready list: the same list is not said again for QUEUE_REPEAT_MS.
export const queueSig = (rows, stories = []) => [...(rows || []).map(t => "#" + t.id), ...(stories || []).map(s => s.ref)].join(",");

const PRIO_WORD = ["high", "normal", "low"];
const oneLine = s => { const x = String(s == null ? "" : s).replace(/\s+/g, " ").trim(); return x.length > QUEUE_TITLE_MAX ? x.slice(0, QUEUE_TITLE_MAX - 1).trimEnd() + "…" : x; };
// "#12 Title (high); #9 Other (normal)": the top QUEUE_TOP rows, one line.
// With `slots` {free, limit, paced} the line opens "SLOTS FREE: 1 of 3; next ready: ..." (paced: "1 of 2 (plan pace)", the
// limit plan pacing suggests, story #191) and points at the ready stories too (#1092:
// an install hold never stops work, so a free slot always means start the next row or story).
// stories (queueReadyStories): "; ready stories: owner/repo#29 Title; ..." (after the to-dos): the top QUEUE_TOP, or as
// many as there are free slots when that is more (#1539: a story whose open criteria wait on the owner is never among
// them, so it cannot hide the ones below it). "start one per free slot, top first": every one named is work for Claude.
export function queueText(rows, slots = null, stories = []) {
  const list = rows.slice(0, QUEUE_TOP).map(t => `#${t.id} ${oneLine(t.title)} (${PRIO_WORD[todoPriorityRank(t)]})`).join("; ");
  const storyTop = Math.max(QUEUE_TOP, slots && slots.free > 0 ? Math.min(slots.free, QUEUE_IDS_MAX) : 0);
  const st = (stories || []).slice(0, storyTop).map(s => `${s.ref} ${oneLine(s.title)}`).join("; ");
  const more = (n, top) => n > top ? ` (+${n - top} more)` : "";
  const storyPart = st ? `ready stories: ${st}${more(stories.length, storyTop)}` : "";
  if (!slots || !(slots.free > 0)) return [list, storyPart].filter(Boolean).join("; ");
  const todoPart = list ? `next ready: ${list}${more(rows.length, QUEUE_TOP)}` : "";
  return `SLOTS FREE: ${slots.free} of ${slots.limit}${slots.paced ? " (plan pace)" : ""}; ${[todoPart, storyPart].filter(Boolean).join("; ")}` + (storyPart ? "; start one per free slot, top first" : "; then stories.mjs next") + ". A hold stops installs only.";
}
// A stored QUEUE READY row as of now (to-do #221): `ready` is queueReadyRows now. null: not a row this applies to (another
// kind, or one stored before rows carried `queue`), served as stored. Else the text naming only the rows it named that are
// still ready (one a worker started since is left out), "" when none is: the line is moot, never served or waited on.
// The stories it named (m.stories) are kept as stored.
export function queueStill(m, ready) {
  if (!m || m.kind !== "queueready" || !Array.isArray(m.queue)) return null;
  const named = new Set(m.queue.map(Number)), stories = Array.isArray(m.stories) ? m.stories : [];
  const left = (ready || []).filter(t => named.has(t.id));
  return left.length || stories.length ? queueText(left, m.slots || null, stories) : "";
}

// One check. st (kept by the caller between checks): {prev, idleSince, readySince, lastAt, dropAt}. Answers "drop", "remind" or
// "" (say nothing). Records the line as said (lastAt) whenever it answers one; the caller says it. `live` (optional, the
// live workers' ids): a fall counts as a drop only when a worker left that never left before (st.prevIds, st.gone).
// graceMs: a drop waits that long (st.dropAt) and is said then only while a slot is free and rows are ready (0: at once).
// idleSince: when the coordinator's main thread ended its last turn (its last hook was Stop), null while it works or
// unknown; sig: queueSig of the ready list. "idle": idle idleMs, a slot free, not said yet this stretch, and a new list
// (or the same one QUEUE_REPEAT_MS after it was said).
export function queueStep(st, {running, live = null, limit = QUEUE_LIMIT_DEFAULT, ready = 0, now, remindMs = QUEUE_REMIND_MS, graceMs = 0, idleSince = null, idleMs = QUEUE_IDLE_MS, repeatMs = QUEUE_REPEAT_MS, sig = ""}) {
  const prev = st.prev, prevLimit = st.prevLimit;
  st.prev = running; st.prevLimit = limit;
  let fresh = true; // a worker left for the first time (without ids: any fall)
  if (Array.isArray(live)) {
    const before = st.prevIds || null, gone = st.gone || (st.gone = []);
    st.prevIds = live.slice();
    if (before) {
      const left = before.filter(id => !live.includes(id));
      fresh = left.some(id => !gone.includes(id));
      for (const id of left) if (!gone.includes(id)) gone.push(id);
      if (gone.length > GONE_MAX) gone.splice(0, gone.length - GONE_MAX);
    }
  }
  if (running > 0) st.idleSince = null; else if (st.idleSince == null) st.idleSince = now;
  if (!ready) { st.readySince = null; st.dropAt = null; return ""; } // every ready row was started (or blocked): nothing to say
  if (st.readySince == null) st.readySince = now;
  let why = "";
  if (prev != null && running < prev && running < limit && fresh) { if (graceMs > 0) { if (st.dropAt == null) st.dropAt = now; } else why = "drop"; }
  if (!why && st.dropAt != null && now - st.dropAt >= graceMs) { st.dropAt = null; if (running < limit) why = "drop"; }
  if (!why && prevLimit != null && limit > prevLimit && running < limit) why = "raise"; // to-do #1952: the limit went up (a pacing rule changed, the pause lifted): the new slots
  if (!why && running === 0 && now - Math.max(st.idleSince, st.readySince, st.lastAt || 0) >= remindMs) why = "remind";
  if (!why && idleSince != null && running < limit && now - idleSince >= idleMs && !(+st.lastAt > 0 && st.lastAt >= idleSince) &&
    (st.sig !== sig || now - (st.lastAt || 0) >= repeatMs)) why = "idle";
  if (why) { st.lastAt = now; st.dropAt = null; st.sig = sig; }
  return why;
}
