// tests/todos-order.test.mjs — to-do #2496: his drag of a to-do on the Plan's Up next or Later (POST /v1/todos/order).
// The move writes the to-dos' soft order (1, 2, 3 in his order), which the work order (queue.mjs queueReadyRows: the
// Plan tab's Up next, QUEUE READY, the Stop hook) and the coordinator's --todo-list --ready both sort by after
// priority; a row dropped past another priority takes it, as his own choice (prioBy "user"). Who may: actor rule
// "todo-order" (tests/actor.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {todosAdd, todosView, todosText, todosOrderBody, todosReorder, todoWorkCmp} from "../bridge/todos.mjs";
import {workQueue, workOrderServed} from "../bridge/queue.mjs";
import {BOARD_ROUTES, APP_BOARD_ROUTES, APP_BOARD_MAC_ONLY} from "../bridge/board.mjs";
import {allows} from "../bridge/actor.mjs";
import {pairedApp} from "./helpers/app-key.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const box = () => ({last: 0, next: 0, todos: []});
const add = (b, title, extra = {}, at = 1000) => todosAdd(b, {title, kind: "for-claude", detail: "d", ...extra}, at);
const nextIds = b => workOrderServed(workQueue({box: b, now: 10_000})).next.map(x => x.id);
const readyIds = b => [...todosText(todosView(b).todos, {ready: true}).matchAll(/^#(\d+) /gm)].map(m => +m[1]);

test("a move is {ids, id?, priority?}: ids in the new order, once each; id is one of them; priority goes with id", () => {
  assert.deepEqual(todosOrderBody({ids: [3, 1, 2]}), {ids: [3, 1, 2], id: null, priority: null});
  assert.deepEqual(todosOrderBody({ids: [3, 1], id: 1, priority: " High "}), {ids: [3, 1], id: 1, priority: "high"});
  for (const bad of [null, {}, {ids: []}, {ids: [1, 1]}, {ids: ["1"]}, {ids: [0]}, {ids: [1.5]}, {ids: [1], priority: "high"}, {ids: [1], id: 2}, {ids: [1], id: 1, priority: "urgent"}, {ids: Array.from({length: 201}, (_, i) => i + 1)}])
    assert.throws(() => todosOrderBody(bad), e => e.code === 400, JSON.stringify(bad));
});

test("his order: the work order and --todo-list --ready follow it, within each priority; a new row goes after his ordered ones", () => {
  const b = box();
  const a = add(b, "a", {}, 1000), c = add(b, "c", {}, 2000), d = add(b, "d", {}, 3000), h = add(b, "h", {priority: "high"}, 4000);
  assert.deepEqual(nextIds(b), [h.id, a.id, c.id, d.id], "before: priority, then oldest");
  const last = b.last;
  assert.deepEqual(todosReorder(b, {ids: [h.id, d.id, a.id, c.id], id: d.id}).sort(), [h.id, d.id, a.id, c.id].sort());
  assert.ok(b.last > last, "the boards' ?since sees it");
  assert.deepEqual(nextIds(b), [h.id, d.id, a.id, c.id], "the work order (Up next, the queue) is his order");
  assert.deepEqual(readyIds(b), [h.id, d.id, a.id, c.id], "--todo-list --ready is his order too");
  assert.deepEqual(todosReorder(b, {ids: [h.id, d.id, a.id, c.id]}), [], "the same order again changes nothing");
  const e = add(b, "e", {}, 5000);
  assert.deepEqual(nextIds(b), [h.id, d.id, a.id, c.id, e.id]);
  assert.deepEqual(readyIds(b), [h.id, d.id, a.id, c.id, e.id]);
  // a done or missing row in the list is skipped; the rest close up
  b.todos.find(x => x.id === a.id).done = true;
  todosReorder(b, {ids: [c.id, a.id, 999, d.id]});
  assert.deepEqual([c.id, d.id].map(id => b.todos.find(x => x.id === id).order), [1, 2]);
  assert.ok([{priority: "low", id: 1}, {id: 2, order: 1}].sort(todoWorkCmp)[0].id === 2, "priority before order");
});

test("a move past another priority: the row takes the board's priority, as his own choice", () => {
  const b = box();
  const h = add(b, "h", {priority: "high"}, 1000), n = add(b, "n", {}, 2000);
  todosReorder(b, {ids: [n.id, h.id], id: n.id, priority: "high"});
  const row = todosView(b).todos.find(x => x.id === n.id);
  assert.deepEqual([row.priority, row.prioBy], ["high", "user"]);
  assert.deepEqual(nextIds(b), [n.id, h.id]);
  assert.deepEqual(readyIds(b), [n.id, h.id]);
});

test("the route: his board's only (the Mac's, or a paired device's: to-do #2494), never Claude's", () => {
  assert.ok(BOARD_ROUTES.has("POST /v1/todos/order"));
  assert.ok(APP_BOARD_ROUTES.has("POST /v1/todos/order"));
  assert.ok(!APP_BOARD_MAC_ONLY["/v1/todos/order"]);
  assert.equal(allows("todo-order", "person"), true);
  assert.equal(allows("todo-order", "claude"), false);
});

// ---- a real bridge
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = http.request({host: "127.0.0.1", port, method, path: p, agent: false, headers: {host: "127.0.0.1:" + port, ...(data != null ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {}), ...(headers || {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}

test("bridge: his drag of a to-do persists, the Plan's Up next, the Stop hook's list and --todo-list --ready follow it; a cross-priority drop sets the priority", async t => {
  const dir = tempDir(t, "rh-todos-order-"), st = path.join(dir, "jobs", "state");
  fs.mkdirSync(st, {recursive: true});
  const now = Date.now(), row = (id, title, extra = {}) => ({id, title, kind: "for-claude", detail: "d", created: now - (10 - id) * 60_000, done: false, rev: id, ...extra});
  fs.writeFileSync(path.join(st, "todos.json"), JSON.stringify({last: 10, next: 10, todos: [row(1, "Fix the build", {priority: "high"}), row(2, "Tidy the logs"), row(3, "Rename a tab"), row(4, "Old notes")]}));
  fs.writeFileSync(path.join(st, "stories.json"), JSON.stringify({last: "1", checkedAt: new Date().toISOString(), repos: [{repo: "o/r"}], order: null, errors: [], stories: []}));
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_RECONCILE_MS: "3600000", BRIDGE_QUEUE_REMIND_MS: "3600000", NR_TEST_PROFILE: "{}", BRIDGE_TOKEN: ""}});
  const work = async () => ((await raw(port, "GET", "/v1/stories")).json.work.next || []).filter(x => x.kind === "todo").map(x => x.id);
  const queue = async () => (await raw(port, "GET", "/v1/queue-ready", {"content-type": "application/json"})).json.todos.map(x => x.id);
  const ready = async () => [...todosText((await raw(port, "GET", "/v1/todos")).json.todos, {ready: true}).matchAll(/^#(\d+) /gm)].map(m => +m[1]);
  assert.deepEqual(await work(), [1, 2, 3, 4]);
  // Claude (a local program with no key) may not drag: it sets a step with --todo-order
  const cli = await raw(port, "POST", "/v1/todos/order", {}, {ids: [1, 4, 2, 3]});
  assert.deepEqual([cli.status, cli.json.error.code], [403, "person-proof"]);
  // to-do #2494: the app's board: unpaired or with a forged key refused, nothing moved; a paired phone's move goes through
  const app = {"x-nr-board": "app", "x-nr-app": "chat", "x-nr-device": "iphone-1"}, paired = {...app, ...pairedApp(st, {device: "iphone-1"})};
  for (const h of [app, {...paired, "x-nr-app-key": "x".repeat(43)}, {...paired, "x-nr-device": "ipad-2"}]) {
    const no = await raw(port, "POST", "/v1/todos/order", h, {ids: [1, 3, 2, 4], id: 3});
    assert.deepEqual([no.status, no.json.error.code], [403, "person-proof"]);
  }
  assert.deepEqual(await work(), [1, 2, 3, 4], "a refusal moves nothing");
  const phone = await raw(port, "POST", "/v1/todos/order", paired, {ids: [1, 3, 2, 4], id: 3});
  assert.equal(phone.status, 200, phone.text);
  assert.deepEqual(await work(), [1, 3, 2, 4], "the paired phone's move is the new order");
  const key = (/name="board-key" content="([^"]*)"/.exec((await raw(port, "GET", "/board/")).text) || [])[1];
  const keyed = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  assert.equal((await raw(port, "POST", "/v1/todos/order", keyed, {ids: [1, 1]})).status, 400);
  // #4 dragged up under #1, within normal
  const r = await raw(port, "POST", "/v1/todos/order", keyed, {ids: [1, 4, 2, 3], id: 4});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.work.next.filter(x => x.kind === "todo").map(x => x.id), [1, 4, 2, 3], "the answer's Up next is in the new order");
  assert.deepEqual(await work(), [1, 4, 2, 3], "a reload reads the new order");
  assert.deepEqual(await queue(), [1, 4, 2, 3], "the Stop hook's ready to-dos follow it");
  assert.deepEqual(await ready(), [1, 4, 2, 3], "--todo-list --ready follows it");
  // #3 dragged to the top, above the high #1: high now, his choice
  const x = await raw(port, "POST", "/v1/todos/order", keyed, {ids: [3, 1, 4, 2], id: 3, priority: "high"});
  assert.equal(x.status, 200, x.text);
  assert.deepEqual(await work(), [3, 1, 4, 2]);
  assert.deepEqual(await ready(), [3, 1, 4, 2]);
  const three = (await raw(port, "GET", "/v1/todos")).json.todos.find(t => t.id === 3);
  assert.deepEqual([three.priority, three.prioBy], ["high", "user"]);
  const kept = JSON.parse(fs.readFileSync(path.join(st, "todos.json"), "utf8")).todos;
  assert.deepEqual([3, 1, 4, 2].map(id => kept.find(t => t.id === id).order), [1, 2, 3, 4], "kept in todos.json (a bridge restart keeps it)");
});
