#!/usr/bin/env node
// tools/served-contract.mjs: the served-rows contract (docs/plans/2026-12-12-convention-audit.md B1, B2, E2; to-do #126).
// The bridge decides what a row shows (a to-do's tag and the hand actions it accepts, its place in the order and the
// tab counts; an agent row's kind and the taps it accepts, the Finished count; a card's head and buttons) and serves it.
// This builds one fixture FROM THE BRIDGE'S OWN CODE: a seed with every to-do source and kind, every agent show kind and
// every card shape, run through todosView, agentsView and the card text the server serves. Each section holds
//   served: the page exactly as the route answers it, and
//   expect: what every client must draw for it (one entry per row), which is the served decision itself.
// The `unknown` section is what a NEWER bridge might send (a source, tag or kind this one does not know): every client
// must show it as unknown and offer no tap, never as the commonest case.
// Readers: tests/served-contract.test.mjs (regenerates and compares; checks each served action against the bridge's own
// refusals), the board's ServedContractSpec.purs and the app's ServedContractTests.swift.
//   node tools/served-contract.mjs          print the fixture
//   node tools/served-contract.mjs --write  rewrite tests/contract/served.json
// A start time's words ("from Dec 14 21:00", to-do #211) are the bridge's local time: the fixture is made in UTC so the
// Mac and CI write the same file.
process.env.TZ = "UTC";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {todosView, todoPartsText} from "../bridge/todos.mjs";
import {agentsView} from "../bridge/agents.mjs";
import {cardText, cardHead, cardButtons} from "../bridge/cardtext.mjs";
import {AI_STATES, AI_TEXT_UNKNOWN, aiText, replyWho, spanText, agoText, secondsAgoText, TIME_CASES_MS, ERROR_CODES, ERROR_CODES_NAMED, withErrorCode, shownText, SHOWN_TEXT_CASES, noticesOf} from "../bridge/served.mjs";
import {BOARD_TEXT_MAX} from "../bridge/board.mjs";
import {changesView, changesFiltersDryRun} from "../bridge/changes.mjs";
import {autofixOverlay} from "../bridge/autofix.mjs";
import {watcherBeat, watchersViewAll, watchersConfigCheck} from "../bridge/watchers.mjs";
import {sortWatchers} from "../views/watchers.mjs";

export const NOW = 1_800_000_000_000;
const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tests", "contract", "served.json");

// To-dos as stored (todos.json): one per source (Jira apart), per kind, a blocked one, a Catch up one and a done one.
export function todoSeed() {
  const t = (id, more) => ({id, title: "Row " + id, kind: "for-you", created: NOW - id * MIN, done: false, ...more});
  const parts = {why: "the board shows one paragraph", steps: ["run `npm test`", "open https://example.org/x"], doneWhen: "the list is numbered"};
  const checks = {steps: ["open the site", "make the account", "copy its name", "sign out"], stepState: [{done: true, by: "user", at: NOW - 3 * MIN}, {tell: true, done: true, by: "claude", at: NOW - 2 * MIN}, {tell: true, input: "Account username", done: true, by: "user", at: NOW - MIN, value: "sam_k"}, {}]};
  return {last: 40, next: 30, todos: [
    t(1, {}),
    t(2, {kind: "for-claude", detail: "x"}),
    t(3, {kind: "open"}),
    t(4, {kind: "result"}),
    t(5, {source: "issue", ext: "issue:github:o/r#12", repo: "o/r", url: "https://github.com/o/r/issues/12"}),
    t(6, {source: "issue", ext: "issue:jira:acme.atlassian.net/AB-3", repo: "acme", url: "https://acme.atlassian.net/browse/AB-3"}),
    t(7, {source: "plan", ext: "plan:r:docs/plans/x.md:abc", repo: "r", path: "docs/plans/x.md", line: 4}),
    t(8, {kind: "for-claude", source: "ci", ext: "ci:github:o/r:test", repo: "o/r", url: "https://github.com/o/r/actions/runs/1"}),
    t(9, {source: "question", ext: "question:card:c1", ask: "c1", options: ["Yes", "No"]}),
    t(10, {source: "question", ext: "question:note:n1", note: 636, images: [{id: "img_abc123", w: 640, h: 480}, {id: "img_def456", w: 320, h: 200}], options: ["ship", "wait"], recommended: "ship", default: "wait", detail: "The build is green."}), // a question with its note's pictures (to-do #212) and Claude's pick (to-do #242)
    t(11, {blockedBy: [{todo: 1}]}),
    t(12, {priority: "high"}),
    t(13, {done: true, doneAt: NOW - 2 * MIN, doneBy: "claude", unseen: true, catchUp: "yours"}),
    t(14, {done: true, doneAt: NOW - 3 * MIN}),
    t(15, {kind: "for-claude", done: true, doneAt: NOW - 4 * MIN, source: "ci", ext: "ci:github:o/r:lint", repo: "o/r"}),
    t(16, {source: "question", ext: "question:note:n2", done: true, doneAt: NOW - 5 * MIN, doneBy: "source", outcome: "decided by Claude"}),
    t(17, {source: "question", ext: "question:card:c2", ask: "c2", done: true, doneAt: NOW - 6 * MIN, doneBy: "source", outcome: "answered"}),
    t(18, {source: "plan", ext: "plan:r:docs/plans/y.md:d", repo: "r", path: "docs/plans/y.md", done: true, doneAt: NOW - 7 * MIN, doneBy: "source", unseen: true, catchUp: "yours"}),
    t(19, {kind: "open", blockedBy: [{todo: 3}]}),
    t(20, {source: "question", ext: "question:note:n3", done: true, doneAt: NOW - 8 * MIN, doneBy: "source", outcome: "timed out"}),
    t(21, {blockedBy: [{todo: 2}, {agent: "a1", label: "Piano build", st: "failed"}, {change: "o/r!1", label: "!1"}, {change: "o/r!3", label: "!3", st: "closed"}]}),
    t(22, {kind: "for-claude", detail: "x", notBefore: NOW + 2 * 24 * 60 * MIN, blk: true}), // a start time still ahead (to-do #211)
    t(23, {source: "question", ext: "question:note:n4", note: 640, options: ["red", "blue"], noRecommendation: "it is his taste", default: "red"}), // no pick, and why (msg #383)
    t(24, {source: "ci", ext: "ci:github:billing", repo: "o/r", url: "https://github.com/settings/billing", title: "GitHub Actions minutes are used up", done: true, doneAt: NOW - 9 * MIN, doneBy: "dismissed", doneNote: "Dismissed by you: back when its ci reports something new", dismissedAt: NOW - 9 * MIN, dismissedBy: "user", dismissSig: "[]"}), // a source row he dismissed (to-do #255): Undo only
    t(25, {kind: "for-claude", detail: todoPartsText(parts), ...parts}), // the detail as parts (to-do #283)
    t(27, {detail: todoPartsText(checks), ...checks}), // step checkboxes (to-do #295): three ticked (a tell one, an input one with its value), one not
    t(26, {detail: "Why: an old row written on one line. Steps: 1) open the board; 2) read it. Done when: it reads as a list."}), // an old run-on row: served cut into parts
    t(28, {source: "review", ext: "review:github:r#5:c1", repo: "o/r", url: "https://github.com/o/r/pull/5#discussion_r1", change: "r#5", title: "alice on r#5: Can we rename this?", detail: "Can we rename this?"}), // a new comment on his change (story #178): one tick box
    t(29, {source: "review", ext: "review:github:r#5:c2", repo: "o/r", url: "https://github.com/o/r/pull/5#issuecomment-2", change: "r#5", done: true, doneAt: NOW - 10 * MIN, doneBy: "dismissed", doneNote: "Marked handled by you", dismissedAt: NOW - 10 * MIN, dismissedBy: "user", dismissSig: "[]"}), // one he marked handled: Undo only
    t(30, {kind: "for-claude", detail: "x", later: true, laterAt: NOW - MIN}), // parked in Later (story #253): still Claude's, Bring back only
    t(31, {kind: "for-claude", detail: "x", every: {kind: "at", min: 420, text: "daily 07:00"}, notBefore: NOW + 18 * 60 * MIN, blk: true, runs: 2, lastRun: NOW - 6 * 60 * MIN}), // recurring (story #324): armed, its next time
    t(32, {kind: "for-claude", detail: "x", every: {kind: "span", ms: 24 * 60 * MIN, text: "24h"}, notBefore: NOW - 30 * MIN, readyAt: NOW - 30 * MIN, runs: 1}), // recurring and due: Done ticks it
    t(33, {every: {kind: "at", min: 540, days: [1], text: "mon 09:00"}, notBefore: NOW + 3 * 24 * 60 * MIN, blk: true, paused: true}), // recurring, paused: Resume
    t(34, {kind: "for-claude", detail: "x", done: true, doneAt: NOW - 11 * MIN, runOf: 31, run: 2, doneNote: "Run 2 of #31 · daily 07:00 · Dec 13 07:12"}), // a finished run of #31: delete only
  ]};
}

// Agent rows as stored (agents.json), one per show kind (agentShow), plus a system job.
export function agentSeed() {
  const a = (id, more) => ({id, label: "Row " + id, model: "", state: "running", startedAt: NOW - 5 * MIN, lastAt: NOW - MIN, rev: 1, ...more});
  const done = {finishedAt: NOW - 2 * MIN, endedAt: NOW - 2 * MIN, stateAt: NOW - 2 * MIN};
  return {last: 50, archived: 7, agents: [
    a("card", {ask: {id: "k1", kind: "permission", what: "Run the tests", expiresAt: NOW + 10 * MIN}}),
    a("card-retry", {ask: {id: "k2", kind: "blocked", what: "Push the branch", expiresAt: NOW + 10 * MIN, retry: true}}),
    a("prompt", {prompt: {what: "Bash: npm test", at: NOW - MIN}}),
    a("stalled", {auto: true, lastAt: NOW - 40 * MIN, stall: {reason: "silent", since: NOW - 40 * MIN, at: NOW - MIN}}),
    a("stalled-prompt", {auto: true, prompt: {what: "Bash: git commit", at: NOW - 15 * MIN, why: "timeout"}, stall: {reason: "waiting-permission", what: "Bash: git commit", since: NOW - 15 * MIN, at: NOW - MIN}}),
    a("refused", {refused: {what: "Bash: rm -rf build", at: NOW - MIN}}),
    a("long", {label: "Running unit tests", startedAt: NOW - 45 * MIN, task: {type: "shell", outAt: NOW - 2 * MIN}}), // still printing: past its usual time, not stuck (to-do #405); no "may be stuck" (to-do #1054)
    a("wait", {label: "Wait for CI", startedAt: NOW - 90 * MIN, task: {type: "shell", cmd: "gh run watch 4924123456"}}), // a wait: "Waiting on GitHub run …", never stuck (to-do #1054)
    a("job", {label: "Building", startedAt: NOW - MIN, task: {type: "shell"}}),
    a("lock-wait", {label: "Running the app tests", startedAt: NOW - 25 * MIN, task: {type: "shell", lock: {name: "test slot", by: "Other worker", since: NOW - 24 * MIN, at: NOW}}}), // queued on a lock: waiting, not stuck (to-do #832)
    a("orphaned", {label: "Waiting for another job", startedAt: NOW - 6 * 60 * MIN, task: {type: "shell", orphan: {on: "Running unit tests", since: NOW - 5 * 60 * MIN, at: NOW, n: 9}}}), // a wait loop that can never end: Stop (to-do #832)
    a("system", {label: "Watching the bridge", task: {type: "monitor", system: true}}),
    a("stopped-early", {state: "stopped", stopBy: "auto", ...done}),
    a("quiet", {quietAt: NOW - 10 * MIN}),
    a("progress", {progress: {done: 3, total: 10, item: "c.png", at: NOW - MIN}}),
    a("steps", {steps: [{text: "Parse the steps", at: NOW - 2 * MIN}, {text: "Tick them"}, {text: "Draw the bar"}]}), // a worker's ticked steps (to-do #301)
    a("steps-late", {startedAt: NOW - 20 * MIN, steps: [{text: "Parse the steps", at: NOW - 12 * MIN}, {text: "Tick them"}]}), // working, not ticking (to-do #313)
    a("steps-done", {ciAt: NOW - MIN, steps: [{text: "Parse the steps", at: NOW - 3 * MIN}, {text: "Push it", at: NOW - 2 * MIN}]}), // every step ticked, no report: an open bar (to-do #324)
    a("working", {}),
    a("ticket-worker", {todoIds: [41]}), // story #282: the to-do its brief named, served as todos; the board draws a To-do #41 card
    a("ticket-helper", {parent: "ticket-worker"}), // its reviewer: no ticket of its own, the board places it under its parent's
    a("ticket-story", {story: "o/r#282"}), // a story worker: a Story #282 card
    a("waiting", {state: "waiting"}),
    a("queued", {state: "queued"}),
    a("paused", {state: "paused"}),
    a("to-install", {state: "done", report: "r", ship: {state: "pending", at: NOW - MIN}, ...done}),
    a("installed", {state: "done", report: "r", ship: {state: "installed", text: "iPad", at: NOW - MIN}, ...done}),
    a("done", {state: "done", report: "r", ...done}),
    a("steps-missed", {state: "done", report: "r", steps: [{text: "Parse the steps", at: NOW - 3 * MIN}, {text: "Tick them"}, {text: "Draw the bar"}], ...done}), // done, two never ticked: missed, "not reported" (msgs #761-#762)
    a("failed", {state: "failed", ...done}),
    a("stopped", {state: "stopped", report: "r", ...done}),
    a("system-done", {state: "done", task: {type: "shell", system: true}, ...done}),
  ]};
}

// Open cards as the asks store holds them, served as GET /v1/status `asks` (server.mjs askCard): the decided fields only.
export function askSeed() {
  const k = (id, more) => ({id, kind: "permission", tool: "Bash", summary: "npm test", what: "Run the tests", ...more});
  return [
    k("perm", {}),
    k("perm-worker", {worker: "Piano build"}),
    k("plan", {tool: "ExitPlanMode", summary: "1. do it", what: ""}),
    k("blocked", {kind: "blocked", reason: "Classifier unavailable"}),
    k("blocked-worker", {kind: "blocked", worker: "Piano build", reason: "Pushes to main"}),
    k("retry", {kind: "blocked", worker: "Piano build", reason: "Pushes to main", waits: true}),
  ];
}
// The served card: the same fields server.mjs askCard adds (head, allow, deny, reasonLabel, retry).
export const servedAsk = a => ({id: a.id, kind: a.kind, ...(a.waits ? {retry: true} : {}), head: cardHead(a), ...cardButtons(a), tool: a.tool, summary: a.summary, what: cardText(a).what, ...(a.reason ? {reason: a.reason} : {}), ...(a.worker ? {worker: a.worker} : {})});

// Quotes as the bridge stores them (server.mjs replyRef), one per kind; `who` is what every strip names.
export function replySeed() {
  return [
    {kind: "msg", id: 12, snippet: "his message"},
    {kind: "note", id: 30, snippet: "Claude's note"},
    {kind: "todo", id: 3, snippet: "Row 3"},
    {kind: "todo", id: 0, snippet: "an old to-do quote"},
    {kind: "agent", id: 0, agent: "a1", work: "agent", snippet: "Piano build"},
    {kind: "agent", id: 0, agent: "j1", work: "job", snippet: "npm test"},
    {kind: "agent", id: 0, agent: "s1", work: "service", snippet: "dev server"},
    {kind: "change", id: 0, change: "o/r!69", ref: "!69", snippet: "Reply chips"},
    {kind: "process", id: 0, process: "1-2", snippet: "Test on a simulator, for Export a song"},
    {kind: "story", id: 0, ref: "o/r#14", snippet: "Export a song"},
    {kind: "ticket", id: 0, ref: "ABC-12", snippet: "Rate limits"},
  ];
}
// Changes as stored (changes.json): one per role, a row with no role (mine).
export function changeSeed() {
  const c = (id, more) => ({id, title: "Change " + id, state: "open", repo: "o/r", source: "b-" + id, target: "main", updated: NOW - MIN, ...more});
  return {last: 5, names: {one: "MR", many: "MRs"}, changes: [
    c("o/r!1", {pipeline: "failed", comments: {open: 3, total: 7}}), c("o/r!2", {role: "review", pipeline: "failed"}), c("o/r!3", {role: "watch"}), c("o/r!4", {state: "merged", endedAt: NOW - MIN, pipeline: "failed"}),
    c("o/r!5", {comments: {open: 1, total: 1}}), c("o/r!6", {state: "draft", pipeline: "failed"}), c("o/r!7", {pipeline: "passed"}),
  ]};
}
// Changes as stored, for the tree (thin bridge M4, views/changes.mjs): a stack by branch and by a stored parent with a
// base, a row on a merged parent (retarget) and on a closed one, an orphan, a two-row loop, a review root with his row
// under it, watched rows, and an ended tree.
export function changeTreeSeed() {
  const c = (id, source, target, more) => ({id, title: "Change " + id, state: "open", repo: "w", source, target, updated: NOW - MIN * (+id.slice(3) || 1), created: NOW - DAY, ...more});
  return {last: 20, changes: [
    c("w#10", "a", "main"), c("w#11", "b", "a", {comments: {open: 2, total: 3}}), c("w#12", "c", "b", {pipeline: "failed"}), c("w#13", "d", "x", {state: "draft", parent: "w#10", base: "dev"}),
    c("w#14", "m", "main", {state: "merged", endedAt: NOW - HOUR}), c("w#15", "n", "m"), c("w#16", "k", "main", {state: "closed", endedAt: NOW - 2 * HOUR}), c("w#17", "k2", "k", {parent: "w#16"}),
    c("w#18", "o", "release", {parent: "w#99"}), c("w#19", "p", "q"), c("w#20", "q", "p", {conflicts: true}),
    c("w#21", "r", "main", {role: "review"}), c("w#22", "r2", "r"), c("w#23", "s", "main", {role: "watch"}), c("w#24", "s2", "main", {role: "watch", pipeline: "failed"}),
    c("w#25", "x", "main", {state: "merged", endedAt: NOW - 3 * HOUR}), c("w#26", "x2", "x", {state: "closed", endedAt: NOW - 4 * HOUR}), c("w#27", "main", "main", {repo: "w"}),
  ]};
}
// The Changes filters' dry run (POST /v1/changes/filters/dry-run; to-do #195): every case of the shared match table
// (tests/fixtures/change-filters.json) as one stored row and the case's filters as a patch, answered by the bridge's own
// changesFiltersDryRun. A row the table says a filter matches leaves (it has no pin); the app reads the table and the
// answers and must show the answer's count.
export const FILTER_TABLE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tests", "fixtures", "change-filters.json");
export function filterDryRuns() {
  const table = JSON.parse(fs.readFileSync(FILTER_TABLE, "utf8"));
  return table.cases.map(k => {
    const f = k.filters || {ignoreRepos: [], maxAgeDays: 365};
    const patch = {...(f.ignoreRepos.length ? {ignoreAdd: f.ignoreRepos} : {}), maxAgeDays: f.maxAgeDays};
    const [served] = changesFiltersDryRun({last: 1, changes: [k.row]}, [patch], new Set(), table.now);
    return {name: k.name, patch, served, want: k.want};
  });
}

// GET /v1/status `notices` (to-do #309): what the bridge knows (`input`, the noticesOf arguments) and the list it serves.
// `usage` is the relay meter's as served: a client that draws the meter's own warning under it must say the same words.
export const NOTICE_CASES = [
  {aiState: "live"},
  {aiState: "offline"},
  {aiState: "deaf"},
  {aiState: "deaf", watcher: {notListening: true, downSince: NOW - 5 * MIN, notice: "Claude isn't listening: no watcher has run since 9:41 PM. Your messages are saved and wait until it starts again."}},
  // story #362: the ear guard woke Claude (one more sentence in the same notice), then the watcher came back by itself
  {aiState: "deaf", watcher: {notListening: true, downSince: NOW - 5 * MIN, rewake: {at: NOW - 2 * MIN, attempt: 1, max: 3, gaveUp: false}, notice: "Claude isn't listening: no watcher has run since 9:41 PM. Your messages are saved and wait until it starts again. Roundhouse woke Claude at 9:44 PM to restart it (try 1 of 3)."}},
  {aiState: "live", watcher: {notListening: false, alive: true, restarted: {at: NOW - MIN, downSince: NOW - 5 * MIN, wokeAt: NOW - 2 * MIN, attempt: 1}, restartedNotice: "Claude's watcher stopped at 9:41 PM and was restarted automatically at 9:45 PM."}},
  {aiState: "busy", usage: {today: 81234, limit: 100000, pct: 81.2, level: "warn", source: "cloudflare", durableObjects: 3100}},
  {aiState: "offline", approvalsOffRefusal: true, usage: {today: 40000, limit: 100000, pct: 40, level: "error", source: "cloudflare", durableObjects: 96150}},
  {aiState: "live", usage: {today: 50000, limit: 100000, pct: 50, level: "ok", source: "relay"}},
  {aiState: "dreaming"},
];

// Watchers (to-dos #480, #483): the bridge's own (CI on and ok, issues off and never run), then the beats of jobs
// outside it: one ok, one late (no beat for two intervals), one failing, as GET /v1/watchers serves them at NOW.
export const watcherConfigSeed = () => watchersConfigCheck({ci: {on: true, owners: ["example-org"]}});
export function watcherSeed() {
  const box = {watchers: {ci: {label: "CI failures", at: NOW - 2 * MIN, everySec: 300, okAt: NOW - 2 * MIN, nextAt: NOW + 3 * MIN, by: "bridge"}}};
  watcherBeat(box, {id: "todo-sources", label: "To-do sources", everySec: 300}, NOW - 40 * MIN);
  watcherBeat(box, {id: "ci-watch", label: "CI failures", everySec: 300}, NOW - 3 * MIN);
  watcherBeat(box, {id: "live-merge", label: "Live merger", everySec: 120, error: "gh pr view: HTTP 502"}, NOW - 2 * MIN);
  return box;
}

export function servedContract() {
  const todos = todosView(todoSeed(), null, {changes: changeSeed(), now: NOW});
  const agents = agentsView(agentSeed(), 0, NOW);
  const asks = askSeed().map(servedAsk);
  const changes = changesView(changeSeed(), null, {now: NOW});
  const replies = replySeed().map(r => ({...r, who: replyWho(r, r.kind === "change" ? changeSeed().names : null)}));
  return {
    note: "Generated by tools/served-contract.mjs from the bridge's own code; do not edit by hand. Each client decodes `served` and must draw `expect`.",
    todos: {served: todos, expect: {rows: todos.todos.map(t => ({id: t.id, tag: t.tag, actions: t.actions, ord: t.ord, tab: t.tab, blocked: t.blocked, ...(t.status ? {status: t.status} : {}), ...(t.chips ? {chips: t.chips} : {}), ...(t.images ? {images: t.images.map(i => i.id)} : {}), ...(t.recommended ? {recommended: t.recommended} : {}), ...(t.noRecommendation ? {noRecommendation: t.noRecommendation} : {}), ...(t.steps || t.why || t.doneWhen ? {parts: {why: t.why || null, steps: t.steps || [], doneWhen: t.doneWhen || null}} : {}), ...(t.stepState ? {stepState: t.stepState, stepTicks: !!t.stepTicks} : {})})), counts: todos.counts}},
    agents: {served: agents, expect: {rows: agents.agents.map(a => ({id: a.id, kind: a.show.kind, group: a.show.group, tone: a.show.tone, line: a.show.line, step: a.show.step, actions: a.actions, system: !!a.system, ...(a.finishedAt ? {finishedAt: a.finishedAt} : {}), ...(a.quietSince ? {quietSince: a.quietSince} : {}), ...(a.show.bar ? {bar: a.show.bar} : {}), ...(a.steps ? {steps: a.steps} : {}), ...(a.todos ? {todos: a.todos} : {}), ...(a.story ? {story: a.story} : {}), ...(a.parent ? {parent: a.parent} : {})})), counts: agents.counts}},
    asks: {served: asks, expect: asks.map(a => ({id: a.id, head: a.head, allow: a.allow, deny: a.deny, retry: !!a.retry}))},
    // GET /v1/status and /v1/ai-session: aiState with the words for it. Every client draws `aiText` as it comes.
    ai: AI_STATES.map(st => ({served: {aiState: st, aiText: aiText(st)}, expect: aiText(st)})),
    // GET /v1/status `notices` (to-do #309): every client draws them in one place, errors first, with the served words.
    notices: NOTICE_CASES.map(input => { const notices = noticesOf(input); return {input, served: {notices}, expect: notices.map(n => ({id: n.id, level: n.level, text: n.text, action: n.action ? n.action.kind : null}))}; }),
    // A quote's strip names `who` (served with every quote the bridge stores).
    replies: {served: replies, expect: replies.map(r => r.who)},
    // GET /v1/changes: each row's role and state as served (a row stored with no role is mine).
    // "Fix it": the served message (null: no button), never one a client builds.
    changes: {served: changes, expect: changes.changes.map(c => ({id: c.id, role: c.role, state: c.state, fix: c.fix ? c.fix.text : null}))},
    // The tree (thin bridge M4): the board makes it from the rows (views/changes.mjs) in any order, and draws `expect`.
    changeTree: (() => { const v = changesView(changeTreeSeed(), null, {now: NOW}); return {served: v, expect: v.changes.map(c => ({id: c.id, depth: c.depth, kids: c.kids || [], orphan: c.orphan || null, retarget: c.retarget ? c.retarget.to || "" : null, look: c.look || []}))}; })(),
    // The filters' dry run against the shared match table: the app shows `served.leave`.
    changeFilters: filterDryRuns(),
    // GET /v1/changes with auto-fix (story #327): the switch list, each of his live rows' repo key, and the chip on a row
    // whose fix row is queued (a review or watch row never has either).
    autofix: (() => { const v = autofixOverlay(changesView(changeSeed(), null, {now: NOW}), {repos: {"o/r": {on: true, at: NOW, seen: true}}, changes: {"o/r!1": {repo: "o/r", pipe: "failed", k: 1, armedAt: NOW, base: [], tries: [{n: 1, todo: 1, at: NOW, keys: ["pipeline:o/r!1:1"]}], gaveUp: 0}}}, [{id: 1, title: "Fix change o/r!1: pipeline failed (auto-fix 1 of 3)", kind: "for-claude", done: false}]); return {served: v, expect: {top: v.autofix, rows: v.changes.map(c => ({id: c.id, autofixRepo: c.autofixRepo || null, chip: c.autofix ? c.autofix.state : null}))}}; })(),
    // GET /v1/watchers (to-do #480): the state is the bridge's; every client draws it in that tone, the error as served.
    // Served in table order; the board draws them in their groups' order (thin bridge M8: views/watchers.mjs sortWatchers).
    watchers: (() => { const v = watchersViewAll(watcherSeed(), watcherConfigSeed(), NOW); return {served: v, expect: sortWatchers(v.watchers).map(w => ({id: w.id, tone: w.state, error: w.error || null}))}; })(),
    // B3 (to-do #195): the one time spec every client's formatter matches (the bridge serves times; clients format them).
    times: TIME_CASES_MS.map(ms => ({ms, span: spanText(ms), ago: agoText(ms), secondsAgo: secondsAgoText(ms)})),
    // His words as served on the thread and tick rows: the app's <context> block and [App] tag already off (shownText).
    shown: SHOWN_TEXT_CASES.map(([raw, device]) => ({raw, device, served: shownText(raw, device)})),
    // B4: every error carries a code beside its message; clients switch on the code. `named` are the codes a client acts on.
    errors: {codes: ERROR_CODES, named: ERROR_CODES_NAMED, served: [400, 403, 404, 409, 413, 429, 500].map(st => ({status: st, body: withErrorCode(st, {error: {message: "words for a person"}})})),
      alreadyOpen: {status: 409, body: withErrorCode(409, {error: {code: "already-open", message: "a Mac confirmation is already open: answer it first"}})}},
    // B4: a message's length is counted in UTF-16 units (JavaScript's length), as the bridge does: a client refuses Send past max.
    // A case is `piece` repeated `count` times (a client builds the text).
    limits: {messageMax: BOARD_TEXT_MAX, cases: [["a", BOARD_TEXT_MAX], ["\u{1F600}", BOARD_TEXT_MAX / 2], ["\u{1F600}", BOARD_TEXT_MAX / 2 + 1]].map(([piece, count]) => ({piece, count, units: piece.repeat(count).length, ok: piece.repeat(count).length <= BOARD_TEXT_MAX}))},
    // A newer bridge: values this code does not know. Clients show "Unknown" and offer no tap (an agent kind it does not
    // know draws the unknown icon); a newer bridge that names its own tag is drawn with that tag.
    unknown: {
      todos: {last: 1, todos: [
        {id: 901, title: "From a new source", kind: "for-you", created: NOW, done: false, source: "telepathy"},
        {id: 902, title: "Tagged by the bridge", kind: "for-you", created: NOW, done: false, source: "telepathy", tag: "Telepathy", actions: ["delete"], ord: 1},
      ]},
      expectTodos: [{id: 901, tag: "Unknown", actions: []}, {id: 902, tag: "Telepathy", actions: ["delete"]}],
      // a tab this client does not know, and a row with no kind: never For you (his tab); the row goes on Later (open)
      todoTabs: {last: 1, todos: [{id: 903, title: "New tab", kind: "for-you", created: NOW, done: false, tab: "someday", tag: "Quick", actions: [], ord: 0, blocked: false}, {id: 904, title: "No kind", created: NOW, done: false, tag: "Quick", actions: [], ord: 1, blocked: false}]},
      expectTodoTabs: [{id: 903, tab: "open"}, {id: 904, tab: "open"}],
      // an AI state this client does not know: its own unknown words, never "offline"
      ai: {aiState: "dreaming", expect: AI_TEXT_UNKNOWN},
      // notices from a newer bridge: a level it does not know is drawn as info (never dropped); an action it does not know
      // gets no button; one with no id or no words is not drawn
      notices: {served: {notices: [{id: "n1", level: "critical", text: "Something new", since: NOW, action: {kind: "teleport", label: "Go"}}, {id: "", level: "error", text: "No id"}, {id: "n3", level: "error", text: ""}, {id: "n4", level: "warning", text: "Plain", action: {kind: "settings", label: "Settings"}}]},
        expect: [{id: "n4", level: "warning", text: "Plain", action: "settings"}, {id: "n1", level: "info", text: "Something new", action: null}]},
      // a quote kind it does not know, with no who
      reply: {served: {kind: "telepathy", id: 1, snippet: "?"}, expect: "Unknown"},
      // a change with no role and no state: unknown, so it is nobody's and offers no Fix it
      changes: {last: 1, changes: [{id: "o/r!9", title: "Odd", ref: "!9", depth: 0}]},
      expectChanges: [{id: "o/r!9", role: "unknown", state: "unknown"}],
      // a chip of a kind this client does not know: drawn with its words and tone, and no jump
      chips: {last: 1, todos: [{id: 905, title: "Waits on something new", kind: "for-you", created: NOW, done: false, tab: "forYou", tag: "Quick", actions: [], ord: 0, blocked: true, chips: [{kind: "telepathy", id: "x", role: "waits", text: "a thought · late", tone: "warn"}]}]},
      expectChips: [{text: "a thought · late", tone: "warn", jump: false}],
      agents: {last: 1, agents: [{id: "x1", label: "New kind", state: "running", startedAt: NOW, show: {group: "look", kind: "mystery", tone: "orange", line: "Something new", step: false}}]},
      expectAgents: [{id: "x1", kind: "unknown", actions: []}],
      // a row with no state and no show (a broken row): unknown, never "running"
      agentsNoState: {last: 1, agents: [{id: "x2", label: "Broken", startedAt: NOW}]},
      expectAgentsNoState: [{id: "x2", state: "unknown", kind: "unknown", group: "idle"}],
      // a row with a state but no show: placed by its state, its sentence "Unknown state", never a client's own (B3)
      agentsNoShow: {last: 1, agents: [{id: "x3", label: "No show", state: "waiting", startedAt: NOW}, {id: "x4", label: "No show", state: "running", startedAt: NOW, lastAt: NOW}]},
      // a watcher state this client does not know: unknown, never ok
      watchers: {watchers: [{id: "x5", label: "New", at: NOW, everySec: 60, nextAt: NOW + MIN, state: "paused"}]},
      expectWatchers: [{id: "x5", tone: "unknown"}],
      expectAgentsNoShow: [{id: "x3", kind: "waiting", group: "working", line: "Unknown state"}, {id: "x4", kind: "working", group: "working", line: "Unknown state"}],
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const text = JSON.stringify(servedContract(), null, 1) + "\n";
  if (process.argv.includes("--write")) { fs.mkdirSync(path.dirname(FILE), {recursive: true}); fs.writeFileSync(FILE, text); console.log("wrote " + FILE); }
  else process.stdout.write(text);
}
