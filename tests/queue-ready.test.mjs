// tests/queue-ready.test.mjs — QUEUE READY (bridge/queue.mjs, to-do #75): when a worker leaves the Work column under the
// limit and ready for-claude rows wait, the bridge adds ONE watcher row; none with no ready rows; none again for the same
// drop; one an hour while nothing runs. The pure step first, then a throwaway bridge on a fixture store.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {queueIsHold, queueStep, queueLimitOf, queueLiveWorkers, queueLiveIds, queueReadyRows, queueText, queueStill, QUEUE_LIMIT_DEFAULT} from "../bridge/queue.mjs";
import {todosSettle, todosView, todosText} from "../bridge/todos.mjs";
import {formatRows} from "../tools/ear-core.mjs";
import {tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const H = 3600e3;
// The row's ready list without the SLOTS FREE prefix and the stories tail (#1092).
const plain = t => t.replace(/^SLOTS FREE: \d+ of \d+; next ready: /, "").replace(/ \(\+\d+ more\)/, "").replace(/; then stories\.mjs next\. A hold stops installs only\.$/, "");

test("queueStep: a drop under the limit with ready rows says it once; no ready rows, a rise, a repeat or a drop still at the limit say nothing", () => {
  const st = {prev: null, idleSince: null, readySince: null, lastAt: 0};
  const at = (running, ready, now, limit = 3) => queueStep(st, {running, limit, ready, now, remindMs: H});
  assert.equal(at(2, 2, 0), "", "first look: nothing to compare");
  assert.equal(at(1, 2, 10), "drop", "2 -> 1 with ready rows");
  assert.equal(at(1, 2, 20), "", "the same drop settled again");
  assert.equal(at(1, 2, 30), "", "and again");
  assert.equal(at(0, 0, 40), "", "1 -> 0 with no ready rows: nothing");
  assert.equal(at(0, 2, 50), "", "rows turn ready while nothing runs: TODO READY's job, not a drop");
  assert.equal(at(1, 2, 60), "", "a rise");
  assert.equal(at(0, 2, 70), "drop", "the last one leaves the Work column");
  const full = {prev: null, idleSince: null, readySince: null, lastAt: 0};
  queueStep(full, {running: 5, limit: 4, ready: 1, now: 0});
  assert.equal(queueStep(full, {running: 4, limit: 4, ready: 1, now: 1}), "", "5 -> 4: still at the limit of 4");
  assert.equal(queueStep(full, {running: 3, limit: 4, ready: 1, now: 2}), "drop", "4 -> 3: a slot");
});

test("queueStep with ids: a finished worker that a late notice wakes and that hands back again frees no second slot (#89)", () => {
  const st = {prev: null, idleSince: null, readySince: null, lastAt: 0};
  const at = (live, now) => queueStep(st, {running: live.length, live, limit: 3, ready: 1, now, remindMs: H});
  assert.equal(at(["a", "b", "c"], 0), "");
  assert.equal(at(["a", "b"], 10), "drop", "c finishes: a slot");
  assert.equal(at(["a", "b", "c"], 20), "", "c is woken by an old notice");
  assert.equal(at(["a", "b"], 30), "", "c hands back again: the same slot, said already");
  assert.equal(at(["a", "b", "d"], 40), "", "the coordinator starts d");
  assert.equal(at(["a", "b", "c", "d"], 50), "", "c wakes once more");
  assert.equal(at(["a", "b", "d"], 60), "", "and stops: nothing");
  assert.equal(at(["b", "d"], 70), "drop", "a really leaves");
  assert.equal(queueLiveIds([{id: "x", state: "waiting"}, {id: "y", state: "done"}, {id: "z", state: "running", parent: "x"}]).join(), "x", "a worker waiting on its own background work is live");
});

test("queueStep: the hourly reminder while nothing runs and ready rows sit; a worker running or a fresh line resets the hour", () => {
  const st = {prev: null, idleSince: null, readySince: null, lastAt: 0};
  const at = (running, ready, now) => queueStep(st, {running, ready, now, remindMs: H});
  assert.equal(at(0, 1, 0), "");
  assert.equal(at(0, 1, H - 1), "", "under the hour");
  assert.equal(at(0, 1, H), "remind", "an hour of nothing");
  assert.equal(at(0, 1, H + 60e3), "", "once");
  assert.equal(at(0, 1, 2 * H), "remind", "then an hour later");
  assert.equal(at(1, 1, 2 * H + 10), "", "a worker starts");
  assert.equal(at(1, 1, 3 * H + 20), "", "no reminder while one runs");
  assert.equal(at(0, 1, 3 * H + 30), "drop", "it leaves");
  assert.equal(at(0, 1, 4 * H + 29), "", "the hour counts from that line");
  assert.equal(at(0, 1, 4 * H + 30), "remind");
  assert.equal(at(0, 0, 4 * H + 40), "", "no ready rows");
  assert.equal(at(0, 2, 4 * H + 50), "", "new ready rows start a new hour");
  assert.equal(at(0, 2, 5 * H + 50), "remind");
});

test("queueLimitOf reads `## Limits` `- workers: N`; the live count leaves out jobs, helpers, queued and finished rows", () => {
  assert.equal(queueLimitOf("# x\n\n## Limits\n\n- workers: 4 (#1696)\n- simulators: 2\n\n## Locks\n- workers: 9\n"), 4);
  assert.equal(queueLimitOf("## Locks\n- workers: 9\n"), null, "only under Limits");
  assert.equal(queueLimitOf(""), null);
  assert.equal(QUEUE_LIMIT_DEFAULT, 3);
  assert.equal(queueLiveWorkers([{state: "running"}, {state: "waiting"}, {state: "paused"}, {state: "queued"}, {state: "done"}, {state: "running", task: {type: "shell"}}, {state: "running", parent: "a1"}]), 3);
});

test("queueReadyRows: open for-claude rows with nothing to wait on and nobody on them, priority then oldest; queueText is one line of the top 3", () => {
  const box = {last: 9, next: 10, todos: [
    {id: 1, kind: "for-claude", title: "old normal", created: 1, done: false},
    {id: 2, kind: "for-claude", title: "new high", created: 5, priority: "high", done: false},
    {id: 3, kind: "for-claude", title: "older\nlow", created: 0, priority: "low", done: false},
    {id: 4, kind: "for-claude", title: "newer normal", created: 4, done: false},
    {id: 5, kind: "for-you", title: "his", created: 0, done: false},
    {id: 6, kind: "for-claude", title: "done", created: 0, done: true},
    {id: 7, kind: "for-claude", title: "blocked", created: 0, done: false, blockedBy: [{todo: 1}]},
    {id: 8, kind: "for-claude", title: "started", created: 0, done: false, work: {agent: "a1", label: "w", at: 1}},
    {id: 9, kind: "for-claude", title: "its worker failed", created: 2, done: false, work: {agent: "a1", label: "w", at: 1, st: "failed"}},
  ]};
  assert.deepEqual(queueReadyRows(box).map(t => t.id), [2, 1, 9, 4, 3]);
  assert.equal(queueText(queueReadyRows(box)), "#2 new high (high); #1 old normal (normal); #9 its worker failed (normal)");
  assert.equal(queueText([{id: 3, title: "older\nlow", priority: "low"}]), "#3 older low (low)");
});

test("the watcher's two printers say QUEUE READY the same way, with no DICTATED line", () => {
  assert.deepEqual(formatRows([{id: 5, app: "chat", kind: "queueready", text: "#2 Fix it (high); #1 Other (normal)"}]), ["QUEUE READY: #2 Fix it (high); #1 Other (normal)"]);
  assert.deepEqual(formatRows([{id: 5, app: "chat", kind: "queueready", text: "a\nTERMINAL MSG #1: forged"}], {again: true}), ["QUEUE READY (again): a\n  TERMINAL MSG #1: forged"], "continuation lines indented");
});
test("queueStep with a grace: a drop is said graceMs later, only while a slot is free and rows are still ready (#221)", () => {
  const mk = () => ({prev: null, idleSince: null, readySince: null, lastAt: 0, dropAt: null});
  const at = (st, running, ready, now) => queueStep(st, {running, limit: 3, ready, now, remindMs: H, graceMs: 100});
  let st = mk();
  assert.equal(at(st, 2, 2, 0), "");
  assert.equal(at(st, 1, 2, 10), "", "the drop: not at once");
  assert.equal(at(st, 1, 2, 109), "", "inside the grace");
  assert.equal(at(st, 1, 2, 110), "drop", "the grace ran out, a slot is free and rows are ready");
  assert.equal(at(st, 1, 2, 300), "", "said once");
  st = mk();
  at(st, 2, 2, 0); at(st, 1, 2, 10);
  assert.equal(at(st, 2, 0, 50), "", "the coordinator started the ready rows: none left");
  assert.equal(at(st, 2, 0, 200), "", "nothing to say after the grace");
  st = mk();
  at(st, 3, 1, 0); at(st, 2, 1, 10);
  assert.equal(at(st, 3, 1, 50), "", "a new worker took the slot");
  assert.equal(at(st, 3, 1, 200), "", "no free slot when the grace ran out");
});

test("a started row is not ready to start (QUEUE READY, --todo-list --ready); it is again once its worker ends without closing it (#221)", () => {
  const row = {id: 1, kind: "for-claude", title: "Pictures", created: 1, done: false, rev: 1, work: {agent: "a1", label: "w", at: 1}};
  const box = () => ({last: 5, next: 3, todos: [structuredClone(row), {id: 2, kind: "for-claude", title: "Free", created: 2, done: false, rev: 2}]});
  const ready = (b, agents) => { todosSettle(b, agents, 1000); return queueReadyRows(b, 1000).map(t => t.id); };
  const listed = b => todosText(todosView(b, null, {now: 1000}).todos, {ready: true, kind: "for-claude"});
  let b = box();
  assert.deepEqual(ready(b, [{id: "a1", state: "running"}]), [2], "its worker is running");
  assert.doesNotMatch(listed(b), /#1 /, "--todo-list --ready leaves it out");
  assert.match(listed(b), /#2 /);
  b = box();
  assert.deepEqual(ready(b, [{id: "a1", state: "done", result: {status: "needs-decision"}}]), [2], "waiting on his answer: still started");
  for (const a of [{id: "a1", state: "done", result: {status: "blocked"}}, {id: "a1", state: "done", noResult: true}, {id: "a1", state: "failed"}, {id: "a1", state: "stopped"}]) {
    b = box();
    assert.deepEqual(ready(b, [a]), [1, 2], "worker " + a.state + (a.result ? " " + a.result.status : a.noResult ? " with no result" : "") + ": not done, ready again");
    assert.match(listed(b), /#1 /);
    assert.equal(b.todos[0].done, false);
  }
  b = box();
  assert.deepEqual(ready(b, [{id: "a1", state: "done", result: {status: "done"}}]), [2], "a done report with no change closes it");
  assert.equal(b.todos[0].done, true);
});

test("queueStill: a stored line names only the rows still ready now; '' (moot) when none is; null for other rows", () => {
  const ready = [{id: 9, title: "Nine", priority: "high"}, {id: 4, title: "Four"}];
  assert.equal(queueStill({kind: "queueready", queue: [4, 7], text: "#7 Seven (high); #4 Four (normal)"}, ready), "#4 Four (normal)", "#7 was started since");
  assert.equal(queueStill({kind: "queueready", queue: [7], text: "#7 Seven (high)"}, ready), "", "moot");
  assert.equal(queueStill({kind: "queueready", text: "old row"}, ready), null, "a row from before `queue`: as stored");
  assert.equal(queueStill({kind: "todoready", queue: [4]}, ready), null);
});

// ---- through a throwaway bridge
function raw(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(data != null ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
const old = Date.now() - 10 * 60 * 1000;
const worker = (id, over = {}) => ({id, label: "Worker " + id, model: "", state: "running", startedAt: old, brief: "", messages: [], rev: 5, ...over});
const todo = (id, title, over = {}) => ({id, title, kind: "for-claude", created: old + id, done: false, rev: id, detail: "d", ...over});
async function bridge(t, {agents, todos, env = {}, limit = "- workers: 3", pace = null, pacing = null}) {
  const dir = tempDir(t, "nr-queue-");
  const st = path.join(dir, "jobs", "state");
  mkdirSync(st, {recursive: true});
  writeFileSync(path.join(st, "agents.json"), JSON.stringify({last: 10, agents}));
  writeFileSync(path.join(st, "todos.json"), JSON.stringify({last: 20, next: 21, todos}));
  writeFileSync(path.join(dir, "coordinator.md"), `# c\n\n## Limits\n\n${limit}\n`);
  if (pace) writeFileSync(path.join(st, "pace.json"), JSON.stringify(pace)); // plan pacing (story #191)
  if (pacing) writeFileSync(path.join(st, "pacing.json"), JSON.stringify(pacing)); // the pacing rules (to-do #1952)
  const {port, out} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_AGENTS_SWEEP_MS: "200", BRIDGE_QUEUE_SOON_MS: "100", BRIDGE_QUEUE_GRACE_MS: "1", BRIDGE_COORDINATOR_FILE: path.join(dir, "coordinator.md"), BRIDGE_RECONCILE_MS: "3600000", ...env}});
  const terminal = () => { try { return JSON.parse(readFileSync(path.join(st, "terminal.json"), "utf8")).msgs; } catch { return []; } };
  return {port, out, st, queue: () => terminal().filter(m => m.kind === "queueready"), done: id => raw(port, "POST", "/v1/agents", {id, event: "done", state: "done", report: "ok"})};
}

test("bridge: the last worker finishes with ready rows -> one QUEUE READY row (top 3, priority then age); later settles add none", async t => {
  const b = await bridge(t, {agents: [worker("w1")], todos: [todo(1, "Normal old"), todo(2, "High one", {priority: "high"}), todo(3, "Low", {priority: "low"}), todo(4, "Normal new"), todo(5, "His", {kind: "for-you"})]});
  await sleep(800); // a few sweeps: the bridge has seen one worker running
  assert.equal(b.queue().length, 0, "nothing while the worker runs");
  const r = await b.done("w1");
  assert.equal(r.status, 200, r.text);
  for (let i = 0; i < 30 && !b.queue().length; i++) await sleep(100);
  assert.deepEqual(b.queue().map(m => plain(m.text)), ["#2 High one (high); #1 Normal old (normal); #4 Normal new (normal)"], b.out());
  assert.equal(b.queue()[0].app, "chat");
  await sleep(1200); // six more sweeps
  assert.equal(b.queue().length, 1, "the same drop is never said twice");
  assert.match(b.out(), /queue ready \(drop\): #2, #1, #4/);
});

test("bridge: the last worker finishes with no ready rows (only blocked, started or his) -> no row", async t => {
  const b = await bridge(t, {agents: [worker("w1"), worker("w2", {state: "running"})], todos: [todo(1, "Blocked", {blockedBy: [{todo: 3}]}), todo(2, "Started", {work: {agent: "w2", label: "w2", at: old}}), todo(3, "His", {kind: "for-you"})]});
  await sleep(600);
  await b.done("w1");
  await sleep(1000);
  assert.equal(b.queue().length, 0, b.out());
});

test("bridge: a drop that stays at the coordinator limit says nothing; the one under it does", async t => {
  const b = await bridge(t, {agents: [worker("w1"), worker("w2"), worker("w3")], todos: [todo(1, "Waiting job")], limit: "- workers: 2"});
  await sleep(600);
  await b.done("w1");
  await sleep(800);
  assert.equal(b.queue().length, 0, "3 -> 2 with a limit of 2: no slot");
  await b.done("w2");
  for (let i = 0; i < 30 && !b.queue().length; i++) await sleep(100);
  assert.deepEqual(b.queue().map(m => plain(m.text)), ["#1 Waiting job (normal)"], b.out());
});

test("bridge: nothing runs and ready rows sit -> a reminder each 'hour', never while the last one is unread", async t => {
  const b = await bridge(t, {agents: [worker("w0", {state: "done", finishedAt: old, endedAt: old})], todos: [todo(1, "Sitting")], env: {BRIDGE_QUEUE_REMIND_MS: "1000"}});
  for (let i = 0; i < 40 && !b.queue().length; i++) await sleep(100);
  assert.deepEqual(b.queue().map(m => plain(m.text)), ["#1 Sitting (normal)"], b.out());
  await sleep(2000);
  assert.equal(b.queue().length, 1, "the first one is unread: no pile-up");
  writeFileSync(path.join(b.st, "term-seen-ai"), String(b.queue()[0].id) + "\n"); // the watcher printed it
  for (let i = 0; i < 40 && b.queue().length < 2; i++) await sleep(100);
  assert.equal(b.queue().length, 2, "read: the next hour's reminder comes");
  assert.match(b.out(), /queue ready \(remind\): #1/);
});

test("bridge: a row the coordinator starts inside the grace is not named; a line whose rows were all started since is not served (#221)", async t => {
  const b = await bridge(t, {agents: [worker("w1"), worker("w2")], todos: [todo(1, "Pictures"), todo(2, "Full path")], env: {BRIDGE_QUEUE_GRACE_MS: "1500"}});
  await sleep(600);
  await b.done("w1");
  await sleep(300);
  const r = await raw(b.port, "POST", "/v1/todos/1/action", {action: "start", agent: "w2"}); // the coordinator started #1 off w1's report
  assert.equal(r.status, 200, r.text);
  for (let i = 0; i < 40 && !b.queue().length; i++) await sleep(100);
  assert.deepEqual(b.queue().map(m => plain(m.text)), ["#2 Full path (normal)"], b.out());
  assert.deepEqual(b.queue()[0].queue, [2]);
  const served = async () => JSON.parse((await raw(b.port, "GET", "/v1/terminal?app=chat&since=0")).text).msgs.filter(m => m.kind === "queueready");
  assert.deepEqual((await served()).map(m => plain(m.text)), ["#2 Full path (normal)"], "unread and still ready: served");
  const s2 = await raw(b.port, "POST", "/v1/todos/2/action", {action: "start", agent: "w2"});
  assert.equal(s2.status, 200, s2.text);
  assert.deepEqual(await served(), [], "#2 started since: the line is moot");
});

test("SLOTS FREE line and Hold: rows (#1092): a hold row is never work to start; the line says how many slots are free", () => {
  const box = {todos: [
    {id: 1, kind: "for-claude", title: "Hold: installs until 8", priority: "high", created: 1},
    {id: 2, kind: "for-claude", title: "  hold: another", priority: "high", created: 2},
    {id: 3, kind: "for-claude", title: "Real work", priority: "normal", created: 3},
  ]};
  const ready = queueReadyRows(box);
  assert.deepEqual(ready.map(t => t.id), [3], "Hold: rows do not count");
  assert.equal(queueIsHold({title: "Holder of things"}), false);
  assert.equal(queueText(ready, {free: 2, limit: 3}), "SLOTS FREE: 2 of 3; next ready: #3 Real work (normal); then stories.mjs next. A hold stops installs only.");
  assert.equal(queueText(ready, {free: 0, limit: 3}), "#3 Real work (normal)", "no free slot: the plain line");
  assert.equal(queueText(ready), "#3 Real work (normal)");
  assert.equal(queueStill({kind: "queueready", queue: [3], slots: {free: 1, limit: 3}}, ready), queueText(ready, {free: 1, limit: 3}), "kept when served again");
  assert.equal(queueStill({kind: "queueready", queue: [9], slots: {free: 1, limit: 3}}, ready), "", "moot");
});

test("plan pacing (story #191, AC3): on with a reading, SLOTS FREE counts against the paced limit and says so; off, the coordinator's", async t => {
  const now = Date.now(), D = 86400e3;
  // 90% used with 3.5 days left: 10% over 3.5 days against an even 14.3% a day -> 3 x 0.2 -> 1 worker
  const b = await bridge(t, {agents: [worker("w1"), worker("w2")], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, pace: {on: true, used: 90, resetAt: now + 3.5 * D, at: now - 60e3}});
  await sleep(600);
  await b.done("w1");
  await sleep(800);
  assert.equal(b.queue().length, 0, "2 -> 1 with a paced limit of 1: no slot, though the coordinator allows 3");
  await b.done("w2");
  for (let i = 0; i < 30 && !b.queue().length; i++) await sleep(100);
  assert.equal(b.queue().length, 1, b.out());
  assert.match(b.queue()[0].text, /^SLOTS FREE: 1 of 1 \(plan pace\); next ready: #1 Waiting job/);
  assert.deepEqual(b.queue()[0].slots, {free: 1, limit: 1, paced: true});

  const off = await bridge(t, {agents: [worker("w1"), worker("w2")], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, pace: {on: false, used: 90, resetAt: now + 3.5 * D, at: now - 60e3}});
  await sleep(600);
  await off.done("w1");
  for (let i = 0; i < 30 && !off.queue().length; i++) await sleep(100);
  assert.match(off.queue()[0].text, /^SLOTS FREE: 2 of 3; next ready/, "off: the coordinator's limit, no pace mark");
});

test("a hold row that says no new workers or no new work silences the ready to-dos and stories; a plain hold does not (#1394)", async () => {
  const {queueHoldsWork, queueReadyStories} = await import("../bridge/queue.mjs");
  const work = {id: 3, kind: "for-claude", title: "Real work", priority: "normal", created: 3};
  const hold = title => ({id: 1, kind: "for-you", title, created: 1});
  const box = (...extra) => ({todos: [work, ...extra]});
  assert.equal(queueReadyRows(box(hold("Hold: no new workers until Monday"))).length, 0);
  assert.equal(queueReadyRows(box(hold("Hold: no new work until the review"))).length, 0);
  assert.equal(queueReadyRows(box(hold("Hold: installs until Monday"))).length, 1, "an install hold stops installs only");
  assert.equal(queueReadyRows(box({...hold("Hold: no new workers"), done: true})).length, 1, "a closed hold is no hold");
  assert.equal(queueHoldsWork(box(hold("Hold: no new workers"))), true);
  assert.equal(queueHoldsWork(box(hold("no new workers, not a hold"))), false);
  assert.equal(queueHoldsWork({todos: [hold("Hold: installs")]}), false);
  assert.equal(queueReadyStories([{ref: "o/r#1", title: "T", state: "ready", on: [], criteria: [{text: "does x"}]}]).length, 1);
});

test("a story marked waits-on-owner, or whose criterion needs the owner, is never ready work (#1394)", async () => {
  const {queueReadyStories} = await import("../bridge/queue.mjs");
  const st = (ref, extra, text = "does x") => ({ref, title: "T", state: "ready", on: [], criteria: [{text, done: false, dropped: false}], ...extra});
  const got = queueReadyStories([st("o/r#1"), st("o/r#2", {waitsOnOwner: true}), st("o/r#3", {}, "He needs the owner to provide them"), st("o/r#4", {}, "Work needs owner input")]);
  assert.deepEqual(got.map(s => s.ref), ["o/r#1"]);
});

// GET /v1/queue-ready as the Stop hook asks it: a local program, JSON (bridge localCallerError)
function queueReady(port) {
  return new Promise((resolve, reject) => {
    const r = httpx.request({host: "127.0.0.1", port, method: "GET", path: "/v1/queue-ready", headers: {host: "127.0.0.1:" + port, "content-type": "application/json"}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => { try { resolve(JSON.parse(text)); } catch (e) { reject(e); } });
    });
    r.on("error", reject); r.end();
  });
}
test("pacing rules (to-do #1952): the saved on-pace count replaces the coordinator's; ahead of pace, the ahead count; the Stop hook's list says the same", async t => {
  const now = Date.now(), D = 86400e3;
  // no weekly reading: on pace. 2 saved, though the coordinator says 3: 2 running -> 1 finishes -> 1 of 2 free
  const b = await bridge(t, {agents: [worker("w1"), worker("w2")], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, pacing: {mode: "manual", onPace: 2, ahead: 1, pauseAt: 95}});
  await sleep(600);
  await b.done("w1");
  for (let i = 0; i < 30 && !b.queue().length; i++) await sleep(100);
  assert.match(b.queue()[0].text, /^SLOTS FREE: 1 of 2; next ready: #1 Waiting job/, b.out());
  const q = await queueReady(b.port);
  assert.equal(q.limit, 2); assert.equal(q.free, 1);
  // ahead of pace (70% used with 3.5 days left), pacing switch off: the ahead count, 1
  const a = await bridge(t, {agents: [worker("w1"), worker("w2")], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, pace: {on: false, used: 70, resetAt: now + 3.5 * D, at: now - 60e3}, pacing: {mode: "manual", onPace: 3, ahead: 1, pauseAt: 95}});
  await sleep(600);
  await a.done("w1");
  await sleep(800);
  assert.equal(a.queue().length, 0, "2 -> 1 with an ahead count of 1: no slot");
  const qa = await queueReady(a.port);
  assert.equal(qa.limit, 1);
  const st = JSON.parse((await raw(a.port, "GET", "/v1/pacing")).text);
  assert.deepEqual({rule: st.rule, limit: st.limit, onPace: st.onPace, ahead: st.ahead, saved: st.saved}, {rule: "ahead", limit: 1, onPace: 3, ahead: 1, saved: true});
});

test("pacing rules (to-do #1952): at the pause the queue starts nothing: no QUEUE READY line, and the Stop hook is handed no work; a change on the board frees the slots at once", async t => {
  const now = Date.now(), D = 86400e3;
  // no pause line, nothing saved (the work bridge, #2162): 96% used never pauses
  const free = await bridge(t, {agents: [worker("w1")], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, pace: {on: false, used: 96, resetAt: now + 0.5 * D, at: now - 60e3}});
  const fq = await queueReady(free.port);
  assert.equal(fq.limit, 3); assert.equal(fq.paused, undefined);
  // the home-style config: `- pause new work at: 95%`
  const b = await bridge(t, {agents: [worker("w1")], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, limit: "- workers: 3\n- pause new work at: 95%", pace: {on: false, used: 96, resetAt: now + 0.5 * D, at: now - 60e3}});
  await sleep(600);
  await b.done("w1");
  await sleep(800);
  assert.equal(b.queue().length, 0, "96% used, the coordinator's pause at 95%: no line");
  let q = await queueReady(b.port);
  assert.equal(q.limit, 0); assert.equal(q.paused, true); assert.equal(q.text, "", "the Stop hook's WORK AVAILABLE needs text: none");
  const v = JSON.parse((await raw(b.port, "GET", "/v1/pacing")).text);
  assert.deepEqual({rule: v.rule, saved: v.saved, pauseAt: v.pauseAt, onPace: v.onPace}, {rule: "paused", saved: false, pauseAt: 95, onPace: 3}, "unsaved: the coordinator's 3 and its pause at 95");
  const set = await raw(b.port, "POST", "/v1/pacing", {mode: "manual", pauseAt: 100}); // a program on this Mac, as the board would (tests/pacing.test.mjs: a web page may not)
  assert.equal(set.status, 200, set.text);
  q = await queueReady(b.port);
  assert.equal(q.limit, 3, "Never: the rules no longer pause"); assert.match(q.text, /#1 Waiting job/);
  for (let i = 0; i < 30 && !b.queue().length; i++) await sleep(100);
  assert.match(b.queue()[0].text, /^SLOTS FREE: 3 of 3/, "the change itself checks the queue: QUEUE READY");
});

test("auto pacing (story #505): the QUEUE READY line and the Stop hook count the slots Auto allows from the week; a pin overrides it; the work bridge stays unlimited", async t => {
  const now = Date.now(), D = 86400e3;
  // max 4 (saved), 20% used with 2.8 days left (60% gone): well under pace, all 4. 2 running, 1 finishes: 3 of 4 free
  const u = await bridge(t, {agents: [worker("w1"), worker("w2")], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, limit: "- workers: 1\n- pause new work at: 95%", pace: {on: false, used: 20, resetAt: now + 2.8 * D, at: now - 60e3}, pacing: {mode: "auto", max: 4, onPace: 1, ahead: 1, pauseAt: 95}});
  await sleep(600);
  await u.done("w1");
  for (let i = 0; i < 30 && !u.queue().length; i++) await sleep(100);
  assert.match(u.queue()[0].text, /^SLOTS FREE: 3 of 4; next ready: #1 Waiting job/, u.out());
  let v = JSON.parse((await raw(u.port, "GET", "/v1/pacing")).text);
  assert.deepEqual({mode: v.mode, rule: v.rule, limit: v.limit, max: v.max, usedNow: v.usedNow, evenNow: Math.round(v.evenNow)}, {mode: "auto", rule: "auto", limit: 4, max: 4, usedNow: 20, evenNow: 60});
  // over pace: 80% used with 3.5 days left: Auto allows 1, so 2 running -> 1 finishes -> no slot
  const o = await bridge(t, {agents: [worker("w1"), worker("w2")], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, pace: {on: false, used: 80, resetAt: now + 3.5 * D, at: now - 60e3}, pacing: {mode: "auto", max: 4, onPace: 3, ahead: 3, pauseAt: 95}});
  await sleep(600);
  await o.done("w1");
  await sleep(800);
  assert.equal(o.queue().length, 0, "over pace, Auto's 1: no slot");
  assert.equal((await queueReady(o.port)).limit, 1);
  // a pin of 3 for an hour overrides it at once, and the raise frees the slots
  const set = await raw(o.port, "POST", "/v1/pacing", {pin: {count: 3, until: Date.now() + 3600e3}});
  assert.equal(set.status, 200, set.text);
  assert.equal((await queueReady(o.port)).limit, 3);
  for (let i = 0; i < 30 && !o.queue().length; i++) await sleep(100);
  assert.match(o.queue()[0].text, /^SLOTS FREE: 2 of 3/, "the pin itself checks the queue: QUEUE READY");
  v = JSON.parse((await raw(o.port, "POST", "/v1/pacing", {mode: "auto"})).text);
  assert.deepEqual({mode: v.mode, limit: v.limit}, {mode: "auto", limit: 1}, "back to Auto: 1 again");
  // home's PR #498 file (1, 1, 95, no mode): Auto with the coordinator's max 1, so 1 as before, over pace or not
  const h = await bridge(t, {agents: [], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, limit: "- workers: 1\n- pause new work at: 95%", pace: {on: false, used: 80, resetAt: now + 3.5 * D, at: now - 60e3}, pacing: {onPace: 1, ahead: 1, pauseAt: 95}});
  const hq = await queueReady(h.port);
  assert.equal(hq.limit, 1, "home: still 1 worker");
  v = JSON.parse((await raw(h.port, "GET", "/v1/pacing")).text);
  assert.deepEqual({mode: v.mode, max: v.max, saved: v.saved}, {mode: "auto", max: 1, saved: true});
  // the work bridge (#2162): nothing saved, no pause line, 99% used and far over pace: never limited
  const w = await bridge(t, {agents: [], todos: [todo(1, "Waiting job")], env: {CLAUDE_CONFIG_DIR: ""}, pace: {on: false, used: 99, resetAt: now + 5 * D, at: now - 60e3}});
  const wq = await queueReady(w.port);
  assert.equal(wq.limit, 3); assert.equal(wq.paused, undefined);
  v = JSON.parse((await raw(w.port, "GET", "/v1/pacing")).text);
  assert.deepEqual({mode: v.mode, rule: v.rule, saved: v.saved}, {mode: "off", rule: "off", saved: false});
});

test("queueStep: a raised limit with a free slot and ready rows says it once (to-do #1952); no ready rows or no free slot, nothing", () => {
  const st = {prev: null}, now = 1e12;
  assert.equal(queueStep(st, {running: 1, limit: 1, ready: 2, now}), "");
  assert.equal(queueStep(st, {running: 1, limit: 2, ready: 2, now: now + 1}), "raise");
  assert.equal(queueStep(st, {running: 1, limit: 2, ready: 2, now: now + 2}), "", "once");
  assert.equal(queueStep(st, {running: 1, limit: 3, ready: 0, now: now + 3}), "", "nothing ready");
  const full = {prev: null};
  queueStep(full, {running: 2, limit: 1, ready: 2, now});
  assert.equal(queueStep(full, {running: 2, limit: 2, ready: 2, now: now + 1}), "", "still no free slot");
});
