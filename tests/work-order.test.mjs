// tests/work-order.test.mjs — story #399: ONE work order (bridge/queue.mjs workQueue). The Plan tab's Up next and Later
// (GET /v1/stories `work`), the Stop hook's list (GET /v1/queue-ready) and the QUEUE READY line all read it, so they
// agree: running workers first, then ready to-dos (priority, then oldest), then ready stories (rank order); what waits
// goes to Later with what it waits on and until when (views/work-order.mjs makes the words).
import test from "node:test";
import assert from "node:assert/strict";
import * as httpx from "./helpers/http-request.mjs";
import {mkdirSync, writeFileSync} from "node:fs";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {workQueue, workOrderServed} from "../bridge/queue.mjs";
import {workOrderView, waitWords} from "../views/work-order.mjs";
import {tempDir} from "./helpers/temp.mjs";

const NOW = Date.UTC(2026, 11, 23, 12, 0), H = 3600e3, D = 24 * H;
const ac = text => ({text, done: false, dropped: false});
const story = (ref, title, rank, extra = {}) => ({ref, title, url: "https://example.com/" + ref.replace(/\W/g, ""), open: true, trusted: true, rank, createdAt: "2026-12-01T00:00:00Z", why: "", criteria: [ac("Does the thing")], notes: "", other: [], flags: [], format: true, blockedBy: [], blocks: [], prs: [], ...extra});
const todo = (id, title, extra = {}) => ({id, title, kind: "for-claude", priority: "normal", created: NOW - (100 - id) * H, done: false, rev: id, detail: "d", ...extra});
const agent = (id, label, extra = {}) => ({id, label, model: "", state: "running", startedAt: NOW - H, brief: "", messages: [], rev: 1, ...extra});

const TODOS = [
  todo(1, "Old normal"),
  todo(2, "Urgent fix", {priority: "high"}),
  todo(3, "Low tidy", {priority: "low"}),
  todo(4, "After the fix", {blockedBy: [{todo: 2}], blk: true}),
  todo(5, "Run tomorrow", {notBefore: NOW + D, blk: true}),
  todo(6, "His step", {kind: "for-you"}),
  todo(7, "Being worked", {work: {agent: "w1"}}),
  todo(8, "Done one", {done: true}),
];
const AGENTS = [agent("w2", "Second worker", {startedAt: NOW - 10 * 60e3}), agent("w1", "First worker", {story: "o/r#9", todoIds: [7]}), agent("h1", "A helper", {parent: "w1"}), agent("x", "Finished", {state: "done"})];
const joined = s => ({...s, on: [], state: (s.blockedBy || []).some(b => b.open) ? "blocked" : "ready"});
const STORIES = [
  story("o/r#10", "Ranked first", 1),
  story("o/r#11", "Blocked story", 2, {blockedBy: [{ref: "o/r#10", open: true, title: "Ranked first"}]}),
  story("o/r#12", "Owner marked", 3, {waitsOnOwner: true}),
  story("o/r#13", "Only his try", 4, {criteria: [ac("Tried on his iPad")]}),
  story("o/r#14", "Ranked fifth", 5),
];

test("workQueue: running oldest first, then ready to-dos by priority then age, then ready stories by rank; Later holds what waits", () => {
  const q = workQueue({agents: AGENTS, box: {todos: TODOS}, stories: STORIES.map(joined), now: NOW});
  assert.deepEqual(q.running.map(a => a.id), ["w1", "w2"], "live workers only (no helper, no finished row), oldest first");
  assert.deepEqual(q.todos.map(t => t.id), [2, 1, 3], "high, then normal, then low; started, blocked, dated, his and done rows are not ready");
  assert.deepEqual(q.stories.map(s => s.ref), ["o/r#10", "o/r#14"], "rank order; blocked, owner-marked and owner-only stories are not ready");
  const w = workOrderServed(q);
  assert.deepEqual(w.next.map(x => x.kind === "todo" ? "#" + x.id : x.ref), ["#2", "#1", "#3", "o/r#10", "o/r#14"]);
  assert.deepEqual(w.running[0], {kind: "agent", id: "w1", title: "First worker", state: "running", since: NOW - H, story: "o/r#9", todos: [7]});
  assert.deepEqual(w.later.map(x => [x.kind === "todo" ? "#" + x.id : x.ref, x.waits]), [
    ["#4", [{todo: 2, title: "Urgent fix"}]],
    ["#5", [{notBefore: NOW + D}]],
    ["o/r#11", [{story: "o/r#10", title: "Ranked first"}]],
    ["o/r#12", [{owner: true}]],
  ], "a story whose only open criterion is the owner's is not Claude's work, now or later");
});

test("workQueue: a hold on new work moves every ready item to Later, naming the hold; an install hold only the install rows", () => {
  const hold = {id: 50, title: "Hold: no new work until Monday", kind: "for-you", created: NOW, done: false};
  const q = workQueue({box: {todos: [todo(1, "Real work"), hold]}, stories: [joined(story("o/r#1", "S", 1))], now: NOW});
  assert.deepEqual([q.todos.length, q.stories.length], [0, 0]);
  assert.deepEqual(workOrderServed(q).later.map(x => x.waits.at(-1)), [{label: "the hold on new work"}, {label: "the hold on new work"}]);
  const iq = workQueue({box: {todos: [todo(1, "Real work"), todo(2, "Install latest builds"), {...hold, title: "Hold: installs"}]}, now: NOW});
  assert.deepEqual(iq.todos.map(t => t.id), [1]);
  assert.deepEqual(workOrderServed(iq).later.map(x => [x.id, x.waits]), [[2, [{label: "the install hold"}]]]);
});

test("workOrderView: one count over running and ready; Later unnumbered, each wait saying on what and until when", () => {
  const v = workOrderView(workOrderServed(workQueue({agents: AGENTS, box: {todos: TODOS}, stories: STORIES.map(joined), now: NOW})), NOW, "UTC");
  assert.equal(v.has, true);
  assert.deepEqual([...v.running, ...v.next].map(r => [r.n, r.tag]), [["1", "Worker"], ["2", "Worker"], ["3", "To-do #2"], ["4", "To-do #1"], ["5", "To-do #3"], ["6", "Story r#10"], ["7", "Story r#14"]]);
  assert.deepEqual([v.running[0].state, v.running[0].about], ["Working now", "started 1 h ago · story r#9 · to-do #7"]);
  assert.deepEqual([v.next[0].prio, v.next[3].prio], ["High priority", ""], "a story's place in the story order is the board's to say");
  assert.deepEqual(v.later.map(r => [r.n, r.title, r.state, r.waits]), [
    ["", "After the fix", "Waiting", ["After to-do #2 is done: Urgent fix"]],
    ["", "Run tomorrow", "Waiting", ["Starts Dec 24 12:00"]],
    ["", "Blocked story", "Blocked", ["After story r#10 is closed: Ranked first"]],
    ["", "Owner marked", "Waits for your go", []],
  ]);
  assert.deepEqual(workOrderView(null), {has: false, running: [], next: [], later: []}, "an older bridge serves no work order");
  assert.equal(waitWords({agent: "a1", label: "Builder", problem: "stuck"}), "Waits on agent Builder (stuck): someone needs to look at it");
  assert.equal(waitWords({label: "the install hold"}), "Waits until the install hold is lifted");
});

// ---- a real bridge: the Plan tab's list and the Stop hook's list are the same order
function raw(port, p) {
  return new Promise((resolve, reject) => {
    const r = httpx.request({host: "127.0.0.1", port, method: "GET", path: p, headers: {host: "127.0.0.1:" + port, "content-type": "application/json"}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({status: res.statusCode, text, json}); });
    });
    r.on("error", reject); r.end();
  });
}

test("bridge: GET /v1/stories `work` and GET /v1/queue-ready (the Stop hook) name the same ready work in the same order; ?since= answers again when only the work changed", async t => {
  const dir = tempDir(t, "nr-workorder-"), st = path.join(dir, "jobs", "state");
  mkdirSync(st, {recursive: true});
  const now = Date.now(), shift = x => ({...x, created: now - (100 - x.id) * H, ...(x.notBefore ? {notBefore: now + D} : {})});
  writeFileSync(path.join(st, "agents.json"), JSON.stringify({last: 10, agents: [agent("w9", "Live worker", {startedAt: now - 60e3})]}));
  writeFileSync(path.join(st, "todos.json"), JSON.stringify({last: 20, next: 21, todos: TODOS.filter(x => x.id !== 7).map(shift)}));
  writeFileSync(path.join(st, "stories.json"), JSON.stringify({last: "1", checkedAt: new Date().toISOString(), repos: [{repo: "o/r"}], order: null, errors: [], stories: STORIES}));
  writeFileSync(path.join(dir, "coordinator.md"), "# c\n\n## Limits\n\n- workers: 3\n");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_COORDINATOR_FILE: path.join(dir, "coordinator.md"), BRIDGE_RECONCILE_MS: "3600000", BRIDGE_QUEUE_REMIND_MS: "3600000"}});
  const s = await raw(port, "/v1/stories"), q = await raw(port, "/v1/queue-ready");
  assert.equal(s.status, 200, s.text); assert.equal(q.status, 200, q.text);
  const w = s.json.work;
  assert.deepEqual(w.running.map(a => a.id), ["w9"]);
  const plan = w.next.map(x => x.kind === "todo" ? "#" + x.id : x.ref);
  assert.deepEqual(plan, ["#2", "#1", "#3", "o/r#10", "o/r#14"]);
  assert.deepEqual([...q.json.todos.map(x => "#" + x.id), ...q.json.stories.map(x => x.ref)], plan, "the Stop hook's list is the Plan tab's Up next");
  // the Stop hook's words name them in that order too (queueText: to-dos, then stories)
  const named = [...q.json.text.matchAll(/(#\d+|o\/r#\d+) /g)].map(m => m[1]);
  assert.deepEqual(named, plan, q.json.text);
  assert.deepEqual(w.later.map(x => x.kind === "todo" ? "#" + x.id : x.ref), ["#4", "#5", "o/r#11", "o/r#12"]);
  // a board that holds this answer is told it is unchanged; a to-do added (the work order moved, the stories did not) answers in full
  const again = await raw(port, "/v1/stories?since=" + encodeURIComponent(s.json.last));
  assert.equal(again.json.unchanged, true, again.text);
  const add = await new Promise((resolve, reject) => {
    const body = JSON.stringify({title: "Brand new job", detail: "why + steps", kind: "for-claude"});
    const r = httpx.request({host: "127.0.0.1", port, method: "POST", path: "/v1/todos", headers: {host: "127.0.0.1:" + port, "content-type": "application/json", "content-length": Buffer.byteLength(body)}}, res => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    r.on("error", reject); r.write(body); r.end();
  });
  assert.equal(add, 200);
  const after = await raw(port, "/v1/stories?since=" + encodeURIComponent(s.json.last));
  assert.notEqual(after.json.unchanged, true);
  assert.ok(after.json.work.next.some(x => x.title === "Brand new job"), after.text);
});
