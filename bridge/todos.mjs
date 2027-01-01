// bridge/todos.mjs — the To-do panel (#1856, #1857): "things that I need to do by hand that you can't do", kept where the
// chat cannot scroll them away. Three kinds: `for-you` (the main list: something only the person can do — sign in, plug in,
// tap Allow, test on a device) and `result` (an investigation's finding to read; shown in the same list with a small tag) and
// `for-claude` (what the assistant owes, parked or waiting: its own tab) and `open` (undecided or future questions: its own tab, so For you holds only what must be done NOW, #1865; action `foryou` moves one there when it turns urgent). `for-me` is taken as another name for `for-you`. Each has a title in plain words and an optional detail (several
// lines; command lines get a copy button in the apps).
//   - added only from a process on this Mac: the CLI's --todo-add → POST /v1/todos (server.mjs localCallerError)
//   - ticked, un-ticked or deleted from the apps (or --todo-done): POST /v1/todos/<id>/action {action: done|undo|delete|seen}
//   - read: GET /v1/todos[?since=last] → {last, todos} (all of them), or {last, unchanged: true} when nothing moved
// todos.json: {last, next, todos: [row]}. A row is {id, title, detail?, kind, app?, note?, created, done, doneAt?, rev,
// blockedBy?, blk?, readyAt?, order?, from?, noDetail?, pushedAt?}. pushedAt (never served): when the bridge sent this for-you
// row's one "Your turn" push (server.mjs todosReadyRows, O3).
// Where it came from (#1999, #2000): every new row stores `from` {app, at, msg?, agent?, label?, repo?, branch?, worktree?,
// change?, url?, commits?, files?} so a person who forgot the context can still act on it (the apps' detail view shows it,
// each link tappable). Every value is checked by charset and length (todoFrom) and is only ever shown or matched, never run.
// (A posted for-you row needs a why, a step and a done-when: forYouRefusal below.)
// A for-you or for-claude row needs a detail (why it exists and the exact steps); `noDetail: true` (the CLI's --no-detail)
// is the explicit way past that and is stored, so the apps can say so. A row with a branch and no change gets the change
// whose source is that branch, by settle, once such a change is upserted.
// `last` goes up on every change (a delete too), so ?since=last is the clients' cheap "anything new?". Bounded: 1000 open
// (one more is refused, never dropped: they are the person's; only a runaway script gets there; the main session is told once at
// 150, todosLongSettle), alerts not counted (todoIsAlert), 200 done (the oldest tick goes), title 300 characters, detail 8 KB.
// Waits (#1953, docs/plans/2026-12-08-todo-dependencies.md): a row may wait on other to-dos and on agents.
//   blockedBy: [{todo: n} | {agent: "<agents row id>", label, st?: "failed"|"stopped"|"quiet"}], at most 10. Set by
//     --todo-add --waits-on and the this-Mac-only actions block / unblock. A to-do wait is over while its target is done or
//     gone (worked out each time, so an un-tick blocks again); an agent wait is removed for good when the agent is done or
//     no longer in agents.json (todosSettle, the one place agents are read).
//   Changes (#1977, bridge/changes.mjs): {change: "<changes row id>", label: "<ref only, never the title>", st?: "closed"|"gone"}.
//     Over for good (removed) only when the change is merged; closed or missing keeps the row blocked with an orange chip.
//   blk: the row was blocked at the last settle (change detection only, never served). readyAt: when it last went from
//     blocked to ready (the apps' "Now ready" tag).
// Served (todosView) on open rows, each key absent when empty, so a row with no waits is served exactly as before:
// waits [{todo, title} | {agent, label, problem?} | {change, label, problem?}], blocks [ids waiting on it], depth (blocked rows: place in the chain),
// readyAt. Order: ready open rows by priority then newest, blocked rows by depth, priority, then newest, done rows by newest tick.
// Soft order (build 2): `order` (1 to 9999, optional; --todo-add --order, the this-Mac-only action `order`) puts ready
// rows with one first, ascending (the apps number them 1, 2, 3 on each tab); blocked rows use it after depth. Served as
// stored, so a row without it is unchanged. Settle also answers which rows just turned ready (the server's TODO READY
// row for a for-claude one).
// Closes-on (#2012): a row may name what finishes it, so it never goes stale after the work landed elsewhere.
//   closesOn: [{change: "<changes row id>", label, when: "merged"|"closed"|"ended"} | {agent: "<agents row id>", label, last?}], at
//     most 10. Set by --todo-add / --todo-block --closes-on and the this-Mac-only action `closes` (--todo-closes-on; none
//     clears). The CLI's words: change:<id>:merged (the change merged), change:<id>:closed (it was closed without merging),
//     change:<id>:ended (either: merged or closed; issue #52), agent:<id>:done. (Before #52, :closed meant "ended"; such a
//     stored row whose change merges is not ticked by it, and gets the ended flag below instead.) Any ONE condition holding ticks the row on the settle loop, exactly as a hand tick
//     (done, doneAt, rev, the 200-done cap) plus doneBy: "auto" and doneNote ("closed by change org/repo#3 merged"); undo
//     clears both and drops the conditions that already hold, so an un-tick stays un-ticked. Undo of a row the bridge
//     ticked drops every condition (the person overruled it; --todo-closes-on sets them again).
//   A change the filters swept still counts from its tombstone while that is under 24 h old. An agent no longer in
//     agents.json counts only when its last state seen here (`last`, never served) was done. Anything else: nothing.
//   There is deliberately no check:<command>: a stored command the bridge ran by itself would let anything that can write a
//     to-do run code on this Mac. One is refused with a 400 naming why.
//   Served on open rows as closesOn [{change, label, when} | {agent, label}]; done rows serve doneBy and doneNote.
// Linked changes (issue #52): a row added through the POST route (opts.changes) is linked to every tracked change its
//   title or detail names (todoNamedChanges: a full MR/PR URL, owner/repo#n, repo!n, or a bare !n that only one change
//   fits) and to the changes its closes-on names; a change it waits on is left out (a merge there is what frees the row).
//   links: [{change, label, st}], at most TODO_LINKS_MAX; st is the change's state when last seen (never served).
//   When the settle sees a linked change go from draft/open to merged or closed, and the open row has no rule left that
//   can still close it (no started worker, no closes-on on an agent or on a change still open), the row gets
//   ended: {change, label, state, at} ("MR ended: still needed?": the board's orange chip with a one-tap Done). A row a
//   closes-on rule fits closes by that rule as before. An un-tick drops the flag (its links stay, already ended, so it
//   does not come back). Served on open rows: links [{change, label}] and ended {change, label, state}.
// Sources (docs/plans/2026-12-10-todo-sources.md): a row is `source` "quick" (absent: every row the CLI or a person adds),
// "issue" (an issue assigned to him on a forge) or "plan" (a `- [ ]` line in a repo's docs/plans/*.md at origin/main).
//   "ci" (docs: tools/ci-watch.mjs, the CI watcher): a workflow whose newest finished run on a branch is red, ext
//   ci:github:<owner/repo>:<workflow id>:<branch>, kind for-claude (ci:github:billing, the minutes-used-up row: for-you);
//   it is done when that workflow's next finished run on that branch is green, or the branch is gone.
//   It may be deleted by hand (its workflow or repo gone, so no green run will come); never ticked by hand.
//   "review" (story #178, tools/review-comments.mjs, the Changes watcher's review pass): a new comment by someone else on one of
//   his own open changes, ext review:<github|gitlab>:<change id>:<comment id>, kind for-you, `change` the Changes row id, url
//   the comment's own link. Every sync covers the whole source (an open row it leaves out is ticked: answered, resolved, or
//   its change ended). His tick is a dismiss whose signature is the ext alone, so the same comment (edited or not) never
//   comes back; served as one tick box ("done"). Counted as counts.reviews and counts.reviewsBy {<change id>: n}.
//   External rows (issue, plan, ci) are written only by todosSync (POST /v1/todos/sync, this Mac only: the CLI's
//   --todo-sync-file, run by tools/todo-sources-poll.mjs and tools/ci-watch.mjs) and carry ext (the stable key: issue:github:owner/repo#12,
//   plan:<repo>:<path>:<hash>), repo, and url (issues) or path + line (plans). Their title is the source's; the apps show a
//   link, not a box: done, undo, delete and foryou are refused (400). They are done when the source says so: the sync
//   file names a row done (a `- [x]` line), or leaves out a row of a source + repo it lists (doneBy "source").
//   Dismiss (to-do #255): he (or the CLI's --todo-dismiss, or --todo-done --force) may hide an open source row until its
//   source reports something NEW: action `dismiss` ticks it with doneBy "dismissed", dismissedAt, dismissedBy ("user" his
//   tap, "claude" the CLI) and dismissSig (never served: the row's title, url and event when dismissed). A sync that lists
//   it open with the same signature keeps it hidden; a new one (a later CI run: its url; an issue updated: its event; a
//   new title) reopens it. A sync that leaves it out or names it done makes it an ordinary source-done row (so a later
//   reopen at the source brings it back too). Undo un-dismisses it. Dismissed rows are kept out of the 200-done cap: a
//   dropped one would come back as a new open row at the next sync.
// Questions (docs/plans/2026-12-11-todo-questions.md): source "question", kind for-you, one row per open question to him.
//   A card row (ext question:ask:<card id>, ask, options) mirrors an AskUserQuestion card: todosQuestionCards adds one for
//   every open card and ticks the row when its card is no longer open (answered, expired, withdrawn). Hand done / undo /
//   delete / foryou are refused: a tick must never stand in for an answer, which goes through the card (POST /v1/asks/<id>).
//   A note row (ext question:note:<note id>:<k>, note) is a `QUESTION:` line of a note Claude sent (--say, --done):
//   todosNoteQuestions adds them; todosQuestionsAnswered ticks one when his own message on the note or the row picks one of
//   its options (any other reply only links to it, to-do #683), or, story #361, when the board's reply says it answers
//   (answers: true: his words are the answer, option or not; answers: false: a comment, it stays open). He may tick or delete one by hand (answered out loud);
//   the coordinator may --todo-undo one that something other than his pick or tick closed (questionReopenable).
//   Follow-up (to-do #1052): his pick never just makes the question disappear while its work is still to do. It makes a
//   linked row named for the job (questionFollowUp, followUpName; roundhouse#485): for Claude, or for him when Claude marked that answer as his step
//   (`[your step: a | b]`, --ask --your-step); none for an answer marked `[no work: c]` (--ask --no-work). It closes on its
//   own signal (its worker's done report or merge, a closes-on) or by hand. Served: followUpOf {todo, title, answer} on
//   the follow-up (tag "Follow-up", under the Questions chip) and followUp {todo, title, done} on the answered question.
// Results: a kind `result` row is a record, born done (doneBy "claude"; routine, so Done, unless flagged: Catch up); never open, never waiting.
//   todosSweepResults ticks the open ones an older bridge left (server.mjs runs it once at startup, then settles question rows).
// Catch up (docs/plans/2026-12-11-todo-catch-up.md): a done row he did not finish himself carries `unseen: true` until he
//   marks it seen (action `seen`, or todosSeen for Mark all; his own tap only, never the CLI). His own: a hand tick from
//   an app or the board (`mine`), a question he answered (outcome "answered"). Everything else (closes-on, a source, a
//   question that timed out or Claude closed, a CLI tick: doneBy "claude") goes through the Catch up rule (bridge/catchup.mjs,
//   to-do #150): only a row worth his time starts unseen and stores `catchUp: <why>` (kept after he has seen it); a routine
//   one is recorded, born seen. `attention` (catchup.mjs CATCH_UP_REASONS) is the Claude's own flag: --attention on add,
//   tick or --question-close. Absent = seen, so rows done before this read as seen. An un-tick or reopen drops unseen and
//   catchUp with the other done fields.
//   decision (story #247, bridge/decisions.mjs): where the row's decisions-file entry goes or went; served on a Catch up row
//   as recorded {repo, state, text, url?} (the board's one line). todos.json's decisionsSince / decisionsBackfilled: from
//   when the bridge marks rows, and when the one-time backfill ran.
// Priority (msg 183): `priority` "high" | "low" (absent = normal, so every row stored before this reads as normal).
//   Set by --todo-add --priority and the action `priority` {priority, force?} (--todo-priority <row> <level>, the board's
//   chip). His own choice (a board or app tap: `mine`) stores prioBy: "user"; after that a CLI priority is refused (409)
//   unless body.force (--force), which clears prioBy. Served as stored. Order: priority first (high, normal, low), then the
//   soft order, then newest (ready rows; blocked rows sort by depth first).
// Started and done on evidence (claude-skills docs/plans/2026-12-12-instructions-to-code.md, item 1):
//   work: {agent, label, at, st?, last?} — a worker is on this row. Set when a worker whose brief has the line
//     "To-do: #41" starts (the hook reads it; server.mjs todosStartFor), or by hand (action `start` {agent}, the CLI's
//     --todo-start <row> --agent <id>; --agent none clears it). Only for-claude and open rows: an automatic tick never
//     touches a for-you row. A started row is NOT done: rows waiting on it stay blocked.
//   The settle (workCheck) ends it from what the bridge already sees, never from the AI's memory:
//     the worker's report says done (agentOk) and it has no change, or its change merged   → ticked (doneBy "auto")
//     report done, change still open                                                          → st "merge" (started)
//     report needs-decision                                                                   → st "decision" (started)
//     report blocked or failed, no result block, the agent failed or stopped, change closed  → st names it: back to
//       open (served without stage), until the same worker reports done or another is linked
//   Served on open rows: work {agent, label, st?} and stage "started" (no st, or merge / decision). The CLI's tick of a
//   started row (not his own tap) is refused unless body.force (--force, and a note's --closes): ticking at start was the
//   bug this replaces. His un-tick of a row drops `work` (he overruled it), as it drops closes-on.
// Agents' "done" (closes-on agent:<id>:done, waits-on agent:<id>, work) is agentOk: state done AND its report's result
// block says done (or the coordinator set done by hand, okBy). A report with needs-decision, blocked, failed or no block
// ends nothing (the wait shows the reason as its problem).
// Not before (to-do #211): `notBefore` (epoch ms, optional) — the row must not start before then. Set by --todo-add
//   --not-before <ISO time | 48h> and the this-Mac-only action `notbefore` {notBefore: <time> | "none"} (--todo-not-before);
//   parseNotBefore reads both, with the server's clock. While it is in the future, todoWaits answers one more wait,
//   {notBefore}, so every reader of readiness (the view's blocked group and counts, --todo-list --ready, the queue's
//   ready rows and its reminder, the badge, the graph, settle's readyAt and TODO READY line) treats the row as waiting.
//   When the time passes, the next settle (the bridge's one-minute loop) finds it ready: readyAt, TODO READY, the queue.
//   Served on open rows while in the future: notBefore, a wait {notBefore, label: "from Dec 14 21:00"} and a chip
//   {kind: "time", role: "from", text: "from Dec 14 21:00"}.
// Later (story #253): `later: true` on a for-you or for-claude row parks it on the Later tab while it keeps its kind, so it
//   remembers whose it is. Action `later` (his tap, or --todo-later <row>) sets it; action `back` (the "Bring back"
//   button, or --todo-now <row>) clears it and the row returns to its owner's column by the lane rule (todoTurn). While
//   parked its turn is "later": never ready for Claude (the queue, TODO READY, the idle rule), never on his badge. Served
//   as `later: {for: "you"|"claude", tag: "For you"|"For Claude"}` (the column Bring back returns it to, and its tag).
//   A Move to For you (`foryou`) or a stale "now" answer brings it back too.
// Pictures (to-do #212): `images` [{id, w, h}] (at most TODO_IMAGES_MAX), refs into the bridge's one image store (the same
//   ones notes carry: POST /v1/images, GET /v1/images/<id>). A row made from a note (a QUESTION: line, or --todo-add
//   --note <n>) gets that note's pictures when it is made: the server copies them, so the question shows what it asks
//   about. --todo-add --image <path> and --todo-image <row> <path>... (action `image` {images}, this Mac only) add more.
//   Rows stored before this with a note link get the note's pictures once, at the bridge's startup (todosNoteImages).
//   Served as stored, on open and done rows alike.
// Recurring (story #324, docs/plans/2026-12-18-recurring.md): a for-you or for-claude quick row with `every` (the schedule,
//   bridge/recur.mjs: {kind: "span", ms, text} | {kind: "at", min, days?, text}) comes back on that schedule. Set by
//   --todo-add --every <spec> and the this-Mac-only action `every` {every: <spec> | "none"} (--todo-every). Its next due
//   time is its `notBefore`, so readiness keeps one answer (todoWaits): when the time passes, the settle's one blocked →
//   ready change makes it ready and wakes Claude once (TODO READY) or pushes "Your turn" once. A due time missed while the
//   Mac slept or the bridge was down is one past notBefore: it fires once on wake, never once per missed slot.
//   A tick (any path: a hand tick, --todo-done, the last step, a worker's finished report) does not close it: todoTick
//   adds a born-done run record {runOf: <row id>, run: n, doneNote "Run n of #id · daily 07:00 · Dec 19 07:12"} and
//   re-arms the row (notBefore = the next due time after the tick; only a due row is ticked, a tick while armed or
//   paused changes nothing; steps unticked; work, pushedAt, readyAt, ended, turnAt cleared; runs, lastRun). Each recurring
//   row keeps its newest TODO_RUNS_KEEP records. A record's only hand action is delete (undo would make a twin row).
//   `paused: true` (action `pause`; `resume` re-arms from now, never running what was missed) is one more wait, whatever
//   its time. Action `drop` deletes a recurring row (the board may post it; it never deletes an ordinary row); its
//   records stay in Done. Refused: closes-on on a recurring row (it would hold for good and tick it on every settle), a
//   wait on one (it is never done), --every with --not-before. Served on an open row: repeat {text, next? | due?,
//   paused?, runs, lastRun?} and a first chip {kind: "repeat", role: "repeats", text: "daily 07:00 · next Dec 19 07:00"}
//   in place of the "from" time chip; on a record: runOf {todo, n}.
//   A schedule only ever makes a row ready (AC5): there is no command, path or URL in it, and nothing runs at its time.
// Duplicates (item 4): a POSTed add that matches a row made in the last TODO_DUP_MS (same kind, same title ignoring case
// and spaces, and the same from.msg or from.agent, or neither has one; an open row, or a result row) answers that row
// instead of a twin (server.mjs: {todo, dup: id}), so a retry after "fetch failed" or a second add after a compaction is
// harmless.
import fs from "node:fs";
import path from "node:path";
import {catchUpReason, parseAttention} from "./catchup.mjs";
import {decisionServed} from "./decisions.mjs";
import {USER_NAME, USER_REF} from "./user-name.mjs";
import {DEFAULT_APP} from "../tools/apps.mjs";
import {agentStuck} from "./agents.mjs";
import {storyRef} from "./stories-store.mjs";
import {parseEvery, nextDue, everyText} from "./recur.mjs";
import {jobPartsParse, jobPartAct, jobPartAssign, jobPartsSettle, jobPartsAllDone, jobPartsHasOpen, jobPartsServed, jobPartNext} from "./todo-job-parts.mjs";
import {withoutShotFrom} from "./shot-lines.mjs";
import {SHOT_NAME} from "./pictures.mjs";
import {TODO_SOURCE_TAGS, todoTag as tagOf, TODO_TABS, todoTab as tabOf, laterTag, TODO_HAND_ACTIONS, TODO_LATER_KINDS, todoHandRefusal as refusalOf, todoActions as actionsOf, TODO_STATUS_TONES, todoStatus, todoPriorityRank, todoDepths, sortTodos, notBeforeText, todoRepeatText, startText, runText} from "../views/todos.mjs";
// Thin bridge M2 (views/todos.mjs): the order, tab, tag, hand actions and status chip are made there, from the served row.
export {TODO_SOURCE_TAGS, TODO_TABS, TODO_HAND_ACTIONS, TODO_LATER_KINDS, TODO_STATUS_TONES, todoStatus, todoPriorityRank};
// prioBy is "user"; "josh" is what state files written before the rename carry, so it still reads as the user's.
const isUserBy = by => by === "user" || by === "josh";

export const TODOS_OPEN_MAX = 1000; // a guard against a runaway script, not a size to live with (to-do #3582)
export const TODOS_LONG = 150, TODOS_LONG_AGAIN = 130; // the main session is told once at 150, and again only after the list was under 130
export const TODO_ALERT_DONE_MAX = 50; // closed alerts kept: their own cap, so they never push out a person's done rows
export const TODOS_DONE_MAX = 200;
// A title is stored whole (to-do #2190): the board clamps it at 2 lines and shows it all when the row is opened. Only one
// past TODO_TITLE_MAX is split (todoTitleSplit), and the rest leads the detail: no word is ever dropped.
export const TODO_TITLE_MAX = 2000;
export const TODO_NOTE_MAX = 300; // a done note ("Answered: …", "Claude decided: …")
// {title, more}: `s` whole when it fits; else cut at the last sentence or clause end ("." ";" ":" "," " - " ")"), else
// the last space, else hard, in the second half of `max`; the title ends with "…" and `more` is every word after the cut.
export function todoTitleSplit(s, max = TODO_TITLE_MAX) {
  const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  if (t.length <= max) return {title: t, more: ""};
  const win = t.slice(0, max), floor = Math.floor(max / 2); // win[max - 1] is the "…"'s place, so a cut is at most max - 1
  let at = -1;
  for (const m of win.matchAll(/[.;:,)!?] | [-–—] /g)) { const end = m[0][0] === " " ? m.index : m.index + 1; if (end >= floor && end <= max - 1) at = end; }
  if (at < 0) { const sp = win.lastIndexOf(" ", max - 1); at = sp >= floor ? sp : max - 1; }
  return {title: t.slice(0, at).trimEnd() + "…", more: t.slice(at).trim()};
}
export const TODO_DETAIL_MAX = 8 * 1024;
export const RESULT_NOTE = "A result: a record, not a to-do";
export const TODO_KINDS = ["for-you", "result", "for-claude", "open"];
// A kind stored by an older bridge (state files written before the rename): read as the current one, never accepted from a client.
const STORED_KINDS = {"for-josh": "for-you"};
const KIND_ALIASES = {"for-me": "for-you", "for-ai": "for-claude", "undecided": "open"};
export const TODO_ACTIONS = ["done", "undo", "delete", "foryou", "dismiss", "later", "back", "block", "unblock", "order", "closes", "decide", "seen", "priority", "start", "notbefore", "image", "step", "pass", "stale", "story", "group", "pause", "resume", "drop", "every", "part", "title"];
export const TODO_PRIORITIES = ["high", "normal", "low"];
// "high" | "normal" | "low" (any case, spaces trimmed); anything else throws {code: 400}.
export function parsePriority(v) {
  const s = String(v == null ? "" : v).trim().toLowerCase();
  if (!TODO_PRIORITIES.includes(s)) throw fail(400, "priority is " + TODO_PRIORITIES.join(", ") + ", not " + JSON.stringify(String(v == null ? "" : v).slice(0, 40)));
  return s;
}
// Not before (to-do #211): a time the row must not start before. v: an ISO time ("2026-12-14T21:00", "2026-12-14 21:00",
// with or without a zone; a bare date is local midnight), a span from now ("48h", "30m", "2d", "1w"), epoch ms, or
// none / "" / null (0: no start time). Throws {code: 400} on anything else, on a time not in the future, or past a year.
export const TODO_NOT_BEFORE_MAX_MS = 366 * 24 * 3600 * 1000;
const SPAN_MS = {m: 60e3, min: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3};
export function parseNotBefore(v, now = Date.now()) {
  if (v == null) return 0;
  const s = String(v).trim();
  if (!s || s.toLowerCase() === "none") return 0;
  let ms = NaN;
  const span = /^(\d{1,4}(?:\.\d+)?)\s*(m|min|h|d|w)$/i.exec(s);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (span) ms = now + Math.round(+span[1] * SPAN_MS[span[2].toLowerCase()]);
  else if (typeof v === "number" || /^\d{12,14}$/.test(s)) ms = +s;
  else if (day) ms = new Date(+day[1], +day[2] - 1, +day[3]).getTime();
  else if (/^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/.test(s)) ms = Date.parse(s.replace(" ", "T"));
  const shown = JSON.stringify(s.slice(0, 40));
  if (!Number.isFinite(ms)) throw fail(400, "not-before is an ISO time (2026-12-14T21:00) or a span from now (48h, 30m, 2d), or none; not " + shown);
  if (ms <= now) throw fail(400, "not-before " + shown + " is not in the future (none clears it)");
  if (ms - now > TODO_NOT_BEFORE_MAX_MS) throw fail(400, "not-before " + shown + " is more than a year away");
  return Math.floor(ms);
}
// "Dec 14 21:00" in the bridge's local time (views/todos.mjs, with no zone; the board makes it in the device's: #2167).
export {notBeforeText, todoRepeatText};
// Whether the row's not-before time is still ahead (to-do #211).
export const todoNotYet = (t, now = Date.now()) => !!t && !t.done && (+t.notBefore > now || todoPaused(t));
// Recurring (story #324): the row repeats; a paused one waits whatever its time.
export const todoRepeats = t => !!t && !!t.every && !t.done;
export const todoPaused = t => todoRepeats(t) && t.paused === true;
const REPEAT_NO_CLOSES = "a recurring row is finished by its tick or its worker; a closes-on condition holds for good and would tick it on every settle";
// A recurring row that is not due (armed for a later time, or paused): a tick now is refused as a no-op (plan review 1:
// a repeated --todo-done after a failed fetch must not record a second run).
export const todoNotDue = (t, now = Date.now()) => todoRepeats(t) && todoNotYet(t, now);
export const TODO_RUNS_KEEP = 20; // run records kept per recurring row
export const TODO_REPEAT_KINDS = ["for-you", "for-claude"];
export const TODO_SEEN_MAX = 250; // ids in one Mark all seen (todosSeen)
export const TODO_LOCAL_ACTIONS = ["block", "unblock", "order", "closes", "decide", "start", "notbefore", "image", "story", "every", "part", "title"]; // every: a row's schedule (story #324); decide: the asking Claude closes its own note question (--question-close), never a web page or an app; // this Mac only (server.mjs localCallerError); unblock is also
// open to the apps' "Move to ready" on a bridge with a tailnet decision listener (server.mjs todoActionError)
export const TODO_ORDER_MAX = 9999;
export const TODO_IMAGES_MAX = 10; // pictures on one row (to-do #212)
const TODO_IMAGE_ID = {test: id => /^img_[a-z0-9]{6,40}$/.test(id) || SHOT_NAME.test(id)}; // the image store's ids (server.mjs IMAGE_ID), or a picture of his by its file name (to-do #3877; put there by the server only)
// A row's pictures from a list of refs [{id, w, h}]: each checked (a stored image's id, whole sizes), repeats dropped, at
// most TODO_IMAGES_MAX (the first ones kept). Throws {code: 400} on a list that is not one.
export function todoImages(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw fail(400, "images is a list of pictures");
  const out = [];
  for (const im of list) {
    if (!im || typeof im !== "object" || !TODO_IMAGE_ID.test(String(im.id || ""))) throw fail(400, "a picture is {id, w, h} with a stored image's id");
    if (out.some(x => x.id === im.id)) continue;
    const dim = v => Number.isInteger(+v) && +v > 0 && +v <= 20000 ? +v : 0;
    if (out.length < TODO_IMAGES_MAX) out.push({id: im.id, w: dim(im.w), h: dim(im.h)});
  }
  return out;
}
export const TODO_WAITS_MAX = 10;
export const TODO_CLOSES_MAX = 10;
export const TODO_LINKS_MAX = 10; // changes one row is linked to (issue #52)
export const TODO_DUP_MS = 10 * 60 * 1000; // a second add of the same row within this long answers the first (item 4)
export const TODO_WORK_KINDS = ["for-claude", "open"]; // the kinds a worker may be linked to (a for-you row is his)
const WORK_STARTED = ["", "merge", "decision", "stuck"]; // work.st values that still read "started" ("stuck": its worker shows no sign of life, to-do #405)
// An agent row that finished with its work proved done: state done, and its report's result block says done, or the
// coordinator set it done by hand (okBy). A row from before result blocks (no result, no noResult) counts as before.
export const agentOk = a => !!a && a.state === "done" && (a.okBy === "hand" || (!a.noResult && !a.invalid && (!a.result || a.result.status === "done")));
// Why a done agent is not agentOk: its result's status in words, or "no result".
const notOkWhy = a => a.noResult ? "no result" : a.invalid ? "report invalid" : a.result && a.result.status === "needs-decision" ? "needs decision" : a.result ? a.result.status : "";
export const TODO_SWEPT_MS = 24 * 3600 * 1000; // a swept change's tombstone counts this long (changes.mjs CHANGE_SWEPT_KEEP_MS)
export const TODO_NEEDS_DETAIL = ["for-you", "for-claude"];
export const TODO_NO_DETAIL_MSG = "add why it exists and the exact steps: --why \"<one line>\" --step \"<first>\" --step \"<second>\" --done-when \"<how we know>\" (or --detail \"<text>\"; --no-detail to skip it on purpose)";
export const TODO_COMMITS_MAX = 10, TODO_FILES_MAX = 20;
export const TODO_SOURCES = ["quick", "issue", "plan", "ci", "review"];
export const TODO_SYNC_ROWS_MAX = 200, TODO_SYNC_REPOS_MAX = 50, TODO_SYNC_DETAIL_MAX = 2 * 1024;
const TODO_EXT_RX = /^(issue|plan|ci|question|review):[A-Za-z0-9._:\/#@!+=-]{1,240}$/;
export const TODO_REVIEW_OPEN_MAX = 100; // open review rows one sync may hold (tools/review-comments.mjs ROWS_MAX)
export const todoIsExternal = t => !!t && (t.source === "issue" || t.source === "plan" || t.source === "ci" || t.source === "review");
// The open cap counts every open row but the questions (they have their own caps: 20 open cards, 50 note rows) and the
// alerts, so neither ever blocks his own adds or a sync. An alert is a row a watcher files and takes away by itself: a red
// check (source ci), or a row watcher's own row (`watch`, e.g. the merge queue's).
export const todoIsAlert = t => !!t && (t.source === "ci" || !!t.watch);
// Each served row still carries `tag`, `actions`, `ord`, `tab` and (where shown) `status` (convention audit B1, B2) for
// the clients that read them (the CLI, Siri, the legacy Swift panels); thin bridge M2: the rules are views/todos.mjs,
// made there from the served row, and the board makes them itself. tests/served-contract.test.mjs writes
// tests/contract/served.json from this code.
// The facts views/todos.mjs's hand rule reads, from a stored row (its servedFacts makes the same from a served one).
export const handFacts = (t, clock = Date.now()) => ({id: t.id, source: t.source, kind: t.kind, done: !!t.done, later: !t.done && !!t.later, repeats: todoRepeats(t), paused: todoPaused(t), notDue: todoNotDue(t, clock), runOf: t.runOf || null, dismissedAt: t.dismissedAt || 0, ask: t.ask || "", repo: t.repo});
export const todoTag = t => tagOf(t);
// The one check of a hand action (tick, un-tick, delete, Move to For you): the refusal sentence, or "" when it is allowed.
export const todoHandRefusal = (t, action) => refusalOf(handFacts(t), action);
// The hand actions that would change the row now, each one the bridge accepts.
export const todoActions = (t, clock = Date.now()) => actionsOf(handFacts(t, clock));
// The tab a row is on (views/todos.mjs todoTab, from whose move it is).
export const todoTab = t => tabOf({done: t.done, unseen: t.unseen, turn: todoTurn(t), kind: t.kind});
// Lanes (docs/plans/2026-12-15-lanes-and-counts.md, part 1): a row sits in the lane of whoever has the next move. `kind`
// is the row's home (who owns the outcome); a step may be marked as the user's or Claude's (`stepState[i].who`), and the
// FIRST UNTICKED step decides whose move it is. Derived here, never stored:
//   "you"     the first unticked step is the user's, or it has no owner and the row is for-you
//   "claude"  the first unticked step is Claude's, or it has no owner and the row is for-claude
//   "later"   an `open` row (it keeps its tab), or one parked there (`later`, story #253);  null: a done row
// So every row stored before step owners reads exactly as before. The tab, the badge and For you count, the "Your turn"
// push, TODO READY and the queue's ready rows all read this one function.
export const TODO_STEP_WHO = ["user", "claude"];
export function todoTurn(t) {
  if (!t || t.done) return null;
  if (t.kind === "open" || t.later) return "later";
  const who = (todoOpenStep(t) || {}).who;
  return who === "user" ? "you" : who === "claude" ? "claude" : t.kind === "for-claude" ? "claude" : "you";
}
// The first unticked step: {n (1-based), of, text, who?, input?, options?}, or null (no steps, or all ticked).
export function todoOpenStep(t) {
  const steps = (t && t.steps) || [], st = (t && t.stepState) || [];
  const i = steps.findIndex((_, k) => !(st[k] && st[k].done));
  if (i < 0) return null;
  const x = st[i] || {};
  return {n: i + 1, of: steps.length, text: steps[i], ...(TODO_STEP_WHO.includes(x.who) ? {who: x.who} : {}), ...(x.input ? {input: x.input} : {}), ...(Array.isArray(x.options) && x.options.length ? {options: x.options} : {})};
}
// When the move last changed hands (`turnAt`, stored by turnMoved), else when the row last became ready, else its birth:
// so a row from before lanes has an honest age from the first minute.
export const todoTurnAt = t => +t.turnAt || +t.readyAt || +t.created || 0;
export const TODO_MOVES_MAX = 20;
// After a change to row `t` whose turn was `before`: when the move changed hands, stamp turnAt, keep the last
// TODO_MOVES_MAX moves ({to: "you"|"claude", at, by: "user"|"claude", step?}) and forget the "Your turn" push once the
// turn has left him (the next hand-over pushes again). Answers the new turn when it changed, else "".
function turnMoved(t, before, now, mine, step = 0) {
  const after = todoTurn(t);
  if (!t || t.done || after === before || !["you", "claude"].includes(after) || !["you", "claude"].includes(before)) return "";
  t.turnAt = now;
  t.moves = [...(t.moves || []), {to: after, at: now, by: mine ? "user" : "claude", ...(step ? {step} : {})}].slice(-TODO_MOVES_MAX);
  if (after !== "you") delete t.pushedAt;
  return after;
}
// A step's options (a user step he answers with one tap): 2 to 4 short words, each a value the tick carries.
export const TODO_STEP_OPTIONS_MAX = 4, TODO_STEP_OPTION_MAX = 40;
export function todoStepOptions(v, what = "options") {
  const list = (Array.isArray(v) ? v : String(v == null ? "" : v).split("|")).map(x => String(x == null ? "" : x).replace(/\s+/g, " ").trim()).filter(Boolean);
  if (list.length < 2 || list.length > TODO_STEP_OPTIONS_MAX) throw fail(400, what + " takes 2 to " + TODO_STEP_OPTIONS_MAX + " choices: \"Yes|No\"");
  if (list.some(x => x.length > TODO_STEP_OPTION_MAX)) throw fail(400, what + ": a choice is at most " + TODO_STEP_OPTION_MAX + " characters");
  if (new Set(list.map(x => x.toLowerCase())).size !== list.length) throw fail(400, what + ": two choices are the same");
  return list;
}
// A step text that asks the user for something (the door rule of the plan, and the one-time pass over stored rows): it
// starts with ask / check with / confirm with / wait for, or "get ... from", followed by the user (their name, "the
// user", "him", "her", "them", "you"), or it starts "only when/after/if/once <the user> says".
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HIM = "(?:" + [...new Set([USER_NAME, USER_REF, "the user", "him", "her", "them", "you"])].map(esc).join("|") + ")";
const ASKS_USER = [new RegExp("^(?:ask|check with|confirm with|wait for)\\s+" + HIM + "(?![\\w-])", "i"), new RegExp("^get\\b.{1,80}?\\bfrom\\s+" + HIM + "(?![\\w-])", "i"), new RegExp("^only\\s+(?:when|after|if|once)\\s+" + HIM + "\\s+(?:says?|said|agrees?|oks?|okays?|approves?|confirms?|answers?|repl(?:y|ies))(?![\\w-])", "i")];
export const stepAsksUser = text => { const s = String(text == null ? "" : text).replace(/^[\s!]+/, ""); return ASKS_USER.some(rx => rx.test(s)); };
// The pass over stored rows at the bridge's startup (the plan's "Today's rows"): an open for-claude or Later row's
// unticked step with no owner that asks the user becomes his step (a yes/no question gets Yes / No), so the row changes
// lane. Nothing else is changed, and a step that already has an owner is never touched, so a second pass changes
// nothing. opts.dry only answers what it would do. Answers [{id, title, step, text, options?}].
export function todosLanesPass(box, now = Date.now(), opts = {}) {
  const out = [];
  for (const t of box.todos) {
    if (t.done || !["for-claude", "open"].includes(t.kind) || todoIsExternal(t) || t.source === "question" || !(t.steps && t.steps.length)) continue;
    const st = t.steps.map((_, k) => ({...((t.stepState || [])[k] || {})}));
    const before = todoTurn(t);
    let hit = false;
    for (const [k, text] of t.steps.entries()) {
      if (st[k].done || st[k].who || !stepAsksUser(text)) continue;
      const options = !st[k].input && /^ask\b.{0,60}?\b(?:if|whether)\b/i.test(text) ? ["Yes", "No"] : null;
      out.push({id: t.id, title: t.title, step: k + 1, text, ...(options ? {options} : {})});
      if (opts.dry) continue;
      Object.assign(st[k], {who: "user", tell: true, ...(options ? {options} : {})});
      hit = true;
    }
    if (!hit) continue;
    t.stepState = st;
    turnMoved(t, before, todoTurnAt(t) || now, false); // the age stays honest: it was his move all along
    t.rev = ++box.last;
  }
  return out;
}
// The door rules (the plan's "Enforced at the door"): what a posted for-claude or Later row may not say in prose, each
// refused with a 400 that names the fix, so "ask him first" and "once that lands" are facts the bridge can see.
//   1. a step that is not his but asks the user (stepAsksUser), and a for-claude title that does while no step is his;
//   2. a wait written in prose (once / after / when / until + a row or change reference + lands, merges, is done ...)
//      while the row has no wait and no not-before time. Narrow on purpose: "after #96 merged, the list is wrong" is
//      history, not a wait.
// A for-you row's steps are his already ("<name>: tap Allow" is fine there); it has a rule of its own, forYouRefusal.
// To-do #2625: a row on the user's own list is one he can act on without the chat: why it matters to him, what to do, how
// he knows it is done. How the work was checked, a file path and an acceptance criterion's number are Claude's words,
// never in its title or its why (a path a step needs stays in the step). "" when it may go in.
const NOISE = [
  [/\b(?:proved by|not proved|proof)\s*:/i, "how the work was checked", "leave it out"],
  [/\b\d+\s*\/\s*\d+\s+(?:\w+\s+)?(?:tests?|pass(?:ed)?)\b|\b(?:tests?|suite)\s+(?:pass(?:ed|es)?\s+)?\d+\s*\/\s*\d+|\b\d+\s+(?:\w+\s+)?tests?\s+(?:pass(?:ed)?|green)\b/i, "a test count", "leave it out"],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/, "a commit", "leave it out"],
  [/(?:^|[\s("'`])(?:~|\.{1,2})?\/[\w.@+-]+\/[\w.@+/-]*|\b[\w@+-][\w.@+-]*(?:\/[\w.@+-]+)*\/[\w@+-][\w.@+-]*\.[a-z][a-z0-9]{0,5}\b/i, "a file path", "say it in plain words; a path he needs belongs in a step"],
  [/\bAC\s?#?\d+\b|\bacceptance criteri(?:on|a)\b/, "an acceptance criterion", "say what it is about in plain words"],
];
const WEB_ADDRESS = /\bhttps?:\/\/\S+|\b(?:[\w-]+\.)+(?:com|org|net|dev|io|app|sh)\/\S*/gi;
export function forYouNoise(what, text) {
  const s = String(text == null ? "" : text).replace(WEB_ADDRESS, " ");
  for (const [rx, name, fix] of NOISE) { const m = rx.exec(s); if (m) return `the ${what} has ${name} in it ("${m[0].trim().slice(0, 60)}"): ${fix}`; }
  return "";
}
// b: a body of POST /v1/todos (the one door a to-do of Claude's comes through; the bridge's own rows are not held to it).
export function forYouRefusal(b) {
  const {kind, title, why, doneWhen} = b || {}, k = kind == null || kind === "" ? "for-you" : KIND_ALIASES[String(kind)] || String(kind);
  if (k !== "for-you") return "";
  const steps = (Array.isArray(b.steps) ? b.steps : [b.steps]).map(s => s && typeof s === "object" ? s.text : s);
  const has = v => !!String(v == null ? "" : v).trim();
  const missing = [has(why) ? "" : "a why (--why \"<one line: why it matters to him>\")", steps.some(has) ? "" : "a step (--step \"<the first thing to do>\")", has(doneWhen) ? "" : "a done-when (--done-when \"<how he knows it is done>\")"].filter(Boolean);
  if (missing.length) return "a for-you to-do must make sense to someone who has not read the chat. Add " + missing.join(" and ") + ". Work for Claude is --kind for-claude";
  const no = forYouNoise("title", title) || forYouNoise("why", why);
  return no ? "a for-you to-do is in plain words: " + no : "";
}
const WAIT_PROSE = /\b(once|after|when|until)\s+(?:the\s+)?(?:(?:to-?do|row|pr|mr|change|issue|pull request)\s+)?((?:[\w.-]+)?[#!]\d+)\s+(?:lands?|merges?|is\s+merged|has\s+merged|is\s+done|is\s+closed|is\s+ticked|closes|finishes|ships|is\s+in|goes\s+in|is\s+live)\b/i;
export const todoProseWait = text => { const m = WAIT_PROSE.exec(String(text == null ? "" : text)); return m ? m[0].replace(/\s+/g, " ") : ""; };
export function todoDoorRefusal({kind, title, why, steps, stepState, waits, notBefore}) {
  if (!TODO_WORK_KINDS.includes(kind)) return "";
  const list = steps || [], st = stepState || [];
  const k = list.findIndex((text, i) => !(st[i] && st[i].who === "user") && stepAsksUser(text));
  if (k >= 0) return "step " + (k + 1) + " asks the user: make it his step (--step-you \"<the question>\") or ask now (--ask \"<the question>\" --todo <row>)";
  if (kind === "for-claude" && stepAsksUser(title) && !st.some(x => x && x.who === "user")) return "the title asks the user: give the row his step (--step-you \"<the question>\") or ask now (--ask)";
  if (!(waits && waits.length) && !notBefore) {
    const hit = [why, ...list].map(todoProseWait).find(Boolean);
    if (hit) return "\"" + hit + "\" is a wait written in prose: say it with --waits-on <row | change:<id> | agent:<id>> or --not-before <time>, so the row is not counted as idle";
  }
  return "";
}

// Idle (the plan's "stuck in Claude's lane" rule; "stuck" already means a worker with no sign of life). An open row is
// ACCOUNTED FOR when a live worker is on it, it waits on something (a row, an agent, a change, a not-before time), it is
// the user's move, or it sits in Later with no date behind it. Any other open row whose move is Claude's is idle once
// it has sat that way for TODO_IDLE_MS (by priority). Sharper, TODO_IDLE_SHARP_MS: a row whose worker reported
// needs-decision while the row waits on nothing (no question linked: --ask --todo <row> makes that wait), and one whose
// worker ended without landing (blocked, failed, stopped, not proved). A Later row whose not-before time has passed is
// Claude's again from that time. Only these clear it: a worker starts, a wait or a time is added, it is passed to the
// user, it is ticked or deleted. Derived from stored fields (`work.stAt` is stamped by the settle); never stored itself.
//   todoIdle(box, t, byId, now) → {since, why} | null
const HOUR = 3600 * 1000;
export const TODO_IDLE_MS = {high: 4 * HOUR, normal: 24 * HOUR, low: 72 * HOUR};
export const TODO_IDLE_SHARP_MS = 15 * 60 * 1000;
export const TODO_IDLE_WEEK_MS = 7 * 24 * HOUR;  // idle this long: the "Still want these?" row asks the user
export const TODO_IDLE_HOLD_MS = 48 * HOUR;      // ... but not in the first two days after this rule went live on a bridge
export const TODO_IDLE_SAY_MS = 24 * HOUR;       // one TODO IDLE line a day at most
export const TODO_STALE_MAX = 30;                // rows one "Still want these?" row lists
export function todoIdle(box, t, byId = null, now = Date.now()) {
  if (!t || t.done || todoIsExternal(t) || t.source === "question" || t.stale) return null;
  const turn = todoTurn(t);
  const dated = turn === "later" && +t.notBefore > 0 && +t.notBefore <= now; // Later is no hiding place: its date passed
  if (turn !== "claude" && !dated) return null;
  if (todoWaits(box, t, byId, now).length || (t.closesOn && t.closesOn.length)) return null; // it waits, or it closes by itself when its change or agent lands
  const st = t.work ? t.work.st || "" : "";
  if (t.work && todoStarted(t) && st !== "decision") return null; // a live worker is on it
  const idle = (since, limit, why) => now - since >= limit ? {since, why} : null;
  if (t.work) return idle(+t.work.stAt || todoTurnAt(t), TODO_IDLE_SHARP_MS, st === "decision" ? "its worker needs a decision, no question asked" : "its worker ended: " + st);
  return idle(dated ? Math.max(+t.notBefore, +t.turnAt || 0) : todoTurnAt(t), TODO_IDLE_MS[t.priority] || TODO_IDLE_MS.normal, dated ? "its date passed" : "no worker, no wait");
}
// "5 d", "7 h", "20 min": an idle age in one short word pair.
export const todoIdleAge = ms => ms >= 48 * HOUR ? Math.floor(ms / (24 * HOUR)) + " d" : ms >= HOUR ? Math.floor(ms / HOUR) + " h" : Math.max(1, Math.floor(ms / 60000)) + " min";
export const todoIdleText = (idle, now = Date.now()) => "Idle " + todoIdleAge(now - idle.since) + " · " + idle.why;
// Every idle row, the longest idle first: [{t, idle}].
export function todosIdleRows(box, now = Date.now()) {
  const byId = new Map(box.todos.map(x => [x.id, x]));
  return box.todos.map(t => ({t, idle: todoIdle(box, t, byId, now)})).filter(x => x.idle).sort((a, b) => a.idle.since - b.idle.since || a.t.id - b.t.id);
}
// The watcher's line (printed as `TODO IDLE: ...`): "#450 Install the note model (5 d, low); #645 Refresh the README (2 d).
// Start it, pass it, date it or drop it."
export const TODO_IDLE_LINE_MAX = 8;
export function todoIdleLine(rows, now = Date.now()) {
  const one = ({t, idle}) => "#" + t.id + " " + String(t.title).replace(/\s+/g, " ").slice(0, 60) + " (" + todoIdleAge(now - idle.since) + (t.priority && t.priority !== "normal" ? ", " + t.priority : "") + ")";
  return rows.slice(0, TODO_IDLE_LINE_MAX).map(one).join("; ") + (rows.length > TODO_IDLE_LINE_MAX ? "; and " + (rows.length - TODO_IDLE_LINE_MAX) + " more (--todo-list --idle)" : "") + ". Start it, pass it, date it or drop it.";
}
// The settle's idle part. `clock` is {liveAt, saidAt}, kept by the caller in its own small file (todos.json is never
// rewritten for a clock). Answers {changed, clock, say}: `changed` when a row changed, `clock` when the clock did, and
// `say` the idle rows to print now (at most one line per TODO_IDLE_SAY_MS). It also keeps the backstop:
// rows idle for TODO_IDLE_WEEK_MS are listed in ONE bridge-made for-you row ("Still want these? 3 rows have sat with
// Claude over a week"; stored `stale: [ids]`), each with Do it now / Not before / Drop (todosAct "stale"). New rows join
// the open one; a row that is no longer idle leaves it; an empty one ticks itself. A row he was asked about is not asked
// about again for another week (`staleAsked`). Held for TODO_IDLE_HOLD_MS after the rule first ran here (`clock.liveAt`).
export function todosIdleSettle(box, clock, now = Date.now(), opts = {}) {
  let changed = false, ticked = false;
  if (!(+clock.liveAt > 0)) { clock.liveAt = now; ticked = true; }
  const rows = todosIdleRows(box, now), idleIds = new Set(rows.map(x => x.t.id));
  const sayMs = opts.sayMs == null ? TODO_IDLE_SAY_MS : opts.sayMs;
  let say = [];
  if (rows.length && now - (+clock.saidAt || 0) >= sayMs) { say = rows; clock.saidAt = now; ticked = true; }
  let row = box.todos.find(t => !t.done && Array.isArray(t.stale));
  if (row) { // rows that were settled since leave the list
    const keep = row.stale.filter(id => idleIds.has(id));
    if (keep.length !== row.stale.length) { row.stale = keep; changed = true; if (keep.length) staleWords(box, row); row.rev = ++box.last; }
    if (!row.stale.length) { todoTick(box, row, now, {doneBy: "auto", doneNote: "every row it listed was settled"}); delete row.unseen; delete row.catchUp; row = null; changed = true; } // nothing left to ask: Done, never Catch up
  }
  if (now - clock.liveAt >= (opts.holdMs == null ? TODO_IDLE_HOLD_MS : opts.holdMs)) {
    const fresh = rows.filter(({t, idle}) => now - idle.since >= TODO_IDLE_WEEK_MS && now - (+t.staleAsked || 0) >= TODO_IDLE_WEEK_MS && !(row && row.stale.includes(t.id))).map(x => x.t);
    const room = TODO_STALE_MAX - (row ? row.stale.length : 0);
    if (fresh.length && room > 0) {
      if (!row) { row = {id: ++box.next, title: "", kind: "for-you", created: now, done: false, rev: 0, stale: [], readyAt: now}; box.todos.push(row); }
      for (const t of fresh.slice(0, room)) { row.stale.push(t.id); t.staleAsked = now; }
      staleWords(box, row);
      row.rev = ++box.last;
      changed = true;
    }
  }
  return {changed, clock: ticked, say};
}
// The backstop row's own words, from its list (a client that does not know `stale` still reads a whole row).
function staleWords(box, row) {
  const n = row.stale.length, byId = new Map(box.todos.map(x => [x.id, x]));
  row.title = "Still want these? " + n + (n === 1 ? " row has" : " rows have") + " sat with Claude over a week";
  row.why = "Nobody is working on " + (n === 1 ? "it" : "them") + " and nothing says what " + (n === 1 ? "it waits" : "they wait") + " for. For each: do it now, give it a date, or drop it.";
  row.detail = clip(row.why + "\n" + row.stale.map(id => "#" + id + " " + ((byId.get(id) || {}).title || "")).join("\n"), TODO_DETAIL_MAX);
}
// His answer for one listed row (action "stale" on the backstop row; body {row, do: "now"|"notbefore"|"drop", notBefore?}):
//   now        high priority and Claude's move as of now (the caller sends TODO READY);
//   notbefore  a not-before time (required), as the `notbefore` action sets it;
//   drop       the row is deleted.
// The listed row leaves the list; the last one ticks the backstop row. Answers {todo: the backstop row, row, did}.
export const TODO_STALE_DOS = ["now", "notbefore", "drop"];
function staleSet(box, t, body, now) {
  if (!Array.isArray(t.stale)) throw fail(400, "#" + t.id + " lists no rows to settle");
  if (t.done) throw fail(409, "#" + t.id + " is done");
  const id = Math.floor(+(body && body.row)), did = String((body && body.do) || "");
  if (!TODO_STALE_DOS.includes(did)) throw fail(400, "do is " + TODO_STALE_DOS.join(", "));
  if (!t.stale.includes(id)) throw fail(404, "#" + t.id + " does not list #" + id);
  const x = box.todos.find(y => y.id === id);
  if (x && !x.done) {
    if (did === "now") { x.priority = "high"; x.turnAt = now; if (x.kind === "open") x.kind = "for-claude"; delete x.notBefore; delete x.later; x.rev = ++box.last; }
    else if (did === "notbefore") {
      const v = parseNotBefore(body.notBefore, now);
      if (!v) throw fail(400, "give a time: notBefore \"48h\" or \"2026-12-20\"");
      x.notBefore = v; x.blk = true; delete x.readyAt; x.rev = ++box.last;
    } else { box.todos = box.todos.filter(y => y !== x); for (const y of box.todos) if (y.blockedBy) { y.blockedBy = y.blockedBy.filter(w => w.todo !== id); if (!y.blockedBy.length) delete y.blockedBy; } box.last++; }
  }
  t.stale = t.stale.filter(y => y !== id);
  if (t.stale.length) { staleWords(box, t); t.rev = ++box.last; } else todoTick(box, t, now); // his own answers closed it: a plain tick of his, straight to Done
  return {todo: t, changed: true, stale: {row: id, did}};
}
// A done row's status chip: views/todos.mjs todoStatus (re-exported above), served as `status` where one is shown.
// Counted on the app icon's badge (the board counts the rows a tab lists itself): his own ready for-you rows. Issue, plan, ci and question rows (they carry `ext`)
// are his backlog, not "waiting on you now". A review row (story #178: someone commented on his change) is: it waits on his reply.
export const todoWaitsOnHim = (t, waits) => !t.done && todoTurn(t) === "you" && (!t.ext || t.source === "review") && !waits;
export const openCount = box => box.todos.filter(t => !t.done && t.source !== "question" && !todoIsAlert(t)).length;
const alertCount = box => box.todos.filter(t => !t.done && todoIsAlert(t)).length; // held to the same guard, on its own
// The list is long: one line to the main session when it reaches TODOS_LONG open rows. `clock` is the idle rule's
// ({longAt}); under TODOS_LONG_AGAIN it is armed again. Answers {clock: it changed, say: the line, or ""}.
export function todosLongSettle(box, clock, now = Date.now()) {
  const n = openCount(box);
  if (+clock.longAt > 0) { if (n >= TODOS_LONG_AGAIN) return {clock: false, say: ""}; delete clock.longAt; return {clock: true, say: ""}; }
  if (n < TODOS_LONG) return {clock: false, say: ""};
  clock.longAt = now;
  return {clock: true, say: "the to-do list is long: " + n + " open rows, alerts not counted. Close what is done or moot and join what belongs together. Nothing is refused before " + TODOS_OPEN_MAX + "."};
}
export const todoIsCardQuestion = t => !!t && t.source === "question" && !!t.ask; // answered only through its card
// The `from` fields' shapes: names a shell would read as anything but a word are refused ("-x", "..", spaces, quotes, $).
const FROM_RX = {
  agent: /^[\w.:-]{1,64}$/,
  app: /^[\w.-]{1,40}$/,
  repo: /^[A-Za-z0-9_][A-Za-z0-9._\/-]{0,99}$/,
  branch: /^[A-Za-z0-9_][A-Za-z0-9._\/-]{0,199}$/,
  worktree: /^\/[A-Za-z0-9._\/-]{1,299}$/,
  change: /^[A-Za-z0-9._!#\/-]{1,80}$/,
  url: /^https?:\/\/[A-Za-z0-9._~:\/?#\[\]@!&'()*+,;=%-]{1,490}$/,
  commit: /^[0-9a-f]{7,40}$/,
  file: /^[A-Za-z0-9._\/-]{1,300}$/,
};
const dotted = s => s.split("/").some(x => x === "..") || /\.\.|\/\/|^-/.test(s);
// A link with a user name or password before the host ("https://x@evil.example/"): shown as a link, it reads as another
// site (should-fix 17). One that does not parse is refused too.
const hasUserinfo = s => { try { const u = new URL(s); return !!(u.username || u.password) || /^https?:\/\/[^/?#]*@/i.test(s); } catch (err) { return true; } };

const fail = (code, message) => Object.assign(new Error(message), {code});
// UTF-8 bytes at most, never splitting a character; an ellipsis marks the cut.
function clip(s, max) {
  if (Buffer.byteLength(s) <= max) return s;
  let out = "", n = 3;
  for (const ch of s) { const b = Buffer.byteLength(ch); if (n + b > max) break; out += ch; n += b; }
  return out + "…";
}

// Structured details (to-do #283): a row may carry why (one short line), steps (an ordered list) and doneWhen (one line)
// instead of a free-text detail. --todo-add --why / --step (repeatable) / --done-when, or POST {why, steps, doneWhen}.
// Stored as those fields AND as `detail` composed from them (todoPartsText: "Why: …", a numbered list, "Done when: …"), so
// --todo-list, the links scan and an older client still read it. A client that knows the fields draws a Why line, a
// numbered list and a Done-when line; text in backticks is monospace, links clickable.
// A run-on detail ("Why: … Steps: 1) … 2) … Done when: …" on one line) is split by todoSplitDetail: on the way in by the
// CLI (one over TODO_RUNON_MIN characters is split or refused with a hint), and on read by todosView for an old row that
// has no parts, so rows stored before this change show structured too.
export const TODO_PART_MAX = 1000, TODO_STEPS_MAX = 30, TODO_RUNON_MIN = 300;
export const TODO_PARTS_HINT = "give it as parts: --why \"<one line>\" --step \"<first>\" --step \"<second>\" --done-when \"<how we know it is done>\"";
const partText = (v, what) => {
  const s = String(v == null ? "" : v).replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (Buffer.byteLength(s) > TODO_PART_MAX) throw fail(400, what + " is at most " + TODO_PART_MAX + " characters");
  return s;
};
// {why, steps, doneWhen} checked from a body (each absent when empty), or null when it has none of them. Throws 400.
// A step that starts with "!" (to-do #295) is a "tell" step: ticking it sends Claude a message (Claude needs to act or to
// know after it). The "!" and the spaces after it are cut. A step may also be {text, input: "<label>"} (an input step,
// msg #460): it shows a one-line field for a value (an account name, a build number; never a password or a key), it is
// ticked by entering the value, and that value always goes to Claude (an input step is a tell step too).
// `stepMeta` (present only when some step is marked): one {tell?, input?} per step, in order.
export const TODO_STEP_VALUE_MAX = 500, TODO_STEP_INPUT_MAX = 80;
// An input label that asks for a secret is refused (the field is for plain values; a secret goes in a password manager).
const SECRET_LABEL = /\b(pass(word|phrase|code)?|pwd|secret|api[ -_]?key|private[ -_]?key|access[ -_]?key|token|pin|otp|2fa|mfa|seed phrase|recovery code)s?\b/i;
// A value that looks like a key or a token is refused (it would sit in plain text in the bridge's state and Claude's chat).
const SECRET_VALUE = /^(sk-|sk_live_|rk_live_|ghp_|gho_|ghs_|github_pat_|xox[abposr]-|AKIA[0-9A-Z]{12}|AIza|glpat-|-----BEGIN)|-----BEGIN [A-Z ]*PRIVATE KEY/;
export const TODO_SECRET_HINT = "not for passwords, keys or tokens: keep those in your password manager";
export function todoStepInputLabel(v, what = "input") {
  const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  if (!s) throw fail(400, what + " needs a label: what to paste here");
  if (s.length > TODO_STEP_INPUT_MAX) throw fail(400, what + " is at most " + TODO_STEP_INPUT_MAX + " characters");
  if (SECRET_LABEL.test(s)) throw fail(400, what + " \"" + s + "\" asks for a secret; a step's field is " + TODO_SECRET_HINT);
  return s;
}
export function todoStepValue(v) {
  const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  if (Buffer.byteLength(s) > TODO_STEP_VALUE_MAX) throw fail(400, "a step's value is at most " + TODO_STEP_VALUE_MAX + " characters");
  if (SECRET_VALUE.test(s)) throw fail(400, "that value looks like a key or a token; a step's field is " + TODO_SECRET_HINT);
  return s;
}
export function todoParts(b) {
  if (!b || (b.why == null && b.steps == null && b.doneWhen == null)) return null;
  const why = partText(b.why, "why"), doneWhen = partText(b.doneWhen, "doneWhen");
  const raw = b.steps == null ? [] : Array.isArray(b.steps) ? b.steps : [b.steps];
  if (raw.length > TODO_STEPS_MAX) throw fail(400, "at most " + TODO_STEPS_MAX + " steps");
  const meta = [], steps = [];
  for (const [i, x] of raw.entries()) {
    const obj = x && typeof x === "object" && !Array.isArray(x);
    let s = partText(obj ? x.text : x, "step " + (i + 1));
    const told = s.startsWith("!") || (obj && x.tell === true);
    if (s.startsWith("!")) s = s.slice(1).trim();
    if (!s) continue;
    const input = obj && x.input != null ? todoStepInputLabel(x.input, "step " + (i + 1) + "'s input") : "";
    const who = obj && x.who != null && x.who !== "" ? (String(x.who) === "you" ? "user" : String(x.who)) : "";
    if (who && !TODO_STEP_WHO.includes(who)) throw fail(400, "step " + (i + 1) + "'s who is user or claude");
    const options = obj && x.options != null ? todoStepOptions(x.options, "step " + (i + 1) + "'s options") : null;
    if (options && who !== "user") throw fail(400, "step " + (i + 1) + ": options are for a step the user answers (who: \"user\")");
    if (options && input) throw fail(400, "step " + (i + 1) + ": options or an input, not both");
    steps.push(s);
    meta.push({...(who ? {who} : {}), ...(told || input || who === "user" ? {tell: true} : {}), ...(input ? {input} : {}), ...(options ? {options} : {})}); // a user step is always a tell step: his tick reaches Claude
  }
  if (!why && !steps.length && !doneWhen) return null;
  return {...(why ? {why} : {}), ...(steps.length ? {steps} : {}), ...(doneWhen ? {doneWhen} : {}), ...(meta.some(m => m.tell || m.who) ? {stepMeta: meta} : {})};
}
// Step checkboxes (to-do #295). A row with steps keeps `stepState`, a list beside `steps` (same order; a missing entry is
// an unticked plain step): {tell?: true, input?: "<label>", value?: "<text>", done?: true, by?: "user"|"claude", at?: ms}.
//   tell / input: set when the row is made; ticking a tell step sends Claude a message (server.mjs todoStepTold); an
//   input step is ticked only with a value, which the message carries.
//   done/by/at/value: ticked, by his tap (board, app) or by Claude (--todo-step), when, and the value entered.
// Served on every row with steps as `stepState` [{done, tell, input?, value?, by?, at?}] (full length) and `stepTicks: true`
// when the hand may tick them (not a source's row, a question or a result). Action `step` {step: n (1-based),
// done: true|false, value?}:
//   - ticking the last unticked step of an open row closes the row, the same tick as the row's own (Catch up, the cap, a
//     started row refused to Claude without force); the row keeps `closedByStep: n`, so the row's Undo un-ticks that step too.
//   - un-ticking a step (its value goes too) of a done row opens the row again (the row's own undo path).
//   - the answer's `step` {n, of, text, tell, done, closed, value?} tells the server whether to message Claude: his tick of a
//     tell (or input) step, or of the step that closed the row; Claude's own ticks and every un-tick send nothing.
export const todoStepTickable = t => !!t && !todoIsExternal(t) && t.source !== "question" && t.kind !== "result" && !t.runOf; // story #324: a run record is history
export const todoStepState = t => (t.steps || []).map((_, i) => {
  const x = (t.stepState || [])[i] || {};
  return {done: !!x.done, tell: !!x.tell, ...(TODO_STEP_WHO.includes(x.who) ? {who: x.who} : {}), ...(Array.isArray(x.options) && x.options.length ? {options: x.options} : {}), ...(x.back ? {back: true} : {}), ...(x.input ? {input: x.input} : {}), ...(x.done && x.value ? {value: x.value} : {}), ...(x.done && x.by ? {by: x.by} : {}), ...(x.done && x.at ? {at: x.at} : {})};
});
// The detail text the parts make (stored as `detail` beside them).
export const todoPartsText = p => [p.why ? "Why: " + p.why : "", p.steps && p.steps.length ? "Steps:\n" + p.steps.map((s, i) => (i + 1) + ". " + s).join("\n") : "", p.doneWhen ? "Done when: " + p.doneWhen : ""].filter(Boolean).join("\n\n");
// A one-line detail cut at its labels: "Why:", "Steps:" and "Done when:" (any case), steps numbered 1) 2) … (or 1. 2. …,
// counted in order so a "build 41." inside a step is not a step). Answers {why?, steps, doneWhen?} or null when it cannot
// be cut cleanly (no numbered steps, a label out of order).
export function todoSplitDetail(text) {
  const s = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  const at = rx => { const m = rx.exec(s); return m ? {i: m.index, end: m.index + m[0].length} : null; };
  const why = at(/\bwhy:\s*/i), stepsL = at(/\bsteps?:\s*/i), done = at(/\bdone when:\s*/i);
  const stepsFrom = stepsL ? stepsL.end : (() => { const m = /(^|\s)1[).]\s/.exec(s); return m ? m.index + m[1].length : -1; })();
  if (stepsFrom < 0) return null;
  const stepsTo = done && done.i >= stepsFrom ? done.i : s.length;
  if (done && done.i < stepsFrom) return null;
  if (why && why.i > (stepsL ? stepsL.i : stepsFrom)) return null;
  const region = s.slice(stepsFrom, stepsTo);
  const marks = [], rx = /(^|\s)(\d{1,2})[).]\s+/g;
  let m, want = 1;
  while ((m = rx.exec(region))) if (+m[2] === want) { marks.push({i: m.index + m[1].length, end: m.index + m[0].length}); want++; }
  if (!marks.length || region.slice(0, marks[0].i).trim()) return null;
  const steps = marks.map((k, j) => region.slice(k.end, j + 1 < marks.length ? marks[j + 1].i : region.length).trim().replace(/\s*[;,]$/, ""));
  if (steps.some(x => !x)) return null;
  const head = s.slice(0, stepsL ? stepsL.i : stepsFrom);
  const w = (why ? head.slice(0, why.i) + " " + head.slice(why.end) : head).replace(/\s+/g, " ").trim();
  const d = done ? s.slice(done.end).trim() : "";
  try { return todoParts({why: w, steps, doneWhen: d}); } catch (err) { return null; }
}
// A detail that reads as one run-on line of labelled parts: no line breaks, and "Steps:" or both "1)" and "2)" in it.
export const todoRunOn = d => !!d && !/\n/.test(d) && (/\bsteps?:/i.test(d) || (/(^|\s)1\)/.test(d) && /(^|\s)2\)/.test(d)));

export function todosLoad(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (j && Array.isArray(j.todos)) return {last: +j.last || 0, next: +j.next || 0, ...(typeof j.digestDay === "string" ? {digestDay: j.digestDay} : {}), ...(Number.isFinite(j.decisionsSince) ? {decisionsSince: j.decisionsSince} : {}), ...(Number.isFinite(j.decisionsBackfilled) ? {decisionsBackfilled: j.decisionsBackfilled} : {}), todos: j.todos.filter(t => t && Number.isInteger(t.id)).map(t => Object.hasOwn(STORED_KINDS, t.kind) ? {...t, kind: STORED_KINDS[t.kind]} : t)};
  } catch (err) { /* none yet */ }
  return {last: 0, next: 0, todos: []};
}
export function todosSave(file, box) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(box, null, 1));
  fs.renameSync(tmp, file);
}

// A new to-do from {title, detail?, kind?, app?, note?, order?, blockedBy?: ["52" | "#52" | "agent:<id>" | "change:<id>"]}. findAgent(id)
// answers the agents row (own id or aka) or null; findChange(id) the changes row or null. Throws {code: 400} on a bad body or wait, {code: 409} past 200 open.
// opts.posted (the POST route, so every real row): `from` is always stored and a for-you / for-claude row needs a detail
// (or noDetail: true). Without it (the store's own tests) `from` is stored only when the body has one.
// A row's story (docs/stories.md): "owner/repo#12", kept as written. The shape only is checked here: the bridge makes no
// call to the forge. "" / null / "none" → "" (no story).
export function parseStory(v) {
  if (v == null || v === "" || String(v).trim().toLowerCase() === "none") return "";
  const ref = storyRef(v);
  if (!ref) throw fail(400, "story is a story's reference (owner/repo#12) or none; not " + JSON.stringify(String(v).slice(0, 60)));
  return ref;
}
// A row's hand-made group (story #358): a short name the To-do panel draws its rows under, one header a group. Spaces
// squeezed, at most TODO_GROUP_MAX characters, no control characters. "" / null / "none" → "" (no group).
export const TODO_GROUP_MAX = 40;
export function parseGroup(v) {
  if (v == null) return "";
  if (typeof v !== "string") throw fail(400, "group is a short name or none");
  const g = v.replace(/\s+/g, " ").trim();
  if (g === "" || g.toLowerCase() === "none") return "";
  if (/[\u0000-\u001f\u007f]/.test(g)) throw fail(400, "a group's name has no control characters");
  if (g.length > TODO_GROUP_MAX) throw fail(400, "a group's name is at most " + TODO_GROUP_MAX + " characters");
  return g;
}
// The product a new row belongs to (bridge/todo-product.mjs): the server gives the finder once, and every maker of rows
// here asks it as the row is made, never after, so a group a person set or cleared stays. The finder: (box, t, {parent,
// key, inherit}) → a group's name or "". None (the store's own tests), or one that fails: the row is made with no group.
let todoPlacer = null;
export function todosPlaceWith(fn) { todoPlacer = fn; }
function placeTodo(box, t, opts = {}) {
  if (t.group || !todoPlacer) return;
  try { const g = parseGroup(todoPlacer(box, t, opts)); if (g) t.group = g; } catch (err) { console.error("to-do #" + t.id + ": no product found: " + err.message); }
}
// opts.parent / opts.key / opts.inherit: what the row is made from (todo-product.mjs); a body with a `group`, "none" too, is never placed.
export function todosAdd(box, b, now = Date.now(), findAgent = () => null, findChange = () => null, opts = {}) {
  if (!b || typeof b !== "object") throw fail(400, "a to-do needs a title");
  const title = String(b.title == null ? "" : b.title).replace(/\s+/g, " ").trim();
  if (!title) throw fail(400, "a to-do needs a title");
  const cut = todoTitleSplit(title); // to-do #2190: one past the cap leads the detail (or the why), never dropped
  const more = cut.more ? "…" + cut.more : "";
  const kind = b.kind == null || b.kind === "" ? "for-you" : KIND_ALIASES[String(b.kind)] || String(b.kind);
  if (!TODO_KINDS.includes(kind)) throw fail(400, "kind is " + TODO_KINDS.join(" or "));
  const parts0 = todoParts(b); // to-do #283: why / steps / doneWhen
  const parts = parts0 && more ? {...parts0, why: more + (parts0.why ? "\n\n" + parts0.why : "")} : parts0;
  const given = b.detail == null ? "" : String(b.detail).replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "");
  if (parts && given) throw fail(400, "give a detail or why / steps / doneWhen, not both");
  const detail = parts ? todoPartsText(parts) : more ? more + (given ? "\n\n" + given : "") : given;
  const app = b.app == null ? "" : String(b.app).trim().slice(0, 40);
  if (app && !/^[\w.-]+$/.test(app)) throw fail(400, "bad app id");
  const note = b.note == null || b.note === "" ? 0 : Math.floor(+b.note);
  if (!(note >= 0)) throw fail(400, "note is a note number");
  const order = b.order == null || b.order === "" ? 0 : parseOrder(b.order, false);
  const priority = b.priority == null || b.priority === "" ? "normal" : parsePriority(b.priority);
  const attention = parseAttention(b.attention);
  const notBefore = kind === "result" ? 0 : parseNotBefore(b.notBefore, now);
  const every = b.every == null || b.every === "" ? null : parseEvery(b.every); // story #324: a string only, one closed grammar
  if (every && !TODO_REPEAT_KINDS.includes(kind)) throw fail(400, "only a for-you or for-claude row repeats; not a " + kind + " row");
  if (every && notBefore) throw fail(400, "--every sets the first time itself: give --every or --not-before, not both");
  const images = todoImages(b.images);
  const story = parseStory(b.story);
  const group = parseGroup(b.group);
  const jobParts = jobPartsParse(b.parts); // story #460: a job in parts
  if (jobParts.length && !TODO_WORK_KINDS.includes(kind)) throw fail(400, "only a for-claude or open row has parts (a job's PRs); not a " + kind + " row");
  if (opts.posted) { // a retry or a second add of the same row (item 4): the first one answers
    const dup = todoDup(box, kind, title, b.from, now, findAgent);
    if (dup) { opts.dup = dup.id; return dup; }
  }
  if (kind !== "result" && (opts.alert ? alertCount(box) : openCount(box)) >= TODOS_OPEN_MAX) throw fail(409, "already " + TODOS_OPEN_MAX + " open to-dos; mark some done first");
  const waits = b.blockedBy == null || kind === "result" ? [] : checkWaits(box, null, parseWaits(b.blockedBy), findAgent, findChange);
  const closes = b.closesOn == null || kind === "result" ? [] : checkCloses(null, parseClosesOn(b.closesOn), findAgent, findChange);
  if (every && closes.length) throw fail(400, REPEAT_NO_CLOSES);
  if (opts.posted) { const no = todoDoorRefusal({kind, title, why: parts && parts.why, steps: parts && parts.steps, stepState: parts && parts.stepMeta, waits, notBefore: notBefore || (every ? 1 : 0)}); if (no) throw fail(400, no); }
  const noDetail = !detail && TODO_NEEDS_DETAIL.includes(kind) && (opts.posted || b.noDetail === true);
  if (noDetail && b.noDetail !== true) throw fail(400, "a " + kind + " to-do needs a detail: " + TODO_NO_DETAIL_MSG);
  const from = opts.posted || b.from != null ? todoFrom(b.from, {app, now, findAgent}) : null;
  const t = {id: ++box.next, title: cut.title, kind, created: now, done: false, rev: ++box.last};
  if (detail) t.detail = clip(detail, TODO_DETAIL_MAX);
  if (parts) { const {stepMeta, ...p} = parts; Object.assign(t, p); if (stepMeta) t.stepState = stepMeta; }
  if (app) t.app = app;
  if (note) t.note = note;
  if (images.length) t.images = images;
  if (order) t.order = order;
  if (priority !== "normal") t.priority = priority;
  if (attention) t.attention = attention;
  if (waits.length) { t.blockedBy = waits; t.blk = true; }
  if (notBefore) { t.notBefore = notBefore; t.blk = true; }
  if (every) { t.every = every; t.notBefore = nextDue(every, now); t.blk = true; } // story #324: the first due time
  if (story) t.story = story;
  if (group) t.group = group;
  if (jobParts.length) t.parts = jobParts;
  if (closes.length) t.closesOn = closes;
  if (from) t.from = from;
  if (Array.isArray(opts.changes) && kind !== "result") { // issue #52: the changes it names, and the ones it closes on
    const named = todoNamedChanges(title + "\n" + detail, opts.changes, from && from.repo);
    const waited = new Set(waits.filter(w => w.change != null).map(w => w.change));
    const seen = new Set(), links = [];
    for (const c of [...named, ...closes.filter(x => x.change != null).map(x => opts.changes.find(y => y && y.id === x.change)).filter(Boolean)]) {
      if (seen.has(c.id) || waited.has(c.id) || links.length >= TODO_LINKS_MAX) continue;
      seen.add(c.id);
      links.push({change: c.id, label: changeRefOf(c), st: c.state || ""});
    }
    if (links.length) t.links = links;
  }
  if (noDetail) t.noDetail = true;
  if (b.group == null) placeTodo(box, t, opts);
  box.todos.push(t);
  if (kind === "result") { delete t.blockedBy; delete t.blk; delete t.closesOn; todoTick(box, t, now, {doneBy: "claude", doneNote: RESULT_NOTE}); } // a result is a record, born done: only Catch up / Done show it
  return t;
}

// The row a new add would repeat (see the header's Duplicates), or null. from: the body's raw `from`; an agent id is
// matched through findAgent (its own id or aka).
const dupTitle = s => todoTitleSplit(s).title.toLowerCase().replace(/…$/, "");
function todoDup(box, kind, title, from, now, findAgent) {
  const f = from && typeof from === "object" && !Array.isArray(from) ? from : {};
  const msg = f.msg != null && f.msg !== "" ? +String(f.msg).replace(/^#/, "") || 0 : 0;
  const ag = f.agent != null && f.agent !== "" ? (findAgent(String(f.agent).trim()) || {id: String(f.agent).trim()}).id : "";
  const want = dupTitle(title);
  return box.todos.find(t => t.kind === kind && (!t.done || t.kind === "result") && now - (+t.created || 0) <= TODO_DUP_MS && now >= (+t.created || 0) &&
    dupTitle(t.title) === want && !todoIsExternal(t) && t.source !== "question" &&
    ((msg && t.from && t.from.msg === msg) || (ag && t.from && t.from.agent === ag) || (!msg && !ag && !(t.from && (t.from.msg || t.from.agent))))) || null;
}
// A checked `from` (#1999, #2000) from the body's `from` (an object; anything else is no fields): app (the row's app, else
// the body's, else the default app), at (now) always; agent's label from agents.json when it is known (an unknown agent id is
// refused: never a made-up source). Throws {code: 400} naming the first bad field.
export function todoFrom(f, {app = "", now = Date.now(), findAgent = () => null} = {}) {
  const o = f && typeof f === "object" && !Array.isArray(f) ? f : {};
  const one = (k, rx = FROM_RX[k]) => {
    if (o[k] == null || o[k] === "") return "";
    const v = String(o[k]).trim();
    const bad = k === "url" ? hasUserinfo(v) : k === "change" ? /^-/.test(v) || v.includes("..") : dotted(v); // should-fix 16, 17
    if (!rx.test(v) || bad) throw fail(400, "from." + k + " is not a " + k + ": " + JSON.stringify(v.slice(0, 80)));
    return v;
  };
  const out = {app: one("app") || app || DEFAULT_APP, at: now};
  if (o.msg != null && o.msg !== "") { const n = String(o.msg).replace(/^#/, ""); if (!/^\d{1,9}$/.test(n) || +n < 1) throw fail(400, "from.msg is a message number"); out.msg = +n; }
  const agent = one("agent");
  if (agent) {
    const a = findAgent(agent);
    if (!a) throw fail(400, "no agent " + agent + ": --from-agent takes an Agents row id");
    out.agent = a.id;
    if (a.label) out.label = String(a.label).replace(/\s+/g, " ").trim().slice(0, 80);
  }
  for (const k of ["repo", "branch", "worktree", "change", "url"]) { const v = one(k); if (v) out[k] = v; }
  const list = (k, rx, max) => {
    if (o[k] == null) return;
    const items = (Array.isArray(o[k]) ? o[k] : String(o[k]).split(",")).map(x => String(x).trim()).filter(Boolean);
    if (items.length > max) throw fail(400, "at most " + max + " " + k);
    for (const v of items) if (!rx.test(v) || dotted(v)) throw fail(400, "from." + k + " has a bad entry: " + JSON.stringify(v.slice(0, 80)));
    if (items.length) out[k] = [...new Set(items)];
  };
  list("commits", FROM_RX.commit, TODO_COMMITS_MAX);
  list("files", FROM_RX.file, TODO_FILES_MAX);
  return out;
}
// The change for a branch (#2000): the one changes row whose source is that branch, in the same repo when both say one
// (a forge path "Org/roundhouse" matches the folder "roundhouse"). Two or more candidates: none (never a guess).
export function todoBranchChange(from, changes) {
  if (!from || !from.branch || from.change || !Array.isArray(changes)) return null;
  const repoOk = c => !from.repo || !c.repo || c.repo === from.repo || c.repo.endsWith("/" + from.repo) || from.repo.endsWith("/" + c.repo);
  const hits = changes.filter(c => c && c.source === from.branch && repoOk(c));
  const open = hits.filter(c => c.state === "draft" || c.state === "open"), pick = open.length ? open : hits; // an open one first (as agents.mjs agentChangeFor)
  return pick.length === 1 ? pick[0] : null;
}

// done / undo / delete / foryou / block / unblock / order on an id. block takes body.waitsOn (the list), unblock body.waitsOn
// or nothing (every wait goes), order body.order (0 or null clears it). Answers {todo (null after delete), changed}. Throws {code: 404} for an unknown id.
// mine (default true: the store's own callers): the server's answer to "was this his own tap" (board or app); a hand tick
// that is not his (the CLI) leaves the row unseen with doneBy "claude" (Catch up).
// The answer also carries `turned` ("you" | "claude") when the action changed whose move the row is (a step ticked, a
// row passed): the server then pushes "Your turn" or wakes Claude with TODO READY.
export function todosAct(box, id, action, now = Date.now(), body = {}, findAgent = () => null, findChange = () => null, mine = true) {
  const row = box.todos.find(t => t.id === Math.floor(+id)), before = row ? todoTurn(row) : null;
  const r = todosActOne(box, id, action, now, body, findAgent, findChange, mine);
  if (r && r.changed && row && box.todos.includes(row)) {
    const turned = turnMoved(row, before, now, mine, r.step ? r.step.n : r.passed ? r.passed.n : 0);
    if (turned) r.turned = turned;
  }
  return r;
}
function todosActOne(box, id, action, now, body, findAgent, findChange, mine) {
  if (!TODO_ACTIONS.includes(action)) throw fail(400, "action is " + TODO_ACTIONS.join(", "));
  const n = Math.floor(+id), i = box.todos.findIndex(t => t.id === n);
  if (i < 0) throw fail(404, "no to-do #" + id);
  const t = box.todos[i];
  if (action === "dismiss" && t.source === "review") throw fail(400, "#" + t.id + " is a review comment: tick it (done) to mark it handled");
  if (action === "done" && ((body && body.force === true && todoIsExternal(t)) || t.source === "review")) action = "dismiss"; // --todo-done --force on a source's row (any tick of a review row, story #178): a dismiss, never a tick
  const no = todoHandRefusal(t, action);
  if (no) throw fail(400, no);
  if (action === "pause" || action === "resume" || action === "drop" || action === "every") return repeatSet(box, t, i, action, body, now); // story #324
  if (action === "dismiss") {
    if (t.done) return {todo: t, changed: false};
    const att = parseAttention(body && body.attention); if (att) t.attention = att;
    todoTick(box, t, now, {doneBy: "dismissed", doneNote: t.source === "review" ? "Marked handled by " + (mine ? "you" : "Claude") : "Dismissed by " + (mine ? "you" : "Claude") + ": back when its " + t.source + " reports something new"});
    t.dismissedAt = now; t.dismissedBy = mine ? "user" : "claude"; t.dismissSig = todoSourceSig(t);
    return {todo: t, changed: true, dismissed: true};
  }
  if (action === "decide") return questionDecide(box, t, now, body);
  if (action === "seen") { // Catch up: he has read how it ended
    if (!t.done) throw fail(400, "#" + t.id + " is not done; only a done row is marked seen");
    if (!t.unseen) return {todo: t, changed: false};
    delete t.unseen; t.rev = ++box.last; return {todo: t, changed: true};
  }
  if (action === "priority") return prioritySet(box, t, body, mine);
  if (action === "start") return workSet(box, t, body, findAgent, now);
  if (action === "part") { // story #460: add a part, or set one's worker, PR, parked or done
    if (!TODO_WORK_KINDS.includes(t.kind) || todoIsExternal(t) || t.source === "question") throw fail(400, "#" + t.id + " is a " + (t.source || t.kind) + " row: only a for-claude or open row has parts");
    const r = jobPartAct(t, body, findAgent, findChange, now);
    if (r.changed) t.rev = ++box.last;
    return {todo: t, changed: r.changed, part: r.part};
  }
  if (action === "image") { // to-do #212: body.images [{id, w, h}] (the server resolved them from the store) join the row's
    const add = todoImages(body && body.images);
    if (!add.length) throw fail(400, "image needs pictures: --todo-image " + t.id + " shot.png");
    const had = t.images || [], fresh = add.filter(x => !had.some(y => y.id === x.id));
    if (!fresh.length) return {todo: t, changed: false};
    if (had.length + fresh.length > TODO_IMAGES_MAX) throw fail(400, "#" + t.id + " has " + had.length + " pictures; at most " + TODO_IMAGES_MAX + " on a row");
    t.images = [...had, ...fresh];
    t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (action === "title") { // roundhouse#485: --todo-title renames a row (this Mac only); a source's row takes its source's title
    if (todoIsExternal(t)) throw fail(400, "#" + t.id + " comes from its " + t.source + "; its title is the " + t.source + "'s");
    const v = String(body && typeof body.title === "string" ? body.title : "").replace(/\s+/g, " ").trim();
    if (!v) throw fail(400, "title: the new title, one line");
    if (v.length > TODO_TITLE_MAX) throw fail(400, "title: at most " + TODO_TITLE_MAX + " characters");
    if (t.title === v) return {todo: t, changed: false};
    const no = t.kind === "for-you" ? forYouNoise("title", v) : ""; if (no) throw fail(400, no);
    t.title = v; t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (t.source === "question" && !["done", "undo", "delete"].includes(action)) throw fail(400, "#" + t.id + " is a question to him: only he ticks, un-ticks or deletes it (no waits, order or closes-on)");
  if (action === "notbefore") { // to-do #211: body.notBefore a time or span, or "none" to clear it
    if (t.done) throw fail(400, "#" + t.id + " is done; mark it not done first");
    if (t.kind === "result") throw fail(400, "#" + t.id + " is a result: a record, never waiting");
    const v = parseNotBefore(body ? body.notBefore : null, now);
    if ((+t.notBefore || 0) === v) return {todo: t, changed: false};
    if (v) { t.notBefore = v; t.blk = true; delete t.readyAt; } else delete t.notBefore; // cleared: the settle marks it ready (TODO READY)
    if (todoRepeats(t)) delete t.pushedAt; // story #324: a recurring row's moved run pushes "Your turn" again
    t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (action === "delete") { box.todos.splice(i, 1); box.last++; return {todo: null, changed: true}; }
  if (action === "step") return stepSet(box, t, now, body, findAgent, findChange, mine);
  if (action === "pass") return passSet(box, t, now, body, mine);
  if (action === "stale") return staleSet(box, t, body, now);
  if (action === "block") { // body.waitsOn and/or body.closesOn (#2012: --todo-block --closes-on)
    if (t.done) throw fail(400, "#" + t.id + " is done; mark it not done first");
    const hasCloses = body && body.closesOn != null;
    if (hasCloses && todoRepeats(t)) throw fail(400, REPEAT_NO_CLOSES); // story #324
    const add = !hasCloses || body.waitsOn != null ? checkWaits(box, t, parseWaits(body && body.waitsOn), findAgent, findChange) : [];
    const addC = hasCloses ? checkCloses(t, parseClosesOn(body.closesOn), findAgent, findChange) : [];
    if (!add.length && !addC.length) return {todo: t, changed: false};
    if (add.length) { t.blockedBy = [...(t.blockedBy || []), ...add]; t.blk = true; delete t.readyAt; }
    if (addC.length) t.closesOn = [...(t.closesOn || []), ...addC];
    t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (action === "closes") { // set the row's conditions (#2012): body.closesOn a list, or "none" / [] / null to clear them
    if (t.done) throw fail(400, "#" + t.id + " is done; mark it not done first");
    const v = body ? body.closesOn : null;
    const clear = v == null || (Array.isArray(v) && !v.length) || String(v).trim().toLowerCase() === "none";
    if (!clear && todoRepeats(t)) throw fail(400, REPEAT_NO_CLOSES); // story #324
    const next = clear ? [] : checkCloses({}, parseClosesOn(v), findAgent, findChange);
    if (JSON.stringify(next) === JSON.stringify(t.closesOn || [])) return {todo: t, changed: false};
    if (next.length) t.closesOn = next; else delete t.closesOn;
    t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (action === "unblock") {
    const had = t.blockedBy || [];
    const list = body && body.waitsOn != null && !(Array.isArray(body.waitsOn) && !body.waitsOn.length) ? parseWaits(body.waitsOn) : null;
    const time = !list && t.notBefore != null; // every wait goes, a start time too (the apps' "Move to ready"; to-do #211)
    if (time) delete t.notBefore;
    if (!had.length) { if (time) t.rev = ++box.last; return {todo: t, changed: time}; }
    const gone = w => !list || list.some(x => x.todo != null ? w.todo === x.todo : x.change != null ? w.change === x.change : w.agent != null && (w.agent === x.agent || w.agent === (findAgent(x.agent) || {}).id));
    const keep = had.filter(w => !gone(w));
    if (keep.length === had.length) { if (time) t.rev = ++box.last; return {todo: t, changed: time}; }
    if (keep.length) t.blockedBy = keep; else delete t.blockedBy;
    t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (action === "story") { // docs/stories.md: the story this row works on (body.story a reference, or "none")
    const v = parseStory(body ? body.story : null);
    if ((t.story || "") === v) return {todo: t, changed: false};
    if (v) t.story = v; else delete t.story;
    t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (action === "group") { // story #358: the hand-made group the panel draws it under (body.group a name, or "none")
    const v = parseGroup(body ? body.group : null);
    if ((t.group || "") === v) return {todo: t, changed: false};
    if (v) t.group = v; else delete t.group;
    t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (action === "order") {
    const n = body && body.order != null && body.order !== "" ? parseOrder(body.order, true) : 0;
    if ((t.order || 0) === n) return {todo: t, changed: false};
    if (n) t.order = n; else delete t.order;
    t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (action === "foryou") { // an open question turned urgent: it joins the For you list
    if (t.kind === "for-you") return {todo: t, changed: false};
    t.kind = "for-you"; delete t.later; t.rev = ++box.last; return {todo: t, changed: true};
  }
  if (action === "later" || action === "back") { // story #253: park it in Later (it keeps its kind), or bring it back
    if (t.done) throw fail(409, "#" + t.id + " is done");
    const park = action === "later";
    if (!!t.later === park) return {todo: t, changed: false};
    if (park) { t.later = true; t.laterAt = now; } else { delete t.later; delete t.laterAt; t.turnAt = now; }
    t.rev = ++box.last;
    return {todo: t, changed: true, ...(park ? {parked: true} : {back: todoTurn(t)})};
  }
  const done = action === "done";
  if (t.done === done) return {todo: t, changed: false}; // a repeat (a retry) changes nothing
  if (done && todoNotDue(t, now)) return {todo: t, changed: false, notDue: true}; // story #324: armed or paused: a repeat tick records nothing
  if (done && !mine && todoStarted(t) && !(body && body.force === true)) throw fail(409, "#" + t.id + " is started (" + (t.work.label || t.work.agent) + " is on it); it closes by itself when that work lands (its report says done, its change merged). Pass --force to tick it anyway");
  if (done) { const att = parseAttention(body && body.attention); if (att) t.attention = att; const rec = todoTick(box, t, now, mine ? null : {doneBy: "claude"}); return {todo: t, changed: true, ...(rec && rec !== t ? {run: rec.id} : {})}; } // run: a recurring row re-armed (story #324)
  const wasAuto = t.doneBy === "auto";
  t.done = false;
  if (t.closedByStep) { const x = (t.stepState || [])[t.closedByStep - 1]; if (x) { delete x.done; delete x.by; delete x.at; delete x.value; } delete t.closedByStep; } // to-do #295: the row's Undo after its last step closed it
  delete t.work; // his un-tick overrules a worker's: the row is open again, linked to nobody
  delete t.doneAt; delete t.doneBy; delete t.doneNote; delete t.outcome; delete t.unseen; delete t.catchUp; delete t.picked; delete t.pickedFree;
  if (t.source === "question") questionFollowUpUndo(box, t); // to-do #1052: his un-tick takes back an untouched follow-up
  undismiss(t);
  delete t.ended; // issue #52: he un-ticked it, so it is still needed
  if (t.source === "question") delete t.expiresAt; // his un-tick: it stays open until he answers (never expires again at once)
  if (t.closesOn) { // un-ticked (#2012): a condition that already holds would tick it straight back, so it goes. A row the
    // bridge ticked loses them all (code review): he overruled the automatic tick, so no other condition ticks it later.
    const keep = wasAuto ? [] : t.closesOn.filter(c => !closeHeld(c, findAgent, findChange));
    if (keep.length) t.closesOn = keep; else delete t.closesOn;
  }
  t.rev = ++box.last;
  return {todo: t, changed: true};
}
// Recurring rows (story #324): pause (one more wait, whatever its time), resume (the next due time from now: what was
// missed while paused never runs), drop (deletes a recurring row; its run records stay), every {every: spec | "none"}
// (this Mac only: set or change the schedule, next time from now; none makes it an ordinary row that keeps its time).
// Why row t may not get a schedule (the add checks the same of a new row), or "".
export function everyRefusal(box, t) {
  if (t.runOf) return "#" + t.id + " is a finished run of #" + t.runOf + ", a record";
  if (!TODO_REPEAT_KINDS.includes(t.kind) || (t.source && t.source !== "quick") || t.watch || t.followUpOf || t.stale) return "only a for-you or for-claude row of your own repeats; #" + t.id + " is " + (t.source && t.source !== "quick" ? "a " + t.source + " row" : t.watch ? "a watcher's row" : t.followUpOf ? "a follow-up of a question" : t.stale ? "the bridge's own row" : "a " + t.kind + " row");
  if (t.closesOn && t.closesOn.length) return REPEAT_NO_CLOSES + ": clear it first (--todo-closes-on " + t.id + " none)";
  if (box.todos.some(x => !x.done && (x.blockedBy || []).some(w => w.todo === t.id))) return "#" + t.id + " has rows waiting on it; a recurring row is never done, so they would wait for good";
  return "";
}
function repeatSet(box, t, i, action, body, now) {
  if (action === "drop") { box.todos.splice(i, 1); box.last++; return {todo: null, changed: true}; }
  if (action === "pause") {
    if (t.paused) return {todo: t, changed: false};
    t.paused = true; t.blk = true; delete t.readyAt; delete t.pushedAt; t.rev = ++box.last; // pushedAt: his next due time pushes again
    return {todo: t, changed: true};
  }
  if (action === "resume") {
    if (!t.paused) return {todo: t, changed: false};
    delete t.paused; t.notBefore = nextDue(t.every, now); t.blk = true; delete t.readyAt; delete t.pushedAt; t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  if (t.done) throw fail(400, "#" + t.id + " is done; mark it not done first");
  const v = body ? body.every : null;
  if (v == null || String(v).trim() === "" || (typeof v === "string" && v.trim().toLowerCase() === "none")) {
    if (!t.every) return {todo: t, changed: false};
    delete t.every; delete t.paused; t.rev = ++box.last;
    return {todo: t, changed: true};
  }
  const e = parseEvery(v);
  const no = everyRefusal(box, t);
  if (no) throw fail(400, no);
  if (t.every && t.every.text === e.text) return {todo: t, changed: false};
  t.every = e; t.notBefore = nextDue(e, now); t.blk = true; delete t.readyAt; delete t.pushedAt; t.rev = ++box.last;
  return {todo: t, changed: true};
}
// The action `step` (to-do #295; see todoStepState above). An old run-on row whose steps are only cut on read gets them
// stored first, so the numbers he sees are the numbers ticked.
function stepSet(box, t, now, body, findAgent, findChange, mine) {
  if (!todoStepTickable(t)) throw fail(400, "#" + t.id + " is a " + (t.runOf ? "finished run of #" + t.runOf : (t.source || t.kind) + " row") + ": its steps are not ticked by hand");
  if (todoNotDue(t, now)) return {todo: t, changed: false, notDue: true, step: {n: Math.floor(+(body && body.step)) || 0, of: (t.steps || []).length, done: false, closed: false}}; // story #324: armed or paused, nothing to tick yet
  if (!t.steps && !t.why && !t.doneWhen && todoRunOn(t.detail)) { const p = todoSplitDetail(t.detail); if (p) { const {stepMeta, ...q} = p; Object.assign(t, q); } }
  const steps = t.steps || [];
  if (!steps.length) throw fail(400, "#" + t.id + " has no steps");
  const n = Math.floor(+(body && body.step));
  if (!(n >= 1 && n <= steps.length)) throw fail(400, "step is a number from 1 to " + steps.length + " on #" + t.id);
  const done = !(body && body.done === false);
  const st = steps.map((_, k) => ({...((t.stepState || [])[k] || {})}));
  const x = st[n - 1], info = {n, of: steps.length, text: steps[n - 1], tell: !!x.tell, done, closed: false};
  const pick = done && x.options ? x.options.find(o => o.toLowerCase() === String(body && body.value != null ? body.value : "").replace(/\s+/g, " ").trim().toLowerCase()) : "";
  if (done && x.options && !pick) throw fail(400, "step " + n + " of #" + t.id + " is answered with one of: " + x.options.join(", ") + " (--todo-step " + t.id + " " + n + " --value \"" + x.options[0] + "\")");
  const value = pick || (done && x.input ? todoStepValue(body && body.value) : "");
  if (done && x.input && !value) throw fail(400, "step " + n + " of #" + t.id + " asks for " + x.input + ": enter it to tick the step (--todo-step " + t.id + " " + n + " --value \"...\")");
  if (!!x.done === done && (!done || !(x.input || x.options) || x.value === value)) return {todo: t, changed: false, step: info};
  if (value) info.value = value;
  if (done) {
    const last = !t.done && st.every((y, k) => k === n - 1 || y.done);
    if (last && !mine && todoStarted(t) && !(body && body.force === true)) throw fail(409, "#" + t.id + " is started (" + (t.work.label || t.work.agent) + " is on it); its last step would close it. Pass --force to tick it anyway");
    if (x.done && !t.done) { x.value = value; x.by = mine ? "user" : "claude"; x.at = now; t.stepState = st; t.rev = ++box.last; return {todo: t, changed: true, step: info}; } // a new value on a ticked step
    Object.assign(x, {done: true, by: mine ? "user" : "claude", at: now, ...(value ? {value} : {})});
    t.stepState = st;
    if (last) { const rec = todoTick(box, t, now, mine ? null : {doneBy: "claude"}); if (rec === t) { t.closedByStep = n; info.closed = true; } else if (rec) info.ran = rec.id; return {todo: t, changed: true, step: info, ...(rec && rec !== t ? {run: rec.id} : {})}; } // story #324: a recurring row re-arms
    t.rev = ++box.last;
    return {todo: t, changed: true, step: info};
  }
  delete x.done; delete x.by; delete x.at; delete x.value;
  t.stepState = st;
  if (t.done) { delete t.closedByStep; todosAct(box, t.id, "undo", now, {}, findAgent, findChange, mine); return {todo: t, changed: true, step: info}; } // the row opens again
  t.rev = ++box.last;
  return {todo: t, changed: true, step: info};
}
// The action `pass` (lanes): hand the row's next move over.
//   {to: "user", step: "<what he must do or answer>", options?, input?}: Claude (this Mac's CLI, --todo-pass) puts a
//     user step before the first unticked step, so the row moves to his lane; his tick, value or pick sends it back.
//   {to: "claude", text?}: his own tap ("Back to Claude", with an optional one-line reason) on a for-claude row whose
//     open step is his: the step becomes Claude's again (marked `back`), and the reason reaches Claude.
// The answer's `passed` {n, of, text, to, note?} is what the server tells the other side.
function passSet(box, t, now, body, mine) {
  const to = String((body && body.to) || "");
  if (t.done) throw fail(400, "#" + t.id + " is done; mark it not done first");
  if (!todoStepTickable(t)) throw fail(400, "#" + t.id + " is a " + (t.source || t.kind) + " row: it is not passed");
  if (to === "claude") {
    if (!mine) throw fail(403, "#" + t.id + ": only the user's own tap sends a row back to Claude; to hand it to Claude from here, tick the step (--todo-step)");
    if (t.kind !== "for-claude") throw fail(400, "#" + t.id + " is not Claude's row: only a for-claude row goes back to Claude");
    const s = todoOpenStep(t);
    if (!s || s.who !== "user") throw fail(400, "#" + t.id + " is not waiting on you");
    const note = partText(body && body.text, "the reason").replace(/\s+/g, " ").slice(0, 300);
    const st = t.steps.map((_, k) => ({...((t.stepState || [])[k] || {})}));
    const x = st[s.n - 1];
    x.who = "claude"; x.back = true; delete x.options; delete x.input; delete x.tell;
    if (note) x.backNote = note; else delete x.backNote;
    t.stepState = st;
    t.rev = ++box.last;
    return {todo: t, changed: true, passed: {n: s.n, of: s.of, text: s.text, to: "claude", ...(note ? {note} : {})}};
  }
  if (to !== "user" && to !== "you") throw fail(400, "pass takes to: \"user\" (with the step he must do or answer) or to: \"claude\"");
  if (mine) throw fail(403, "#" + t.id + ": a row is handed to the user by Claude (--todo-pass), never by a tap");
  const text = partText(body && body.step, "the step").replace(/^!\s*/, "");
  if (!text) throw fail(400, "pass needs the step: what he must do or answer (--todo-pass " + t.id + " \"Do you use the note model on this Mac?\")");
  const options = body.options != null ? todoStepOptions(body.options) : null;
  const input = body.input != null ? todoStepInputLabel(body.input, "the step's input") : "";
  if (options && input) throw fail(400, "options or an input, not both");
  if (!t.steps && !t.why && !t.doneWhen && todoRunOn(t.detail)) { const p = todoSplitDetail(t.detail); if (p) { const {stepMeta, ...q} = p; Object.assign(t, q); } }
  const steps = [...(t.steps || [])];
  if (steps.length >= TODO_STEPS_MAX) throw fail(400, "#" + t.id + " already has " + TODO_STEPS_MAX + " steps");
  const st = steps.map((_, k) => ({...((t.stepState || [])[k] || {})}));
  const open = todoOpenStep(t), at = open ? open.n - 1 : steps.length;
  if (open && open.who === "user" && open.text === text) return {todo: t, changed: false}; // a retry
  const hadParts = !!(t.steps || t.why || t.doneWhen);
  steps.splice(at, 0, text);
  st.splice(at, 0, {who: "user", tell: true, ...(options ? {options} : {}), ...(input ? {input} : {})});
  if (!hadParts && t.detail) t.why = clip(t.detail.replace(/\s+/g, " ").trim(), TODO_PART_MAX); // a plain detail becomes the row's why, so nothing he could read is lost
  t.steps = steps; t.stepState = st;
  if (t.closedByStep) delete t.closedByStep;
  t.detail = clip(todoPartsText(t), TODO_DETAIL_MAX);
  t.rev = ++box.last;
  return {todo: t, changed: true, passed: {n: at + 1, of: steps.length, text, to: "user"}};
}
// Whether a row is started: a worker is on it (work with no st, or waiting on its merge or on his answer).
export const todoStarted = t => !!t && !t.done && !!t.work && WORK_STARTED.includes(t.work.st || "");
// The action `start` (body {agent}: an agents row id, or "none" to clear): links a worker by hand. Throws 400 on a kind
// that cannot be worked (for-you, result, a source's or a question row) or an unknown agent.
function workSet(box, t, body, findAgent, now) {
  const v = String(body && body.agent != null ? body.agent : "").trim();
  if (!v) throw fail(400, "start needs the agent: --todo-start " + t.id + " --agent <agent id> (or none)");
  if (v.toLowerCase() === "none") { if (!t.work) return {todo: t, changed: false}; delete t.work; t.rev = ++box.last; return {todo: t, changed: true}; }
  if (t.done) throw fail(400, "#" + t.id + " is done; mark it not done first");
  if (!TODO_WORK_KINDS.includes(t.kind) || todoIsExternal(t) || t.source === "question") throw fail(400, "#" + t.id + " is a " + (t.source || t.kind) + " row: only a for-claude or open row is worked by an agent (his rows are his to tick)");
  const a = findAgent(v);
  if (!a) throw fail(400, "no agent " + v.slice(0, 64) + ": start it first");
  return {todo: t, changed: workLink(box, t, a, now)};
}
// Links agent row a to open row t (a new worker replaces an old one; the same one again clears its st). Answers changed.
function workLink(box, t, a, now) {
  const label = String(a.label || a.id).replace(/\s+/g, " ").trim().slice(0, 80);
  const part = jobPartAssign(t, a); // story #460: the worker takes the next open part
  if (part) t.rev = ++box.last;
  if (t.work && t.work.agent === a.id && !t.work.st && t.work.label === label) return part;
  t.work = {agent: a.id, label, at: now, last: a.state};
  t.rev = ++box.last;
  return true;
}
// A worker started (server.mjs, from its spawn's "To-do:" line): each open for-claude or open row among ids gets `work`.
// Rows that are done, gone, his, or a source's are left out. Answers the ids it linked (changed).
export function todosStart(box, ids, a, now = Date.now()) {
  const out = [];
  if (!a || !a.id) return out;
  for (const n of [...new Set((ids || []).map(Number))]) {
    const t = box.todos.find(x => x.id === n);
    if (!t || t.done || !TODO_WORK_KINDS.includes(t.kind) || todoIsExternal(t) || t.source === "question") continue;
    if (workLink(box, t, a, now)) out.push(t.id);
  }
  return out;
}
// The action `priority` (body {priority, force?}): his own (mine) marks it his (prioBy "user"); the CLI's is refused on a
// row he set unless body.force, which hands it back (prioBy cleared). Mutates t.
function prioritySet(box, t, body, mine) {
  const p = parsePriority(body && body.priority), force = !!(body && body.force === true);
  if (!mine && isUserBy(t.prioBy) && !force) throw fail(409, "#" + t.id + "'s priority (" + (t.priority || "normal") + ") was set by " + USER_NAME + "; pass --force to change it anyway");
  const by = mine ? "user" : "";
  if ((t.priority || "normal") === p && (t.prioBy || "") === by) return {todo: t, changed: false};
  if (p === "normal") delete t.priority; else t.priority = p;
  if (by) t.prioBy = by; else delete t.prioBy;
  t.rev = ++box.last;
  return {todo: t, changed: true};
}
// Ticks open row t (a hand tick, or settle's auto tick with `by` {doneBy, doneNote, outcome?}); the oldest ticks go past
// 200. Done question rows have their own cap (TODO_QUESTION_DONE_MAX), so closed questions never push his own done rows out.
// Catch up: unseen unless he did it (no `by`: his hand tick; outcome "answered": his answer).
// A watcher's row (bridge/watchers.mjs onRows) whose condition is gone: ticked by the bridge, "Auto-closed" in Catch up.
// Answers whether it ticked (an absent or done row is left alone).
export function todoAutoTick(box, id, note, now = Date.now()) {
  const t = box.todos.find(x => x.id === id);
  if (!t || t.done) return false;
  todoTick(box, t, now, {doneBy: "auto", doneNote: note});
  return true;
}
// A watcher's row that is still true: its new title and detail (an open row only). Answers whether it changed.
export function todoRefresh(box, id, title, detail) {
  const t = box.todos.find(x => x.id === id);
  if (!t || t.done) return false;
  const cut = todoTitleSplit(title), ti = cut.title, d = cut.more ? "…" + cut.more + (detail ? "\n\n" + detail : "") : String(detail || "");
  if (!ti || (t.title === ti && (t.detail || "") === d)) return false;
  t.title = ti; if (d) t.detail = d; else delete t.detail;
  t.rev = ++box.last;
  return true;
}
// A row watcher's pass (bridge/watchers.mjs onRows; to-do #692): rows [{key, title, detail?, period?}] are the rows that
// should be open now; have {key: todo id} is the map the last pass answered. Each row it files carries
// `watch: {id, key, period?}`, so the row is found again from the to-do list itself when `have` is lost (a bridge restart
// into a build that dropped it filed "GitHub Actions minutes are used up" twice, #505 and #595). A row with a period (the
// minutes watcher: the month) is ONE row per key and period: found again open or done; one the watcher ticked itself is
// reopened, one he ticked stays ticked; a new period files a new row and ticks the old one. A row without one is found
// again while open (or through `have`). An id in `have` whose row is gone (pruned) stays answered: nothing is filed.
// Rows the result leaves out are ticked, and so is any other open row of this watcher (an older period, a duplicate). Answers {out: {key: todo id}, changed, filed: [[id, key]], ticked: [[id, key]]}.
export function watcherRowsApply(box, wid, label, rows, have, note, now = Date.now()) {
  const out = {}, filed = [], ticked = [];
  let changed = false;
  const tagged = (t, key) => t.watch && t.watch.id === wid && t.watch.key === key;
  const per = r => r.period ? String(r.period) : "";
  const latest = list => list.reduce((a, t) => !a || t.id > a.id ? t : a, null);
  for (const r of rows) {
    const p = per(r), d = r.detail || note;
    let old = have[r.key] ? box.todos.find(x => x.id === have[r.key]) : null;
    if (old && p && old.watch && (old.watch.period || "") !== p) { // a new period: the old row closes, a new one is filed
      if (todoAutoTick(box, old.id, `a new period (${p}; the ${label} watcher)`, now)) { changed = true; ticked.push([old.id, r.key]); }
      old = null;
    } else if (!old && have[r.key]) { out[r.key] = have[r.key]; continue; } // ticked and since pruned: still answered
    if (!old) old = latest(box.todos.filter(t => tagged(t, r.key) && (p ? (t.watch.period || "") === p : !t.done)));
    if (old) {
      out[r.key] = old.id;
      const tag = {id: wid, key: r.key, ...(p ? {period: p} : {})};
      if (JSON.stringify(old.watch) !== JSON.stringify(tag)) { old.watch = tag; old.rev = ++box.last; changed = true; }
      if (old.done && p && old.doneBy === "auto") { old.done = false; delete old.doneAt; delete old.doneBy; delete old.doneNote; delete old.unseen; delete old.catchUp; old.rev = ++box.last; changed = true; }
      if (!old.done && todoRefresh(box, old.id, r.title, d)) changed = true; // a row he ticked stays ticked while it is still true
      continue;
    }
    const t = todosAdd(box, {title: r.title, kind: r.kind === "for-claude" ? "for-claude" : "for-you", detail: d}, now, undefined, undefined, {key: r.key, inherit: true, alert: true}); // for-claude: the merge queue's red PRs (to-do #1042)
    t.watch = {id: wid, key: r.key, ...(p ? {period: p} : {})};
    out[r.key] = t.id; changed = true; filed.push([t.id, r.key]);
  }
  const gone = Object.entries(have).filter(([k]) => !(k in out));
  for (const t of box.todos) if (!t.done && t.watch && t.watch.id === wid && out[t.watch.key] !== t.id) gone.push([t.watch.key, t.id]); // lost from `have`, or an older period
  for (const [k, tid] of gone) if (todoAutoTick(box, tid, `no longer true (the ${label} watcher)`, now)) { changed = true; ticked.push([tid, k]); }
  return {out, changed, filed, ticked};
}
// Answers the row that is now done: t itself, or for a recurring row (story #324) its new run record (todoRun).
function todoTick(box, t, now, by = null) {
  if (todoRepeats(t)) return todoRun(box, t, now, by);
  return todoTickPlain(box, t, now, by);
}
// A recurring row's tick (story #324): a born-done run record carries the finished run (its steps as ticked, who ticked
// it, the caller's note after "Run n of #id · <schedule> · <time>"), and the row re-arms for its next due time.
function todoRun(box, t, now, by) {
  if (todoNotDue(t, now)) { if (t.work) { delete t.work; t.rev = ++box.last; } return null; } // a worker that finished while it was not due: its link goes, no run
  const n = (+t.runs || 0) + 1;
  const rec = {id: ++box.next, title: t.title, kind: t.kind, created: now, done: false, rev: ++box.last, runOf: t.id, run: n};
  for (const k of ["app", "detail", "why", "steps", "doneWhen", "noDetail", "story", "group", "attention"]) if (t[k] != null) rec[k] = t[k];
  if (t.from) rec.from = {...t.from};
  if (t.images && t.images.length) rec.images = t.images.map(x => ({...x}));
  if (t.stepState) rec.stepState = t.stepState.map(x => ({...(x || {})}));
  if (t.work) rec.work = {...t.work};
  box.todos.push(rec);
  const note = "Run " + n + " of #" + t.id + " · " + everyText(t.every) + " · " + notBeforeText(now, now);
  todoTickPlain(box, rec, now, {doneBy: by ? by.doneBy : "", doneNote: note + (by && by.doneNote ? " · " + by.doneNote : ""), ...(by && by.outcome ? {outcome: by.outcome} : {})});
  if (!by || !by.doneBy) delete rec.doneBy; // his own tap: as a plain hand tick
  catchUpMark(rec);
  const runs = box.todos.filter(x => x.done && x.runOf === t.id).sort((a, b) => (a.doneAt || 0) - (b.doneAt || 0) || a.id - b.id);
  if (runs.length > TODO_RUNS_KEEP) { const drop = new Set(runs.slice(0, runs.length - TODO_RUNS_KEEP).map(x => x.id)); box.todos = box.todos.filter(x => !drop.has(x.id)); }
  // re-arm: the next due time after the tick. Only a due row gets here: a tick while armed or paused changes nothing
  // (todoNotDue above; plan review 1), so a retried tick never records a second run or skips a slot
  t.notBefore = nextDue(t.every, now);
  t.blk = true;
  t.runs = n; t.lastRun = now;
  for (const k of ["readyAt", "pushedAt", "work", "ended", "closedByStep", "picked", "pickedFree", "attention", "turnAt", "doneAt", "doneBy", "doneNote", "outcome", "unseen", "catchUp"]) delete t[k];
  if (t.stepState) t.stepState = t.stepState.map(x => { const {done, by: _by, at, value, back, ...keep} = x || {}; return keep; });
  t.rev = ++box.last;
  return rec;
}
function todoTickPlain(box, t, now, by = null) {
  t.done = true;
  t.doneAt = now;
  delete t.closedByStep; // to-do #295: set again by the step tick that called this
  delete t.picked; delete t.pickedFree; // to-do #683: set again by the option pick that called this
  if (by) { t.doneBy = by.doneBy; if (by.doneNote) t.doneNote = by.doneNote; else delete t.doneNote; } else { delete t.doneBy; delete t.doneNote; }
  if (by && by.outcome) t.outcome = by.outcome; else delete t.outcome;
  catchUpMark(t);
  t.rev = ++box.last;
  const drop = new Set();
  const cls = x => x.source === "question" ? "question" : x.source === "ci" ? "alert" : "";
  for (const [q, max] of [["", TODOS_DONE_MAX], ["question", TODO_QUESTION_DONE_MAX], ["alert", TODO_ALERT_DONE_MAX]]) {
    // never the row just ticked (Catch up review)
    const ticked = box.todos.filter(x => x.done && x !== t && !x.dismissedAt && cls(x) === q).sort((a, b) => (a.unseen ? 1 : 0) - (b.unseen ? 1 : 0) || (a.doneAt || 0) - (b.doneAt || 0) || a.id - b.id); // seen rows go first: Catch up keeps what he has not read
    for (const x of ticked.slice(0, Math.max(0, ticked.length + (cls(t) === q ? 1 : 0) - max))) drop.add(x.id);
  }
  if (drop.size) box.todos = box.todos.filter(x => !drop.has(x.id));
  return t;
}
// A source row's signature for dismiss (to-do #255): what its source says about it now. A sync whose row has another one is
// a new event (a later CI run has another url; an issue updated has another event; a new title).
export const todoSourceSig = t => t.source === "review" ? JSON.stringify([t.ext || ""]) : JSON.stringify([t.title || "", t.url || "", t.event || ""]); // a review row: its comment, so an edit is not new (story #178)
const undismiss = t => { delete t.dismissedAt; delete t.dismissedBy; delete t.dismissSig; };
// The Catch up rule on a just-ticked (or re-noted) row: unseen + catchUp when worth his time, else seen (catchup.mjs).
function catchUpMark(t) {
  const why = catchUpReason(t);
  if (why) { t.unseen = true; t.catchUp = why; } else { delete t.unseen; delete t.catchUp; }
}
// Whether condition c holds now, from the findAgent / findChange lookups only (undo's check: no tombstones, no last state;
// a target it cannot find counts as holding, so an un-tick never re-ticks from a tombstone or a trimmed agent).
function closeHeld(c, findAgent, findChange) {
  if (c.change != null) { const x = findChange(c.change); return !x || changeCloses(x, c.when); }
  if (c.agent != null) { const a = findAgent(c.agent); return !a || agentOk(a); }
  return false;
}
// merged: the change merged; closed: it was closed without merging; ended: either (issue #52).
const changeCloses = (c, when) => when === "closed" ? c.state === "closed" : when === "ended" ? c.state === "merged" || c.state === "closed" : c.state === "merged";

// A row's unfinished waits, from stored fields only (settle and the view both ask this, so they never disagree): each
// {todo} whose target exists and is not done, and every {agent} and {change} still stored. byId: a Map of the rows (built when absent).
// A not-before time still ahead (to-do #211) is one more wait, {notBefore}: this is the one answer to "is it ready yet".
// now: the clock (tests pass their own).
export function todoWaits(box, t, byId = null, now = Date.now()) {
  const time = todoNotYet(t, now) ? [{notBefore: +t.notBefore || 0}] : []; // a paused recurring row (story #324) too
  if (!t.blockedBy || !t.blockedBy.length) return time;
  const m = byId || new Map(box.todos.map(x => [x.id, x]));
  return [...t.blockedBy.filter(w => w.agent != null || w.change != null || (m.has(w.todo) && !m.get(w.todo).done)), ...time];
}
// Ready to work on: open, nobody on it (todoStarted), nothing to wait for (todoWaits, so a not-before time too).
export const todoReady = (box, t, byId = null, now = Date.now()) => !t.done && !todoStarted(t) && !todoWaits(box, t, byId, now).length;

// GET /v1/todos[?since=n]: every row (ready open ones newest first, then blocked ones by depth, then done ones by newest
// tick), or {unchanged} when n is the current `last`.
// opts.changes: the changes box ({names}) for a change chip's noun (absent: "Change"). Never a change's title: forge text
// stays in changes.json and GET /v1/changes (the privacy rule).
// Each open row with waits or rows waiting on it is served `chips` (to-do #195; convention audit B2): the chips every
// client draws as they come, in order: one per wait (role "waits"), then one per row it unblocks (role "unblocks").
//   {kind: todo|agent|change, id, role, text, tone: plain|warn}
// text: "#3 Title", "agent <label>" or "<one> <ref>", with " · <problem>" when the wait will not end by itself
// (tone warn). A client jumps to the row `kind`:`id` names; it builds no words of its own.
export function todoChips(r, byId, changes = null, now = Date.now()) {
  const one = changes && changes.names && changes.names.one ? String(changes.names.one) : "Change";
  const tail = p => p ? " \u00b7 " + p : "";
  const todoText = (n, title) => "#" + n + (title ? " " + title : "");
  const out = (r.waits || []).map(w => {
    if (w.notBefore != null) return {kind: "time", id: String(w.notBefore), role: "from", text: w.label || "from " + notBeforeText(w.notBefore), tone: "plain"};
    if (w.todo != null) return {kind: "todo", id: String(w.todo), role: "waits", text: todoText(w.todo, w.title), tone: "plain"};
    if (w.change != null) return {kind: "change", id: w.change, role: "waits", text: one + " " + (w.label || w.change) + tail(w.problem), tone: w.problem ? "warn" : "plain"};
    return {kind: "agent", id: w.agent, role: "waits", text: "agent " + (w.label || w.agent) + tail(w.problem), tone: w.problem ? "warn" : "plain"};
  });
  for (const n of r.blocks || []) out.push({kind: "todo", id: String(n), role: "unblocks", text: todoText(n, (byId.get(n) || {}).title), tone: "plain"});
  if (r.repeat) return [{kind: "repeat", id: String(r.id), role: "repeats", text: todoRepeatText(r.repeat, now), tone: "plain"}, ...out.filter(c => c.kind !== "time")]; // story #324: in place of the "from" time chip
  return out;
}
// A recurring row as served (story #324): {text, next? (armed), due? (the time that fired; 0: due now), paused?, runs,
// lastRun?}, and its one line of words: "daily 07:00 · next Dec 19 07:00" | "· due since Dec 19 07:00" | "· paused".
export function todoRepeatServed(t, now = Date.now()) {
  const at = +t.notBefore || 0, paused = todoPaused(t);
  return {text: everyText(t.every), ...(paused ? {paused: true} : at > now ? {next: at} : (at || +t.readyAt) ? {due: at || +t.readyAt} : {}), runs: +t.runs || 0, ...(t.lastRun ? {lastRun: +t.lastRun} : {})};
}
// todoRepeatText (the repeat chip's words): views/todos.mjs, re-exported above.
const STORED = Symbol("stored row");
export function todosView(box, since, opts = {}) {
  if (since != null && since !== "" && +since === box.last) return {last: box.last, unchanged: true};
  const now = opts.now == null ? Date.now() : +opts.now; // the not-before clock (to-do #211)
  const byId = new Map(box.todos.map(x => [x.id, x]));
  const waits = new Map(), blocks = new Map();
  for (const t of box.todos) if (!t.done) {
    const w = todoWaits(box, t, byId, now);
    if (w.length) waits.set(t.id, w);
    for (const x of w) if (x.todo != null) { if (!blocks.has(x.todo)) blocks.set(x.todo, []); blocks.get(x.todo).push(t.id); }
  }
  const depths = todoDepths([...waits].map(([id, w]) => ({id, waits: w}))); // views/todos.mjs: the same rule the board sorts by
  const idles = new Map(); // idle rows (todoIdle): served on the row and counted
  for (const t of box.todos) { const i = todoIdle(box, t, byId, now); if (i) idles.set(t.id, i); }
  const serve = t => {
    const {blockedBy, blk, readyAt, pushedAt, closesOn, work, links, ended, notBefore, dismissSig, event, stepState, closedByStep, turnAt, moves, stale, staleAsked, followUp, followUpOf, followUpMade, decision, later, laterAt, every, paused, runs, lastRun, runOf, run, autofix, ...r} = t; // autofix: story #327 (bridge/autofix.mjs), never served
    if (Array.isArray(r.parts)) { if (r.parts.length) r.parts = jobPartsServed(r.parts); else delete r.parts; } // story #460
    if (runOf) r.runOf = {todo: runOf, n: +run || 0, text: runText(run, +t.doneAt || +t.created || 0, now)}; // story #324: a finished run of a recurring row
    { const rec = t.done && t.catchUp ? decisionServed(decision) : null; if (rec) r.recorded = rec; } // story #247: where its decisions-file entry went (bridge/decisions.mjs)
    { // to-do #1052: the follow-up's link to the question it answers, and the answered question's to its follow-up
      const q = followUpOf && byId.get(followUpOf), f = followUp && byId.get(followUp);
      if (q) { r.followUpOf = {todo: q.id, title: questionBare(q.title), answer: q.picked || "", for: t.kind === "for-you" ? "you" : "claude"}; r.title = followUpTitle(t); if (followUpMade && t.done && r.detail) r.detail = r.detail.replace(/^(Your step|Claude's to do): [^\n]*/, "Done."); }
      if (f && f.followUpOf === t.id) r.followUp = {todo: f.id, title: followUpTitle(f), answer: t.picked || "", done: !!f.done, for: f.kind === "for-you" ? "you" : "claude"};
    }
    if (!r.steps && !r.why && !r.doneWhen && todoRunOn(r.detail)) { const p = todoSplitDetail(r.detail); if (p) { const {stepMeta, ...q} = p; Object.assign(r, q); } } // to-do #283: an old run-on row reads structured
    if (r.steps && r.steps.length) { r.stepState = todoStepState({steps: r.steps, stepState}); if (todoStepTickable(t) && !todoNotDue(t, now)) r.stepTicks = true; } // to-do #295; story #324: a recurring row only while due
    if (t.done) return r;
    if (later) { const home = todoTurn({...t, later: false}); r.later = {for: home, tag: laterTag(home)}; } // story #253: whose it stays, and the column Bring back returns it to
    { // lanes: whose move it is, since when, his step when the move is his by a step, and how it changed hands
      const turn = todoTurn(t), s = todoOpenStep(t);
      if (turn) r.turn = turn;
      r.turnAt = todoTurnAt(t);
      if (turn === "you" && s && s.who === "user") {
        const st = stepState || [], then = (t.steps || []).filter((_, k) => k >= s.n && !(st[k] && st[k].done) && !(st[k] && st[k].who === "user"));
        r.yourStep = {n: s.n, of: s.of, text: s.text, ...(s.input ? {input: s.input} : {}), ...(s.options ? {options: s.options} : {}), ...(then.length ? {then} : {}), ...(t.kind === "for-claude" ? {back: true} : {})};
      }
      const idle = idles.get(t.id);
      if (idle) r.idle = {since: idle.since, why: idle.why, text: todoIdleText(idle, now)};
      if (Array.isArray(stale)) r.stale = stale.map(id => { const x = byId.get(id), i = idles.get(id); return {id, title: x ? x.title : "", ...(i ? {text: todoIdleText(i, now)} : {})}; });
      if (moves && moves.length) r.moves = moves.map(m => ({to: m.to, at: m.at, by: m.by, ...(m.step ? {step: m.step} : {})}));
    }
    if (todoNotYet(t, now)) r.notBefore = +notBefore || 0;
    if (todoRepeats(t)) r.repeat = todoRepeatServed(t, now); // story #324
    if (links && links.length) r.links = links.map(l => ({change: l.change, label: l.label || l.change}));
    if (ended) r.ended = {change: ended.change, label: ended.label || ended.change, state: ended.state};
    if (work) { r.work = {agent: work.agent, label: work.label || work.agent, ...(work.st ? {st: work.st} : {}), ...(work.st === "stuck" && work.stuck ? {stuck: {what: work.stuck.what, since: work.stuck.since}} : {})}; if (todoStarted(t)) r.stage = "started"; }
    if (closesOn && closesOn.length) r.closesOn = closesOn.map(c => c.change != null ? {change: c.change, label: c.label || c.change, when: c.when || "merged"} : {agent: c.agent, label: c.label || c.agent});
    const w = waits.get(t.id);
    if (w) {
      r.waits = w.map(x => x.notBefore != null ? {notBefore: x.notBefore, label: startText(x.notBefore, todoRepeats(t), todoPaused(t), now)} : x.todo != null ? {todo: x.todo, title: byId.get(x.todo).title} : x.change != null ? {change: x.change, label: x.label || x.change, ...(x.st ? {problem: x.st} : {})} : {agent: x.agent, label: x.label || x.agent, ...(x.st ? {problem: x.st} : {})});
      r.depth = depths.get(t.id);
    }
    if (blocks.has(t.id)) r.blocks = blocks.get(t.id).sort((a, b) => a - b);
    if (readyAt && !w) r.readyAt = readyAt;
    if (r.waits || r.blocks || r.repeat) r.chips = todoChips(r, byId, opts.changes, now);
    return r;
  };
  // The order (views/todos.mjs sortTodos, over the served rows: the board sorts them with the same function) and, for
  // the clients that still read them, each row's tag, actions, place, tab and status (views/todos.mjs).
  const rows = sortTodos(box.todos.map(t => [serve(t), t]).map(([r, t]) => Object.assign(r, {[STORED]: t}))).map((r, ord) => {
    const t = r[STORED], st = todoStatus(t);
    delete r[STORED];
    return {...r, tag: todoTag(t), actions: todoActions(t, now), ord, tab: todoTab(t), blocked: waits.has(t.id), ...(st ? {status: st} : {})};
  });
  const tab = t => { const k = todoTab(t); return k === "forYou" || k === "done" ? "" : k; };
  const counts = {forYou: 0, forClaude: 0, open: 0, catchUp: 0};
  for (const t of box.todos) {
    if (todoWaitsOnHim(t, waits.has(t.id))) counts.forYou++;
    const k = tab(t);
    if (k && (t.done || !waits.has(t.id))) counts[k]++;
  }
  counts.idle = idles.size;
  // story #178: open review rows (a new comment on one of his changes), in all and by change: the PRs/MRs lane's red count
  counts.reviews = 0; counts.reviewsBy = {};
  for (const t of box.todos) if (!t.done && t.source === "review") { counts.reviews++; if (t.change) counts.reviewsBy[t.change] = (counts.reviewsBy[t.change] || 0) + 1; }
  return {last: box.last, todos: rows, counts};
}
// The badge's to-do part: the same number as the page's counts.forYou.
export function todosForYouCount(box, now = Date.now()) {
  const byId = new Map(box.todos.map(x => [x.id, x]));
  return box.todos.filter(t => todoWaitsOnHim(t, todoWaits(box, t, byId, now).length > 0)).length;
}
// One served row (the add and action routes answer it), or null.
export const todosRow = (box, id) => (todosView(box).todos || []).find(t => t.id === id) || null;
// The facts a `[re to-do #n ...]` watcher line carries (claude-skills docs/plans/2026-12-12-instructions-to-code.md item
// 10, C9), so the AI needs no --todo-list call: from a SERVED row (todosRow), as of the moment he replied. Every value is
// one line and short (labels 60 characters, at most 5 waits), so the whole facts line stays well under 600 characters.
//   {kind, priority, status: done|started|blocked|open, waits?: ["to-do #3", "agent <label> (failed)", "change <ref> (closed)"],
//    worker?: {agent, label, st?}}
export const TODO_FACTS_WAITS_MAX = 5;
export function todoFacts(row) {
  if (!row) return null;
  const one = (s, n) => { const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t; };
  const waits = (row.waits || []).map(w => w.notBefore != null ? one(w.label || "from " + notBeforeText(w.notBefore), 60) : w.todo != null ? `to-do #${w.todo}` : `${w.change != null ? "change" : "agent"} ${one(w.label || w.change || w.agent, 60)}${w.problem ? ` (${one(w.problem, 20)})` : ""}`);
  const f = {kind: row.kind, priority: TODO_PRIORITIES.includes(row.priority) ? row.priority : "normal",
    status: row.done ? "done" : row.stage === "started" ? "started" : waits.length ? "blocked" : "open"};
  if (waits.length) f.waits = waits.length > TODO_FACTS_WAITS_MAX ? [...waits.slice(0, TODO_FACTS_WAITS_MAX), `${waits.length - TODO_FACTS_WAITS_MAX} more`] : waits;
  if (row.work && row.work.agent) f.worker = {agent: one(row.work.agent, 120), label: one(row.work.label || row.work.agent, 60), ...(row.work.st ? {st: one(row.work.st, 20)} : {})};
  return f;
}
// Mark all seen (Catch up): the done rows among `ids` (the ones the board shows, so a row that arrived since stays
// unseen). Throws {code: 400} on a bad list. Answers the ids it changed.
// POST /v1/todos/later (story #358, a group's one action): {ids: [n, ...], later: true|false} → {ids, park}; throws {code: 400}.
export const TODO_LATER_MAX = 200;
export function todosLaterBody(b) {
  const ids = b && b.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > TODO_LATER_MAX || !ids.every(n => Number.isInteger(n) && n > 0)) throw fail(400, "ids is a list of 1 to " + TODO_LATER_MAX + " to-do numbers");
  if (typeof b.later !== "boolean") throw fail(400, "later is true (move them to Later) or false (bring them back)");
  return {ids: [...new Set(ids)], park: b.later};
}
// The work order's to-do order (to-do #2496): priority (high, normal, low), then the soft order (rows with one first,
// ascending), then oldest. The queue (queue.mjs queueReadyRows, the Plan tab's Up next and Later) and --todo-list --ready
// both sort by it, so the coordinator's ready list is the order he dragged. Over stored or served rows.
export const todoWorkCmp = (a, b) => todoPriorityRank(a) - todoPriorityRank(b) || (a.order || Infinity) - (b.order || Infinity) || (a.created || 0) - (b.created || 0) || a.id - b.id;
// POST /v1/todos/order (to-do #2496, his drag on the Plan's Up next or Later): {ids: [n, ...], id?: n, priority?:
// "high" | "normal" | "low"}: ids are a section's to-dos in his new order; id is the row he moved and priority the one it
// takes (the board sends it when the move crossed a priority: his choice, as his priority chip). → {ids, id, priority};
// throws {code: 400}.
export function todosOrderBody(b) {
  const ids = b && b.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > TODO_LATER_MAX || !ids.every(n => Number.isInteger(n) && n > 0)) throw fail(400, "ids is a list of 1 to " + TODO_LATER_MAX + " to-do numbers, in the new order");
  if (new Set(ids).size !== ids.length) throw fail(400, "ids names a to-do twice");
  if (b.priority != null && b.id == null) throw fail(400, "priority goes with id: the row moved");
  if (b.id != null && !ids.includes(b.id)) throw fail(400, "id is one of ids: the row moved");
  return {ids, id: b.id == null ? null : b.id, priority: b.priority == null ? null : parsePriority(b.priority)};
}
// His new order: each open row of `ids` gets the soft order 1, 2, 3 … in that order (a done, question or missing row is
// skipped, the rest close up), and the moved row his priority when one is given. Answers the ids it changed.
export function todosReorder(box, {ids, id = null, priority = null}) {
  const byId = new Map(box.todos.map(t => [t.id, t])), out = new Set();
  let n = 0;
  for (const x of ids) {
    const t = byId.get(x);
    if (!t || t.done || t.source === "question") continue;
    n = Math.min(n + 1, TODO_ORDER_MAX);
    if (t.order !== n) { t.order = n; t.rev = ++box.last; out.add(t.id); }
  }
  const t = id != null ? byId.get(id) : null;
  if (t && priority && !t.done && t.source !== "question" && prioritySet(box, t, {priority}, true).changed) out.add(t.id);
  return [...out];
}
export function todosSeen(box, ids) {
  if (!Array.isArray(ids) || ids.length > TODO_SEEN_MAX || !ids.every(n => Number.isInteger(n) && n > 0)) throw fail(400, "ids is a list of at most " + TODO_SEEN_MAX + " to-do numbers");
  const want = new Set(ids), out = [];
  for (const t of box.todos) if (t.done && t.unseen && want.has(t.id)) { delete t.unseen; t.rev = ++box.last; out.push(t.id); }
  return out;
}

// GET /v1/todos/graph (#1980, docs/plans/2026-12-08-todo-dependencies.md "Graph view"): the whole picture of what waits on
// what, for the apps' Graph button. Nodes: every open row; a done row ticked within `days` that an open row's stored waits
// still name (its edge `done`); every agent and change an open row waits on (and any wait kind a later bridge adds, as a
// plain node). Edges run from the thing waited on to the row that waits. `agents` (agents.json rows, or null = not loaded)
// only colours agent nodes with their state. Pure: reads nothing, writes nothing.
export const TODO_GRAPH_DAYS = 7, TODO_GRAPH_DAYS_MAX = 90;
export function todosGraph(box, agents = null, now = Date.now(), days = TODO_GRAPH_DAYS) {
  const ds = days == null ? "" : String(days).trim(); // "?days=%20" or "?days=" is no number: the default, not 0
  const d = ds !== "" && Number.isFinite(+ds) ? Math.min(TODO_GRAPH_DAYS_MAX, Math.max(0, Math.floor(+ds))) : TODO_GRAPH_DAYS;
  const byId = new Map(box.todos.map(x => [x.id, x]));
  const nodes = new Map(), edges = [], edgeKeys = new Set(); // edgeKeys: one arrow per (from, to), checked in O(1)
  const tid = n => "t" + n;
  const todoNode = t => {
    const n = {id: tid(t.id), type: "todo", todo: t.id, kind: t.kind, title: t.title, status: t.done ? "done" : todoWaits(box, t, byId, now).length ? "blocked" : "ready"};
    if (todoNotYet(t, now)) n.notBefore = +t.notBefore;
    if (t.app) n.app = t.app;
    if (t.order) n.order = t.order;
    if (t.priority) n.priority = t.priority;
    if (!t.done && t.readyAt && n.status === "ready") n.readyAt = t.readyAt;
    if (t.done && t.doneAt) n.doneAt = t.doneAt;
    if (t.done && t.unseen) n.unseen = true; // Catch up
    return n;
  };
  const open = box.todos.filter(t => !t.done).sort((a, b) => a.id - b.id);
  for (const t of open) nodes.set(tid(t.id), todoNode(t));
  for (const t of open) for (const w of t.blockedBy || []) {
    let from, node = null, extra = {};
    if (w.todo != null) {
      const x = byId.get(w.todo);
      if (!x) continue; // gone: the wait is over and there is nothing to draw
      if (x.done) {
        if (!(now - (x.doneAt || 0) <= d * 86400000)) continue;
        extra.done = true;
      }
      from = tid(x.id);
      if (!nodes.has(from)) node = todoNode(x);
    } else if (w.agent != null) {
      from = "a:" + w.agent;
      const a = agents ? agents.find(x => x.id === w.agent) || agents.find(x => x.aka === w.agent) : null;
      node = {id: from, type: "agent", agent: w.agent, label: (a && a.label) || w.label || w.agent, ...(agents ? {status: a ? a.state : "gone"} : {}), ...(w.st ? {problem: w.st} : {})};
    } else if (w.change != null) {
      from = "c:" + w.change;
      node = {id: from, type: "change", change: w.change, label: w.label || w.change, ...(w.st ? {problem: w.st} : {})};
    } else { // a wait kind this build does not know: still a node, so the picture is never missing a box
      const k = Object.keys(w).find(x => x !== "label" && x !== "st");
      if (!k) continue;
      from = k + ":" + w[k];
      node = {id: from, type: k, label: String(w.label || w[k]), ...(w.st ? {problem: w.st} : {})};
    }
    if (node && !nodes.has(from)) nodes.set(from, node);
    if (w.st) extra.problem = w.st;
    const key = from + "\u0001" + tid(t.id);
    if (!edgeKeys.has(key)) { edgeKeys.add(key); edges.push({from, to: tid(t.id), ...extra}); }
  }
  return {last: box.last, days: d, nodes: [...nodes.values()], edges};
}

// Settles every open row's waits (#1953): drops to-do waits whose target is gone, and, when `agents` (the agents.json
// `agents` and `young` rows) is given, drops agent waits whose agent is done or gone and refreshes the others' label and
// problem; then marks the blocked → ready change (readyAt) and back. A changed row gets a new rev (so ?since sees it).
// An agent no longer in agents.json ends the wait only when it was last seen live: one stored as failed, stopped or quiet
// (`st`) was archived without finishing, so the row stays blocked (orange) until Claude re-points it.
// `changes` (the changes.json rows, #1977; null or left out = not loaded: change waits untouched): a merged change ends its
// wait for good; closed or missing marks it (st "closed" / "gone") and keeps the row blocked; draft or open clears the mark.
// Pure: no reads, no writes. Answers {changed, ready: [ids that just went blocked → ready]}. Done rows are skipped (their
// waits are kept for an un-tick).
// Closes-on (#2012) goes first, so a row it ticks frees the rows that wait on it in the same settle. `swept` (changes.json's
// tombstones [{row, at}], optional): a swept change still counts for TODO_SWEPT_MS. Answers `closed` too (the ids it ticked)
// when it ticked any.
export function todosSettle(box, agents, now = Date.now(), changes = null, swept = null) {
  let changed = false;
  const ready = [], closed = [];
  for (const t of [...box.todos]) {
    if (t.done || !t.closesOn || !t.closesOn.length) continue;
    const r = closeCheck(t, agents, changes, swept, now);
    if (r.moved) changed = true;
    if (!r.note) continue;
    if (!box.todos.includes(t)) continue;
    const rec = todoTick(box, t, now, {doneBy: "auto", doneNote: r.note});
    if (rec) closed.push(rec.id);
    changed = true;
  }
  for (const t of [...box.todos]) { // story #460: a job's parts, each ticked by its merge; the row when the last one is
    if (t.done || !Array.isArray(t.parts) || !t.parts.length || !box.todos.includes(t)) continue;
    const r = jobPartsSettle(t, agents, changes, swept, now);
    if (r.moved) { t.rev = ++box.last; changed = true; }
    if (r.ticked.length && jobPartNext(t) && !t.blk && !ready.includes(t.id)) ready.push(t.id); // AC8: the next part is ready (TODO READY), no model turn
    if (!jobPartsAllDone(t)) continue;
    const rec = todoTick(box, t, now, {doneBy: "auto", doneNote: "all " + t.parts.length + " parts done"});
    if (rec) closed.push(rec.id);
    changed = true;
  }
  if (agents) for (const t of [...box.todos]) { // started rows (item 1): ended by the worker's report and its change
    if (t.done || !t.work || !box.todos.includes(t)) continue;
    const r = workCheck(t, agents, changes, swept, now);
    if (r.moved) { t.rev = ++box.last; changed = true; }
    if (!r.note) continue;
    if (jobPartsHasOpen(t)) { delete t.work; t.rev = ++box.last; changed = true; continue; } // story #460: its part landed; the row waits for the next part's worker
    const rec = todoTick(box, t, now, {doneBy: "auto", doneNote: r.note}); // a recurring row: its run record, or none when it was not due (story #324)
    if (rec) closed.push(rec.id);
    changed = true;
  }
  const flagged = [];
  if (changes) for (const t of box.todos) { // linked changes that ended (issue #52)
    if (t.done || !t.links || !t.links.length) continue;
    const r = endedCheck(t, changes, swept, now);
    if (r.moved) changed = true;
    if (r.flag) { t.ended = r.flag; t.rev = ++box.last; flagged.push(t.id); }
  }
  const byId = new Map(box.todos.map(x => [x.id, x]));
  for (const t of box.todos) {
    if (!t.done && changes && t.from && t.from.branch && !t.from.change) { // a branch's change, once it exists (#2000)
      const c = todoBranchChange(t.from, changes);
      if (c) { t.from.change = c.id; t.rev = ++box.last; changed = true; }
    }
    if (t.done || (!t.blockedBy && !t.blk && !t.notBefore)) continue;
    let moved = false;
    if (t.blockedBy) {
      const keep = [];
      for (const w of t.blockedBy) {
        if (w.todo != null) { if (byId.has(w.todo)) keep.push(w); else moved = true; continue; }
        if (w.change != null) {
          if (!changes) { keep.push(w); continue; }
          const c = changes.find(x => x.id === w.change);
          if (c && c.state === "merged") { moved = true; continue; }
          const st = !c ? "gone" : c.state === "closed" ? "closed" : "", label = c ? changeRefOf(c) : w.label;
          if ((w.st || "") !== st || w.label !== label) { moved = true; w.label = label; if (st) w.st = st; else delete w.st; }
          keep.push(w);
          continue;
        }
        if (!agents) { keep.push(w); continue; }
        const a = agents.find(x => x.id === w.agent) || agents.find(x => x.aka === w.agent);
        if (!a && w.st) { keep.push(w); continue; }
        if (!a || agentOk(a)) { moved = true; continue; }
        const st = agentProblem(a), label = a.label || a.id;
        if (w.agent !== a.id || w.label !== label || (w.st || "") !== (st || "")) {
          moved = true;
          w.agent = a.id; w.label = label;
          if (st) w.st = st; else delete w.st;
        }
        keep.push(w);
      }
      if (keep.length !== t.blockedBy.length) { if (keep.length) t.blockedBy = keep; else delete t.blockedBy; }
    }
    const blocked = todoWaits(box, t, byId, now).length > 0;
    if (t.blk && !blocked) { delete t.blk; t.readyAt = now; moved = true; ready.push(t.id); }
    else if (blocked && !t.blk) { t.blk = true; delete t.readyAt; moved = true; }
    if (moved) { t.rev = ++box.last; changed = true; }
  }
  const out = closed.length ? {changed, ready, closed} : {changed, ready};
  if (flagged.length) out.flagged = flagged;
  return out;
}
// One open row's links against the loaded changes (issue #52): each link's st follows its change (`moved`: saved, never
// served); `flag` when one went from draft/open to merged or closed while no rule left can close the row.
const LIVE_STATE = s => s === "draft" || s === "open";
const ENDED_STATE = s => s === "merged" || s === "closed";
function endedCheck(t, changes, swept, now) {
  const find = id => {
    let x = changes.find(y => y && y.id === id);
    if (!x && Array.isArray(swept)) { const tomb = swept.find(s => s && s.row && s.row.id === id && now - (+s.at || 0) < TODO_SWEPT_MS); if (tomb) x = tomb.row; }
    return x || null;
  };
  let moved = false, ended = null;
  for (const l of t.links) {
    const x = find(l.change);
    if (!x || !x.state || x.state === l.st) continue;
    if (LIVE_STATE(l.st) && ENDED_STATE(x.state) && !ended) ended = {change: l.change, label: changeRefOf(x), state: x.state};
    l.st = x.state; moved = true;
  }
  if (!ended || t.ended) return {moved, flag: null};
  const pending = todoStarted(t) || (t.closesOn || []).some(c => c.agent != null || (c.change != null && (x => !x || LIVE_STATE(x.state))(find(c.change))));
  return {moved, flag: pending ? null : {...ended, at: now}};
}
// The tracked changes a row's text names (issue #52), from `changes` (changes.json rows): a change's full URL; its id or
// path#n / path!n (owner/repo#68, repo!68: the path matches the change's repo, or ends with it); a bare !68 (GitLab's
// sigil) only when one change fits (the one in `repo` first, then the one still open). A bare #68 is a to-do number, so
// never. Pure; answers the change rows, each once, in the order found.
export function todoNamedChanges(text, changes, repo = "") {
  const s = String(text || ""), out = [];
  if (!s || !Array.isArray(changes)) return out;
  const add = c => { if (c && !out.includes(c)) out.push(c); };
  const keyed = changes.filter(c => c && typeof c.id === "string").map(c => {
    const m = /^(.*?)([!#])(\d+)$/.exec(c.id);
    return {c, repo: String(c.repo || (m ? m[1] : "")), sig: m ? m[2] : (/^[!#]/.exec(c.ref || "") || [""])[0], n: m ? +m[3] : +(/\d+$/.exec(c.ref || "") || [NaN])[0]};
  });
  for (const k of keyed) { // a full link
    const u = String(k.c.url || "").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(u)) continue;
    for (let i = s.indexOf(u); i >= 0; i = s.indexOf(u, i + 1)) if (!/[\w]/.test(s[i + u.length] || "")) { add(k.c); break; }
  }
  const sameRepo = (p, r) => !!p && !!r && (p === r || p.endsWith("/" + r) || r.endsWith("/" + p));
  const pick = list => {
    if (list.length > 1 && repo) { const mine = list.filter(k => sameRepo(repo, k.repo)); if (mine.length) list = mine; }
    if (list.length > 1) { const live = list.filter(k => LIVE_STATE(k.c.state)); if (live.length) list = live; }
    return list.length === 1 ? list[0].c : null;
  };
  const rx = /(^|[^\w.\/:-])((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+)?([!#])(\d{1,9})(?!\w)/g;
  for (const m of s.matchAll(rx)) {
    const path = m[2] || "", sig = m[3], n = +m[4];
    if (!path && sig === "#") continue;
    add(pick(keyed.filter(k => k.n === n && k.sig === sig && (!path || sameRepo(path, k.repo) || k.c.id === path + sig + n))));
  }
  return out;
}
// One open row's closes-on against the loaded stores: {note} for the first condition that holds ("closed by …"), and
// `moved` when a stored agent's last state or label was refreshed (saved, never served, so no rev). agents / changes null:
// not loaded, those conditions wait.
function closeCheck(t, agents, changes, swept, now) {
  let moved = false;
  for (const c of t.closesOn) {
    if (c.change != null) {
      if (!changes) continue;
      let x = changes.find(y => y.id === c.change);
      if (!x && Array.isArray(swept)) { const tomb = swept.find(s => s && s.row && s.row.id === c.change && now - (+s.at || 0) < TODO_SWEPT_MS); if (tomb) x = tomb.row; }
      if (x && changeCloses(x, c.when)) return {moved, note: "closed by change " + c.change + " " + x.state};
      continue;
    }
    if (c.agent != null) {
      if (!agents) continue;
      const a = agents.find(y => y.id === c.agent) || agents.find(y => y.aka === c.agent);
      if (!a) { if (c.last === "done") return {moved, note: "closed by agent " + (c.label || c.agent) + " done"}; continue; }
      if (agentOk(a)) return {moved, note: "closed by agent " + (a.label || c.label || a.id) + " done"};
      const last = a.state === "done" ? "reported" : a.state; // done with no proved result: a trimmed row must not count as done later
      if (c.last !== last || c.agent !== a.id) { c.last = last; c.agent = a.id; moved = true; }
    }
  }
  return {moved, note: ""};
}
// One started row against the loaded stores (see the header): {note} to tick it, `moved` when its st, label or last
// state changed. changes null (not loaded): a done worker with a change waits.
// A worker the bridge stopped only because it went quiet (agents.mjs reconcile: "no sign of life", e.g. its transcript
// says finished while it waits on a background job, or the hooks could not reach a restarting bridge) is revived by its
// next tool call, and was, for #333 and #352: their rows came back in QUEUE READY while the agent still ran (to-do #371).
// Such a stop keeps the row started for WORK_GUESS_MS after the agent's last sign of life; a real end (its session
// closed, its process gone, an error, a stop by hand) does not.
export const WORK_GUESS_MS = 6 * 3600 * 1000;
const guessedStop = (a, now) => a.stopBy === "auto" && a.ended === "no sign of life" && now - Math.max(+a.lastAt || 0, +a.startedAt || 0) < WORK_GUESS_MS;
function workCheck(t, agents, changes, swept, now) {
  const w = t.work;
  const a = agents.find(y => y.id === w.agent) || agents.find(y => y.aka === w.agent);
  let st = w.st || "", note = "", last = w.last, relabel = false, cid = w.change || "", stuck = null;
  // a worker that reported done: its change, if any, has the last word
  const landed = label => {
    if (!cid) { note = "closed by agent " + label + ": done"; st = ""; return; }
    if (!changes) { st = "merge"; return; }
    let c = changes.find(y => y.id === cid);
    if (!c && Array.isArray(swept)) { const tomb = swept.find(s => s && s.row && s.row.id === cid && now - (+s.at || 0) < TODO_SWEPT_MS); if (tomb) c = tomb.row; }
    if (!c) { note = "closed by agent " + label + ": done (its change " + cid + " is not tracked)"; st = ""; }
    else if (c.state === "merged") { note = "closed by change " + changeRefOf(c) + " merged (agent " + label + ")"; st = ""; }
    else st = c.state === "closed" ? "change closed" : "merge";
  };
  if (!a) { if (w.last === "ok") landed(w.label || w.agent); } // archived since: what it last showed decides
  else {
    const label = String(a.label || a.id).replace(/\s+/g, " ").trim().slice(0, 80) || w.label;
    if (label !== w.label || a.id !== w.agent) { w.label = label; w.agent = a.id; relabel = true; }
    if (agentOk(a)) { last = "ok"; cid = a.change || (t.from && t.from.change) || ""; landed(label); }
    else if (a.state === "done") { last = "reported"; st = a.result && a.result.status === "needs-decision" ? "decision" : notOkWhy(a) || "not proved"; }
    else if (a.state === "stopped" && guessedStop(a, now)) { last = "running"; st = ""; } // the reconcile's guess, not an end: still on it (to-do #371)
    else if (a.state === "failed" || a.state === "stopped") { last = a.state; st = a.state; }
    else { last = a.state; const k = agentStuck(a, now); st = k ? "stuck" : ""; if (k) stuck = k; } // running, waiting, queued, paused: on it (stuck: no sign of life, to-do #405)
  }
  const moved = relabel || (w.st || "") !== st || w.last !== last || (w.change || "") !== cid || (stuck ? !w.stuck || w.stuck.what !== stuck.what || w.stuck.since !== stuck.since : !!w.stuck);
  if ((w.st || "") !== st) w.stAt = now; // when the worker's state last changed: the idle clock of a row whose worker ended (todoIdle)
  if (st) w.st = st; else delete w.st;
  if (stuck) w.stuck = {what: stuck.what, since: stuck.since}; else delete w.stuck;
  if (last) w.last = last;
  if (cid) w.change = cid; else delete w.change;
  return {moved: moved && !note, note};
}
// Some open row waits on an agent: only then do the callers read agents.json for a settle.
export const todosNeedAgents = box => box.todos.some(t => !t.done && (!!t.work || jobPartsHasOpen(t) || (t.blockedBy && t.blockedBy.some(w => w.agent != null)) || (t.closesOn && t.closesOn.some(c => c.agent != null))));
// Some open row waits on (or closes on, #2012) a change, or names a branch whose change is not linked yet: only then do the
// callers read changes.json for a settle.
export const todosNeedChanges = box => box.todos.some(t => !t.done && (!!t.work || jobPartsHasOpen(t) || (t.blockedBy && t.blockedBy.some(w => w.change != null)) || (t.closesOn && t.closesOn.some(c => c.change != null)) || (t.links && t.links.some(l => l.st === "draft" || l.st === "open")) || (t.from && t.from.branch && !t.from.change)));
// The change ids open rows close on (#2012): the server reads changes.json for them even when it holds no rows (a tombstone).
export const todosClosingChanges = box => new Set(box.todos.filter(t => !t.done).flatMap(t => (t.closesOn || []).filter(c => c.change != null).map(c => c.change)));
// A change's short name (bridge/changes.mjs changeRef; repeated here so this file reads no other store's module).
const changeRefOf = c => c.ref || ((/[!#]\d+$/.exec(c.id) || [])[0]) || c.id;

// An agent row that will not end the wait by itself: failed, stopped, or live but gone quiet (probably dead).
const agentProblem = a => a.state === "failed" || a.state === "stopped" ? a.state : a.state === "done" && !agentOk(a) ? notOkWhy(a) || "not proved" : (a.state === "running" || a.state === "waiting") && a.quietAt ? "quiet" : "";

// A step number: a whole number 1 to 9999 (0 clears it where `clear`).
function parseOrder(v, clear) {
  const s = String(v).trim().replace(/^#/, "");
  if (!/^\d+$/.test(s) || +s > TODO_ORDER_MAX || (!clear && +s === 0)) throw fail(400, "order is a step number, 1 to " + TODO_ORDER_MAX + (clear ? " (0 clears it)" : ""));
  return +s;
}
// A waits list ("52", "#52", 52, "agent:<id>", "change:<id>", as an array or one comma-separated string) → [{todo} | {agent} | {change}].
export function parseWaits(list) {
  const items = Array.isArray(list) ? list : list == null ? [] : String(list).split(",");
  const out = [];
  for (const raw of items) {
    const s = String(raw == null ? "" : raw).trim();
    if (/^#?\d+$/.test(s) && +s.replace("#", "") > 0) out.push({todo: +s.replace("#", "")});
    else if (/^agent:[\w.:-]{1,64}$/.test(s)) out.push({agent: s.slice(6)});
    else if (/^change:[A-Za-z0-9._!#/-]{1,80}$/.test(s)) out.push({change: s.slice(7)});
    else throw fail(400, "a wait is a to-do number (52), agent:<id> or change:<id>, not " + JSON.stringify(s));
  }
  if (!out.length) throw fail(400, "waits on what? a to-do number (52), agent:<id> or change:<id>");
  return out;
}
// A closes-on list (#2012; an array or one comma-separated string): "change:<id>:merged", "change:<id>:closed",
// "change:<id>:ended", "agent:<id>:done" (the ":done" may be left out; a change with no state means merged) → [{change, when} | {agent}].
// The ids are checked by parseWaits, the waits-on parser. "check:<command>" is refused on purpose: see the header.
export function parseClosesOn(list) {
  const items = (Array.isArray(list) ? list : list == null ? [] : String(list).split(",")).map(x => String(x == null ? "" : x).trim()).filter(Boolean);
  const out = [];
  for (const s of items) {
    if (/^check:/i.test(s)) throw fail(400, "closes-on check:<command> is not supported, on purpose: the bridge never runs a stored command (anything that can write a to-do could run code on this Mac). Use change:<id>:merged, change:<id>:closed, change:<id>:ended or agent:<id>:done");
    let m = /^change:(.+?)(?::(merged|closed|ended))?$/.exec(s);
    if (m) { out.push({change: parseWaits(["change:" + m[1]])[0].change, when: m[2] || "merged"}); continue; }
    m = /^agent:(.+?)(?::done)?$/.exec(s);
    if (m) { out.push({agent: parseWaits(["agent:" + m[1]])[0].agent}); continue; }
    throw fail(400, "closes on change:<id>:merged, change:<id>:closed, change:<id>:ended or agent:<id>:done, not " + JSON.stringify(s.slice(0, 80)));
  }
  if (!out.length) throw fail(400, "closes on what? change:<id>:merged, change:<id>:closed, change:<id>:ended or agent:<id>:done");
  return out;
}
// The new closes-on conditions for row t (null: a row being added; {}: replacing them all) after the refusals (an unknown
// change or agent, as for waits), duplicates of each other and of t's own left out. A condition that already holds is
// kept: the settle that follows ticks the row, which is what it asked for.
function checkCloses(t, list, findAgent, findChange) {
  const have = [...((t && t.closesOn) || [])], out = [];
  const dup = c => [...have, ...out].some(x => c.change != null ? x.change === c.change && x.when === c.when : x.agent === c.agent);
  for (const c of list) {
    if (c.change != null) {
      const x = findChange(c.change);
      if (!x) throw fail(400, "no change " + c.change + ": upsert it first");
      const e = {change: x.id, label: changeRefOf(x), when: c.when};
      if (!dup(e)) out.push(e);
    } else {
      const a = findAgent(c.agent);
      if (!a) throw fail(400, "no agent " + c.agent + ": start it first");
      const e = {agent: a.id, label: a.label || a.id, last: a.state === "done" && !agentOk(a) ? "reported" : a.state};
      if (!dup(e)) out.push(e);
    }
  }
  if (have.length + out.length > TODO_CLOSES_MAX) throw fail(400, "at most " + TODO_CLOSES_MAX + " closes-on conditions on one to-do");
  return out;
}
// The new waits for row t (null: a row being added) after every refusal, duplicates (of each other and of t's own) left
// out. A done agent and a merged change are left out too: their wait is already over.
function checkWaits(box, t, list, findAgent, findChange = () => null) {
  const byId = new Map(box.todos.map(x => [x.id, x]));
  const have = [...((t && t.blockedBy) || [])], out = [];
  const dup = w => [...have, ...out].some(x => w.todo != null ? x.todo === w.todo : w.change != null ? x.change === w.change : w.agent != null && x.agent === w.agent);
  for (const w of list) {
    if (w.todo != null) {
      if (t && w.todo === t.id) throw fail(400, "a to-do cannot wait on itself");
      const target = byId.get(w.todo);
      if (!target) throw fail(400, "no to-do #" + w.todo);
      if (target.done) throw fail(400, "#" + w.todo + " is already done");
      if (todoRepeats(target)) throw fail(400, "#" + w.todo + " repeats, it is never done; nothing can wait on it"); // story #324
      if (t && reaches(box, w.todo, t.id)) throw fail(400, "#" + t.id + " waiting on #" + w.todo + " would be a loop: #" + w.todo + " already waits on #" + t.id);
      if (!dup(w)) out.push({todo: w.todo});
    } else if (w.change != null) {
      const c = findChange(w.change);
      if (!c) throw fail(400, "no change " + w.change + ": upsert it first");
      if (c.state === "merged" || dup(w)) continue;
      const e = {change: c.id, label: changeRefOf(c)};
      if (c.state === "closed") e.st = "closed";
      out.push(e);
    } else {
      const a = findAgent(w.agent);
      if (!a) throw fail(400, "no agent " + w.agent + ": start it first");
      const e = {agent: a.id, label: a.label || a.id};
      if (agentOk(a) || dup(e)) continue;
      const st = agentProblem(a); if (st) e.st = st;
      out.push(e);
    }
  }
  if (have.length + out.length > TODO_WAITS_MAX) throw fail(400, "at most " + TODO_WAITS_MAX + " waits on one to-do");
  return out;
}
// Does `from` wait (through stored to-do waits of any row, done ones too) on `to`?
function reaches(box, from, to) {
  const byId = new Map(box.todos.map(x => [x.id, x]));
  const seen = new Set(), stack = [from];
  while (stack.length) {
    const id = stack.pop();
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const w of (byId.get(id) || {}).blockedBy || []) if (w.todo != null) stack.push(w.todo);
  }
  return false;
}

// POST /v1/todos/sync (the CLI's --todo-sync-file): {source: "issue"|"plan"|"ci", repos: [repo], rows: [{ext, title, repo, url?,
// path?, line?, detail?, event?, done?}]} (event: what the source last did to it, e.g. an issue's updatedAt; stored, never served,
// part of the dismiss signature). All or none (a refusal names the row and leaves the box as it was). Upserts by ext: a
// new open row is added (kind: issue → for-you; plan → for-you, or for-claude when the line says "(for Claude)"; ci →
// for-claude); a stored
// one takes the file's title, kind, url, path, line and detail. A row marked done is ticked (one never stored is not
// added: an old ticked plan line is history). Every open row of that source whose repo is in `repos` and whose ext the
// file leaves out is ticked (doneBy "source"). A done row the file lists open again is un-ticked (an issue reopened).
// Bounds: 200 rows, 50 repos a request; title 300 characters, detail 2 KB; the open cap holds (409).
// Answers {added, updated, done, reopened} (ids).
export function todosSync(box, b, now = Date.now()) {
  const sourceDone = (t, note) => { undismiss(t); t.doneBy = "source"; t.doneNote = note; delete t.unseen; delete t.catchUp; t.rev = ++work.last; }; // a dismissed row its source closed: quietly an ordinary source-done row
  if (!b || typeof b !== "object" || Array.isArray(b)) throw fail(400, "a sync is {source, repos, rows}");
  const source = String(b.source || "");
  if (source !== "issue" && source !== "plan" && source !== "ci" && source !== "review") throw fail(400, "source is issue, plan, ci or review");
  // review (story #178): every sync covers the whole source (his open changes' comments); `repos` names the rows' repos
  // and may be empty (nothing open: every open review row is ticked)
  const whole = source === "review";
  if (!Array.isArray(b.repos) || (!b.repos.length && !whole)) throw fail(400, "repos is the list of repos this sync covers");
  if (b.repos.length > TODO_SYNC_REPOS_MAX) throw fail(400, "at most " + TODO_SYNC_REPOS_MAX + " repos in one sync");
  const repoOk = r => typeof r === "string" && FROM_RX.repo.test(r) && !dotted(r);
  for (const r of b.repos) if (!repoOk(r)) throw fail(400, "bad repo " + JSON.stringify(String(r).slice(0, 80)));
  const repos = new Set(b.repos);
  if (!Array.isArray(b.rows)) throw fail(400, "rows is a list");
  if (b.rows.length > (whole ? TODO_REVIEW_OPEN_MAX : TODO_SYNC_ROWS_MAX)) throw fail(400, "at most " + (whole ? TODO_REVIEW_OPEN_MAX : TODO_SYNC_ROWS_MAX) + " rows in one " + source + " sync");
  const rows = [], seen = new Set();
  b.rows.forEach((r, k) => {
    const where = "row " + (k + 1) + (r && r.ext ? " (" + String(r.ext).slice(0, 80) + ")" : "") + ": ";
    if (!r || typeof r !== "object" || Array.isArray(r)) throw fail(400, where + "not an object");
    const ext = String(r.ext == null ? "" : r.ext);
    if (!TODO_EXT_RX.test(ext) || !ext.startsWith(source + ":") || ext.includes("..")) throw fail(400, where + "ext is " + source + ":<key>");
    if (seen.has(ext)) throw fail(400, where + "ext listed twice");
    seen.add(ext);
    if (!repos.has(r.repo)) throw fail(400, where + "repo is not in repos");
    const title = String(r.title == null ? "" : r.title).replace(/\s+/g, " ").trim();
    if (!title) throw fail(400, where + "needs a title");
    const out = {ext, repo: r.repo, title: title.length > TODO_TITLE_MAX ? title.slice(0, TODO_TITLE_MAX - 1).trimEnd() + "…" : title, done: r.done === true};
    if (r.url != null && r.url !== "") { const u = String(r.url); if (!FROM_RX.url.test(u) || hasUserinfo(u)) throw fail(400, where + "url is not an https link"); out.url = u; }
    if (r.path != null && r.path !== "") { const p = String(r.path); if (!FROM_RX.file.test(p) || dotted(p)) throw fail(400, where + "bad path"); out.path = p; }
    if (r.line != null && r.line !== "") { const n = +r.line; if (!Number.isInteger(n) || n < 1 || n > 1e6) throw fail(400, where + "line is a line number"); out.line = n; }
    const detail = r.detail == null ? "" : String(r.detail).replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "");
    if (detail) out.detail = clip(detail, TODO_SYNC_DETAIL_MAX);
    if (r.event != null && r.event !== "") { const e = String(r.event).replace(/[\u0000-\u001f\u007f]/g, " ").trim(); if (e) out.event = clip(e, 120); }
    if (r.change != null && r.change !== "") { const c = String(r.change); if (!whole || !FROM_RX.change.test(c) || dotted(c)) throw fail(400, where + "change is a review row's Changes row id"); out.change = c; }
    if (whole && !out.url) throw fail(400, where + "a review row needs the comment's link");
    out.kind = (source === "ci" && r.ext !== "ci:github:billing") || (source === "plan" && /\(for claude\)/i.test(title)) ? "for-claude" : "for-you";
    rows.push(out);
  });
  const work = structuredClone(box), res = {added: [], updated: [], done: [], reopened: []};
  const note = source === "issue" ? "closed in its issue" : source === "ci" ? "green again, its change is merged, or its branch is gone" : source === "review" ? "Closed on GitHub or GitLab (answered, resolved, or its change ended)" : "ticked or gone in its plan";
  const covered = t => whole || repos.has(t.repo);
  const byExt = new Map(work.todos.filter(t => t.ext).map(t => [t.ext, t]));
  for (const r of rows) {
    let t = byExt.get(r.ext);
    if (!t) {
      if (r.done) continue;
      if ((source === "ci" ? alertCount(work) : openCount(work)) >= TODOS_OPEN_MAX) throw fail(409, "already " + TODOS_OPEN_MAX + " open to-dos; " + r.ext + " has no room");
      t = {id: ++work.next, title: r.title, kind: r.kind, created: now, done: false, source, ext: r.ext, repo: r.repo};
      for (const k of ["url", "path", "line", "detail", "event", "change"]) if (r[k] != null) t[k] = r[k];
      placeTodo(work, t, {inherit: true});
      t.rev = ++work.last;
      work.todos.push(t);
      byExt.set(r.ext, t);
      res.added.push(t.id);
      continue;
    }
    let moved = false;
    for (const k of ["title", "kind", "repo", "url", "path", "line", "detail", "event", "change"]) {
      if (r[k] == null) { if (k !== "title" && k !== "kind" && k !== "repo" && t[k] != null) { delete t[k]; moved = true; } continue; }
      if (t[k] !== r[k]) { t[k] = r[k]; moved = true; }
    }
    if (t.source !== source) { t.source = source; moved = true; }
    if (t.dismissedAt && t.done) { // dismissed (to-do #255): hidden until the source says something new
      if (r.done) { sourceDone(t, note); res.done.push(t.id); continue; }
      if (todoSourceSig(t) === t.dismissSig) { if (moved) { t.rev = ++work.last; res.updated.push(t.id); } continue; }
      undismiss(t); // a new event: open again below
    }
    if (r.done && !t.done) { todoTick(work, t, now, {doneBy: "source", doneNote: note}); res.done.push(t.id); continue; }
    if (!r.done && t.done) { t.done = false; delete t.doneAt; delete t.doneBy; delete t.doneNote; delete t.unseen; delete t.catchUp; moved = true; res.reopened.push(t.id); }
    if (moved) { t.rev = ++work.last; if (!res.reopened.includes(t.id)) res.updated.push(t.id); }
  }
  for (const t of [...work.todos]) {
    if (t.done && t.dismissedAt && t.source === source && covered(t) && !seen.has(t.ext)) { sourceDone(t, note); res.done.push(t.id); continue; }
    if (t.done || t.source !== source || !covered(t) || seen.has(t.ext)) continue;
    if (!work.todos.includes(t)) continue;
    todoTick(work, t, now, {doneBy: "source", doneNote: note});
    res.done.push(t.id);
  }
  Object.assign(box, work);
  return res;
}

// ---- questions (docs/plans/2026-12-11-todo-questions.md)
export const TODO_QUESTION_NOTE_MAX = 50; // open note rows; past it the oldest go ("superseded")
export const TODO_QUESTION_CARDS_MAX = 20; // the bridge's own cap on open question cards (server.mjs QUESTION_OPEN_MAX)
export const TODO_QUESTION_DONE_MAX = 50; // done question rows (answered, timed out, withdrawn, ...): their own cap, oldest first
// How a closed question row ended: `outcome` (the apps' status chip) and `doneNote` (the line under it). `answers` is the
// card's {question: answer}; one question shows just its answer. Claude's own pick after a timeout is not sent back to the
// bridge (the hook only tells it "pick the safest default and say which"), so a timed-out row says it went unanswered.
export function questionOutcome(status, answers) {
  if (status === "answered") {
    const a = Object.entries(answers && typeof answers === "object" ? answers : {}).map(([q, v]) => [q, Array.isArray(v) ? v.join(", ") : String(v)]);
    const text = a.length === 1 ? a[0][1] : a.map(([q, v]) => q + " \u2192 " + v).join("; ");
    return {outcome: "answered", doneNote: text ? clip("Answered: " + text, TODO_NOTE_MAX) : "Answered"};
  }
  if (status === "expired") return {outcome: "timed out", doneNote: "Timed out, unanswered: Claude went on with its own default"};
  if (status === "gone") return {outcome: "withdrawn", doneNote: "Withdrawn: the Claude that asked stopped before an answer"};
  return {outcome: "closed", doneNote: "Closed unanswered: the bridge restarted and lost the card"};
}
export const TODO_QUESTION_OPTIONS_MAX = 6, TODO_QUESTION_LINES_MAX = 10;
const qTitle = s => { const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim(); return t.length > TODO_TITLE_MAX ? t.slice(0, TODO_TITLE_MAX - 1).trimEnd() + "…" : t; };
// A note's questions: each line that starts with "QUESTION:" (the apps' rule, Swift NoteText.split), the prefix cut.
// docs/plans/2026-12-11-question-expiry.md: a trailing `[default: <text>; expires: 30m|2h|1d|never]` (either part, either
// order, keys any case) is cut from the title; a trailing `Options: a | b | c` (2-6) gives the row its options (the title
// keeps them as written). To-do #242: the option Claude recommends ends " (recommended)" (any case): the marker is cut from
// the options and that option is `recommended`; more than one marked = none is recommended (the markers are still cut;
// the CLI warns, questionWarnings). default = the bracket's, else the recommended option, else the first option, else
// none. expiresIn = ms (no `expires:` or an unreadable one: 2 h; clamped minMs .. 7 days), 0 = never.
// Answers {title, options, recommended?, default?, expiresIn}; noteQuestionsFull adds `context` (questionContext).
export const QUESTION_EXPIRES_MS = 2 * 3600 * 1000, QUESTION_EXPIRES_MAX_MS = 7 * 24 * 3600 * 1000, QUESTION_EXPIRES_MIN_MS = 5 * 60 * 1000;
const UNIT_MS = {s: 1000, m: 60000, min: 60000, h: 3600000, d: 86400000};
const REC_RX = /\s*\(recommended\)\s*$/i;
export function noteQuestion(line, opts = {}) { const q = questionParse(line, opts); delete q.marked; delete q.noRec; return q; }
function questionParse(line, {minMs = QUESTION_EXPIRES_MIN_MS} = {}) {
  let text = String(line == null ? "" : line), dflt = "", exp = null, noRec = null, yours = [], noWork = [], job = "";
  for (let br; (br = /\s*\[([^\[\]]*)\]\s*$/.exec(text));) { // trailing brackets, each `key: value; ...` (to-do #242: `no recommendation: <reason>` may stand in its own)
    const parts = br[1].split(";").map(p => /^\s*(default|expires|no recommendation|your step|no work|title)\s*:\s*(.*?)\s*$/i.exec(p)).filter(Boolean);
    if (!parts.length) break;
    text = text.slice(0, br.index);
    for (const [, k, v] of parts) { const key = k.toLowerCase().replace(/\s+/g, " "); if (key === "default") dflt = v; else if (key === "expires") exp = v; else if (key === "your step") yours = v.split("|"); else if (key === "no work") noWork = v.split("|"); else if (key === "title") job = v; else noRec = v; }
  }
  const om = /\bOptions:\s*(.+?)\s*$/i.exec(text);
  const opts = om ? om[1].split("|").map(o => o.trim()).filter(Boolean) : [];
  const listed = opts.length >= 2 && opts.length <= TODO_QUESTION_OPTIONS_MAX ? opts : [];
  const marked = listed.filter(o => REC_RX.test(o)).length;
  const options = listed.map(o => (o.replace(REC_RX, "") || o).slice(0, 120));
  const rec = marked === 1 ? options[listed.findIndex(o => REC_RX.test(o))] : "";
  const pick = dflt || rec || options[0] || "";
  let expiresIn = QUESTION_EXPIRES_MS;
  if (exp != null) {
    const e = String(exp).trim().toLowerCase(), m = /^(\d+(?:\.\d+)?)\s*(s|m|min|h|d)$/.exec(e);
    if (e === "never") expiresIn = 0;
    else if (m) expiresIn = Math.min(QUESTION_EXPIRES_MAX_MS, Math.max(minMs, Math.round(+m[1] * UNIT_MS[m[2]])));
  }
  const why = !rec && options.length && noRec ? qTitle(noRec).slice(0, 200) : ""; // to-do #242 (msg #383): Claude says why it has no pick
  // to-do #1052: the answers whose next step is his ([your step: a | b]) and the ones that leave nothing to do ([no work: c]),
  // each matched to an option (case and spacing aside); a word that names no option is dropped. They decide the follow-up.
  const named = list => [...new Set(list.map(x => options.find(o => optionKey(o) === optionKey(x))).filter(Boolean))];
  const optionsYours = named(yours), optionsNoWork = named(noWork).filter(o => !optionsYours.includes(o));
  return {title: qTitle(text), options, ...(optionsYours.length ? {optionsYours} : {}), ...(optionsNoWork.length ? {optionsNoWork} : {}), ...(qTitle(job) ? {jobTitle: qTitle(job).slice(0, QUESTION_JOB_TITLE_MAX)} : {}), ...(rec ? {recommended: rec} : {}), ...(why ? {noRecommendation: why} : {}), ...(pick ? {default: qTitle(pick).slice(0, 120)} : {}), expiresIn, marked, noRec};
}
// To-do #242: the note's words before a QUESTION: line (its other QUESTION: lines left out), so the row stands alone: blank
// runs cut to one, trimmed, and past QUESTION_CONTEXT_MAX bytes the end kept (the words nearest the question), "…" first.
export const QUESTION_CONTEXT_MAX = 2 * 1024;
export function questionContext(lines, i) {
  const s = lines.slice(0, i).filter(l => !l.startsWith("QUESTION:")).map(l => l.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (Buffer.byteLength(s) <= QUESTION_CONTEXT_MAX) return s;
  const chars = [...s];
  let out = "", n = 3;
  for (let k = chars.length - 1; k >= 0; k--) { const b = Buffer.byteLength(chars[k]); if (n + b > QUESTION_CONTEXT_MAX) break; out = chars[k] + out; n += b; }
  return "…" + out.trimStart();
}
const questionLines = (text, opts) => {
  const lines = String(text == null ? "" : text).split(/\r?\n/);
  return lines.map((l, i) => l.startsWith("QUESTION:") ? {...questionParse(l.slice(9), opts), i} : null).filter(q => q && q.title).slice(0, TODO_QUESTION_LINES_MAX).map(q => ({...q, lines}));
};
export function noteQuestionsFull(text, opts = {}) {
  return questionLines(text, opts).map(x => {
    const c = questionContext(x.lines, x.i), q = {...x};
    delete q.marked; delete q.noRec; delete q.i; delete q.lines;
    return c ? {...q, context: c} : q;
  });
}
// To-do #242 (msgs #382, #383: guaranteed): a new note is refused (400, server.mjs POST /v1/inbox and /v1/terminal/done;
// the CLI checks first and exits 2) when a QUESTION: line lists 2+ options and does not mark exactly one " (recommended)",
// unless it says why it has none: `[no recommendation: <reason>]` (its own bracket or beside default/expires; an empty
// reason is refused). A question with one option or none needs no pick. Stored notes are never checked again.
// Answers the message, or "".
export function questionRefusal(text) {
  const bad = questionLines(text).find(q => q.options.length >= 2 && q.marked !== 1 && !(q.marked === 0 && q.noRec));
  if (!bad) return "";
  const eg = "\"Options: " + bad.options[0] + " (recommended) | " + bad.options.slice(1).join(" | ") + "\"";
  if (bad.marked > 1) return "note refused: QUESTION \"" + bad.title + "\" marks " + bad.marked + " options (recommended); mark exactly one, e.g. " + eg;
  if (bad.noRec != null) return "note refused: QUESTION \"" + bad.title + "\" has [no recommendation:] with no reason; say why (\"[no recommendation: <reason>]\") or mark your pick, e.g. " + eg;
  return "note refused: QUESTION \"" + bad.title + "\" lists " + bad.options.length + " options and none ends \" (recommended)\". Mark your pick, e.g. " + eg +
    " (the default is normally that pick; the safe option only for an always-ask or irreversible step), or say why there is none: \"[no recommendation: <reason>]\"";
}
export const noteQuestions = text => noteQuestionsFull(text).map(q => q.title); // the titles only
// The card rows against the open question cards (`cards`: [{id, app?, questions: [{question, options: [{label,
// description?}]}]}], the bridge's openCards()). A card with no row gets one (none past the 200-open cap: `skipped`); an
// open card row whose card is not in `cards` is ticked (doneBy "source") with how its card ended: statusOf(card id) answers
// "answered" | "expired" | "gone" | "" (lost to a restart), or {status, answers}; see questionOutcome. A ticked row whose
// card is open again (the hook re-posts it after a restart) is opened again. At most TODO_QUESTION_CARDS_MAX open card
// rows. Pure. Answers {added, done, removed, reopened, skipped} (ids; card ids skipped; `done` holds every closed card's
// row, `removed` stays empty: nothing is removed any more).
export function todosQuestionCards(box, cards, now = Date.now(), statusOf = () => "") {
  const res = {added: [], done: [], removed: [], reopened: [], skipped: []};
  const valid = (Array.isArray(cards) ? cards : []).filter(c => c && typeof c.id === "string" && /^[\w-]{8,64}$/.test(c.id) && Array.isArray(c.questions) && c.questions.length);
  const open = new Set(valid.map(c => "question:ask:" + c.id));
  // First the rows whose card closed (so a stale row never holds a new card's place under the cap): each is ticked with how
  // its card ended (answered, timed out, withdrawn, lost). Done question rows have their own cap, so they never push his
  // own ticked rows out of the 200-done cap.
  for (const t of [...box.todos]) {
    if (t.done || !todoIsCardQuestion(t) || open.has(t.ext) || !box.todos.includes(t)) continue;
    const st = statusOf(t.ask), o = st && typeof st === "object" ? st : {status: st};
    todoTick(box, t, now, {doneBy: "source", ...questionOutcome(o.status, o.answers)});
    res.done.push(t.id);
  }
  const byExt = new Map(box.todos.filter(t => t.ext).map(t => [t.ext, t]));
  for (const c of valid) {
    const ext = "question:ask:" + c.id;
    const had = byExt.get(ext);
    if (had) { // a card's words never change: its row stands as made. Ticked while the card is open again (the hook re-posted it after a restart): open again
      if (!had.done && c.expiresAt > 0 && had.expiresAt !== c.expiresAt) { had.expiresAt = c.expiresAt; had.rev = ++box.last; } // a row made before expiry was shown
      if (had.done) { had.done = false; delete had.doneAt; delete had.doneBy; delete had.doneNote; delete had.outcome; delete had.unseen; delete had.catchUp; had.rev = ++box.last; res.reopened.push(had.id); }
      continue;
    }
    const q0 = c.questions[0] || {}, more = c.questions.length - 1;
    const title = qTitle(String(q0.question || "") + (more > 0 ? " (+" + more + " more)" : ""));
    if (!title) continue;
    if (box.todos.filter(t => !t.done && todoIsCardQuestion(t)).length >= TODO_QUESTION_CARDS_MAX) { res.skipped.push(c.id); continue; }
    const t = {id: ++box.next, title, kind: "for-you", created: now, done: false, source: "question", ext, ask: c.id};
    if (c.app && /^[\w.-]{1,40}$/.test(c.app)) t.app = c.app;
    t.options = (Array.isArray(q0.options) ? q0.options : []).slice(0, TODO_QUESTION_OPTIONS_MAX).map(o => String(o && o.label || "").slice(0, 120)).filter(Boolean);
    if (c.expiresAt > 0) t.expiresAt = c.expiresAt; // the card's own life: shown on the row, the card's timeout ticks it
    const recs = t.options.filter(o => REC_RX.test(o)); // Claude Code's own convention; else the bridge does not know the default
    if (recs.length === 1) { t.recommended = recs[0]; t.default = recs[0].replace(REC_RX, "") || recs[0]; } // the card's own label: answering on the row sends it as is
    const detail = c.questions.map(q => String(q && q.question || "").trim() + ((q && Array.isArray(q.options) ? q.options : []).map(o => "\n- " + String(o && o.label || "") + (o && o.description ? ": " + o.description : "")).join(""))).join("\n\n");
    if (detail) t.detail = clip(detail, TODO_SYNC_DETAIL_MAX);
    placeTodo(box, t, {inherit: true});
    t.rev = ++box.last;
    box.todos.push(t);
    byExt.set(ext, t);
    res.added.push(t.id);
  }
  return res;
}
// The note rows for a note Claude sent (`note` {id, app?, text}): one per QUESTION: line. The same words already open in
// the same app are not a second row: that row now points at this note (Claude asked again; a reply to the older note no
// longer ticks it). Past TODO_QUESTION_NOTE_MAX open note rows the oldest are ticked "superseded" (`removed`: they leave
// the open list). Pure. Answers {added, updated, removed} (ids).
export function todosNoteQuestions(box, note, now = Date.now(), opts = {}) {
  const res = {added: [], updated: [], removed: []};
  const id = Math.floor(+(note && note.id));
  if (!(id > 0)) return res;
  const app = note.app && /^[\w.-]{1,40}$/.test(note.app) ? note.app : "";
  let pics = []; try { pics = todoImages(note.images); } catch { /* a note's pictures were checked when it was made */ }
  const fill = (t, q) => { // expiry and default (docs/plans/2026-12-11-question-expiry.md); asked again: the new ones
    if (q.expiresIn > 0) t.expiresAt = now + q.expiresIn; else delete t.expiresAt;
    if (q.default) t.default = q.default; else delete t.default;
    if (q.options.length) t.options = q.options; else delete t.options;
    if (q.recommended) t.recommended = q.recommended; else delete t.recommended; // to-do #242: always one of t.options
    if (q.noRecommendation) t.noRecommendation = q.noRecommendation; else delete t.noRecommendation; // why Claude has no pick (msg #383)
    if (q.optionsYours) t.optionsYours = q.optionsYours; else delete t.optionsYours; // to-do #1052: whose follow-up each answer makes
    if (q.optionsNoWork) t.optionsNoWork = q.optionsNoWork; else delete t.optionsNoWork;
    if (q.jobTitle) t.jobTitle = q.jobTitle; else delete t.jobTitle; // roundhouse#485: the follow-up's title (--ask --title)
    if (q.context) t.detail = q.context; else delete t.detail; // the note's words before the question: the row stands alone
    if (pics.length) t.images = pics; // to-do #212: the note's pictures, so the row shows what it asks about
  };
  noteQuestionsFull(note.text, opts).forEach((q, k) => {
    const title = q.title, ext = "question:note:" + id + ":" + k;
    if (box.todos.some(t => t.ext === ext)) return;
    const same = box.todos.find(t => !t.done && t.source === "question" && !t.ask && t.title === title && (t.app || "") === app);
    if (same) { same.ext = ext; same.note = id; same.created = now; fill(same, q); same.rev = ++box.last; res.updated.push(same.id); return; }
    const t = {id: ++box.next, title, kind: "for-you", created: now, done: false, source: "question", ext, note: id};
    if (app) t.app = app;
    fill(t, q);
    placeTodo(box, t, {parent: opts.about || null, inherit: true}); // --ask --todo <row>: the row it is about
    t.rev = ++box.last;
    box.todos.push(t);
    res.added.push(t.id);
  });
  const notes = box.todos.filter(t => !t.done && t.source === "question" && !t.ask).sort((a, b) => a.created - b.created || a.id - b.id);
  for (const t of notes.slice(0, Math.max(0, notes.length - TODO_QUESTION_NOTE_MAX))) {
    if (!box.todos.includes(t)) continue;
    todoTick(box, t, now, {doneBy: "source", outcome: "superseded", doneNote: "Superseded: over " + TODO_QUESTION_NOTE_MAX + " open questions, the oldest left the list unanswered"});
    res.removed.push(t.id);
  }
  return res;
}
// To-do #242 (msg #384): the structured question (POST /v1/questions, CLI --ask), so Claude never writes the QUESTION:
// syntax by hand. `q` {text, options: 2-4, recommended (one of options) | noRecommendation (a reason), default? (one of
// options; absent: the recommended one, else refused), expires? (30m|2h|1d|never; absent: 2 h), context?}. Every field is
// checked; a bad one throws a 400 whose message starts with the field's name. Answers the note's text: the context, then
// one QUESTION: line the free-text parser reads back to exactly these fields (checked here too).
export const QUESTION_ASK_OPTIONS_MIN = 2, QUESTION_ASK_OPTIONS_MAX = 4, QUESTION_ASK_TEXT_MAX = 300, QUESTION_JOB_TITLE_MAX = 80;
export function questionNote(q) {
  const bad = (field, why) => { throw fail(400, field + ": " + why); };
  if (!q || typeof q !== "object" || Array.isArray(q)) bad("question", "send a JSON object {text, options, recommended | noRecommendation, default, expires, context}");
  const plain = (field, v, max, {need = true} = {}) => {
    if (v == null || v === "") { if (need) bad(field, "required"); return ""; }
    if (typeof v !== "string") bad(field, "must be a string");
    const s = v.trim();
    if (!s) { if (need) bad(field, "must not be empty"); return ""; }
    if (/[\r\n]/.test(s)) bad(field, "must be one line");
    if (s.length > max) bad(field, "at most " + max + " characters");
    return s;
  };
  const text = plain("text", q.text, QUESTION_ASK_TEXT_MAX);
  if (/\bOptions:/i.test(text)) bad("text", "must not contain \"Options:\" (send the options in `options`)");
  if (/\]\s*$/.test(text)) bad("text", "must not end with \"]\"");
  if (!Array.isArray(q.options)) bad("options", "required: a list of " + QUESTION_ASK_OPTIONS_MIN + " to " + QUESTION_ASK_OPTIONS_MAX + " answers");
  if (q.options.length < QUESTION_ASK_OPTIONS_MIN || q.options.length > QUESTION_ASK_OPTIONS_MAX) bad("options", QUESTION_ASK_OPTIONS_MIN + " to " + QUESTION_ASK_OPTIONS_MAX + " answers, not " + q.options.length);
  const options = q.options.map((o, i) => {
    const s = plain("options[" + i + "]", o, 120);
    if (/[|;\[\]]/.test(s)) bad("options[" + i + "]", "must not contain | ; [ or ]");
    if (REC_RX.test(s)) bad("options[" + i + "]", "no \"(recommended)\" marker: name the pick in `recommended`");
    return s;
  });
  if (new Set(options.map(o => o.toLowerCase())).size !== options.length) bad("options", "two answers are the same");
  const recommended = plain("recommended", q.recommended, 120, {need: false});
  const why = q.noRecommendation == null ? "" : plain("noRecommendation", q.noRecommendation, 200);
  if (q.noRecommendation != null && /[;\[\]]/.test(why)) bad("noRecommendation", "must not contain ; [ or ]");
  if (recommended && q.noRecommendation != null) bad("recommended", "give recommended or noRecommendation, not both");
  if (!recommended && q.noRecommendation == null) bad("recommended", "required: one of the options (or noRecommendation with the reason there is no pick)");
  if (recommended && !options.includes(recommended)) bad("recommended", "must be one of the options");
  const dflt = plain("default", q.default, 120, {need: false}) || recommended;
  if (!dflt) bad("default", "required when there is no recommended option: one of the options");
  if (!options.includes(dflt)) bad("default", "must be one of the options");
  const answers = (field, v) => { // to-do #1052: yourStep / noWork, each a list of the options
    if (v == null) return [];
    if (!Array.isArray(v)) bad(field, "a list of the options");
    return v.map((o, i) => { const s = plain(field + "[" + i + "]", o, 120); if (!options.includes(s)) bad(field, "\"" + s + "\" is not one of the options"); return s; });
  };
  const yours = answers("yourStep", q.yourStep), noWork = answers("noWork", q.noWork);
  if (noWork.some(o => yours.includes(o))) bad("noWork", "an answer is his step or no work, not both");
  const job = plain("title", q.title, QUESTION_JOB_TITLE_MAX, {need: false}); // roundhouse#485: the short job title its follow-up row takes
  if (/[;\[\]]/.test(job)) bad("title", "must not contain ; [ or ]");
  let expires = "";
  if (q.expires != null && q.expires !== "") {
    expires = plain("expires", q.expires, 20).toLowerCase();
    if (expires !== "never" && !/^\d+(?:\.\d+)?\s*(s|m|min|h|d)$/.test(expires)) bad("expires", "a span like 30m, 2h or 1d, or never");
  }
  let context = "";
  if (q.context != null && q.context !== "") {
    if (typeof q.context !== "string") bad("context", "must be a string");
    context = q.context.replace(/\r\n?/g, "\n").trim();
    if (Buffer.byteLength(context) > QUESTION_CONTEXT_MAX) bad("context", "at most " + QUESTION_CONTEXT_MAX + " bytes");
    if (/^QUESTION:/m.test(context)) bad("context", "no line may start with QUESTION: (one question per call)");
  }
  const line = "QUESTION: " + text + " Options: " + options.map(o => o === recommended ? o + " (recommended)" : o).join(" | ") +
    " [" + (why ? "no recommendation: " + why + "; " : "") + "default: " + dflt + (yours.length ? "; your step: " + yours.join(" | ") : "") + (noWork.length ? "; no work: " + noWork.join(" | ") : "") + (job ? "; title: " + job : "") + (expires ? "; expires: " + expires : "") + "]";
  const note = (context ? context + "\n\n" : "") + line;
  const back = noteQuestionsFull(note)[0]; // the free-text reader must give back exactly these fields
  if (questionRefusal(note) || !back || back.options.join("|") !== options.join("|") || (back.recommended || "") !== recommended || back.default !== dflt || (back.noRecommendation || "") !== why || (back.optionsYours || []).join("|") !== yours.join("|") || (back.optionsNoWork || []).join("|") !== noWork.join("|") || (back.jobTitle || "") !== job) bad("question", "could not be written as a note the bridge reads back the same; reword it");
  return note;
}
// Rows stored before to-do #212 with a note link and no pictures: each gets its note's pictures (findNote(id) answers the
// note {images?} or null), and those of the message it came from (findMsg, the same; to-do #3877). Pure; run once at the bridge's startup. Answers the ids it filled.
export function todosNoteImages(box, findNote, findMsg = () => null) {
  const ids = [];
  for (const t of box.todos) {
    const msg = t.from && t.from.msg > 0 ? t.from.msg : 0;
    if (!(t.note > 0 || msg) || (t.images && t.images.length)) continue;
    const n = t.note > 0 ? findNote(t.note) : null, m = msg ? findMsg(msg) : null;
    let pics = []; try { pics = todoImages([...((n && n.images) || []), ...((m && m.images) || [])]); } catch { continue; }
    if (!pics.length) continue;
    t.images = pics; t.rev = ++box.last; ids.push(t.id);
  }
  return ids;
}
// His own message picked an option (to-do #683): a reply on the note question row `todo`, or to its note `note`, whose
// words are one of that row's options (case, spacing and a trailing " (recommended)" aside: the board's option tap sends
// the option itself). Any other reply (with no `answers` below) only links to the row (it is shown as a reply on it); the
// row stays open until an option pick, an answer the board marks (story #361), his tick, --question-close or its expiry. A card row is never ticked here (only its card's answer closes
// it; story #361: the server answers the card itself, server.mjs questionReplied). The ticked row keeps `picked` (the option), so the coordinator's --todo-undo can tell his pick (refused) from any
// other close (allowed: questionReopenable). Pure. Answers the ticked ids.
// Story #361: `answers` is the board's explicit choice on a reply. true: his words answer it even when they name no option
// (the row he replied on, or the one open question of the note he replied to; a note with more open questions than one
// takes only an option pick, as before; a row already closed, timed out or decided by Claude, takes only an option pick
// too). The answered row keeps his words as `picked` with `pickedFree` (to-do #2487: the coordinator's --todo-undo may reopen it; a reply that asks back never closes it, replyAsks). false: a comment, nothing closes (not even an option's word). Absent (an older
// client): the option rule above. A free answer is his words on one line, at most QUESTION_FREE_ANSWER_MAX characters.
export const QUESTION_FREE_ANSWER_MAX = 200;
const optionKey = s => String(s || "").replace(/\s+/g, " ").trim().replace(/\s*\(recommended\)$/i, "").toLowerCase();
export const questionPick = (t, text) => { const k = optionKey(text); return k ? (t.options || []).find(o => optionKey(o) === k) || "" : ""; };
// To-do #2487: his reply that is itself a question ("What does after saves mean") never answers one: it ends with "?" or
// starts with a question word (after trimming; the lines that carry his pictures and files aside). A plain yes ("do it")
// is an answer, not a question. Such a reply stays a message on the question, which stays open.
const ASKS_RX = /^(?:what|why|how|which|who|when|where|can|could|does|do|is|are)\b/i;
export const replyAsks = text => { const s = withoutShotFrom(text).replace(/^\((?:screenshot|file): [^\n]*\)$/gm, "").replace(/\s+/g, " ").trim(); return !!s && !PLAIN_YES_RX.test(s) && (/\?$/.test(s) || ASKS_RX.test(s)); };
const freeAnswer = text => { const s = withoutShotFrom(text).replace(/^\((?:screenshot|file): [^\n]*\)$/gm, "").replace(/\s+/g, " ").trim(); /* his words only: the lines that carry his pictures and files are not the answer */ return s.length > QUESTION_FREE_ANSWER_MAX ? s.slice(0, QUESTION_FREE_ANSWER_MAX - 1).trimEnd() + "…" : s; };
export function todosQuestionsAnswered(box, {note = 0, todo = 0} = {}, now = Date.now(), text = "", {answers} = {}) {
  const out = [];
  if (answers === false) return out; // story #361: he said it is only a comment
  const isLate = t => t.done && QUESTION_LATE_OUTCOMES.includes(t.outcome); // his pick after it timed out or Claude closed it: it is his answer now
  const named = box.todos.filter(t => (!t.done || isLate(t)) && t.source === "question" && !t.ask && ((note > 0 && t.note === note) || (todo > 0 && t.id === todo)));
  const open = named.filter(t => !t.done);
  const free = answers === true && open.length === 1 && !replyAsks(text) ? freeAnswer(text) : ""; // one open question he plainly answered (to-do #2487: a reply that asks back answers nothing)
  for (const t of named) {
    const late = isLate(t);
    if (!box.todos.includes(t)) continue;
    if (late && free) continue; // his marked answer is for the one open question, never a closed one beside it
    const option = questionPick(t, text), pick = option || (late ? "" : free); // a closed (late) row takes only an option pick
    if (!pick) continue; // a reply, not a pick: linked only
    todoTick(box, t, now, {doneBy: "source", outcome: "answered", doneNote: clip("Answered: " + pick + (late ? " (after: " + (t.doneNote || t.outcome) + ")" : ""), TODO_NOTE_MAX)});
    t.picked = pick;
    if (!option) t.pickedFree = true; // to-do #2487: his free words, not an option: the coordinator may reopen it (questionReopenable)
    questionFollowUp(box, t, pick, now);
    out.push(t.id);
  }
  return out;
}
// Story #361: a plain message (no reply) answers a question only when exactly one question row is open in its app
// (a note question or a card's) and his words are one of its options. Only rows of the message's `app` (and rows with no
// app) count, and a row past its expiry that the sweep has not ticked yet does not. Answers {row, pick} or null. Pure.
export function todosLoneQuestion(box, text, {app = "", now = Date.now()} = {}) {
  const open = box.todos.filter(t => !t.done && t.source === "question" && !(t.expiresAt > 0 && now >= t.expiresAt) && (!app || (t.app || "") === app || !t.app));
  if (open.length !== 1) return null;
  const pick = questionPick(open[0], text);
  return pick ? {row: open[0], pick} : null;
}
// To-do #1052: an answered question never just disappears while its work is still to do. His pick makes a follow-up row
// linked both ways (question.followUp = row id, row.followUpOf = question id): titled by followUpName, for Claude (for-claude),
// or for him (for-you) when Claude marked that answer as his step ([your step: ...], --ask --your-step). An answer marked
// [no work: ...] makes none. A row that already waits on the question (--ask --todo) IS its follow-up: linked, no twin.
// It closes like any row: its worker's done report or merge (`work`, a brief with "To-do: #n"), a closes-on, or a hand
// tick (his for his step). At the 200-open cap none is made (the question still closes). followUpMade (never served)
// marks a row made here, so his un-tick of the question can take an untouched one back (questionFollowUpUndo).
export const FOLLOW_UP_YOURS = "Your step: ", FOLLOW_UP_DONE = "Done: ";
// Roundhouse#485: a follow-up's title says what the job is on its own, never "Doing: <answer>" ("Doing: Yes" says nothing).
// It is the question's subject: the job title Claude gave (--ask --title), else the question's first clause without a
// leading "Should I" / "Do you want me to", cut at a word near FOLLOW_UP_SUBJECT_MAX characters; then ": <answer>" unless
// the answer is a plain yes / ok. His own step keeps "Your step: " in front. Rows made before keep their stored title.
export const FOLLOW_UP_SUBJECT_MAX = 60;
const PLAIN_YES_RX = /^(?:y|yes|yeah|yep|yup|ok|okay|k|sure|go|go ahead|do it|yes please|please do|sounds good|fine|👍)[.!]*$/i;
const ASK_LEAD_RX = /^(?:(?:should|shall|can|may|could) (?:i|we)|do you want(?: me| us)?(?: to)?|would you like(?: me| us)?(?: to)?|want me to|(?:is it )?ok(?:ay)? (?:if i |to ))\s*/i;
export function questionSubject(q) {
  if (q && q.jobTitle) return q.jobTitle;
  let s = questionBare(q && q.title).replace(/^QUESTION:\s*/i, "").replace(ASK_LEAD_RX, "");
  const end = /[?;:!]|\.(?:\s|$)|,\s| [-–—] /.exec(s); // the first clause
  if (end) s = s.slice(0, end.index);
  s = s.replace(/\s+/g, " ").trim();
  const max = FOLLOW_UP_SUBJECT_MAX;
  if (s.length > max) { const sp = s.lastIndexOf(" ", max - 1); s = (sp >= max / 2 ? s.slice(0, sp) : s.slice(0, max - 1)).replace(/[\s,;:.-]+$/, "") + "…"; }
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}
// To-do #2469 (chat #2299): his own words (a free answer, not one of the options) are never put in the title: the row
// read as his message echoed back. The subject (the asker's --title) stands alone then; only a picked option is added.
export function followUpName(q, answer) {
  const subject = questionSubject(q), a = String(answer || "").replace(/\s+/g, " ").trim();
  const option = (q && q.options || []).some(o => optionKey(o) === optionKey(a));
  return !subject ? a : PLAIN_YES_RX.test(a) || !option ? subject : subject + ": " + a;
}
// A follow-up's title as served: a finished one made here reads "Done: <answer>", never "Doing:" (stored as made, so an
// un-tick reads as before).
const followUpTitle = t => t.followUpMade && t.done ? String(t.title || "").replace(/^(Doing|Your step): /, FOLLOW_UP_DONE) : t.title;
export const questionBare = title => String(title || "").replace(/\s*\bOptions:.*$/i, "").trim() || String(title || "");
function questionFollowUp(box, q, answer, now) {
  const had = q.followUp && box.todos.find(x => x.id === q.followUp);
  if (had) return had;
  if ((q.optionsNoWork || []).includes(answer)) return null;
  const waiting = box.todos.find(x => !x.done && (x.blockedBy || []).some(w => w.todo === q.id));
  if (waiting) { waiting.followUpOf = q.id; waiting.rev = ++box.last; q.followUp = waiting.id; return waiting; }
  if (openCount(box) >= TODOS_OPEN_MAX) return null;
  const mine = (q.optionsYours || []).includes(answer), ask = questionBare(q.title);
  const detail = (mine ? "Your step: it closes when you tick it." : "Claude's to do: it closes when that work lands (its worker reports done, or its change merges), or by hand.") + "\nAsked: " + ask + (q.detail ? "\n\n" + q.detail : "");
  const t = todosAdd(box, {title: (mine ? FOLLOW_UP_YOURS : "") + followUpName(q, answer), kind: mine ? "for-you" : "for-claude", detail, app: q.app || "", note: q.note || 0, ...(q.images && q.images.length ? {images: q.images} : {})}, now, undefined, undefined, {parent: q, inherit: true});
  t.followUpOf = q.id; t.followUpMade = true;
  q.followUp = t.id;
  return t;
}
// His un-tick of an answered question: a follow-up made for that answer that nothing has touched (open, no worker, no
// ticked step) goes with it; anything else (started, done, or his own row that waited on it) stays and is only unlinked.
function questionFollowUpUndo(box, q) {
  if (!q.followUp) return;
  const i = box.todos.findIndex(x => x.id === q.followUp), f = box.todos[i];
  delete q.followUp;
  if (!f || f.followUpOf !== q.id) return;
  const touched = f.done || f.work || (f.stepState || []).some(x => x && x.done);
  if (f.followUpMade && !touched) { box.todos.splice(i, 1); box.last++; return; }
  if (!f.followUpMade) { delete f.followUpOf; f.rev = ++box.last; }
}
// The coordinator's --todo-undo on a question row (to-do #683): a done note row closed by anything but his own option pick
// or his own tick (a reply taken for an answer before #683, a timeout, Claude's --question-close, superseded) may be
// opened again from this Mac. Card rows: never (the card closed it; the row mirrors the card).
// To-do #2487: a row his free-text reply closed (pickedFree) may be reopened too; his option pick still may not.
export const questionReopenable = t => !!t && t.source === "question" && !t.ask && !!t.done && !t.dismissedAt && !!t.doneBy && (!t.picked || !!t.pickedFree);
// The startup sweep: result rows are records (born done now), so one an older bridge left open is ticked. Pure. Answers the ticked ids.
export function todosSweepResults(box, now = Date.now()) {
  const out = [];
  for (const t of [...box.todos]) {
    if (t.done || t.kind !== "result" || !box.todos.includes(t)) continue;
    delete t.blockedBy; delete t.blk; delete t.closesOn;
    todoTick(box, t, now, {doneBy: "claude", doneNote: RESULT_NOTE});
    out.push(t.id);
  }
  return out;
}
const QUESTION_LATE_OUTCOMES = ["timed out", "decided by Claude"];
export const QUESTION_DECIDED = "decided by Claude";
// Open note question rows past their expiresAt: ticked "timed out", "Claude went with: <default>" (or, with no default,
// Claude is told to pick and record it). Card rows are left to their card (its timeout ticks them). Pure. Answers
// [{id, app, title, default}] for the terminal lines that tell the asking Claude.
export function todosQuestionsExpire(box, now = Date.now()) {
  const out = [];
  for (const t of [...box.todos]) {
    if (t.done || t.source !== "question" || t.ask || !(t.expiresAt > 0) || t.expiresAt > now || !box.todos.includes(t)) continue;
    todoTick(box, t, now, {doneBy: "source", outcome: "timed out", doneNote: t.default ? clip("Claude went with: " + t.default, TODO_NOTE_MAX) : "Timed out: Claude picks its own default"});
    out.push({id: t.id, app: t.app || "", title: t.title, ...(t.default ? {default: t.default} : {})});
  }
  return out;
}
// --question-close <row> --decided "<text>" (body.decided): the asking Claude withdraws its own open note question with
// what it decided (outcome "decided by Claude", never "answered"), or records its pick on a row that timed out with no
// default. Card rows: refused (the live card closes them). Mutates t.
function questionDecide(box, t, now, body) {
  if (todoIsCardQuestion(t)) throw fail(400, "#" + t.id + " is a question card: its card is live; his answer or its timeout closes it");
  if (t.source !== "question") throw fail(400, "#" + t.id + " is not a question; --question-close only closes a question row");
  const text = String(body && body.decided != null ? body.decided : "").replace(/\s+/g, " ").trim();
  if (!text || text.length > TODO_NOTE_MAX) throw fail(400, "--decided takes what Claude decided, 1 to " + TODO_NOTE_MAX + " characters");
  const att = parseAttention(body && body.attention); // against-pref: its pick went against what he said he wants
  if (att) t.attention = att;
  if (!t.done) { todoTick(box, t, now, {doneBy: "source", outcome: QUESTION_DECIDED, doneNote: clip("Claude decided: " + text, TODO_NOTE_MAX)}); return {todo: t, changed: true}; }
  if (t.outcome === "timed out" && !t.default && !/^Claude went with: /.test(t.doneNote || "")) { t.doneNote = clip("Claude went with: " + text, TODO_NOTE_MAX); catchUpMark(t); t.rev = ++box.last; return {todo: t, changed: true}; }
  throw fail(400, "#" + t.id + " is closed already (" + (t.outcome || "done") + ")");
}

// The CLI's --todo-list lines: "#3 [for you] Sign in to Xcode (chat) · waits on #2, agent "Scroll fix", change shop-api!41" with the detail
// indented under it. Rows come in the view's order (ready ones first; with ready, the work order's: todoWorkCmp). ready: blocked and started rows left out (a worker
// is on a started one: to-do #89, the coordinator read #66 as free); kind: one kind only.
// A done row prints no detail (its title and outcome are enough; --all printed 268 KB at home, to-do #1043), and short
// prints one line a row.
export function todosText(rows, {all = false, ready = false, kind = "", idle = false, short = false, now = Date.now()} = {}) {
  if (idle) { rows = rows.filter(t => !t.done && t.idle); if (!rows.length) return "no idle to-dos"; }
  const k = kind ? KIND_ALIASES[kind] || kind : "";
  let shown = rows.filter(t => (all || !t.done) && !(ready && ((t.waits && t.waits.length) || t.stage === "started" || t.later)) && (!k || t.kind === k));
  if (ready) shown = shown.slice().sort(todoWorkCmp); // to-do #2496: the work order's to-do order (his drag), as the queue and the Plan tab's Up next
  if (!shown.length) return ready ? "no ready to-dos" : all ? "no to-dos" : "no open to-dos";
  return shown.map(t => `#${t.id} ${t.dismissedAt ? "[dismissed] " : t.done ? "[done] " : ""}[${t.kind === "result" ? "result" : t.kind === "for-claude" ? "for Claude" : t.kind === "open" ? "open" : "for you"}] ${!t.done && t.later ? "[later] " : ""}${todoIsExternal(t) ? "[" + t.source + " " + t.repo + "] " : t.source === "question" ? "[question] " : ""}${t.title}${t.app ? " (" + t.app + ")" : ""}${t.note ? " · note #" + t.note : ""}${t.images && t.images.length ? " · " + t.images.length + " picture" + (t.images.length > 1 ? "s" : "") : ""}${t.order ? " · step " + t.order : ""}${!t.done && t.priority ? " · " + t.priority + " priority" + (isUserBy(t.prioBy) ? " (" + USER_REF + "'s)" : "") : !t.done && isUserBy(t.prioBy) ? " · normal priority (the user's)" : ""}` +
    (!t.done && t.stage === "started" && t.work ? ` · started (agent "${t.work.label || t.work.agent}")` + (t.work.stuck ? ` · STUCK: ${t.work.stuck.what}, since ${new Date(+t.work.stuck.since || 0).toTimeString().slice(0, 5)}` : "") : "") +
    waitsLine(t.repeat ? (t.waits || []).filter(x => x.notBefore == null) : t.waits) +
    (!t.done && t.repeat ? " · repeats " + todoRepeatText(t.repeat, now) : "") +
    (!t.done && t.closesOn && t.closesOn.length ? " · closes when " + t.closesOn.map(closeText).join(" or ") : "") +
    (t.story ? " · story " + t.story : "") +
    (t.followUpOf ? " · answer to #" + t.followUpOf.todo : "") + (t.followUp ? " · follow-up #" + t.followUp.todo + (t.followUp.done ? " (done)" : " (open)") : "") +
    (!t.done && t.ended ? " · MR ended: still needed? (change " + t.ended.change + " " + t.ended.state + ")" : "") +
    (!t.done && t.source === "question" && t.expiresAt > 0 ? " · expires " + new Date(t.expiresAt).toTimeString().slice(0, 5) + (t.default ? ", default: " + t.default : "") : "") +
    (!t.done && t.idle ? " · " + t.idle.text : "") +
    (t.done && t.doneNote ? " · " + t.doneNote : "") +
    (t.done && t.unseen ? " · not seen yet" + (t.catchUp ? " (" + t.catchUp + ")" : "") : "") +
    (t.detail && !t.done && !short ? "\n" + t.detail.split("\n").map(l => "    " + l).join("\n") : "")).join("\n");
}
// One wait in the CLI's words (--todo-list and the --todo-* answers).
export const closeText = c => c.change != null ? "change " + c.change + " " + (c.when === "closed" ? "closed unmerged" : c.when === "ended" ? "ends" : "merged") : `agent "${c.label}" done`;
export const waitText = w => w.notBefore != null ? (w.label === "paused" ? "paused" : "not before " + notBeforeText(w.notBefore)) : w.todo != null ? "#" + w.todo : (w.change != null ? "change " + w.change : `agent "${w.label}"`) + (w.problem ? " (" + w.problem + ")" : "");

// A served row's waits in the CLI's words: " · waits on #52, agent "…"" then " · not before Dec 14 21:00" (to-do #211).
export function waitsLine(waits) {
  const w = waits || [], other = w.filter(x => x.notBefore == null), time = w.filter(x => x.notBefore != null);
  return (other.length ? " · waits on " + other.map(waitText).join(", ") : "") + time.map(x => " · " + waitText(x)).join("");
}
// The change ids open to-dos wait on (the Changes filters' `wait` pin, #1998): open rows only; a done row's kept waits do not count.
export const todosWaitedChanges = box => new Set(box.todos.filter(t => !t.done).flatMap(t => (t.blockedBy || []).filter(w => w.change != null).map(w => w.change)));
// todos.json can be read: absent (no to-dos, so no waits) or it parses. todosLoad answers an empty box for a file that
// does not parse; the filters' sweep must not take that for "nothing waits" (review R2).
export function todosReadable(file) {
  let raw; try { raw = fs.readFileSync(file, "utf8"); } catch (err) { return err.code === "ENOENT"; }
  try { const j = JSON.parse(raw); return !!(j && Array.isArray(j.todos)); } catch (err) { return false; }
}
