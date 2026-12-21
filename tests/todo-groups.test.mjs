// tests/todo-groups.test.mjs — to-do groups (story #358): a row's hand-made group (parseGroup, the `group` action,
// --todo-add --group, --todo-group), the board's group write, and POST /v1/todos/later (a group's "Move all to Later" and
// "Bring all back") on a real bridge: rows that cannot move are skipped, the board may call it.
import test from "node:test";
import assert from "node:assert/strict";
import * as httpx from "./helpers/http-request.mjs";
import {spawn} from "node:child_process";
import path from "node:path";
import {testPort} from "./helpers/port.mjs";
import {pairedApp} from "./helpers/app-key.mjs";
import {todosAdd, todosAct, todosView, parseGroup, todosLaterBody, TODO_GROUP_MAX} from "../bridge/todos.mjs";
import {boardTodoAction, boardRouteOk, APP_BOARD_ROUTES} from "../bridge/board.mjs";
import {todoArgs} from "../bridge/server.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const box = () => ({last: 0, next: 0, todos: []});
const served = (b, id) => todosView(b).todos.find(t => t.id === id);

test("parseGroup: squeezed and trimmed; empty or none clears; too long, control characters or not a string refused", () => {
  assert.equal(parseGroup("  Release   prep "), "Release prep");
  assert.equal(parseGroup(""), ""); assert.equal(parseGroup("None"), ""); assert.equal(parseGroup(null), "");
  assert.equal(parseGroup("x".repeat(TODO_GROUP_MAX)).length, TODO_GROUP_MAX);
  assert.throws(() => parseGroup("x".repeat(TODO_GROUP_MAX + 1)), /at most 40/);
  assert.throws(() => parseGroup("a\u0007b"), /control/);
  assert.throws(() => parseGroup(3), /short name/);
});

test("a row's group: set on add, set and cleared by the action, served on the row; an unchanged one is no change", () => {
  const b = box();
  const a = todosAdd(b, {title: "Write the notes", detail: "d", group: " Release prep"}, 1);
  assert.equal(served(b, a.id).group, "Release prep");
  const c = todosAdd(b, {title: "Tag it", detail: "d"}, 2);
  assert.equal(served(b, c.id).group, undefined);
  const r = todosAct(b, c.id, "group", 3, {group: "Release prep"});
  assert.equal(r.changed, true); assert.equal(served(b, c.id).group, "Release prep");
  assert.equal(todosAct(b, c.id, "group", 4, {group: "Release  prep"}).changed, false);
  assert.equal(todosAct(b, c.id, "group", 5, {group: "none"}).changed, true);
  assert.equal(served(b, c.id).group, undefined);
  assert.throws(() => todosAct(b, c.id, "group", 6, {group: "y".repeat(41)}), /at most/);
});

test("the board may group a row (checked by parseGroup; \"\" takes it out) and call the batch Later route", () => {
  assert.deepEqual(boardTodoAction("application/json", JSON.stringify({action: "group", group: " Taxes "})), {action: "group", group: "Taxes"});
  assert.deepEqual(boardTodoAction("application/json", JSON.stringify({action: "group", group: ""})), {action: "group", group: "none"});
  assert.equal(boardTodoAction("application/json", JSON.stringify({action: "group", group: "z".repeat(41)})).error[0], 400);
  assert.equal(boardTodoAction("application/json", JSON.stringify({action: "group"})).error[0], 400);
  assert.ok(boardRouteOk("POST", "/v1/todos/later") && !boardRouteOk("GET", "/v1/todos/later") && !boardRouteOk("POST", "/v1/todos/later/1"));
  assert.ok(APP_BOARD_ROUTES.has("POST /v1/todos/later"), "the app's board too (to-do #1825)");
});

test("todosLaterBody: 1 to 200 to-do numbers and a boolean; repeats dropped", () => {
  assert.deepEqual(todosLaterBody({ids: [3, 4, 3], later: true}), {ids: [3, 4], park: true});
  assert.deepEqual(todosLaterBody({ids: [3], later: false}), {ids: [3], park: false});
  for (const bad of [{ids: [], later: true}, {ids: [0], later: true}, {ids: ["3"], later: true}, {ids: [3]}, {ids: [3], later: "yes"}, {ids: Array.from({length: 201}, (_, i) => i + 1), later: true}, null])
    assert.throws(() => todosLaterBody(bad), /ids is|later is/);
});

test("the CLI: --todo-group <row> <name|none>, --todo-add --group", () => {
  assert.deepEqual(todoArgs(["--todo-group", "7", "Release prep"], "--todo-group"), {method: "POST", path: "/v1/todos/7/action", body: {action: "group", group: "Release prep"}});
  assert.deepEqual(todoArgs(["--todo-group", "7", "none"], "--todo-group").body, {action: "group", group: "none"});
  assert.throws(() => todoArgs(["--todo-group", "7", "q".repeat(41)], "--todo-group"), /--todo-group 7: .*at most 40/);
  assert.equal(todoArgs(["--todo-add", "Tag it", "--detail", "d", "--group", "Release prep"], "--todo-add", () => null, "/tmp").body.group, "Release prep");
});

// ---------------------------------------------------------------- a real bridge
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : typeof body === "string" ? body : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t) {
  const dir = tempDir(t, "nr-groups-");
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TESTS_PEER_HEADER: "x-test-peer", NR_TEST_PROFILE: "{}"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const b = {port, dir, out: () => out};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.keyed = async (method, p, body) => {
    if (!b.key) b.key = (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1];
    return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + port, "content-type": "application/json"}, body);
  };
  return b;
}
const local = {"content-type": "application/json"};

test("on a bridge: the board groups a row; Move all to Later moves the rows that can go and skips the rest; Bring all back returns each to its column", async t => {
  const b = await bridge(t);
  const add = async (title, kind, extra = {}) => JSON.parse((await b.req("POST", "/v1/todos", local, {title, detail: "why", kind, ...extra})).text).todo.id;
  const x = await add("Write the notes", "for-you", {group: "Release prep"});
  const y = await add("Tag the build", "for-claude");
  const done = await add("Old one", "for-you");
  assert.equal((await b.req("POST", `/v1/todos/${done}/action`, local, {action: "done"})).status, 200);
  const g = await b.keyed("POST", `/v1/todos/${y}/action`, {action: "group", group: "Release prep"});
  assert.equal(g.status, 200, g.text); assert.equal(JSON.parse(g.text).todo.group, "Release prep");
  const rows = async () => JSON.parse((await b.req("GET", "/v1/todos", local)).text).todos;
  const of = async id => (await rows()).find(t => t.id === id);

  const park = await b.keyed("POST", "/v1/todos/later", {ids: [x, y, done, 999], later: true});
  assert.equal(park.status, 200, park.text);
  assert.deepEqual(JSON.parse(park.text).moved, [x, y], "the done row and the missing one are skipped");
  assert.equal((await of(x)).tab, "open"); assert.equal((await of(y)).tab, "open");
  assert.equal((await of(x)).group, "Release prep", "the group stays on the row in Later");
  assert.deepEqual(JSON.parse((await b.keyed("POST", "/v1/todos/later", {ids: [x, y], later: true})).text).moved, [], "already there: nothing moves");

  const open = await add("Maybe some day", "open", {group: "Release prep"}); // born in Later: nothing to bring back to
  const back = await b.req("POST", "/v1/todos/later", local, {ids: [x, open, y], later: false});
  assert.equal(back.status, 200, back.text); assert.deepEqual(JSON.parse(back.text).moved, [x, y], "an open row stays in Later");
  assert.equal((await of(open)).tab, "open");
  assert.equal((await of(x)).tab, "forYou"); assert.equal((await of(y)).tab, "forClaude");

  // to-do #1825: the app's board moves a group with the same call, once paired; unpaired it is refused in the words the board's fallback reads
  const app = {...local, "x-nr-board": "app", "x-nr-app": "chat", "x-nr-device": "ipad-1"};
  const no = await b.req("POST", "/v1/todos/later", app, {ids: [x, y], later: true});
  assert.equal(no.status, 403); assert.equal(JSON.parse(no.text).error.code, "person-proof"); assert.match(JSON.parse(no.text).error.message, /app's board may not/);
  assert.equal((await of(x)).tab, "forYou", "nothing moved");
  const paired = {...app, "x-nr-app-key": pairedApp(path.join(b.dir, "jobs", "state"))["x-nr-app-key"]};
  const his = await b.req("POST", "/v1/todos/later", paired, {ids: [x, y], later: true});
  assert.equal(his.status, 200, his.text); assert.deepEqual(JSON.parse(his.text).moved, [x, y]);
  assert.equal((await of(x)).tab, "open");

  assert.equal((await b.keyed("POST", "/v1/todos/later", {ids: [x], later: "yes"})).status, 400);
  assert.equal((await b.req("POST", "/v1/todos/later", {"content-type": "text/plain"}, JSON.stringify({ids: [x], later: true}))).status, 415);
});

test("Undo of a group's move (to-do #2133): the board sends back the ids the move answered; a row already in Later stays, and one ticked or brought back since is left alone", async t => {
  const b = await bridge(t);
  const add = async (title, kind) => JSON.parse((await b.req("POST", "/v1/todos", local, {title, detail: "why", kind, group: "Release prep"})).text).todo.id;
  const act = (id, action) => b.keyed("POST", `/v1/todos/${id}/action`, {action});
  const later = async (ids, park) => JSON.parse((await b.keyed("POST", "/v1/todos/later", {ids, later: park})).text).moved;
  const tabs = async ids => { const {todos} = JSON.parse((await b.req("GET", "/v1/todos", local)).text); return ids.map(id => (todos.find(x => x.id === id) || {}).tab); };
  const before = await add("In Later already", "for-you"), mine = await add("Write the notes", "for-you"), claudes = await add("Tag the build", "for-claude"), ticked = await add("Take shots", "for-you"), back = await add("Outline the post", "for-you");
  assert.equal((await act(before, "later")).status, 200);
  const moved = await later([before, mine, claudes, ticked, back], true);
  assert.deepEqual(moved, [mine, claudes, ticked, back], "the answer names only what this call moved");
  assert.equal((await act(ticked, "done")).status, 200);
  assert.equal((await act(back, "back")).status, 200);
  assert.deepEqual(await later(moved, false), [mine, claudes]);
  assert.deepEqual(await tabs([before, mine, claudes, ticked, back]), ["open", "forYou", "forClaude", "done", "forYou"]);
});
