// To-do #295: a to-do's steps as checkboxes. Per-step done state (done, by, at), "!" tell steps, input steps (msg #460:
// a value the step asks for, refused when it looks like a secret), the last tick closing the row (and the row's Undo
// un-ticking that step), un-ticking a step reopening a done row, the CLI's --todo-step / --step-input, the board's
// step action, the watcher's line, and a real bridge sending Claude a message for his tick of a tell step or the last one.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import path from "node:path";
import {todosAdd, todosAct, todosView, todoParts, todoStepState} from "../bridge/todos.mjs";
import {todoArgs, stepWords} from "../bridge/server.mjs";
import {boardTodoAction} from "../bridge/board.mjs";
import {formatRows} from "../tools/ear-core.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {pairedApp} from "./helpers/app-key.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const box = () => ({last: 0, next: 0, todos: []});
const add = (b, more = {}) => todosAdd(b, {title: "T", kind: "for-claude", steps: ["a", "!b", {text: "c", input: "Account username"}], ...more}, 1, undefined, undefined, {posted: true});
const served = (b, id) => todosView(b).todos.find(x => x.id === id);
const step = (b, id, n, more = {}, mine = true) => todosAct(b, id, "step", 10, {step: n, done: true, ...more}, () => null, () => null, mine);

test("todoParts: a leading ! marks a tell step, an input step is a tell step; plain steps carry no meta", () => {
  assert.deepEqual(todoParts({steps: ["a", "b"]}), {steps: ["a", "b"]});
  assert.deepEqual(todoParts({steps: ["a", "! b", {text: "c", input: " Account  username "}]}), {steps: ["a", "b", "c"], stepMeta: [{}, {tell: true}, {tell: true, input: "Account username"}]});
  for (const bad of ["Password", "the API key", "GitHub token", "your PIN"]) assert.throws(() => todoParts({steps: [{text: "x", input: bad}]}), e => e.code === 400 && /secret/.test(e.message), bad);
});

test("served: stepState for every step, stepTicks on a hand row; none on a result, a question or a source row", () => {
  const b = box();
  const t = add(b);
  const v = served(b, t.id);
  assert.deepEqual(v.stepState, [{done: false, tell: false}, {done: false, tell: true}, {done: false, tell: true, input: "Account username"}]);
  assert.equal(v.stepTicks, true);
  assert.equal(v.closedByStep, undefined);
  const r = todosAdd(b, {title: "R", kind: "result", steps: ["x"]}, 2);
  assert.equal(served(b, r.id).stepTicks, undefined);
  assert.throws(() => step(b, r.id, 1), e => e.code === 400);
  assert.deepEqual(todoStepState({steps: ["x", "y"]}), [{done: false, tell: false}, {done: false, tell: false}], "an old row: all unticked");
});

test("ticks: by and at kept; an input step needs a value (no secrets); the last tick closes the row; its Undo un-ticks that step", () => {
  const b = box();
  const t = add(b);
  const r1 = step(b, t.id, 2);
  assert.deepEqual([r1.changed, r1.step.tell, r1.step.closed], [true, true, false]);
  assert.equal(step(b, t.id, 2).changed, false, "a repeat changes nothing");
  assert.throws(() => step(b, t.id, 3), e => e.code === 400 && /Account username/.test(e.message), "no value");
  assert.throws(() => step(b, t.id, 3, {value: "ghp_abcdefghijklmnop"}), e => e.code === 400 && /token/.test(e.message));
  assert.throws(() => step(b, t.id, 9), e => e.code === 400);
  const r3 = step(b, t.id, 3, {value: "  sam_k "});
  assert.deepEqual([r3.step.value, r3.step.closed, b.todos[0].done], ["sam_k", false, false]);
  const r0 = step(b, t.id, 1, {}, false);
  assert.deepEqual([r0.step.closed, b.todos[0].done, b.todos[0].doneBy, b.todos[0].closedByStep], [true, true, "claude", 1], "the last unticked step closes it");
  const v = served(b, t.id);
  assert.deepEqual(v.stepState.map(s => [s.done, s.by, s.at]), [[true, "claude", 10], [true, "user", 10], [true, "user", 10]]);
  assert.equal(v.stepState[2].value, "sam_k");
  todosAct(b, t.id, "undo", 11);
  assert.deepEqual([b.todos[0].done, served(b, t.id).stepState.map(s => s.done)], [false, [false, true, true]], "the row's Undo un-ticks the step that closed it");
});

test("un-ticking a step of a done row opens it again; its value goes; a started row's last step needs force from Claude", () => {
  const b = box();
  const t = add(b, {steps: ["a", {text: "c", input: "Build number"}]});
  step(b, t.id, 2, {value: "41"});
  step(b, t.id, 1);
  assert.equal(b.todos[0].done, true);
  const u = todosAct(b, t.id, "step", 12, {step: 2, done: false});
  assert.deepEqual([u.changed, u.step.done, b.todos[0].done], [true, false, false]);
  assert.deepEqual(served(b, t.id).stepState[1], {done: false, tell: true, input: "Build number"});
  const c = box();
  const w = add(c, {steps: ["a", "b"]});
  w.work = {agent: "a1", label: "worker", at: 1, last: "running"};
  step(c, w.id, 1, {}, false);
  assert.throws(() => step(c, w.id, 2, {}, false), e => e.code === 409 && /--force/.test(e.message));
  assert.equal(step(c, w.id, 2, {force: true}, false).step.closed, true);
});

test("an old run-on row: its steps are stored on the first tick", () => {
  const b = {last: 1, next: 1, todos: [{id: 1, title: "old", kind: "for-you", created: 1, done: false, rev: 1, detail: "Why: an old row written on one line. Steps: 1) open the board; 2) read it. Done when: it reads as a list."}]};
  assert.equal(served(b, 1).stepTicks, true);
  step(b, 1, 1);
  assert.deepEqual(b.todos[0].steps, ["open the board", "read it."]);
  assert.equal(served(b, 1).stepState[0].done, true);
});

test("CLI: --step-input pairs with the --step before it; --todo-step <row> <n> [--value] [--undo]", () => {
  const ta = argv => todoArgs(argv, argv[0], () => null, "/cwd");
  assert.deepEqual(ta(["--todo-add", "T", "--step", "!a", "--step", "Create the account", "--step-input", "Account username", "--step=c"]).body.steps, ["!a", {text: "Create the account", input: "Account username"}, "c"]);
  assert.throws(() => stepWords(["--step-input", "x"]), /--step before/);
  assert.throws(() => stepWords(["--step", "a", "--step-input", "x", "--step-input", "y"]), /one --step-input/);
  assert.deepEqual(ta(["--todo-step", "7", "2"]), {method: "POST", path: "/v1/todos/7/action", body: {action: "step", step: 2, done: true}});
  assert.deepEqual(ta(["--todo-step", "#7", "2", "--undo"]).body, {action: "step", step: 2, done: false});
  assert.deepEqual(ta(["--todo-step", "7", "3", "--value", "sam"]).body, {action: "step", step: 3, done: true, value: "sam"});
  assert.throws(() => ta(["--todo-step", "7", "0"]), /step's number/);
});

test("board: the step action takes {step, done, value?} and nothing else", () => {
  const j = "application/json";
  assert.deepEqual(boardTodoAction(j, JSON.stringify({action: "step", step: 2, done: true, app: "x"})), {action: "step", step: 2, done: true});
  assert.deepEqual(boardTodoAction(j, JSON.stringify({action: "step", step: 1, done: true, value: "v"})), {action: "step", step: 1, done: true, value: "v"});
  assert.equal(boardTodoAction(j, JSON.stringify({action: "step", step: "2", done: true})).error[0], 400);
  assert.equal(boardTodoAction(j, JSON.stringify({action: "step", step: 2})).error[0], 400);
});

test("watcher: a step tick prints [re to-do #n step k/m \"<step>\"] and its facts line", () => {
  const lines = formatRows([{id: 4, app: "chat", text: "ticked: \"sam\"", replyTo: {kind: "todo", id: 280, snippet: "Set up", step: {n: 2, of: 5, text: "Make the \"account\""}, facts: {kind: "for-you", priority: "normal", status: "open"}}}]);
  assert.equal(lines[0], `TERMINAL MSG #4 [chat]: [re to-do #280 step 2/5 "Make the 'account'"] ticked: "sam"`);
  assert.match(lines[1], /^ {2}to-do #280 facts/);
});

// ---------------------------------------------------------------- a real bridge
function startBridge(t) {
  const jobs = tempDir(t, "nr-todostep-"), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: ""}});
    let out = "";
    stopFirst(t, child);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({base: "http://127.0.0.1:" + port, jobs}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
}
const call = async (B, method, p, body, headers = {}) => {
  const r = await fetch(B.base + p, {method, headers: {"content-type": "application/json", ...headers}, ...(body !== undefined ? {body: JSON.stringify(body)} : {})});
  let j = null; try { j = await r.json(); } catch (err) { /* none */ }
  return {status: r.status, body: j};
};

test("bridge: his tick of a tell step, an input step and the last step message Claude; a plain tick and Claude's ticks do not", async t => {
  const B = await startBridge(t);
  const APP = pairedApp(path.join(B.jobs, "state"));
  const msgs = async () => (await call(B, "GET", "/v1/terminal?since=0")).body.msgs || [];
  const r = await call(B, "POST", "/v1/todos", {title: "Set up the store", kind: "for-you", steps: ["Open the site", "!Make the account", {text: "Copy the name", input: "Account username"}, "Sign out"]});
  const id = r.body.todo.id;
  const tick = (n, more = {}, h = APP) => call(B, "POST", "/v1/todos/" + id + "/action", {action: "step", step: n, done: true, ...more}, h);
  assert.equal((await tick(1)).status, 200);
  assert.equal((await msgs()).length, 0, "a plain step: no message");
  await tick(2);
  assert.equal((await tick(3)).status, 400, "an input step without its value");
  await tick(3, {value: "sam_k"});
  let m = await msgs();
  assert.equal(m.length, 2);
  assert.deepEqual(m[0].replyTo.step, {n: 2, of: 4, text: "Make the account"});
  assert.equal(m[0].text, "ticked");
  assert.equal(m[1].text, "ticked: \"sam_k\"");
  assert.equal(m[1].replyTo.facts.kind, "for-you");
  const last = await tick(4);
  assert.equal(last.body.todo.done, true, "the last step closed the row");
  m = await msgs();
  assert.equal(m.length, 3);
  assert.match(m[2].text, /^ticked \(the last step: the to-do is done\)$/);
  assert.equal((await call(B, "POST", "/v1/todos/" + id + "/action", {action: "undo"}, APP)).body.todo.stepState[3].done, false, "Undo un-ticks the last step");
  assert.equal((await call(B, "POST", "/v1/todos/" + id + "/action", {action: "step", step: 4, done: true})).status, 200, "Claude ticks it from this Mac");
  assert.equal((await msgs()).length, 3, "Claude's own tick sends nothing");
});

test("bridge: the same tick on two to-dos is a tap, never a REPEAT (to-do #2476)", async t => {
  const B = await startBridge(t);
  const APP = pairedApp(path.join(B.jobs, "state"));
  const closeOne = async title => {
    const id = (await call(B, "POST", "/v1/todos", {title, kind: "for-you", steps: ["Done"]})).body.todo.id;
    assert.equal((await call(B, "POST", "/v1/todos/" + id + "/action", {action: "step", step: 1, done: true}, APP)).status, 200);
  };
  await closeOne("Check the kite");
  await closeOne("Check the shelf");
  const m = (await call(B, "GET", "/v1/terminal?since=0")).body.msgs || [];
  assert.equal(m.length, 2);
  assert.equal(m[0].text, m[1].text, "the same words both times");
  assert.equal(m[1].repeatOf, undefined, "a tick is a tap, not a repeated ask");
  assert.ok(!formatRows(m).some(l => l.startsWith("REPEAT")));
});
