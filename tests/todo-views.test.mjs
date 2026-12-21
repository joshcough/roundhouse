// Thin bridge M2 (docs/plans/2026-12-22-thin-m2-todo-views.md): the board makes each To do row's order, tab, tag, hand
// actions and status chip from the SERVED row with views/todos.mjs. These check that what it makes is exactly what the
// bridge serves (from the stored row) for the same rows, so moving the rule changed nothing on screen.
import {test} from "node:test";
import assert from "node:assert/strict";
import {todosView, todosAdd, todosAct} from "../bridge/todos.mjs";
import {sortTodos, todoDepths, todoTab, todoTag, todoActions, servedFacts, todoStatus, laterTag} from "../views/todos.mjs";
import {todoSeed, changeSeed, NOW} from "../tools/served-contract.mjs";

const MIN = 60 * 1000;
// A box with chains of waits (depth 1, 2, 3), priorities, hand order, equal created times, a cycle and parked rows.
function chainBox() {
  const t = (id, more) => ({id, title: "Row " + id, kind: "for-you", created: NOW - (id % 3) * MIN, done: false, ...more});
  return {last: 9, next: 60, todos: [
    t(41, {}), t(42, {blockedBy: [{todo: 41}]}), t(43, {blockedBy: [{todo: 42}], priority: "high"}), t(44, {blockedBy: [{todo: 43}, {todo: 41}]}),
    t(45, {priority: "low"}), t(46, {order: 2}), t(47, {order: 1, priority: "low"}), t(48, {kind: "for-claude", order: 3}),
    t(49, {blockedBy: [{todo: 50}]}), t(50, {blockedBy: [{todo: 49}]}), // a hand-edited cycle
    t(51, {blockedBy: [{agent: "a1", label: "Build", st: "failed"}]}), t(52, {kind: "for-claude", later: true}), t(53, {later: true, blockedBy: [{todo: 41}]}),
    t(54, {done: true, doneAt: NOW - 5 * MIN}), t(55, {done: true, doneAt: NOW - 5 * MIN, unseen: true, doneBy: "auto"}), t(56, {done: true}),
    t(57, {kind: "result"}), t(58, {kind: "open"}), t(59, {source: "review", ext: "review:github:r#1:c", repo: "o/r", change: "r#1"}),
  ]};
}
const boxes = () => [["the contract seed", todoSeed()], ["chains and order", chainBox()]];

test("the board's tab, tag, actions and status from a served row are the bridge's served ones", () => {
  for (const [name, box] of boxes()) {
    const rows = todosView(box, null, {changes: changeSeed(), now: NOW}).todos;
    for (const r of rows) {
      assert.equal(todoTab(r), r.tab, name + " #" + r.id + " tab");
      assert.equal(todoTag(r), r.tag, name + " #" + r.id + " tag");
      assert.deepEqual(todoActions(servedFacts(r)), r.actions, name + " #" + r.id + " actions");
      assert.deepEqual(todoStatus(r), r.status || null, name + " #" + r.id + " status");
      if (r.later) assert.equal(laterTag(r.later.for), r.later.tag, name + " #" + r.id + " later tag");
    }
  }
});

test("the board's order and depth from the served rows, in any order, are the bridge's", () => {
  for (const [name, box] of boxes()) {
    const rows = todosView(box, null, {changes: changeSeed(), now: NOW}).todos;
    assert.deepEqual(rows.map(r => r.ord), rows.map((_, i) => i), name + ": ord is the place");
    const want = rows.map(r => r.id);
    for (const shuffled of [[...rows].reverse(), [...rows.slice(7), ...rows.slice(0, 7)], [...rows].sort((a, b) => a.id - b.id)])
      assert.deepEqual(sortTodos(shuffled).map(r => r.id), want, name);
    const d = todoDepths(rows);
    for (const r of rows) assert.equal(d.get(r.id), r.depth, name + " #" + r.id + " depth");
  }
  const rows = todosView(chainBox(), null, {now: NOW}).todos, at = id => rows.findIndex(r => r.id === id);
  assert.deepEqual([42, 43, 44].map(id => rows.find(r => r.id === id).depth), [1, 2, 3]);
  assert.ok(at(46) < at(48) && at(48) < at(41) && at(41) < at(47), "normal priority: hand order first, then the rest; low priority after");
  assert.ok(at(56) > at(54), "a done row with no tick time is last");
});

test("after taps (tick, later, priority) the board still makes what the bridge serves", () => {
  const box = chainBox();
  const now = NOW;
  todosAct(box, 41, "done", now);
  todosAct(box, 46, "later", now);
  todosAct(box, 45, "priority", now, {priority: "high"});
  todosAdd(box, {kind: "for-claude", title: "A new one", detail: "x"}, now);
  const rows = todosView(box, null, {now}).todos;
  assert.deepEqual(sortTodos([...rows].reverse()).map(r => r.id), rows.map(r => r.id));
  for (const r of rows) assert.deepEqual([todoTab(r), todoTag(r), todoActions(servedFacts(r))], [r.tab, r.tag, r.actions], "#" + r.id);
});

test("a row from a newer or older bridge: an unknown source is Unknown with only Move to Later; no turn goes by the served tab, else the kind", () => {
  const odd = {id: 1, title: "x", kind: "for-you", done: false, source: "telepathy"};
  assert.equal(todoTag(odd), "Unknown");
  assert.deepEqual(todoActions(servedFacts(odd)), ["later"], "parking moves no outcome (story #253): as the bridge always allowed");
  assert.equal(todoTab({kind: "for-you", tab: "someday"}), "open");
  assert.equal(todoTab({kind: "for-claude"}), "forClaude");
  assert.equal(todoTab({}), "open");
  assert.equal(todoTab({kind: "for-you", turn: "dreaming"}), "open");
});
