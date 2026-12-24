// tests/todos.test.mjs — the To-do panel (#1856): bridge/todos.mjs's store and bounds, the CLI's --todo-* parsing, and
// GET|POST /v1/todos and POST /v1/todos/<id>/action on a real bridge process (adding only from this Mac).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, copyFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {todosLoad, todosAdd, todosAct, todosView, todosText, todosSettle, todosNeedAgents, todoWaits, todosRow, todoFacts, TODOS_OPEN_MAX, TODOS_DONE_MAX, TODO_DETAIL_MAX} from "../bridge/todos.mjs";
import {todoArgs as todoArgsAt} from "../bridge/server.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {removeAfter, stopFirst, tempDir} from "./helpers/temp.mjs";
// The CLI parser with no git checkout around it (the worktree auto-fill has its own tests).
const todoArgs = (argv, cmd) => todoArgsAt(argv, cmd, () => null);

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const box = () => ({last: 0, next: 0, todos: []});

test("todos: add, tick, un-tick, delete; every change moves last; ?since=last is unchanged", () => {
  const b = box();
  const a = todosAdd(b, {title: "  Sign in to\nXcode ", detail: "Xcode › Settings › Accounts\r\n$ xcodebuild -version\n\n", app: "chat", note: 3190}, 1000);
  assert.deepEqual(a, {id: 1, title: "Sign in to Xcode", kind: "for-you", created: 1000, done: false, rev: 1, detail: "Xcode › Settings › Accounts\n$ xcodebuild -version", app: "chat", note: 3190});
  const r = todosAdd(b, {title: "Scroll jump: the list re-sorts on every poll", kind: "result"}, 2000);
  assert.equal(r.kind, "result");
  assert.equal(r.done, true, "a result is a record: born done");
  assert.equal(todosAdd(b, {title: "x", kind: "for-me"}, 2500).kind, "for-you", "for-me is another name for for-you");
  assert.throws(() => todosAdd(b, {title: "x", kind: "for-josh"}, 2501), {code: 400}, "the old name for-josh is no longer accepted from a client");
  assert.deepEqual(todosView(b, b.last), {last: b.last, unchanged: true});
  assert.deepEqual(todosView(b).todos.map(t => t.id), [3, 1, 2], "open ones, newest first, then the done result");

  assert.equal(todosAct(b, 1, "done", 3000).changed, true);
  assert.equal(todosAct(b, "1", "done", 3100).changed, false, "a repeat changes nothing");
  assert.deepEqual(todosView(b).todos.map(t => [t.id, t.done]), [[3, false], [1, true], [2, true]], "done ones after the open ones");
  assert.equal(b.todos.find(t => t.id === 1).doneAt, 3000);
  todosAct(b, 1, "undo", 4000);
  assert.equal(b.todos.find(t => t.id === 1).doneAt, undefined);
  const before = b.last;
  assert.deepEqual(todosAct(b, 2, "delete"), {todo: null, changed: true});
  assert.equal(b.last, before + 1, "a delete moves last too, so the apps see it");
  assert.deepEqual(todosView(b).todos.map(t => t.id), [3, 1]);
  assert.equal(todosAdd(b, {title: "next"}).id, 4, "ids are never re-used");
});

test("todos: for-claude kind (what the assistant owes) is kept, listed and ticked like the rest", () => {
  const b = box();
  const t = todosAdd(b, {title: "Fix the owed thing", kind: "for-claude"}, 1);
  assert.equal(t.kind, "for-claude");
  assert.equal(todosAdd(b, {title: "alias", kind: "for-ai"}, 2).kind, "for-claude");
  assert.match(todosText(todosView(b).todos), /#1 \[for Claude\] Fix the owed thing/);
  assert.equal(todosAct(b, 1, "done", 3).todo.kind, "for-claude");
  assert.deepEqual(todoArgs(["--todo-add", "T", "--kind", "for-claude", "--detail", "d"], "--todo-add").body, {title: "T", detail: "d", kind: "for-claude"});
});

test("todos: open kind (undecided questions) is kept, listed, ticked, and moves to For you", () => {
  const b = box();
  assert.equal(todosAdd(b, {title: "Which icon?", kind: "open", app: "chat"}, 1).kind, "open");
  assert.match(todosText(todosView(b).todos), /#1 \[open\] Which icon\?/);
  assert.deepEqual(todoArgs(["--todo-add", "T", "--kind", "open"], "--todo-add").body, {title: "T", kind: "open"});
  const last = b.last, r = todosAct(b, 1, "foryou", 2);
  assert.equal(r.changed, true); assert.equal(r.todo.kind, "for-you"); assert.ok(b.last > last);
  assert.equal(todosAct(b, 1, "foryou", 3).changed, false, "a repeat changes nothing");
  assert.equal(todosAct(b, 1, "done", 4).todo.done, true);
});

test("todos: bad bodies and actions are refused; bounds", () => {
  const b = box();
  for (const body of [null, {}, {title: "  "}, {title: "x", kind: "song"}, {title: "x", app: "a b"}, {title: "x", note: -2}]) {
    assert.throws(() => todosAdd(b, body), e => e.code === 400, JSON.stringify(body));
  }
  assert.throws(() => todosAct(b, 9, "done"), e => e.code === 404);
  todosAdd(b, {title: "x"});
  assert.throws(() => todosAct(b, 1, "explode"), e => e.code === 400);
  assert.equal(todosAdd(b, {title: "t".repeat(500)}).title.length, 500, "a title is kept whole (to-do #2190)");
  const d = todosAdd(b, {title: "big", detail: "é".repeat(10000)}).detail;
  assert.ok(Buffer.byteLength(d) <= TODO_DETAIL_MAX && d.endsWith("…") && !d.includes("�"));

  const full = box();
  for (let i = 0; i < TODOS_OPEN_MAX; i++) todosAdd(full, {title: "t" + i}, i);
  assert.throws(() => todosAdd(full, {title: "one more"}), e => e.code === 409, "never drops an open one");
  for (let i = 1; i <= TODOS_DONE_MAX + 5; i++) { if (i > TODOS_OPEN_MAX) todosAdd(full, {title: "late" + i}, i); todosAct(full, i, "done", 10000 + i); }
  assert.equal(full.todos.filter(t => t.done).length, TODOS_DONE_MAX, "the oldest ticks go");
  assert.ok(!full.todos.some(t => t.id === 1) && full.todos.some(t => t.id === TODOS_DONE_MAX + 5));
});

test("todos: --todo-list text names the kind, the app and the detail", () => {
  const b = box();
  todosAdd(b, {title: "Plug in the iPad", detail: "line one\nline two", app: "chat"}, 1);
  todosAdd(b, {title: "Found it", kind: "result", note: 12}, 2);
  todosAdd(b, {title: "old"}, 3); todosAct(b, 3, "done");
  const rows = todosView(b).todos;
  assert.equal(todosText(rows), "#1 [for you] Plug in the iPad (chat)\n    line one\n    line two");
  assert.match(todosText(rows, {all: true}), /#3 \[done\] \[for you\] old/);
  assert.match(todosText(rows, {all: true}), /#2 \[done\] \[result\] Found it/, "a result shows only with --all");
  assert.equal(todosText([]), "no open to-dos");
  // waits (#1953): ready rows first, the waits named; --ready leaves blocked rows out; --kind one kind
  const w = box(), find = finder([agentRow("ag1", "stopped", {label: "Scroll fix"})]);
  todosAdd(w, {title: "First"}, 1);
  todosAdd(w, {title: "Then", blockedBy: ["1", "agent:ag1"]}, 2, find);
  todosAdd(w, {title: "Mine", kind: "for-claude"}, 3);
  const wr = todosView(w, null, {now: 4}).todos; // as of then: none of them has sat long enough to be idle
  assert.equal(todosText(wr), '#3 [for Claude] Mine\n#1 [for you] First\n#2 [for you] Then · waits on #1, agent "Scroll fix" (stopped)');
  assert.equal(todosText(wr, {ready: true}), "#1 [for you] First\n#3 [for Claude] Mine", "--ready: the work order's order (to-do #2496: priority, his order, then oldest), as the queue starts them");
  assert.equal(todosText(wr, {ready: true, kind: "for-me"}), "#1 [for you] First");
  assert.equal(todosText(wr, {ready: true, kind: "result"}), "no ready to-dos");
});

test("todos: --todo-* arguments", () => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), "nr-todo-")), "d.txt"); writeFileSync(f, "a\nb");
  assert.deepEqual(todoArgs(["--todo-add", "Sign in", "--detail", "x", "--kind", "result", "--app", "chat", "--note", "#31"], "--todo-add"),
    {method: "POST", path: "/v1/todos", body: {title: "Sign in", detail: "x", kind: "result", app: "chat", note: 31}});
  assert.deepEqual(todoArgs(["--todo-add", "T", "--detail-file", f], "--todo-add").body, {title: "T", detail: "a\nb"});
  assert.deepEqual(todoArgs(["--todo-done", "#4"], "--todo-done"), {method: "POST", path: "/v1/todos/4/action", body: {action: "done"}});
  assert.deepEqual(todoArgs(["--todo-delete", "4"], "--todo-delete").body, {action: "delete"});
  assert.deepEqual(todoArgs(["--todo-list"], "--todo-list"), {method: "GET", path: "/v1/todos"});
  assert.throws(() => todoArgs(["--todo-add"], "--todo-add"), /needs the title/);
  assert.throws(() => todoArgs(["--todo-add", "--detail", "x"], "--todo-add"), /needs the title/);
  assert.throws(() => todoArgs(["--todo-done", "x"], "--todo-done"), /number/);
  assert.throws(() => todoArgs(["--todo-add", "T", "--note", "abc"], "--todo-add"), /note number/);
  // waits (#1953)
  assert.deepEqual(todoArgs(["--todo-add", "T", "--kind", "result", "--waits-on", "52,#53, agent:ab-1"], "--todo-add").body, {title: "T", kind: "result", blockedBy: ["52", "#53", "agent:ab-1"]});
  assert.deepEqual(todoArgs(["--todo-block", "#7", "--waits-on", "52"], "--todo-block"), {method: "POST", path: "/v1/todos/7/action", body: {action: "block", waitsOn: ["52"]}});
  assert.deepEqual(todoArgs(["--todo-unblock", "7"], "--todo-unblock").body, {action: "unblock"});
  assert.deepEqual(todoArgs(["--todo-unblock", "7", "--waits-on", "agent:x"], "--todo-unblock").body, {action: "unblock", waitsOn: ["agent:x"]});
  assert.throws(() => todoArgs(["--todo-block", "7"], "--todo-block"), /--waits-on/);
  assert.throws(() => todoArgs(["--todo-add", "T", "--kind", "open", "--waits-on", " , "], "--todo-add"), /--waits-on/);
  assert.deepEqual(todoArgs(["--todo-list", "--ready", "--kind", "for-claude"], "--todo-list"), {method: "GET", path: "/v1/todos"});
});

// ---- waits (#1953): docs/plans/2026-12-08-todo-dependencies.md
const agentRow = (id, state = "running", extra = {}) => ({id, label: "Agent " + id, state, ...extra});
const finder = rows => id => rows.find(a => a.aka === id) || rows.find(a => a.id === id) || null;
const ids = v => v.todos.map(t => t.id);
const row = (v, id) => v.todos.find(t => t.id === id);

test("todos waits: add with waits; a chain A → B → C has depth 1, 2 and lists ready first, then by depth", () => {
  const b = box();
  const a = todosAdd(b, {title: "A"}, 1000);
  const bb = todosAdd(b, {title: "B", blockedBy: ["#1"]}, 2000);
  const c = todosAdd(b, {title: "C", blockedBy: [String(bb.id)]}, 3000);
  const d = todosAdd(b, {title: "D"}, 4000);
  assert.deepEqual(bb.blockedBy, [{todo: 1}]);
  const v = todosView(b);
  assert.deepEqual(ids(v), [d.id, a.id, bb.id, c.id], "ready newest first, then blocked by depth");
  assert.deepEqual(row(v, bb.id).waits, [{todo: 1, title: "A"}]);
  assert.equal(row(v, bb.id).depth, 1);
  assert.equal(row(v, c.id).depth, 2);
  assert.deepEqual(row(v, a.id).blocks, [bb.id]);
  assert.deepEqual(row(v, bb.id).blocks, [c.id]);
  assert.equal(row(v, a.id).depth, undefined, "a ready row has no depth");
  for (const t of v.todos) { assert.equal(t.blockedBy, undefined); assert.equal(t.blk, undefined); }
  assert.deepEqual(todoWaits(b, b.todos.find(t => t.id === c.id)), [{todo: bb.id}]);
  assert.equal(todosRow(b, bb.id).depth, 1);
});

// A served page without what the bridge decides for the clients (todos.mjs todoTag, todoActions, `ord`, `counts`), in the
// served key order: what the older tests pin is every stored field, unchanged.
const undecided = v => { const {counts, ...p} = v; return p.todos ? {...p, todos: p.todos.map(({tag, actions, ord, tab, blocked, status, turn, turnAt, yourStep, idle, ...t}) => t)} : p; };
const undecidedText = s => JSON.stringify(undecided(JSON.parse(s)));
test("todos waits: with no waits anywhere the view is exactly today's (no new keys)", () => {
  const b = box();
  todosAdd(b, {title: "one", detail: "d", app: "chat", note: 4}, 1);
  todosAdd(b, {title: "two", kind: "for-claude"}, 2);
  todosAdd(b, {title: "three"}, 3); todosAct(b, 3, "done", 4);
  const v = undecided(todosView(b)); // the stored fields; the decided ones (tag, actions, ord, tab, blocked, status, counts) are served-contract.test.mjs's
  assert.deepEqual(v, {last: b.last, todos: [b.todos[1], b.todos[0], b.todos[2]]});
  assert.deepEqual(JSON.stringify(v), JSON.stringify({last: b.last, todos: [b.todos[1], b.todos[0], b.todos[2]]}));
});

test("todos waits: every refusal (self, unknown, done, agent, block on done, 11th, bad entry); a duplicate is ignored", () => {
  const b = box(), find = finder([agentRow("ag1")]);
  todosAdd(b, {title: "A"}, 1); todosAdd(b, {title: "B"}, 2); todosAdd(b, {title: "Old"}, 3); todosAct(b, 3, "done", 4);
  const no = (f, re) => assert.throws(f, e => e.code === 400 && re.test(e.message), String(re));
  no(() => todosAct(b, 1, "block", 5, {waitsOn: ["1"]}, find), /itself/);
  no(() => todosAdd(b, {title: "x", blockedBy: ["99"]}, 5, find), /no to-do #99/);
  no(() => todosAdd(b, {title: "x", blockedBy: ["#3"]}, 5, find), /#3 is already done/);
  no(() => todosAdd(b, {title: "x", blockedBy: ["agent:nope"]}, 5, find), /no agent nope: start it first/);
  no(() => todosAct(b, 3, "block", 5, {waitsOn: ["1"]}, find), /#3 is done/);
  no(() => todosAdd(b, {title: "x", blockedBy: ["x52"]}, 5, find), /a wait is/);
  no(() => todosAdd(b, {title: "x", blockedBy: ["agent:"]}, 5, find), /a wait is/);
  no(() => todosAdd(b, {title: "x", blockedBy: []}, 5, find), /waits on what/);
  no(() => todosAct(b, 2, "block", 5, {}, find), /waits on what/);
  const many = []; for (let i = 0; i < 11; i++) many.push(String(todosAdd(b, {title: "w" + i}, 10 + i).id));
  no(() => todosAdd(b, {title: "x", blockedBy: many}, 30, find), /at most 10/);
  const ten = todosAdd(b, {title: "ten", blockedBy: many.slice(0, 10)}, 31, find);
  no(() => todosAct(b, ten.id, "block", 32, {waitsOn: [many[10]]}, find), /at most 10/);
  const last = b.last;
  assert.equal(todosAct(b, ten.id, "block", 33, {waitsOn: [many[0]]}, find).changed, false, "a duplicate is ignored");
  assert.equal(b.last, last);
  const dup = todosAdd(b, {title: "dup", blockedBy: ["1", "#1", "agent:ag1", "agent:ag1"]}, 34, find);
  assert.deepEqual(dup.blockedBy, [{todo: 1}, {agent: "ag1", label: "Agent ag1"}]);
  assert.equal(b.todos.length, 2 + 1 + 11 + 2, "a refused add adds nothing");
});

test("todos waits: a cycle through an open row and through a done row is refused", () => {
  const b = box();
  todosAdd(b, {title: "A"}, 1);
  todosAdd(b, {title: "B", blockedBy: ["1"]}, 2);
  todosAdd(b, {title: "C", blockedBy: ["2"]}, 3);
  assert.throws(() => todosAct(b, 1, "block", 4, {waitsOn: ["3"]}), e => e.code === 400 && /loop/.test(e.message));
  todosAct(b, 2, "done", 5); // B done: C → B still stored, so A → C would close A → C → B → A once B is un-ticked
  assert.throws(() => todosAct(b, 1, "block", 6, {waitsOn: ["3"]}), e => e.code === 400 && /loop/.test(e.message), "walks done rows too");
  assert.equal(b.todos.find(t => t.id === 1).blockedBy, undefined);
});

test("todos waits: an aka is stored as the row's own id; a done agent is not stored; unblock some and all", () => {
  const b = box(), rows = [agentRow("build-1", "running", {aka: "a0b1"}), agentRow("ag2"), agentRow("ag3", "done"), agentRow("ag4", "failed")];
  const find = finder(rows);
  todosAdd(b, {title: "A"}, 1);
  const t = todosAdd(b, {title: "T", blockedBy: ["agent:a0b1", "1", "agent:ag2", "agent:ag3", "agent:ag4"]}, 2, find);
  assert.deepEqual(t.blockedBy, [{agent: "build-1", label: "Agent build-1"}, {todo: 1}, {agent: "ag2", label: "Agent ag2"}, {agent: "ag4", label: "Agent ag4", st: "failed"}]);
  assert.deepEqual(row(todosView(b), 2).waits[3], {agent: "ag4", label: "Agent ag4", problem: "failed"});
  assert.equal(todosAct(b, 2, "unblock", 3, {waitsOn: ["agent:a0b1", "#1"]}, find).changed, true, "by aka too");
  assert.deepEqual(t.blockedBy.map(w => w.agent || w.todo), ["ag2", "ag4"]);
  assert.equal(todosAct(b, 2, "unblock", 4, {waitsOn: ["7"]}, find).changed, false, "not a wait it has");
  assert.equal(todosAct(b, 2, "unblock", 5, {}, find).changed, true);
  assert.equal(t.blockedBy, undefined);
  assert.equal(todosAct(b, 2, "unblock", 6, {}, find).changed, false);
  todosSettle(b, null, 7);
  assert.equal(row(todosView(b), 2).readyAt, 7, "unblocked by hand: ready, Now ready");
  assert.equal(todosAct(b, 2, "block", 8, {waitsOn: "1, agent:ag2"}, find).changed, true, "a comma list");
  assert.equal(row(todosView(b), 2).readyAt, undefined);
  assert.equal(row(todosView(b), 2).waits.length, 2);
});

test("todos settle: to-do done → waiter ready with readyAt and last moved; undo → blocked again; delete → ready", () => {
  const b = box();
  todosAdd(b, {title: "A"}, 1);
  const w = todosAdd(b, {title: "W", blockedBy: ["1"]}, 2);
  assert.equal(w.readyAt, undefined, "a new row never gets readyAt");
  assert.equal(todosSettle(b, null, 3).changed, false);
  todosAct(b, 1, "done", 4);
  let last = b.last;
  assert.equal(todosSettle(b, null, 5).changed, true);
  assert.ok(b.last > last);
  let v = todosView(b);
  assert.equal(row(v, 2).waits, undefined); assert.equal(row(v, 2).readyAt, 5);
  assert.equal(todosSettle(b, null, 6).changed, false, "a second settle changes nothing");
  todosAct(b, 1, "undo", 7); todosSettle(b, null, 8);
  v = todosView(b);
  assert.deepEqual(row(v, 2).waits, [{todo: 1, title: "A"}]); assert.equal(row(v, 2).readyAt, undefined);
  last = b.last;
  assert.equal(todosSettle(b, null, 9).changed, false); assert.equal(b.last, last, "leaves last alone");
  todosAct(b, 1, "delete"); todosSettle(b, null, 10);
  assert.equal(w.blockedBy, undefined, "a wait on a deleted row is dropped");
  assert.equal(row(todosView(b), 2).readyAt, 10);
  const plain = todosAdd(b, {title: "P"}, 11); todosSettle(b, null, 12);
  assert.equal(plain.readyAt, undefined);
});

test("todos settle: a blocker pruned past 200 done → ready; a blocked row ticked and un-ticked is blocked again", () => {
  const b = box();
  todosAdd(b, {title: "blocker"}, 1);
  todosAdd(b, {title: "waiter", blockedBy: ["1"]}, 2);
  todosAct(b, 2, "done", 3); todosSettle(b, null, 4);
  todosAct(b, 2, "undo", 5); todosSettle(b, null, 6);
  assert.deepEqual(row(todosView(b), 2).waits, [{todo: 1, title: "blocker"}], "still blocked after tick + un-tick");
  todosAct(b, 1, "done", 7);
  for (let i = 0; i < TODOS_DONE_MAX; i++) { const t = todosAdd(b, {title: "f" + i}, 10 + i); todosAct(b, t.id, "done", 1000 + i); }
  assert.ok(!b.todos.some(t => t.id === 1), "the blocker was pruned");
  todosSettle(b, null, 5000);
  const v = row(todosView(b), 2);
  assert.equal(v.waits, undefined); assert.equal(v.readyAt, 5000);
});

test("todos settle: agent waits — running, failed/stopped/quiet, live again, done (for good), missing, null agents", () => {
  const b = box();
  const rows = [agentRow("ag1"), agentRow("ag2"), agentRow("ag3")];
  const find = finder(rows);
  todosAdd(b, {title: "T", blockedBy: ["agent:ag1"]}, 1, find);
  todosAdd(b, {title: "U", blockedBy: ["agent:ag2"]}, 2, find);
  todosAdd(b, {title: "X"}, 3);
  todosAdd(b, {title: "Both", blockedBy: ["3", "agent:ag3"]}, 4, find);
  assert.equal(todosNeedAgents(b), true);
  let last = b.last;
  assert.equal(todosSettle(b, rows, 10).changed, false, "running: nothing changes");
  assert.equal(b.last, last);
  for (const [st, patch] of [["failed", {state: "failed"}], ["stopped", {state: "stopped"}], ["quiet", {state: "running", quietAt: 20}]]) {
    Object.assign(rows[0], patch); if (!patch.quietAt) delete rows[0].quietAt;
    last = b.last;
    assert.equal(todosSettle(b, rows, 20).changed, true, st);
    assert.equal(b.last, last + 1, st + ": last moved once");
    assert.equal(todosSettle(b, rows, 21).changed, false);
    assert.equal(row(todosView(b), 1).waits[0].problem, st);
  }
  Object.assign(rows[0], {state: "running"}); delete rows[0].quietAt; rows[0].label = "Renamed";
  todosSettle(b, rows, 30);
  assert.deepEqual(row(todosView(b), 1).waits, [{agent: "ag1", label: "Renamed"}], "live again: no problem; label refreshed");
  rows[0].state = "done"; todosSettle(b, rows, 40);
  assert.equal(b.todos[0].blockedBy, undefined, "done: the entry is removed");
  assert.equal(row(todosView(b), 1).readyAt, 40);
  rows[0].state = "running"; todosSettle(b, rows, 50);
  assert.equal(row(todosView(b), 1).waits, undefined, "sent back to work: still ready (Q9)");
  rows.splice(1, 1); // ag2 gone (archived)
  assert.equal(todosSettle(b, null, 60).changed, false, "agents null: agent entries untouched");
  assert.equal(b.todos[1].blockedBy.length, 1);
  todosSettle(b, rows, 61);
  assert.equal(row(todosView(b), 2).readyAt, 61, "missing → ready");
  rows[1].state = "done"; todosSettle(b, rows, 70);
  assert.deepEqual(row(todosView(b), 4).waits, [{todo: 3, title: "X"}], "waits on a to-do and an agent: ready only when both end");
  todosAct(b, 3, "done", 71); todosSettle(b, rows, 72);
  assert.equal(row(todosView(b), 4).readyAt, 72);
  assert.equal(todosNeedAgents(b), false);
});

function startBridge(t, env = null) {
  const jobs = tempDir(t, "nr-todos-"), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], ...(env ? {env: {...process.env, ...env}} : {})});
    let out = "";
    stopFirst(t, child);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port, jobs}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
const cli = (port, ...args) => cliIn({}, port, ...args);
const cliIn = (opts, port, ...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: opts.cwd || tmpdir(), stdio: ["ignore", "pipe", "pipe"]}); // out of any git checkout unless a test says
  let out = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { out += d; });
  c.on("exit", code => resolve({code, out}));
});

test("bridge: /v1/todos — the CLI adds from this Mac, the apps read and tick; a tailnet add is 403", async t => {
  const B = await startBridge(t);
  const get = async q => (await fetch(B.base + "/v1/todos" + (q || ""))).json();
  const act = (id, action) => fetch(B.base + "/v1/todos/" + id + "/action", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({action})});

  assert.deepEqual(await get(), {last: 0, todos: [], counts: {forYou: 0, forClaude: 0, open: 0, catchUp: 0, idle: 0, reviews: 0, reviewsBy: {}}});
  const add = await cli(B.port, "--todo-add", "Sign in to Xcode", "--detail", "$ xcodebuild -version", "--app", "chat");
  assert.equal(add.code, 0, add.out);
  assert.match(add.out, /to-do #1 added: Sign in to Xcode/);
  assert.equal((await cli(B.port, "--todo-add", "Scroll jump cause", "--kind", "result")).code, 0);
  const all = await get("?since=0");
  assert.deepEqual(all.todos.map(x => [x.id, x.kind, x.title, x.detail, x.app, x.done]), [[1, "for-you", "Sign in to Xcode", "$ xcodebuild -version", "chat", false], [2, "result", "Scroll jump cause", undefined, undefined, true]]);
  assert.deepEqual(await get("?since=" + all.last), {last: all.last, unchanged: true});
  assert.match((await cli(B.port, "--todo-list")).out, /#1 \[for you\] Sign in to Xcode \(chat\)\n {4}\$ xcodebuild -version/);

  const tick = await act(1, "done");
  assert.equal(tick.status, 200);
  assert.equal((await tick.json()).todo.done, true);
  assert.equal((await act(1, "boom")).status, 400);
  assert.equal((await act(99, "done")).status, 404);
  assert.equal((await act(2, "delete")).status, 200);
  assert.deepEqual((await get()).todos.map(x => [x.id, x.done]), [[1, true]]);
  const undo = await cli(B.port, "--todo-undo", "1");
  assert.equal(undo.code, 0, undo.out); assert.match(undo.out, /to-do #1: open/);
  assert.equal(JSON.parse(readFileSync(path.join(B.jobs, "state", "todos.json"), "utf8")).todos.length, 1, "kept in todos.json");

  const post = (body, headers = {}) => fetch(B.base + "/v1/todos", {method: "POST", headers: {"content-type": "application/json", ...headers}, body: JSON.stringify(body)});
  assert.equal((await post({title: "x"}, {"tailscale-user-login": "someone@example.test"})).status, 403, "only this Mac adds");
  assert.equal((await post({title: "x"}, {origin: "https://evil.example"})).status, 403, "never a web page");
  assert.equal((await post({title: " "})).status, 400);
  assert.equal((await cli(B.port, "--todo-add")).code, 2);
});

test("bridge: /v1/todos waits (#1953) — to-do and agent waits settle on GET; block and unblock are this Mac only", async t => {
  const B = await startBridge(t);
  const H = {"content-type": "application/json"}, TAILNET = {...H, "tailscale-user-login": "someone@example.test"};
  const get = async q => (await fetch(B.base + "/v1/todos" + (q || ""))).json();
  const add = async body => (await fetch(B.base + "/v1/todos", {method: "POST", headers: H, body: JSON.stringify({detail: "why + steps", ...body})})).json();
  const act = (id, body, headers = H) => fetch(B.base + "/v1/todos/" + id + "/action", {method: "POST", headers, body: JSON.stringify(body)});
  const agent = body => fetch(B.base + "/v1/agents", {method: "POST", headers: H, body: JSON.stringify(body)});
  const one = (v, id) => v.todos.find(x => x.id === id);

  const A = (await add({title: "A"})).todo.id;
  const Bt = (await add({title: "B", blockedBy: [String(A)]})).todo;
  assert.deepEqual(Bt.waits, [{todo: A, title: "A"}], "the add answers the served row");
  let v = await get();
  assert.deepEqual(one(v, Bt.id).waits, [{todo: A, title: "A"}]);
  assert.equal(one(v, Bt.id).depth, 1);
  assert.deepEqual(one(v, A).blocks, [Bt.id]);
  assert.deepEqual(v.todos.map(x => x.id), [A, Bt.id], "B after A");
  assert.equal((await act(A, {action: "done"})).status, 200);
  let w = await get("?since=" + v.last);
  assert.ok(!w.unchanged, "A's tick moved last");
  assert.equal(one(w, Bt.id).waits, undefined); assert.ok(one(w, Bt.id).readyAt > 0);
  await act(A, {action: "undo"});
  w = await get();
  assert.deepEqual(one(w, Bt.id).waits, [{todo: A, title: "A"}]); assert.equal(one(w, Bt.id).readyAt, undefined);
  assert.equal((await add({title: "bad", blockedBy: ["99"]})).error.message, "no to-do #99");

  // an agent wait
  assert.equal((await agent({id: "build-1", event: "start", label: "Scroll fix"})).status, 200);
  const C = (await add({title: "C", blockedBy: ["agent:build-1"]})).todo.id;
  v = await get();
  assert.deepEqual(one(v, C).waits, [{agent: "build-1", label: "Scroll fix"}]);
  assert.deepEqual(await get("?since=" + v.last), {last: v.last, unchanged: true}, "while it runs nothing moves");
  await agent({id: "build-1", event: "done", state: "failed"});
  w = await get("?since=" + v.last);
  assert.ok(!w.unchanged, "the failure moved last");
  assert.deepEqual(one(w, C).waits, [{agent: "build-1", label: "Scroll fix", problem: "failed"}]);
  await agent({id: "build-1", event: "start", label: "Scroll fix"});
  v = await get();
  assert.deepEqual(one(v, C).waits, [{agent: "build-1", label: "Scroll fix"}], "live again: no problem");
  await agent({id: "build-1", event: "done", state: "done"});
  w = await get("?since=" + v.last);
  assert.ok(!w.unchanged, "done moved last");
  assert.equal(one(w, C).waits, undefined); assert.ok(one(w, C).readyAt > 0);
  await agent({id: "build-1", event: "start", label: "Scroll fix"});
  assert.equal(one(await get(), C).waits, undefined, "sent back to work: still ready");
  assert.match((await (await fetch(B.base + "/v1/todos", {method: "POST", headers: H, body: JSON.stringify({title: "x", blockedBy: ["agent:nobody"]})})).json()).error.message, /no agent nobody: start it first/);

  // block / unblock: this Mac only; the apps keep done
  assert.equal((await act(C, {action: "block", waitsOn: [String(A)]}, TAILNET)).status, 403);
  assert.equal((await act(C, {action: "unblock"}, TAILNET)).status, 403);
  assert.equal((await act(C, {action: "block", waitsOn: [String(A)]})).status, 200);
  assert.deepEqual(one(await get(), C).waits, [{todo: A, title: "A"}]);
  const cliList = await cli(B.port, "--todo-list", "--ready");
  assert.equal(cliList.code, 0, cliList.out);
  assert.doesNotMatch(cliList.out, new RegExp("#" + C + " "), "--ready leaves the blocked row out");
  assert.match((await cli(B.port, "--todo-list")).out, new RegExp("#" + C + " \\[for you\\] C · waits on #" + A));
  const un = await cli(B.port, "--todo-unblock", String(C));
  assert.equal(un.code, 0, un.out); assert.match(un.out, /: ready/);
  const blk = await cli(B.port, "--todo-block", String(C), "--waits-on", String(A));
  assert.match(blk.out, new RegExp("waits on #" + A));
  const added = await cli(B.port, "--todo-add", "D", "--kind", "for-claude", "--detail", "why + steps", "--waits-on", String(C));
  assert.equal(added.code, 0, added.out); assert.match(added.out, new RegExp("added: D · waits on #" + C));
  assert.equal((await act(C, {action: "done"}, TAILNET)).status, 200, "a tailnet tick is still allowed");
  assert.equal((await cli(B.port, "--todo-block", String(C))).code, 2, "--todo-block needs --waits-on");
});

// ---- build 2 (plan "Build 2 plan"): soft order, Move to ready from the apps, TODO READY, review fixes

test("todos settle (review fix): an archived agent last seen failed, stopped or quiet keeps the row blocked; one last seen live ends it", () => {
  const b = box(), rows = [agentRow("ag1", "failed"), agentRow("ag2")];
  const find = finder(rows);
  todosAdd(b, {title: "T", blockedBy: ["agent:ag1"]}, 1, find);
  todosAdd(b, {title: "U", blockedBy: ["agent:ag2"]}, 2, find);
  assert.equal(b.todos[0].blockedBy[0].st, "failed");
  const last = b.last;
  assert.deepEqual(todosSettle(b, [], 10), {changed: true, ready: [2]}, "both gone from agents.json: only the live one ends");
  assert.deepEqual(row(todosView(b), 1).waits, [{agent: "ag1", label: "Agent ag1", problem: "failed"}], "still blocked, orange");
  assert.equal(b.last, last + 1);
  assert.deepEqual(todosSettle(b, [], 11), {changed: false, ready: []});
});

test("todos settle answers which rows just turned ready", () => {
  const b = box();
  todosAdd(b, {title: "A"}, 1);
  todosAdd(b, {title: "B", blockedBy: ["1"], kind: "for-claude"}, 2);
  todosAdd(b, {title: "C", blockedBy: ["1"]}, 3);
  todosAct(b, 1, "done", 4);
  assert.deepEqual(todosSettle(b, null, 5).ready, [2, 3]);
  assert.deepEqual(todosSettle(b, null, 6).ready, []);
});

test("todos order: --order on add, the order action, view order (ordered ready rows first, ascending), text, refusals", () => {
  const b = box();
  todosAdd(b, {title: "plain old"}, 1);
  todosAdd(b, {title: "second", order: 2}, 2);
  todosAdd(b, {title: "first", order: "1"}, 3);
  todosAdd(b, {title: "plain new"}, 4);
  todosAdd(b, {title: "blocked", order: 1, blockedBy: ["1"]}, 5);
  todosAdd(b, {title: "blocked no order", blockedBy: ["1"]}, 6);
  assert.equal(b.todos[1].order, 2); assert.equal(b.todos[0].order, undefined, "no key when not given");
  assert.deepEqual(ids(todosView(b)), [3, 2, 4, 1, 5, 6], "ready: steps ascending, then newest; blocked: depth, then step, then newest");
  assert.equal(row(todosView(b), 3).order, 1, "served as stored");
  assert.ok(!("order" in row(todosView(b), 4)));
  const last = b.last;
  assert.equal(todosAct(b, 4, "order", 7, {order: 3}).changed, true);
  assert.equal(b.last, last + 1);
  assert.equal(todosAct(b, 4, "order", 8, {order: 3}).changed, false, "a repeat changes nothing");
  assert.deepEqual(ids(todosView(b)).slice(0, 4), [3, 2, 4, 1]);
  assert.equal(todosAct(b, 2, "order", 9, {order: 0}).changed, true);
  assert.equal(b.todos.find(t => t.id === 2).order, undefined, "0 clears it");
  assert.equal(todosAct(b, 3, "order", 9, {}).todo.order, undefined, "no number clears it too");
  for (const bad of [0, 10000, "x", -1, 1.5]) assert.throws(() => todosAdd(b, {title: "x", order: bad}), e => e.code === 400 && /step number/.test(e.message), String(bad));
  assert.throws(() => todosAct(b, 4, "order", 10, {order: "two"}), e => e.code === 400);
  assert.match(todosText(todosView(b).todos), /#4 \[for you\] plain new · step 3/);
  assert.deepEqual(todoArgs(["--todo-add", "T", "--order", "2", "--detail", "d"], "--todo-add").body, {title: "T", detail: "d", order: 2});
  assert.throws(() => todoArgs(["--todo-add", "T", "--order", "0", "--detail", "d"], "--todo-add"), /--order takes a step number/);
  assert.deepEqual(todoArgs(["--todo-order", "#4", "2"], "--todo-order"), {method: "POST", path: "/v1/todos/4/action", body: {action: "order", order: 2}});
  assert.deepEqual(todoArgs(["--todo-order", "4", "0"], "--todo-order").body, {action: "order", order: 0});
  assert.throws(() => todoArgs(["--todo-order", "4"], "--todo-order"), /step number/);
});

test("bridge: a real-shaped todos.json with no new fields is served byte-for-byte as build 1 served it, and never rewritten", async t => {
  const B = await startBridge(t);
  const file = path.join(B.jobs, "state", "todos.json"), fix = new URL("./fixtures/todos-real-shaped.json", import.meta.url).pathname;
  mkdirSync(path.dirname(file), {recursive: true});
  copyFileSync(fix, file);
  const want = readFileSync(new URL("./fixtures/todos-real-shaped.served.json", import.meta.url).pathname, "utf8");
  assert.equal(undecidedText(await (await fetch(B.base + "/v1/todos")).text()), want); // stored fields byte-for-byte; the decided ones are served-contract.test.mjs's
  assert.equal(undecidedText(await (await fetch(B.base + "/v1/todos?since=3")).text()), want);
  assert.equal(readFileSync(file, "utf8"), readFileSync(fix, "utf8"), "the GET wrote nothing");
});

test("bridge: Move to ready — a tailnet unblock is 200 on a bridge with a decision listener, 403 from a web page; block and order stay this Mac only", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort()});
  const H = {"content-type": "application/json"}, TAILNET = {...H, "tailscale-user-login": "someone@example.test"};
  const add = async body => (await fetch(B.base + "/v1/todos", {method: "POST", headers: H, body: JSON.stringify({detail: "why + steps", ...body})})).json();
  const act = (id, body, headers = H) => fetch(B.base + "/v1/todos/" + id + "/action", {method: "POST", headers, body: JSON.stringify(body)});
  const A = (await add({title: "A"})).todo.id, C = (await add({title: "C", blockedBy: [String(A)]})).todo.id;
  assert.equal((await act(C, {action: "block", waitsOn: [String(A)]}, TAILNET)).status, 403, "block: this Mac only");
  assert.equal((await act(C, {action: "order", order: 1}, TAILNET)).status, 403, "order: this Mac only");
  assert.equal((await act(C, {action: "unblock"}, {...TAILNET, origin: "https://evil.example"})).status, 403, "never a web page");
  assert.equal((await act(C, {action: "unblock"}, {"tailscale-user-login": "someone@example.test", "content-type": "text/plain"})).status, 415, "only as JSON");
  const r = await act(C, {action: "unblock"}, TAILNET);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.todo.waits, undefined); assert.ok(j.todo.readyAt > 0, "moved to ready: Now ready");
  assert.equal((await act(C, {action: "order", order: 2})).status, 200, "this Mac may order");
  const o = await cli(B.port, "--todo-order", String(C), "3");
  assert.equal(o.code, 0, o.out); assert.match(o.out, new RegExp("to-do #" + C + ": step 3"));
  assert.match((await cli(B.port, "--todo-list")).out, new RegExp("#" + C + " \\[for you\\] C · step 3"));
  assert.match((await cli(B.port, "--todo-order", String(C), "0")).out, /no step/);
});

test("bridge: TODO READY — a for-claude row whose last wait ends queues one kind:todoready terminal row; a for-you row none", async t => {
  const B = await startBridge(t);
  const H = {"content-type": "application/json"};
  const add = async body => (await fetch(B.base + "/v1/todos", {method: "POST", headers: H, body: JSON.stringify({detail: "why + steps", ...body})})).json();
  const act = (id, body) => fetch(B.base + "/v1/todos/" + id + "/action", {method: "POST", headers: H, body: JSON.stringify(body)});
  const rows = async () => (await (await fetch(B.base + "/v1/terminal?since=0&app=chat")).json()).msgs.filter(m => m.kind === "todoready");
  const A = (await add({title: "Create the Piano app record"})).todo.id;
  const up = (await add({title: "Upload the Piano build", kind: "for-claude", blockedBy: [String(A)]})).todo.id;
  await add({title: "Test it on your phone", blockedBy: [String(A)]});
  assert.deepEqual(await rows(), []);
  assert.equal((await act(A, {action: "done"})).status, 200);
  let r = await rows();
  assert.equal(r.length, 1, "only the for-claude row");
  assert.deepEqual([r[0].todo, r[0].text, r[0].app], [{id: up, kind: "for-claude"}, "Upload the Piano build", "chat"]);
  await fetch(B.base + "/v1/todos"); await fetch(B.base + "/v1/todos");
  assert.equal((await rows()).length, 1, "settling again adds nothing");
  // an agents.json that does not parse is "not loaded": agent waits stay (review fix)
  assert.equal((await fetch(B.base + "/v1/agents", {method: "POST", headers: H, body: JSON.stringify({id: "w9", event: "start", label: "Scroll fix"})})).status, 200);
  const W = (await add({title: "waits on w9", kind: "for-claude", blockedBy: ["agent:w9"]})).todo.id;
  writeFileSync(path.join(B.jobs, "state", "agents.json"), "{not json");
  const v = await (await fetch(B.base + "/v1/todos")).json();
  assert.deepEqual(v.todos.find(x => x.id === W).waits, [{agent: "w9", label: "Scroll fix"}], "a broken agents.json ends nothing");
  assert.equal((await rows()).length, 1);
  assert.equal((await act(W, {action: "unblock"})).status, 200);
  assert.deepEqual((await rows()).map(m => m.todo.id), [up, W], "an unblock by hand makes it ready too");
});

test("bridge: the timed settle also leaves agent waits alone when agents.json does not parse (code review of build 2)", async t => {
  const B = await startBridge(t, {BRIDGE_AGENTS_SWEEP_MS: "150"});
  const H = {"content-type": "application/json"}, file = path.join(B.jobs, "state", "todos.json");
  assert.equal((await fetch(B.base + "/v1/agents", {method: "POST", headers: H, body: JSON.stringify({id: "w9", event: "start", label: "Scroll fix"})})).status, 200);
  const W = (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: H, body: JSON.stringify({title: "waits on w9", kind: "for-claude", detail: "why + steps", blockedBy: ["agent:w9"]})})).json()).todo.id;
  writeFileSync(path.join(B.jobs, "state", "agents.json"), "{not json");
  await new Promise(r => setTimeout(r, 700)); // several timed settles, no GET /v1/todos in between
  const row = JSON.parse(readFileSync(file, "utf8")).todos.find(x => x.id === W);
  assert.deepEqual([row.blk, row.blockedBy.map(w => w.agent)], [true, ["w9"]], "the wait is still stored");
  const term = await (await fetch(B.base + "/v1/terminal?since=0&app=chat")).json();
  assert.deepEqual(term.msgs.filter(m => m.kind === "todoready"), [], "and no TODO READY line");
});

// ---- waits on a change (#1977, docs/plans/2026-12-09-changes-panel.md): change:<id>, ended only by a merge
import {todosNeedChanges, waitText, parseWaits} from "../bridge/todos.mjs";
const chg = (id, state = "open", extra = {}) => ({id, title: "Title of " + id, state, ...extra});
const chFinder = rows => id => rows.find(c => c.id === id) || null;

test("todos change waits: change:<id> parses; add and block with it; unknown refused; merged left out; label is the ref, never the title", () => {
  assert.deepEqual(parseWaits("52,agent:abc,change:shop-api!41"), [{todo: 52}, {agent: "abc"}, {change: "shop-api!41"}]);
  assert.deepEqual(parseWaits(["change:web-app#18"]), [{change: "web-app#18"}]);
  assert.throws(() => parseWaits(["change:"]), /change:<id>/);
  assert.throws(() => parseWaits(["change:a,b"]), /a wait is/);
  const b = box(), rows = [chg("shop-api!41"), chg("shop-api!40", "merged"), chg("web-app#18", "closed", {ref: "PR 18"})], find = chFinder(rows);
  const t = todosAdd(b, {title: "Review on staging", blockedBy: ["change:shop-api!41", "change:shop-api!41"]}, 5, () => null, find);
  assert.deepEqual(t.blockedBy, [{change: "shop-api!41", label: "!41"}], "a duplicate is ignored");
  assert.ok(!JSON.stringify(b).includes("Title of"), "no title copied into todos.json");
  assert.deepEqual(row(todosView(b), t.id).waits, [{change: "shop-api!41", label: "!41"}]);
  assert.equal(row(todosView(b), t.id).depth, 1);
  assert.throws(() => todosAdd(b, {title: "x", blockedBy: ["change:nope!1"]}, 5, () => null, find), e => e.code === 400 && /no change nope!1: upsert it first/.test(e.message));
  const m = todosAdd(b, {title: "after a merge", blockedBy: ["change:shop-api!40"]}, 6, () => null, find);
  assert.equal(m.blockedBy, undefined, "a merged change's wait is already over");
  todosAct(b, m.id, "block", 7, {waitsOn: ["change:web-app#18"]}, () => null, find);
  assert.deepEqual(row(todosView(b), m.id).waits, [{change: "web-app#18", label: "PR 18", problem: "closed"}]);
  assert.equal(todosNeedChanges(b), true);
  todosAct(b, m.id, "unblock", 8, {waitsOn: ["change:web-app#18"]}, () => null, find);
  assert.equal(row(todosView(b), m.id).waits, undefined);
  assert.equal(todosNeedChanges({last: 0, next: 0, todos: [{id: 1, title: "x", done: false, blockedBy: [{todo: 2}]}]}), false);
});

test("todos settle: change waits — open, merged (for good), closed, reopened, missing, null changes", () => {
  const b = box(), rows = [chg("s!41")], find = chFinder(rows);
  const T = todosAdd(b, {title: "T", kind: "for-claude", blockedBy: ["change:s!41"]}, 1, () => null, find).id;
  let last = b.last;
  assert.deepEqual(todosSettle(b, null, 2, rows), {changed: false, ready: []}, "open: nothing");
  assert.equal(b.last, last);
  rows[0].state = "closed"; todosSettle(b, null, 3, rows);
  assert.deepEqual(row(todosView(b), T).waits, [{change: "s!41", label: "!41", problem: "closed"}]);
  assert.equal(b.last, last + 1, "closed moved last once");
  todosSettle(b, null, 4, rows); assert.equal(b.last, last + 1);
  rows[0].state = "open"; todosSettle(b, null, 5, rows);
  assert.deepEqual(row(todosView(b), T).waits, [{change: "s!41", label: "!41"}], "reopened: the mark goes");
  todosSettle(b, null, 6, []);
  assert.deepEqual(row(todosView(b), T).waits, [{change: "s!41", label: "!41", problem: "gone"}], "missing: gone, still blocked");
  last = b.last;
  todosSettle(b, null, 7, null);
  assert.equal(b.last, last, "not loaded: untouched");
  rows[0].state = "merged";
  assert.deepEqual(todosSettle(b, null, 8, rows), {changed: true, ready: [T]});
  const v = row(todosView(b), T);
  assert.deepEqual([v.waits, v.readyAt], [undefined, 8]);
  assert.equal(b.todos[0].blockedBy, undefined, "the entry is removed for good");
  rows[0].state = "open"; todosSettle(b, null, 9, rows);
  assert.equal(row(todosView(b), T).waits, undefined, "reopened after the merge: still ready");
});

test("todos settle: a row waiting on a to-do, an agent and a change is ready only when all three end", () => {
  const b = box(), agents = [agentRow("w1")], rows = [chg("s!41")];
  const A = todosAdd(b, {title: "A"}, 1).id;
  const T = todosAdd(b, {title: "T", blockedBy: [String(A), "agent:w1", "change:s!41"]}, 2, finder(agents), chFinder(rows)).id;
  todosAct(b, A, "done", 3); todosSettle(b, agents, 3, rows);
  agents[0].state = "done"; todosSettle(b, agents, 4, rows);
  assert.deepEqual(row(todosView(b), T).waits, [{change: "s!41", label: "!41"}]);
  rows[0].state = "merged"; todosSettle(b, agents, 5, rows);
  assert.equal(row(todosView(b), T).readyAt, 5);
});

test("todos change waits: --todo-list text ends · waits on change <id>; the 10-waits limit counts changes", () => {
  const b = box(), rows = Array.from({length: 11}, (_, k) => chg("s!" + k)), find = chFinder(rows);
  todosAdd(b, {title: "Review the limiter", blockedBy: ["change:s!1"]}, 1, () => null, find);
  assert.equal(todosText(todosView(b).todos), "#1 [for you] Review the limiter · waits on change s!1");
  rows[1].state = "closed"; todosSettle(b, null, 2, rows);
  assert.equal(todosText(todosView(b).todos), "#1 [for you] Review the limiter · waits on change s!1 (closed)");
  assert.equal(waitText({change: "x!2", label: "!2"}), "change x!2");
  assert.throws(() => todosAdd(b, {title: "many", blockedBy: rows.map(c => "change:" + c.id)}, 3, () => null, find), /at most 10/);
  assert.deepEqual(todoArgs(["--todo-add", "T", "--detail", "d", "--waits-on", "52,agent:x,change:shop-api!41"], "--todo-add").body.blockedBy, ["52", "agent:x", "change:shop-api!41"]);
});

// ---- the graph (#1980, plan "Graph view"): GET /v1/todos/graph
import {todosGraph} from "../bridge/todos.mjs";

test("todos graph: a chain, an agent, a change, a done blocker inside and outside days, an unknown wait kind", () => {
  const b = box(), D = 86400000, now = 30 * D;
  const ag = [{id: "w1", label: "Scroll fix", state: "running"}, {id: "w2", label: "Old builder", state: "stopped"}];
  const find = id => ag.find(a => a.id === id) || null;
  const A = todosAdd(b, {title: "Create the app record"}, 1).id;
  const B = todosAdd(b, {title: "Upload the build", kind: "for-claude", blockedBy: [String(A)]}, 2).id;
  const C = todosAdd(b, {title: "Test it", blockedBy: [String(B), "agent:w1"]}, 3, find).id;
  const old = todosAdd(b, {title: "Old step"}, 4).id, recent = todosAdd(b, {title: "Recent step"}, 5).id;
  const E = todosAdd(b, {title: "After both", kind: "open", blockedBy: [String(old), String(recent), "agent:w2"]}, 6, find).id;
  const F = todosAdd(b, {title: "After a merge", blockedBy: ["change:shop!41"]}, 7, find, id => ({id, state: "closed"})).id;
  const lone = todosAdd(b, {title: "Lone", app: "chat", order: 2}, 8).id;
  todosAct(b, old, "done", now - 10 * D); todosAct(b, recent, "done", now - D);
  b.todos.find(t => t.id === F).blockedBy.push({review: "R9", label: "Design review"});
  const g = todosGraph(b, ag, now);
  assert.equal(g.days, 7);
  assert.equal(g.last, b.last);
  const n = Object.fromEntries(g.nodes.map(x => [x.id, x]));
  assert.deepEqual(n["t" + A], {id: "t" + A, type: "todo", todo: A, kind: "for-you", title: "Create the app record", status: "ready"});
  assert.equal(n["t" + B].status, "blocked");
  assert.equal(n["t" + C].status, "blocked");
  assert.deepEqual(n["t" + recent], {id: "t" + recent, type: "todo", todo: recent, kind: "for-you", title: "Recent step", status: "done", doneAt: now - D});
  assert.equal(n["t" + old], undefined, "a blocker ticked past `days` is left out");
  assert.equal(n["t" + E].status, "blocked", "still waits on the stopped agent");
  assert.deepEqual(n["a:w1"], {id: "a:w1", type: "agent", agent: "w1", label: "Scroll fix", status: "running"});
  assert.deepEqual(n["a:w2"], {id: "a:w2", type: "agent", agent: "w2", label: "Old builder", status: "stopped", problem: "stopped"});
  assert.deepEqual(n["c:shop!41"], {id: "c:shop!41", type: "change", change: "shop!41", label: "!41", problem: "closed"}, "a change: its ref, never its title");
  assert.deepEqual(n["review:R9"], {id: "review:R9", type: "review", label: "Design review"}, "an unknown wait kind is still a node");
  assert.deepEqual([n["t" + lone].app, n["t" + lone].order], ["chat", 2]);
  const e = g.edges.map(x => [x.from, x.to, x.done || false, x.problem || ""]);
  assert.deepEqual(e, [
    ["t" + A, "t" + B, false, ""], ["t" + B, "t" + C, false, ""], ["a:w1", "t" + C, false, ""],
    ["t" + recent, "t" + E, true, ""], ["a:w2", "t" + E, false, "stopped"],
    ["c:shop!41", "t" + F, false, "closed"], ["review:R9", "t" + F, false, ""]]);
  assert.equal(g.nodes.filter(x => x.type === "todo" && x.status !== "done").length, 6, "every open row, lone ones too");
  assert.equal(todosGraph(b, ag, now, 30).nodes.some(x => x.id === "t" + old), true, "days widens the window");
  assert.equal(todosGraph(b, ag, now, 0).nodes.some(x => x.id === "t" + recent), false, "days 0: no done rows");
  assert.equal(todosGraph(b, ag, now, 5000).days, 90, "days at most 90");
  assert.equal(todosGraph(b, ag, now, "x").days, 7);
  assert.equal(todosGraph(b, null, now).nodes.find(x => x.id === "a:w1").status, undefined, "agents not loaded: no state");
  for (const blank of [" ", "", "  \t", null]) assert.equal(todosGraph(b, ag, now, blank).days, 7, `days ${JSON.stringify(blank)}: the default, not 0`);
  assert.equal(todosGraph(b, ag, now, " 30 ").days, 30, "days with spaces round it");
});

test("todos graph: a wait named twice draws one arrow; many waits stay one arrow each", () => {
  const b = box();
  const A = todosAdd(b, {title: "A"}, 1).id, B = todosAdd(b, {title: "B"}, 2).id;
  b.todos.find(t => t.id === B).blockedBy = [{todo: A}, {todo: A}, {agent: "w1"}, {agent: "w1"}];
  const g = todosGraph(b);
  assert.deepEqual(g.edges.map(x => [x.from, x.to]), [["t" + A, "t" + B], ["a:w1", "t" + B]]);
  const big = box();
  const ids = [];
  for (let i = 0; i < 60; i++) ids.push(todosAdd(big, {title: "r" + i}, i + 1).id);
  const last = big.todos.find(t => t.id === ids[59]);
  last.blockedBy = ids.slice(0, 59).flatMap(id => [{todo: id}, {todo: id}]);
  assert.equal(todosGraph(big).edges.length, 59);
});

test("todos graph: a hand-edited cycle and a gone target answer without hanging; no rows: empty", () => {
  assert.deepEqual(todosGraph(box()), {last: 0, days: 7, nodes: [], edges: []});
  const b = box();
  const A = todosAdd(b, {title: "A"}, 1).id, B = todosAdd(b, {title: "B", blockedBy: [String(A)]}, 2).id;
  b.todos.find(t => t.id === A).blockedBy = [{todo: B}, {todo: 99}];
  const g = todosGraph(b);
  assert.deepEqual(g.edges.map(x => [x.from, x.to]), [["t" + B, "t" + A], ["t" + A, "t" + B]]);
  assert.deepEqual(g.nodes.map(x => [x.id, x.status]), [["t" + A, "blocked"], ["t" + B, "blocked"]]);
});

test("bridge: GET /v1/todos/graph — nodes and edges from a real bridge; /v1/todos answers as before", async t => {
  const B = await startBridge(t);
  const H = {"content-type": "application/json"};
  const add = async body => (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: H, body: JSON.stringify({detail: "why + steps", ...body})})).json()).todo.id;
  assert.deepEqual(await (await fetch(B.base + "/v1/todos/graph")).json(), {last: 0, days: 7, nodes: [], edges: []});
  assert.equal((await fetch(B.base + "/v1/agents", {method: "POST", headers: H, body: JSON.stringify({id: "w9", event: "start", label: "Scroll fix"})})).status, 200);
  const A = await add({title: "Sign in"});
  const C = await add({title: "Test it", blockedBy: [String(A), "agent:w9"]});
  const before = await (await fetch(B.base + "/v1/todos")).text();
  const r = await fetch(B.base + "/v1/todos/graph?days=3");
  assert.equal(r.status, 200);
  const g = await r.json();
  assert.equal(g.days, 3);
  assert.deepEqual(g.nodes.map(x => [x.id, x.status]), [["t" + A, "ready"], ["t" + C, "blocked"], ["a:w9", "running"]]);
  assert.deepEqual(g.edges, [{from: "t" + A, to: "t" + C}, {from: "a:w9", to: "t" + C}]);
  assert.equal(await (await fetch(B.base + "/v1/todos")).text(), before, "the graph changes nothing /v1/todos serves");
  assert.equal((await fetch(B.base + "/v1/todos/graph", {method: "POST", headers: H, body: "{}"})).status, 404, "read only");
  await fetch(B.base + "/v1/todos/" + A + "/action", {method: "POST", headers: H, body: JSON.stringify({action: "done"})});
  const g2 = await (await fetch(B.base + "/v1/todos/graph")).json();
  assert.deepEqual(g2.edges, [{from: "t" + A, to: "t" + C, done: true}, {from: "a:w9", to: "t" + C}], "a ticked blocker stays, faded");
  assert.equal(g2.nodes.find(x => x.id === "t" + A).status, "done");
});

// ---- where it came from (#1999, #2000): every posted row stores `from`; for-you / for-claude rows need a detail
import {todoFrom, todoBranchChange, TODO_NO_DETAIL_MSG} from "../bridge/todos.mjs";
import {todoGitPlace} from "../bridge/server.mjs";
import {spawnSync} from "node:child_process";

test("todos from: every field checked by charset and length; an unknown agent is refused, a known one brings its label", () => {
  const find = id => id === "w1" || id === "aka-w1" ? {id: "w1", label: "  Scroll\nfix  "} : null;
  assert.deepEqual(todoFrom(undefined, {app: "chat", now: 5}), {app: "chat", at: 5});
  assert.deepEqual(todoFrom({}, {now: 5}), {app: "chat", at: 5}, "no app anywhere: the main one");
  assert.deepEqual(todoFrom({msg: "#69", agent: "aka-w1", app: "guitar", repo: "roundhouse", branch: "feat/todo-detail", worktree: "/Users/x/wt/cb-1", change: "roundhouse!7", url: "https://github.com/o/r/pull/7", commits: "abc1234, 0123456789abcdef0123456789abcdef01234567,abc1234", files: ["bridge/todos.mjs", "swift/Sources/BridgeChat/TodosPanel.swift"]}, {now: 9, findAgent: find}),
    {app: "guitar", at: 9, msg: 69, agent: "w1", label: "Scroll fix", repo: "roundhouse", branch: "feat/todo-detail", worktree: "/Users/x/wt/cb-1", change: "roundhouse!7", url: "https://github.com/o/r/pull/7", commits: ["abc1234", "0123456789abcdef0123456789abcdef01234567"], files: ["bridge/todos.mjs", "swift/Sources/BridgeChat/TodosPanel.swift"]});
  const bad = [{msg: "x"}, {msg: 0}, {agent: "nobody"}, {agent: "a b"}, {app: "a b"}, {repo: "-rf"}, {repo: "a b"}, {branch: "-x"}, {branch: "a..b"}, {branch: "x;rm"}, {branch: "$(id)"}, {branch: "a`b`"},
    {worktree: "relative/path"}, {worktree: "/a/../b"}, {worktree: "/a b"}, {change: "x y"}, {url: "javascript:alert(1)"}, {url: "https://a b"}, {url: "https://x/\"q"}, {commits: "xyz1234"}, {commits: "abc12"},
    {files: "a/../../etc/passwd"}, {files: "a b"}, {files: Array.from({length: 21}, (_, i) => "f" + i)}, {commits: Array.from({length: 11}, (_, i) => "abcdef" + i)}, {branch: "b".repeat(201)}];
  for (const f of bad) assert.throws(() => todoFrom(f, {findAgent: find}), e => e.code === 400, JSON.stringify(f).slice(0, 80));
});

test("todos posted: from always stored; for-you / for-claude need a detail or noDetail; a refusal burns no id", () => {
  const b = box(), P = {posted: true};
  assert.throws(() => todosAdd(b, {title: "Pick the change"}, 1, undefined, undefined, P), e => e.code === 400 && e.message.includes(TODO_NO_DETAIL_MSG));
  assert.throws(() => todosAdd(b, {title: "Owed", kind: "for-claude", detail: "  \n "}, 1, undefined, undefined, P), e => e.code === 400, "blank is no detail");
  assert.throws(() => todosAdd(b, {title: "x", detail: "d", from: {branch: "-x"}}, 1, undefined, undefined, P), e => e.code === 400);
  assert.deepEqual([b.next, b.last, b.todos.length], [0, 0, 0], "refused before anything moved");
  const a = todosAdd(b, {title: "Sign in", detail: "why + steps", app: "chat", from: {msg: 1999}}, 7, undefined, undefined, P);
  assert.deepEqual([a.id, a.from], [1, {app: "chat", at: 7, msg: 1999}]);
  const n = todosAdd(b, {title: "bare", noDetail: true}, 8, undefined, undefined, P);
  assert.deepEqual([n.noDetail, n.from], [true, {app: "chat", at: 8}]);
  assert.equal(todosAdd(b, {title: "A finding", kind: "result"}, 9, undefined, undefined, P).noDetail, undefined, "result and open need none");
  assert.equal(todosAdd(b, {title: "Which icon?", kind: "open"}, 9, undefined, undefined, P).detail, undefined);
  assert.equal(todosView(b).todos.find(t => t.id === 1).from.msg, 1999, "served as stored");
  assert.equal(todosAdd(b, {title: "old caller"}, 10).from, undefined, "without posted (the store's own tests): stored only when given");
});

test("todos from: a branch gets its change once one is upserted (settle); two candidates or another repo link none", () => {
  const b = box(), P = {posted: true};
  const t = todosAdd(b, {title: "Review it", detail: "d", from: {repo: "roundhouse", branch: "feat-x"}}, 1, undefined, undefined, P);
  assert.equal(todosNeedChanges(b), true, "an unlinked branch asks for changes.json");
  assert.equal(todosSettle(b, null, 2, [{id: "other!1", source: "feat-y", state: "open"}]).changed, false);
  const last = b.last;
  assert.equal(todosSettle(b, null, 3, [{id: "example-org/roundhouse#7", repo: "example-org/roundhouse", source: "feat-x", state: "open"}]).changed, true);
  assert.equal(t.from.change, "example-org/roundhouse#7"); assert.ok(t.rev > last, "a new rev: ?since sees it");
  assert.equal(todosNeedChanges(b), false);
  assert.equal(todoBranchChange({branch: "x"}, [{id: "a", source: "x"}, {id: "b", source: "x"}]), null, "two: never a guess");
  assert.equal(todoBranchChange({branch: "x", repo: "roundhouse"}, [{id: "a", repo: "o/other-app", source: "x"}]), null, "another repo");
  assert.equal(todoBranchChange({branch: "x", change: "c"}, [{id: "a", source: "x"}]), null, "a linked one stays");
});

test("todos CLI: --from-* and link flags; --no-detail; the worktree auto-fill; explicit flags win", () => {
  const ta = (argv, place = () => null) => todoArgsAt(argv, "--todo-add", place, "/cwd");
  assert.throws(() => ta(["--todo-add", "Pick the change"]), e => e.message.includes("add why it exists and the exact steps: --why"));
  assert.throws(() => ta(["--todo-add", "T", "--kind", "for-claude"]), /needs a detail/);
  assert.deepEqual(ta(["--todo-add", "T", "--no-detail"]).body, {title: "T", noDetail: true});
  assert.deepEqual(ta(["--todo-add", "T", "--kind", "result"]).body, {title: "T", kind: "result"});
  assert.deepEqual(ta(["--todo-add", "T", "--detail", "d", "--from-msg", "#1999", "--from-agent", "w1", "--repo", "r", "--branch", "b", "--change", "r!7", "--url", "https://x/7", "--commit", "abc1234,def5678", "--files", "a.mjs,b.mjs"]).body.from,
    {msg: "#1999", agent: "w1", repo: "r", branch: "b", change: "r!7", url: "https://x/7", commits: "abc1234,def5678", files: "a.mjs,b.mjs"});
  assert.throws(() => ta(["--todo-add", "T", "--detail", "d", "--branch"]), /--branch needs a value/);
  assert.throws(() => ta(["--todo-add", "T", "--detail", "d", "--from-msg", "--branch", "b"]), /--from-msg needs a value/);
  const calls = [], place = (dir, linked) => { calls.push([dir, linked]); return {repo: "cb", branch: "auto", worktree: dir === "/cwd" ? "/w/auto" : dir}; };
  assert.deepEqual(ta(["--todo-add", "T", "--detail", "d"], place).body.from, {repo: "cb", branch: "auto", worktree: "/w/auto"});
  assert.deepEqual(ta(["--todo-add", "T", "--detail", "d", "--branch", "mine"], place).body.from, {branch: "mine", repo: "cb", worktree: "/w/auto"}, "a given flag wins");
  assert.deepEqual(ta(["--todo-add", "T", "--detail", "d", "--worktree", "/w/given"], place).body.from, {worktree: "/w/given", repo: "cb", branch: "auto"});
  assert.deepEqual(calls.map(c => c[1]), [true, true, false], "the cwd counts only as a linked worktree; a named --worktree is read as given");
  assert.equal(ta(["--todo-add", "T", "--detail", "d"]).body.from, undefined, "outside a worktree: no from fields (the bridge adds app and at)");
});

// A real repo with one linked worktree, in a temp folder (git with an argument list; no shell).
function gitFixture() {
  const root = mkdtempSync(path.join(tmpdir(), "nr-todo-git-")), main = path.join(root, "my-repo"), wt = path.join(root, "wt-feat");
  const git = (cwd, ...a) => { const r = spawnSync("git", a, {cwd, encoding: "utf8"}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr); return r.stdout; };
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main"); git(main, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "--allow-empty", "-m", "one");
  git(main, "worktree", "add", "-q", "-b", "feat/detail", wt);
  return {root, main, wt: spawnSync("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], {cwd: wt, encoding: "utf8"}).stdout.trim()};
}

test("todos CLI: todoGitPlace reads a linked worktree's repo, branch and path; the main checkout counts only when named", t => {
  const g = gitFixture(); removeAfter(t, g.root);
  assert.deepEqual(todoGitPlace(g.wt, true), {repo: "my-repo", branch: "feat/detail", worktree: g.wt});
  assert.equal(todoGitPlace(g.main, true), null);
  assert.equal(todoGitPlace(g.main, false).branch, "main");
  assert.equal(todoGitPlace(g.root, true), null, "not a checkout");
});

test("bridge: --todo-add from an agent's worktree stores from; the bare title is refused (exit 2); --no-detail warns; a change for the branch links on GET", async t => {
  const B = await startBridge(t);
  const g = gitFixture(); removeAfter(t, g.root);
  const H = {"content-type": "application/json"};
  const get = async () => (await (await fetch(B.base + "/v1/todos")).json()).todos;
  const bare = await cliIn({cwd: g.wt}, B.port, "--todo-add", "Pick the change for the first rework MR run on #69");
  assert.equal(bare.code, 2); assert.match(bare.out, /add why it exists and the exact steps: --why/);
  assert.equal((await fetch(B.base + "/v1/todos", {method: "POST", headers: H, body: JSON.stringify({title: "bare", kind: "for-claude"})})).status, 400, "the route refuses it too");
  assert.equal((await fetch(B.base + "/v1/agents", {method: "POST", headers: H, body: JSON.stringify({id: "w9", event: "start", label: "Rework run"})})).status, 200);
  const ok = await cliIn({cwd: g.wt}, B.port, "--todo-add", "Pick the change", "--detail", "Why: run #69 made two. Steps: open both, pick one.", "--from-msg", "1999", "--from-agent", "w9", "--commit", "abc1234");
  assert.equal(ok.code, 0, ok.out);
  const warn = await cliIn({cwd: g.wt}, B.port, "--todo-add", "Bare on purpose", "--no-detail", "--app", "chat");
  assert.equal(warn.code, 0, warn.out); assert.match(warn.out, /warning: #2 has no detail/);
  let rows = await get();
  const r1 = rows.find(x => x.id === 1), r2 = rows.find(x => x.id === 2);
  assert.ok(r1.from.at > 0); delete r1.from.at;
  assert.deepEqual(r1.from, {app: "chat", msg: 1999, agent: "w9", label: "Rework run", repo: "my-repo", branch: "feat/detail", worktree: g.wt, commits: ["abc1234"]});
  assert.deepEqual([r2.noDetail, r2.from.app, r2.from.branch], [true, "chat", "feat/detail"]);
  assert.equal((await cliIn({cwd: g.main}, B.port, "--todo-add", "From main", "--kind", "result")).code, 0);
  assert.equal((await get()).find(x => x.id === 3).from.branch, undefined, "the main checkout's branch is not written");
  assert.equal((await fetch(B.base + "/v1/changes", {method: "POST", headers: H, body: JSON.stringify({changes: [{id: "my-repo!7", repo: "Org/my-repo", title: "Detail", source: "feat/detail", target: "main", state: "open"}]})})).status, 200);
  rows = await get();
  assert.deepEqual([1, 2].map(id => rows.find(x => x.id === id).from.change), ["my-repo!7", "my-repo!7"]);
});

test("todos: the change ids open to-dos wait on (the Changes filters' wait pin, #1998); todos.json readable = absent or parses", async () => {
  const {todosWaitedChanges, todosReadable} = await import("../bridge/todos.mjs"); // own import: the line above is shared with other work
  const box = {last: 0, next: 0, todos: []}, find = id => ({id, state: "open"});
  const a = todosAdd(box, {title: "a", blockedBy: ["change:x!1", "change:x!2"]}, 1000, () => null, find);
  todosAdd(box, {title: "b", blockedBy: ["change:x!2", "#" + a.id]}, 1000, () => null, find);
  const c = todosAdd(box, {title: "c", blockedBy: ["change:x!3"]}, 1000, () => null, find);
  todosAct(box, c.id, "done", 2000);
  assert.deepEqual([...todosWaitedChanges(box)].sort(), ["x!1", "x!2"], "a done row's kept waits do not count");
  const dir = mkdtempSync(path.join(tmpdir(), "nr-todos-readable-")), f = path.join(dir, "todos.json");
  assert.equal(todosReadable(f), true, "absent: nothing waits");
  writeFileSync(f, "{"); assert.equal(todosReadable(f), false, "there but does not parse: not loaded");
  writeFileSync(f, JSON.stringify({todos: 3})); assert.equal(todosReadable(f), false);
  writeFileSync(f, JSON.stringify({last: 0, next: 0, todos: []})); assert.equal(todosReadable(f), true);
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

// ---- should-fixes (code review of #1999)
test("should-fix 15: --worktree is shape-checked before git runs in it", () => {
  let ran = 0;
  const place = () => { ran++; return null; };
  for (const bad of ["relative/wt", "/a/../b", "/a/..", "/a b", "/a//b", "-x", "/x;rm"]) assert.throws(() => todoArgsAt(["--todo-add", "T", "--detail", "d", "--worktree", bad], "--todo-add", place), /--worktree takes an absolute path/, bad);
  assert.equal(ran, 0, "git never ran");
  todoArgsAt(["--todo-add", "T", "--detail", "d", "--worktree", "/Users/x/wt/cb-1"], "--todo-add", place);
  assert.equal(ran, 1);
});

test("should-fix 16, 17: from.change refuses a leading - and ..; from.url refuses a user name or password before the host", () => {
  for (const change of ["-rf", "-x#1", "a..b#2", "../x#3"]) assert.throws(() => todoFrom({change}), e => e.code === 400, change);
  assert.equal(todoFrom({change: "org/api#3"}).change, "org/api#3");
  for (const url of ["https://user@evil.example/x", "https://a:b@forge.example/o/r/pull/1", "http://github.com@evil.example/", "https://@evil.example/"]) assert.throws(() => todoFrom({url}), e => e.code === 400, url);
  assert.equal(todoFrom({url: "https://github.com/o/r/pull/7?by=@me#x@y"}).url, "https://github.com/o/r/pull/7?by=@me#x@y", "an @ after the host is fine");
});

test("should-fix 10 (twin): a branch's change for a to-do is the open one when a merged one had the same branch", () => {
  const rows = [{id: "r#1", source: "feat", state: "merged", repo: "r"}, {id: "r#2", source: "feat", state: "open", repo: "r"}];
  assert.equal(todoBranchChange({branch: "feat"}, rows).id, "r#2");
  assert.equal(todoBranchChange({branch: "feat"}, [rows[0]]).id, "r#1", "only a merged one: that one");
  assert.equal(todoBranchChange({branch: "feat"}, [...rows, {id: "r#3", source: "feat", state: "draft", repo: "r"}]), null, "two open: none");
});

// ---- closes-on (#2012): what finishes a row, ticked by the settle loop; no check:<command>, on purpose
import {parseClosesOn, todosClosingChanges, closeText} from "../bridge/todos.mjs";
import {testPort} from "./helpers/port.mjs";

test("todos closes-on: parse change:<id>:merged|closed|ended (owner-qualified ids too) and agent:<id>[:done]; check:<cmd> refused; bad entries refused", () => {
  assert.deepEqual(parseClosesOn("change:org/repo#3:merged, change:shop-api!41:closed,change:x!1,agent:w9:done,agent:a:b"),
    [{change: "org/repo#3", when: "merged"}, {change: "shop-api!41", when: "closed"}, {change: "x!1", when: "merged"}, {agent: "w9"}, {agent: "a:b"}]);
  assert.deepEqual(parseClosesOn(["agent:w9"]), [{agent: "w9"}]);
  assert.deepEqual(parseClosesOn("change:shop!68:ended"), [{change: "shop!68", when: "ended"}]);
  assert.throws(() => parseClosesOn("change:shop!68:gone"), e => e.code === 400, "an unknown state is no id");
  for (const bad of ["check:true", "CHECK:echo hi", "check:\"rm -rf /\""]) assert.throws(() => parseClosesOn(bad), e => e.code === 400 && /not supported, on purpose/.test(e.message) && /run code on this Mac/.test(e.message));
  assert.throws(() => parseClosesOn("change:org/repo#3,check:true"), /not supported/, "one check in a list refuses the list");
  for (const bad of ["52", "#52", "todo:1", "change:", "change:a b", "agent:", "agent:$(x)", "shell:ls"]) assert.throws(() => parseClosesOn(bad), e => e.code === 400, bad);
  assert.throws(() => parseClosesOn(""), /closes on what/);
});

test("todos closes-on: add, block and the closes action store it; unknown refused; served on open rows; text says closes when", () => {
  const b = box(), ch = [chg("org/repo#3"), chg("shop!4", "closed")], ag = [{id: "w9", label: "Scroll fix", state: "running"}];
  const fa = id => ag.find(a => a.id === id) || null, fc = chFinder(ch);
  const t = todosAdd(b, {title: "Release dev-skills", closesOn: "change:org/repo#3:merged,agent:w9:done"}, 1, fa, fc);
  assert.deepEqual(t.closesOn, [{change: "org/repo#3", label: "#3", when: "merged"}, {agent: "w9", label: "Scroll fix", last: "running"}]);
  assert.deepEqual(todosRow(b, t.id).closesOn, [{change: "org/repo#3", label: "#3", when: "merged"}, {agent: "w9", label: "Scroll fix"}], "the agent's last state is never served");
  assert.throws(() => todosAdd(b, {title: "x", closesOn: ["change:nope!1"]}, 1, fa, fc), /no change nope!1/);
  assert.throws(() => todosAdd(b, {title: "x", closesOn: ["agent:ghost"]}, 1, fa, fc), /no agent ghost/);
  assert.throws(() => todosAdd(b, {title: "x", closesOn: ["check:true"]}, 1, fa, fc), /not supported/);
  assert.equal(b.todos.length, 1, "a refusal adds nothing");
  const plain = todosAdd(b, {title: "Plain"}, 2);
  assert.equal("closesOn" in todosRow(b, plain.id), false, "a row without it is served as before");
  assert.equal(todosAct(b, plain.id, "block", 3, {closesOn: ["change:shop!4:closed"]}, fa, fc).changed, true, "block with only --closes-on");
  assert.deepEqual(b.todos.find(x => x.id === plain.id).closesOn, [{change: "shop!4", label: "!4", when: "closed"}]);
  assert.equal(b.todos.find(x => x.id === plain.id).blockedBy, undefined, "closes-on is not a wait");
  assert.equal(todosAct(b, plain.id, "block", 4, {closesOn: ["change:shop!4:closed"]}, fa, fc).changed, false, "a duplicate changes nothing");
  assert.equal(todosAct(b, plain.id, "closes", 5, {closesOn: ["agent:w9"]}, fa, fc).changed, true, "closes replaces the list");
  assert.deepEqual(b.todos.find(x => x.id === plain.id).closesOn.map(c => c.agent), ["w9"]);
  assert.equal(todosAct(b, plain.id, "closes", 6, {closesOn: "none"}, fa, fc).changed, true);
  assert.equal(b.todos.find(x => x.id === plain.id).closesOn, undefined, "none clears it");
  assert.throws(() => todosAct(b, plain.id, "closes", 7, {closesOn: "check:ls"}, fa, fc), /not supported/);
  assert.deepEqual([...todosClosingChanges(b)], ["org/repo#3"]);
  assert.match(todosText(todosView(b).todos), /#1 \[for you\] Release dev-skills · closes when change org\/repo#3 merged or agent "Scroll fix" done/);
  assert.equal(closeText({change: "shop!4", when: "closed"}), "change shop!4 closed unmerged");
  assert.equal(closeText({change: "shop!4", when: "ended"}), "change shop!4 ends");
  assert.equal(todosNeedAgents(b), true); assert.equal(todosNeedChanges(b), true);
});

test("todos closes-on settle: a merged change ticks it (doneBy auto, a note), frees its waiters, and undo does not re-tick", () => {
  const b = box(), ch = [chg("org/repo#3")], fc = chFinder(ch), fa = () => null;
  const t = todosAdd(b, {title: "Release", kind: "for-claude", closesOn: "change:org/repo#3:merged"}, 1, fa, fc);
  const w = todosAdd(b, {title: "Then test", blockedBy: [String(t.id)]}, 1, fa, fc);
  assert.deepEqual(todosSettle(b, null, 2, ch), {changed: false, ready: []}, "open: nothing");
  ch[0].state = "closed";
  assert.deepEqual(todosSettle(b, null, 3, ch), {changed: false, ready: []}, "closed is not merged");
  ch[0].state = "merged";
  assert.deepEqual(todosSettle(b, null, 4, ch), {changed: true, ready: [w.id], closed: [t.id]}, "ticked, and its waiter ready in the same settle");
  const row = b.todos.find(x => x.id === t.id);
  assert.deepEqual([row.done, row.doneAt, row.doneBy, row.doneNote], [true, 4, "auto", "closed by change org/repo#3 merged"]);
  assert.deepEqual([todosRow(b, t.id).doneBy, todosRow(b, t.id).doneNote, "closesOn" in todosRow(b, t.id)], ["auto", "closed by change org/repo#3 merged", false]);
  assert.match(todosText(todosView(b).todos, {all: true}), /\[done\] \[for Claude\] Release · closed by change org\/repo#3 merged/);
  assert.equal(todosAct(b, t.id, "undo", 5, {}, fa, fc).changed, true);
  assert.deepEqual([row.done, row.doneBy, row.doneNote, row.closesOn], [false, undefined, undefined, undefined], "undo: the met condition goes");
  assert.deepEqual(todosSettle(b, null, 6, ch).closed, undefined, "an un-tick stays un-ticked");
  assert.equal(row.done, false);
});

test("todos closes-on settle: change:<id>:closed only on closed, :ended on merged or closed (issue #52); a swept tombstone counts under 24 h only; a missing change does nothing", () => {
  const mk = (when, state) => { const b = box(); todosAdd(b, {title: "x", kind: "open", closesOn: ["change:o/r#1:" + when]}, 1, () => null, () => chg("o/r#1")); return todosSettle(b, null, 9, [chg("o/r#1", state)]).closed; };
  assert.deepEqual([mk("closed", "closed"), mk("closed", "merged"), mk("merged", "closed"), mk("closed", "open")], [[1], undefined, undefined, undefined]);
  assert.deepEqual([mk("ended", "closed"), mk("ended", "merged"), mk("ended", "open"), mk("ended", "draft")], [[1], [1], undefined, undefined]);
  const b = box(); todosAdd(b, {title: "x", kind: "open", closesOn: ["change:o/r#1:merged"]}, 1, () => null, () => chg("o/r#1"));
  const H = 3600000;
  assert.equal(todosSettle(b, null, 30 * H, [], [{row: chg("o/r#1", "merged"), at: 30 * H - 25 * H}]).closed, undefined, "a tombstone past 24 h: nothing");
  assert.equal(todosSettle(b, null, 30 * H, []).closed, undefined, "gone with no tombstone: nothing");
  assert.equal(todosSettle(b, null, 30 * H, null, [{row: chg("o/r#1", "merged"), at: 30 * H}]).closed, undefined, "changes not loaded: nothing");
  assert.deepEqual(todosSettle(b, null, 30 * H, [], [{row: chg("o/r#1", "merged"), at: 30 * H - H}]).closed, [1], "swept an hour ago: it counts");
  assert.equal(b.todos[0].doneNote, "closed by change o/r#1 merged");
});

test("todos closes-on settle: agent done ticks it; a trimmed agent counts only when last seen done; never a row already ticked or deleted", () => {
  const ag = [{id: "w9", label: "Scroll fix", state: "running"}], fa = id => ag.find(a => a.id === id || a.aka === id) || null;
  const b = box();
  const t = todosAdd(b, {title: "Ship the scroll fix", closesOn: ["agent:w9:done"]}, 1, fa);
  assert.deepEqual(todosSettle(b, ag, 2), {changed: false, ready: []});
  assert.deepEqual(todosSettle(b, null, 2), {changed: false, ready: []}, "agents not loaded: nothing");
  ag[0].state = "waiting";
  assert.deepEqual(todosSettle(b, ag, 3), {changed: true, ready: []}, "the last state is kept (saved, no rev)");
  assert.equal(b.todos[0].closesOn[0].last, "waiting");
  assert.equal(todosSettle(b, [], 4).closed, undefined, "trimmed while live: nothing");
  ag[0].state = "done";
  assert.deepEqual(todosSettle(b, ag, 5).closed, [t.id]);
  assert.deepEqual([b.todos[0].doneBy, b.todos[0].doneNote], ["auto", "closed by agent Scroll fix done"]);
  // trimmed after it was last seen done
  const b2 = box(), ag2 = [{id: "z1", label: "Z", state: "done"}];
  todosAdd(b2, {title: "z", kind: "open", closesOn: ["agent:z1"]}, 1, id => ag2.find(a => a.id === id) || null);
  assert.deepEqual(todosSettle(b2, [], 2).closed, [1], "gone from agents.json, last seen done");
  // already ticked by hand, then deleted: never touched
  const b3 = box(), ag3 = [{id: "q", state: "running"}], fq = id => ag3.find(a => a.id === id) || null;
  const h = todosAdd(b3, {title: "hand", kind: "open", closesOn: ["agent:q"]}, 1, fq), d = todosAdd(b3, {title: "del", kind: "open", closesOn: ["agent:q"]}, 1, fq);
  todosAct(b3, h.id, "done", 2); todosAct(b3, d.id, "delete", 2);
  ag3[0].state = "done";
  assert.deepEqual(todosSettle(b3, ag3, 3), {changed: false, ready: []});
  const hr = b3.todos.find(x => x.id === h.id);
  assert.deepEqual([hr.doneAt, hr.doneBy, b3.todos.length], [2, undefined, 1], "his tick stands as his; the deleted row stays deleted");
});

test("todos closes-on: --closes-on on --todo-add and --todo-block; --todo-closes-on <id> <list>|none", () => {
  assert.deepEqual(todoArgs(["--todo-add", "Release", "--kind", "open", "--closes-on", "change:org/repo#3:merged, agent:w9:done"], "--todo-add").body.closesOn, ["change:org/repo#3:merged", "agent:w9:done"]);
  assert.deepEqual(todoArgs(["--todo-block", "3", "--closes-on", "agent:w9:done"], "--todo-block"), {method: "POST", path: "/v1/todos/3/action", body: {action: "block", closesOn: ["agent:w9:done"]}});
  assert.deepEqual(todoArgs(["--todo-block", "3", "--waits-on", "2", "--closes-on", "agent:w9"], "--todo-block").body, {action: "block", waitsOn: ["2"], closesOn: ["agent:w9"]});
  assert.throws(() => todoArgs(["--todo-block", "3"], "--todo-block"), /--waits-on or --closes-on/);
  assert.deepEqual(todoArgs(["--todo-closes-on", "#3", "change:x!1:closed,agent:w9"], "--todo-closes-on"), {method: "POST", path: "/v1/todos/3/action", body: {action: "closes", closesOn: ["change:x!1:closed", "agent:w9"]}});
  assert.deepEqual(todoArgs(["--todo-closes-on", "3", "none"], "--todo-closes-on").body, {action: "closes", closesOn: "none"});
  assert.throws(() => todoArgs(["--todo-closes-on", "3"], "--todo-closes-on"), /needs the list or none/);
  assert.throws(() => todoArgs(["--todo-add", "x", "--closes-on"], "--todo-add"), /--closes-on needs a value/); // the command table refuses a flag with no value (bridge/cli.mjs)
  assert.throws(() => todoArgs(["--todo-add", "x", "--closes-on", ","], "--todo-add"), /--closes-on takes a list/);
});

test("bridge: closes-on (#2012) — the CLI sets it; an agent done and a merged change tick rows on GET; check: is 400; closes is this Mac only", async t => {
  const B = await startBridge(t);
  const H = {"content-type": "application/json"}, TAILNET = {...H, "tailscale-user-login": "someone@example.test"};
  const get = async () => (await (await fetch(B.base + "/v1/todos")).json()).todos;
  assert.equal((await fetch(B.base + "/v1/agents", {method: "POST", headers: H, body: JSON.stringify({id: "w9", event: "start", label: "Scroll fix"})})).status, 200);
  assert.equal((await fetch(B.base + "/v1/changes", {method: "POST", headers: H, body: JSON.stringify({id: "org/repo#3", title: "Release", state: "open"})})).status, 200);
  const a = await cli(B.port, "--todo-add", "Ship the scroll fix", "--kind", "for-claude", "--detail", "why + steps", "--closes-on", "agent:w9:done");
  assert.equal(a.code, 0, a.out); assert.match(a.out, /to-do #1 added: Ship the scroll fix · closes when agent "Scroll fix" done/);
  const c = await cli(B.port, "--todo-add", "Release dev-skills", "--kind", "open", "--closes-on", "change:org/repo#3:merged");
  assert.equal(c.code, 0, c.out);
  const chk = await cli(B.port, "--todo-add", "Bad", "--kind", "open", "--closes-on", "check:true");
  assert.notEqual(chk.code, 0); assert.match(chk.out, /not supported, on purpose/);
  const post = await fetch(B.base + "/v1/todos", {method: "POST", headers: H, body: JSON.stringify({title: "Bad", kind: "open", closesOn: ["check:touch /tmp/x"]})});
  assert.equal(post.status, 400); assert.match((await post.json()).error.message, /never runs a stored command/);
  assert.equal((await fetch(B.base + "/v1/todos/2/action", {method: "POST", headers: H, body: JSON.stringify({action: "closes", closesOn: "check:ls"})})).status, 400);
  assert.equal((await fetch(B.base + "/v1/todos/2/action", {method: "POST", headers: TAILNET, body: JSON.stringify({action: "closes", closesOn: "none"})})).status, 403, "the apps cannot set it");
  let rows = await get();
  assert.deepEqual(rows.find(x => x.id === 1).closesOn, [{agent: "w9", label: "Scroll fix"}]);
  assert.deepEqual(rows.find(x => x.id === 2).closesOn, [{change: "org/repo#3", label: "#3", when: "merged"}]);
  assert.equal(rows.length, 2, "the refused adds stored nothing");
  assert.equal((await fetch(B.base + "/v1/agents", {method: "POST", headers: H, body: JSON.stringify({id: "w9", event: "done", state: "done"})})).status, 200);
  rows = await get();
  assert.deepEqual([rows.find(x => x.id === 1).done, rows.find(x => x.id === 1).doneBy, rows.find(x => x.id === 1).doneNote], [true, "auto", "closed by agent Scroll fix done"]);
  assert.equal((await fetch(B.base + "/v1/changes", {method: "POST", headers: H, body: JSON.stringify({id: "org/repo#3", title: "Release", state: "merged"})})).status, 200);
  const r2 = JSON.parse(readFileSync(path.join(B.jobs, "state", "todos.json"), "utf8")).todos.find(x => x.id === 2);
  assert.deepEqual([r2.done, r2.doneBy, r2.doneNote], [true, "auto", "closed by change org/repo#3 merged"], "ticked in the change write's own request");
  const undo = await cli(B.port, "--todo-undo", "2");
  assert.match(undo.out, /to-do #2: open/);
  assert.equal((await get()).find(x => x.id === 2).done, false, "the un-tick stands");
  const set = await cli(B.port, "--todo-closes-on", "2", "none");
  assert.equal(set.code, 0, set.out); assert.match(set.out, /to-do #2: closes on nothing/);
});

test("todos closes-on (code review): undo of a row the bridge ticked drops every condition, so a second one never re-ticks it; undo of a hand tick keeps the ones not met", () => {
  const b = box(), ch = [chg("org/repo#3")], fc = chFinder(ch), ag = [{id: "w1", state: "running", label: "Fix"}], fa = id => ag.find(x => x.id === id) || null;
  const t = todosAdd(b, {title: "Release", kind: "for-claude", closesOn: ["change:org/repo#3:merged", "agent:w1:done"]}, 1, fa, fc);
  const row = b.todos.find(x => x.id === t.id);
  todosAct(b, t.id, "done", 2, {}, fa, fc);
  todosAct(b, t.id, "undo", 3, {}, fa, fc);
  assert.equal(row.closesOn.length, 2, "his own tick undone: both conditions stay (neither holds)");
  ch[0].state = "merged";
  assert.deepEqual(todosSettle(b, ag, 4, ch).closed, [t.id]);
  assert.equal(todosAct(b, t.id, "undo", 5, {}, fa, fc).changed, true);
  assert.deepEqual([row.done, row.doneBy, row.closesOn], [false, undefined, undefined], "the automatic tick overruled: the agent condition goes too");
  ag[0].state = "done";
  assert.deepEqual(todosSettle(b, ag, 6, ch), {changed: false, ready: []}, "the agent finishing later ticks nothing");
  assert.equal(row.done, false);
  assert.equal("closesOn" in todosRow(b, t.id), false);
});

test("todoFacts (plan item 10): kind, priority, status, waits and worker from a served row, each one short line", () => {
  assert.equal(todoFacts(null), null);
  assert.deepEqual(todoFacts({id: 1, kind: "for-you", done: false}), {kind: "for-you", priority: "normal", status: "open"});
  assert.deepEqual(todoFacts({id: 2, kind: "result", done: true, priority: "low"}), {kind: "result", priority: "low", status: "done"});
  assert.deepEqual(todoFacts({id: 3, kind: "for-claude", priority: "high", stage: "started", work: {agent: "a-77", label: "Fix\nthe   piano", st: "merge"}}),
    {kind: "for-claude", priority: "high", status: "started", worker: {agent: "a-77", label: "Fix the piano", st: "merge"}});
  assert.deepEqual(todoFacts({id: 4, kind: "for-claude", work: {agent: "a-5", label: "a-5", st: "failed"}}).status, "open", "a failed worker: back to open, the worker's st says why");
  const waits = [{todo: 1, title: "x"}, {agent: "a-9", label: "Build " + "y".repeat(100), problem: "failed"}, {change: "cb!1", label: "!1", problem: "closed"}, {todo: 5}, {todo: 6}, {todo: 7}, {todo: 8}];
  const f = todoFacts({id: 9, kind: "for-you", priority: "bogus", waits});
  assert.equal(f.status, "blocked"); assert.equal(f.priority, "normal");
  assert.equal(f.waits.length, 6); assert.equal(f.waits[0], "to-do #1"); assert.equal(f.waits[2], "change !1 (closed)"); assert.equal(f.waits[5], "2 more");
  assert.match(f.waits[1], /^agent Build y+\u2026 \(failed\)$/); assert.ok(f.waits[1].length < 90, "a label is cut at 60 characters");
  assert.ok(JSON.stringify(f).length < 600);
});

test("a state file written before the rename (kind for-josh) still loads, as for-you", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-oldkind-"));
  try {
    const f = path.join(dir, "todos.json");
    writeFileSync(f, JSON.stringify({last: 2, next: 0, todos: [{id: 1, title: "old", kind: "for-josh", created: 1, done: false}, {id: 2, title: "new", kind: "for-you", created: 2, done: false}]}));
    assert.deepEqual(todosLoad(f).todos.map(t => t.kind), ["for-you", "for-you"]);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
