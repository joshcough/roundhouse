#!/usr/bin/env node
// How many open to-dos fit (to-do #3582): alerts take no room, the main session is told once at 150, and the hard stop is
// only a guard against a runaway script.
//   node --test tests/todo-room.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {todosAdd, todosAct, todosSync, watcherRowsApply, todosLongSettle, openCount, TODOS_OPEN_MAX, TODOS_LONG, TODOS_LONG_AGAIN, TODO_ALERT_DONE_MAX} from "../bridge/todos.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const empty = () => ({last: 0, next: 0, todos: []});
const filled = n => { const b = empty(); for (let i = 0; i < n; i++) b.todos.push({id: ++b.next, title: "t" + i, kind: "for-claude", created: 0, done: false, rev: ++b.last}); return b; };
const ci = n => ({ext: "ci:github:o/r:1:b" + n, title: "CI failed: o/r on b" + n, repo: "o/r"});
const sync = rows => ({source: "ci", repos: ["o/r"], rows});

test("alerts take no room: a full list still takes a red check and a watcher's row, and they do not fill it", () => {
  const b = filled(TODOS_OPEN_MAX - 1);
  assert.equal(todosSync(b, sync([ci(1), ci(2)])).added.length, 2);
  watcherRowsApply(b, "merge", "merge queue", [{key: "pr:o/r:1:red", kind: "for-claude", title: "CI red: o/r#1"}], {}, "n");
  assert.equal(openCount(b), TODOS_OPEN_MAX - 1);
  todosAdd(b, {title: "the last one"});
  assert.throws(() => todosAdd(b, {title: "one more"}), {code: 409});
  assert.equal(todosSync(b, sync([ci(1), ci(2), ci(3)])).added.length, 1);
  assert.ok(watcherRowsApply(b, "merge", "merge queue", [{key: "pr:o/r:2:red", kind: "for-claude", title: "CI red: o/r#2"}], {}, "n").filed.length);
});

test("closed alerts have their own cap: they push out none of a person's done rows", () => {
  const b = empty();
  for (let i = 0; i < 150; i++) { const t = todosAdd(b, {title: "mine" + i}, i); todosAct(b, t.id, "done", 1000 + i); }
  for (let k = 0; k < 3; k++) { todosSync(b, sync(Array.from({length: 60}, (_, i) => ci(k * 60 + i))), 5000 + k); todosSync(b, sync([]), 6000 + k); }
  assert.equal(b.todos.filter(t => t.source !== "ci").length, 150);
  assert.equal(b.todos.filter(t => t.source === "ci").length, TODO_ALERT_DONE_MAX);
});

test("a long list is said once at 150, and again only after it was under 130", () => {
  const b = filled(TODOS_LONG - 1), clock = {};
  todosSync(b, sync([ci(1)]));
  assert.deepEqual(todosLongSettle(b, clock, 5), {clock: false, say: ""}, "an alert is not counted");
  todosAdd(b, {title: "number 150"});
  const r = todosLongSettle(b, clock, 6);
  assert.match(r.say, /^the to-do list is long: 150 open rows, alerts not counted\./);
  assert.equal(clock.longAt, 6);
  todosAdd(b, {title: "number 151"});
  assert.equal(todosLongSettle(b, clock, 7).say, "", "once");
  b.todos = b.todos.slice(0, TODOS_LONG_AGAIN - 1);
  assert.deepEqual(todosLongSettle(b, clock, 8), {clock: true, say: ""});
  assert.equal(clock.longAt, undefined, "armed again");
});

test("bridge: the main session gets one line at 150, not one a read, and the 201st row is taken", async t => {
  const jobs = tempDir(t, "nr-todoroom-"), port = testPort(), state = path.join(jobs, "state");
  const B = await start(t, jobs, port);
  fs.mkdirSync(state, {recursive: true});
  const b = filled(200); for (const x of b.todos) x.created = Date.now();
  fs.writeFileSync(path.join(state, "todos.json"), JSON.stringify(b));
  const get = async p => (await fetch(B + p)).json();
  await get("/v1/todos"); await get("/v1/todos");
  const said = ((await get("/v1/terminal?since=0")).msgs || []).filter(m => /to-do list is long/.test(m.text));
  assert.deepEqual(said.map(m => m.kind), ["todoidle"]);
  const add = await fetch(B + "/v1/todos", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({title: "number 201", kind: "for-claude", detail: "d"})});
  assert.equal(add.status, 200, await add.clone().text());
});
async function start(t, jobs, port) {
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: ""}});
  stopFirst(t, child);
  await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve(); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
  });
  return "http://127.0.0.1:" + port;
}
