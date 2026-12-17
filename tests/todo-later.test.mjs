// Later (story #253): any for-you or for-claude row can be parked in Later and brought back. It keeps its kind (whose it
// is), shown as a tag; Bring back returns it to its owner's column; Claude never starts a for-Claude row while it is parked.
import test from "node:test";
import assert from "node:assert/strict";
import {todosAdd, todosAct, todosView, todosText, todoTurn, todoTab, todoActions, todoIdle, todoReady, todosForYouCount} from "../bridge/todos.mjs";
import {queueReadyRows} from "../bridge/queue.mjs";
import {boardTodoAction} from "../bridge/board.mjs";

const box = () => ({last: 0, next: 0, todos: []});
const add = (b, body, now = 1000) => todosAdd(b, {detail: "d", ...body}, now);
const act = (b, id, action, mine = true, now = 5000) => todosAct(b, id, action, now, {}, () => null, () => null, mine);
const served = (b, id, now = 6000) => todosView(b, null, {now}).todos.find(t => t.id === id);

test("Later keeps whose the row is: a for-you and a for-claude row move to Later, tagged, and Bring back returns each to its column", () => {
  const b = box();
  const you = add(b, {title: "EU trader status", kind: "for-you"});
  const cl = add(b, {title: "Tidy the logs", kind: "for-claude"});
  assert.deepEqual([served(b, you.id).tab, served(b, cl.id).tab], ["forYou", "forClaude"]);
  assert.ok(served(b, you.id).actions.includes("later") && !served(b, you.id).actions.includes("back"));
  assert.ok(served(b, cl.id).actions.includes("later"));

  const r = act(b, you.id, "later");
  assert.equal(r.changed, true);
  act(b, cl.id, "later");
  const y = served(b, you.id), c = served(b, cl.id);
  assert.equal(y.tab, "open"); assert.equal(c.tab, "open");
  assert.equal(y.kind, "for-you"); assert.equal(c.kind, "for-claude");
  assert.deepEqual(y.later, {for: "you", tag: "For you"});
  assert.deepEqual(c.later, {for: "claude", tag: "For Claude"});
  assert.equal(y.turn, "later");
  assert.ok(y.actions.includes("back") && !y.actions.includes("later"), "Bring back");
  assert.equal(act(b, you.id, "later").changed, false, "a repeat changes nothing");

  const back = act(b, cl.id, "back");
  assert.equal(back.back, "claude");
  assert.equal(served(b, cl.id).tab, "forClaude");
  assert.equal(served(b, cl.id).later, undefined);
  act(b, you.id, "back");
  assert.equal(served(b, you.id).tab, "forYou");
  assert.equal(act(b, you.id, "back").changed, false);
});

test("a parked for-Claude row is never ready: not in the queue, not --ready, not idle; a parked for-you row is off his count", () => {
  const b = box();
  const cl = add(b, {title: "Tidy the logs", kind: "for-claude"}, 0);
  const you = add(b, {title: "Sign in", kind: "for-you"}, 0);
  assert.deepEqual(queueReadyRows(b, 10).map(t => t.id), [cl.id]);
  assert.equal(todosForYouCount(b), 1);
  act(b, cl.id, "later", false); act(b, you.id, "later");
  assert.equal(todoTurn(b.todos[0]), "later");
  assert.deepEqual(queueReadyRows(b, 10), [], "Claude does not start it while it is in Later");
  assert.equal(todoIdle(b, b.todos[0], null, 30 * 24 * 3600e3), null, "parked with no date: never idle");
  assert.equal(todosForYouCount(b), 0);
  const rows = todosView(b, null, {now: 6000}).todos;
  assert.equal(todosText(rows, {ready: true}), "no ready to-dos");
  assert.match(todosText(rows, {short: true}), /\[for Claude\] \[later\] Tidy the logs/);
  assert.equal(todosView(b, null, {now: 6000}).counts.open, 2);
  act(b, cl.id, "back", false);
  assert.ok(todoReady(b, b.todos[0]));
  assert.deepEqual(queueReadyRows(b, 10).map(t => t.id), [cl.id], "back in Claude's column: ready again");
});

test("what may not go to Later: an open row (already there), a result, a done row; Move to For you or a step owner still decide", () => {
  const b = box();
  const open = add(b, {title: "Which disk?", kind: "open"});
  const res = add(b, {title: "Found it", kind: "result"});
  assert.throws(() => act(b, open.id, "later"), /already in Later/);
  assert.throws(() => act(b, res.id, "later"), /only a for-you or for-claude row/);
  assert.ok(!todoActions(b.todos[0]).includes("later") && !todoActions(b.todos[1]).includes("later"));
  const d = add(b, {title: "Done one", kind: "for-you"});
  act(b, d.id, "done");
  assert.throws(() => act(b, d.id, "later"), /is done/);
  // Move to For you on a parked for-claude row brings it back as his
  const cl = add(b, {title: "Tidy", kind: "for-claude"});
  act(b, cl.id, "later");
  act(b, cl.id, "foryou");
  assert.equal(todoTab(b.todos.find(t => t.id === cl.id)), "forYou");
  // a for-claude row whose next step is his returns to his column (the lane rule)
  const s = todosAdd(b, {title: "Install", kind: "for-claude", why: "w", steps: [{text: "Pick a disk", who: "user"}, "Install"]}, 1000);
  act(b, s.id, "later");
  assert.deepEqual(served(b, s.id).later, {for: "you", tag: "For you"});
  act(b, s.id, "back");
  assert.equal(served(b, s.id).tab, "forYou");
});

test("the board may send later and back", () => {
  assert.deepEqual(boardTodoAction("application/json", JSON.stringify({action: "later"})), {action: "later"});
  assert.deepEqual(boardTodoAction("application/json", JSON.stringify({action: "back"})), {action: "back"});
});
