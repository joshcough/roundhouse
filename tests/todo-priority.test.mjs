// tests/todo-priority.test.mjs — to-do priority (msg 183): high | normal | low on every row (absent = normal, so
// old rows read as normal), --todo-add --priority, --todo-priority <row> <level> [--force], the board's chip (his choice
// is marked prioBy "user" and wins over a later CLI set unless --force), and the lists' order: priority, then step, then age.
import test from "node:test";
import assert from "node:assert/strict";
import {todosAdd, todosAct, todosView, todosText, todosGraph, parsePriority, todoPriorityRank} from "../bridge/todos.mjs";
import {todoArgs as todoArgsAt} from "../bridge/server.mjs";
import {boardTodoAction} from "../bridge/board.mjs";

const todoArgs = (argv, cmd) => todoArgsAt(argv, cmd, () => null);
const box = () => ({last: 0, next: 0, todos: []});
const add = (b, title, extra = {}, at = 1000) => todosAdd(b, {title, kind: "for-claude", detail: "d", ...extra}, at);

test("priority: stored only when not normal; an old row (no field) reads as normal; a bad one is refused", () => {
  const b = box();
  assert.equal(add(b, "a").priority, undefined, "normal is the default and is not stored");
  assert.equal(add(b, "b", {priority: "normal"}).priority, undefined);
  assert.equal(add(b, "c", {priority: " HIGH "}).priority, "high");
  assert.equal(add(b, "d", {priority: "low"}).priority, "low");
  assert.throws(() => add(b, "e", {priority: "urgent"}), e => e.code === 400 && /high, normal, low/.test(e.message));
  assert.equal(parsePriority("Low"), "low");
  assert.equal(todoPriorityRank({}), 1, "an old row is normal");
  assert.equal(todoPriorityRank({priority: "constructor"}), 1, "a hand-edited value is normal");
  assert.deepEqual([{priority: "high"}, {}, {priority: "low"}].map(todoPriorityRank), [0, 1, 2]);
});

test("priority: lists sort by priority, then step, then newest; blocked rows by depth first; done rows unchanged", () => {
  const b = box();
  const old = add(b, "old normal", {}, 1000);
  const lowNew = add(b, "low new", {priority: "low"}, 5000);
  const high = add(b, "high old", {priority: "high"}, 900);
  const newer = add(b, "newer normal", {}, 2000);
  const stepped = add(b, "normal step 1", {order: 1}, 500);
  assert.deepEqual(todosView(b).todos.map(t => t.id), [high.id, stepped.id, newer.id, old.id, lowNew.id]);
  const w1 = add(b, "blocked low", {priority: "low", blockedBy: [String(old.id)]}, 3000);
  const w2 = add(b, "blocked high", {priority: "high", blockedBy: [String(old.id)]}, 100);
  const ids = todosView(b).todos.map(t => t.id);
  assert.deepEqual(ids.slice(-2), [w2.id, w1.id], "blocked rows: high before low");
  assert.equal(todosView(b).todos.find(t => t.id === high.id).priority, "high", "served as stored");
  assert.equal(todosGraph(b).nodes.find(n => n.todo === high.id).priority, "high");
});

test("priority: his board tap marks it his; the CLI's later set is refused unless force, which hands it back", () => {
  const b = box();
  const t = add(b, "x");
  let r = todosAct(b, t.id, "priority", 2000, {priority: "low"}, undefined, undefined, false);
  assert.equal(r.changed, true); assert.equal(t.priority, "low"); assert.equal(t.prioBy, undefined, "the CLI's guess is not his");
  r = todosAct(b, t.id, "priority", 2000, {priority: "high"}, undefined, undefined, true);
  assert.equal(t.priority, "high"); assert.equal(t.prioBy, "user");
  const last = b.last;
  assert.throws(() => todosAct(b, t.id, "priority", 2000, {priority: "low"}, undefined, undefined, false), e => e.code === 409 && /set by you/.test(e.message) && /--force/.test(e.message));
  assert.equal(t.priority, "high"); assert.equal(b.last, last, "a refusal changes nothing");
  r = todosAct(b, t.id, "priority", 2000, {priority: "normal"}, undefined, undefined, true);
  assert.equal(t.priority, undefined, "normal is not stored"); assert.equal(t.prioBy, "user", "his normal is still his");
  assert.match(todosText(todosView(b).todos), /normal priority \(the user's\)/);
  assert.equal(todosAct(b, t.id, "priority", 2000, {priority: "normal"}, undefined, undefined, true).changed, false, "a repeat changes nothing");
  r = todosAct(b, t.id, "priority", 2000, {priority: "low", force: true}, undefined, undefined, false);
  assert.equal(r.changed, true); assert.equal(t.priority, "low"); assert.equal(t.prioBy, undefined);
  assert.throws(() => todosAct(b, t.id, "priority", 2000, {priority: "soon"}), e => e.code === 400);
  assert.match(todosText(todosView(b).todos), /· low priority/);
});

test("priority: allowed on a question row and an issue row (no hand tick there, but a priority is fine)", () => {
  const b = box();
  b.todos.push({id: 1, title: "Q?", kind: "for-you", created: 1, done: false, source: "question", ext: "question:note:1:0", note: 1, rev: 1});
  b.todos.push({id: 2, title: "Issue", kind: "for-you", created: 1, done: false, source: "issue", ext: "issue:github:o/r#1", repo: "o/r", rev: 2});
  b.next = 2; b.last = 2;
  assert.equal(todosAct(b, 1, "priority", 5, {priority: "high"}).todo.priority, "high");
  assert.equal(todosAct(b, 2, "priority", 5, {priority: "low"}).todo.priority, "low");
});

test("priority: the CLI's --priority and --todo-priority", () => {
  assert.equal(todoArgs(["--todo-add", "T", "--detail", "d", "--priority", "High"], "--todo-add").body.priority, "high");
  assert.equal(todoArgs(["--todo-add", "T", "--detail", "d"], "--todo-add").body.priority, undefined);
  assert.throws(() => todoArgs(["--todo-add", "T", "--detail", "d", "--priority", "p1"], "--todo-add"), /--priority takes high, normal or low/);
  assert.deepEqual(todoArgs(["--todo-priority", "#7", "low"], "--todo-priority"), {method: "POST", path: "/v1/todos/7/action", body: {action: "priority", priority: "low"}});
  assert.deepEqual(todoArgs(["--todo-priority", "7", "high", "--force"], "--todo-priority").body, {action: "priority", priority: "high", force: true});
  assert.throws(() => todoArgs(["--todo-priority", "7"], "--todo-priority"), /takes high, normal or low/);
});

test("priority: the board sends {action: priority, priority} only, never force", () => {
  assert.deepEqual(boardTodoAction("application/json", JSON.stringify({action: "priority", priority: "high", force: true})), {action: "priority", priority: "high"});
  assert.equal(boardTodoAction("application/json", JSON.stringify({action: "priority", priority: "HIGH"})).error[0], 400);
  assert.equal(boardTodoAction("application/json", JSON.stringify({action: "priority"})).error[0], 400);
});
