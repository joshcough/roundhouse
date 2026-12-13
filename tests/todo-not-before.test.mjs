// tests/todo-not-before.test.mjs — a to-do that waits until a set time (to-do #211): `notBefore` on the row. While it is
// ahead the row is not ready anywhere (todoWaits, the one answer): not in the view's ready rows or counts, not in
// --todo-list --ready, not in the queue's ready rows, so the hourly reminder says nothing. Once the clock passes it, the
// settle marks it ready (readyAt, TODO READY) and the queue picks it up. Every clock here is injected.
import test from "node:test";
import assert from "node:assert/strict";
import {todosAdd, todosAct, todosView, todosSettle, todosText, todosGraph, todoWaits, todoReady, todosForYouCount, parseNotBefore, notBeforeText, waitsLine} from "../bridge/todos.mjs";
import {queueReadyRows, queueStep} from "../bridge/queue.mjs";
import {todoArgs as todoArgsAt} from "../bridge/server.mjs";
import {cliParse} from "../bridge/cli.mjs";

const H = 3600e3, NOW = Date.UTC(2026, 11, 13, 12, 0);
const todoArgs = (argv, cmd) => todoArgsAt(argv, cmd, () => null, "/");
const box0 = () => ({last: 0, next: 0, todos: []});
const add = (box, more = {}, now = NOW) => todosAdd(box, {title: "Check the bridge", detail: "why", kind: "for-claude", ...more}, now);

test("parseNotBefore: spans count from the clock, ISO times and dates are read, none clears; past, garbage and over a year are refused", () => {
  assert.equal(parseNotBefore("48h", NOW), NOW + 48 * H);
  assert.equal(parseNotBefore("30m", NOW), NOW + 30 * 60e3);
  assert.equal(parseNotBefore(" 2d ", NOW), NOW + 48 * H);
  assert.equal(parseNotBefore("1w", NOW), NOW + 7 * 24 * H);
  assert.equal(parseNotBefore("2026-12-14T21:00:00Z", NOW), Date.UTC(2026, 11, 14, 21, 0));
  assert.equal(parseNotBefore("2026-12-14T21:00", NOW), new Date(2026, 11, 14, 21, 0).getTime(), "no zone: local time");
  assert.equal(parseNotBefore("2026-12-14 21:00", NOW), new Date(2026, 11, 14, 21, 0).getTime());
  assert.equal(parseNotBefore("2026-12-15", NOW), new Date(2026, 11, 15).getTime(), "a bare date: local midnight");
  assert.equal(parseNotBefore(NOW + H, NOW), NOW + H, "epoch ms");
  for (const none of [null, undefined, "", "none", "NONE"]) assert.equal(parseNotBefore(none, NOW), 0);
  for (const bad of ["tomorrow", "48", "h", "2026-13-45T99:99", "--kind"]) assert.throws(() => parseNotBefore(bad, NOW), e => e.code === 400, bad);
  assert.throws(() => parseNotBefore("2026-12-01T10:00Z", NOW), /not in the future/);
  assert.throws(() => parseNotBefore("400d", NOW), /more than a year/);
});

test("a row whose not-before is ahead is not ready anywhere; after the time it is, with no other change", () => {
  const box = box0();
  const t = add(box, {notBefore: "2026-12-14T21:00:00Z"});
  const free = add(box, {title: "Other"});
  const at = Date.UTC(2026, 11, 14, 21, 0);
  assert.equal(t.notBefore, at);
  // before
  assert.deepEqual(todoWaits(box, t, null, NOW), [{notBefore: at}]);
  assert.equal(todoReady(box, t, null, NOW), false);
  assert.deepEqual(queueReadyRows(box, NOW).map(x => x.id), [free.id]);
  const v = todosView(box, null, {now: NOW}), row = v.todos.find(x => x.id === t.id);
  assert.equal(row.blocked, true);
  assert.equal(row.notBefore, at);
  assert.deepEqual(row.waits, [{notBefore: at, label: "from " + notBeforeText(at, NOW)}]);
  assert.deepEqual(row.chips, [{kind: "time", id: String(at), role: "from", text: "from " + notBeforeText(at, NOW), tone: "plain"}]);
  assert.equal(v.counts.forClaude, 1, "only the free row counts");
  assert.equal(todosText(v.todos, {ready: true}).includes("#" + t.id + " "), false, "--todo-list --ready leaves it out");
  assert.match(todosText(v.todos), new RegExp("#" + t.id + " .* · not before "));
  assert.equal(todosGraph(box, null, NOW).nodes.find(n => n.todo === t.id).status, "blocked");
  // after
  const later = at + 1;
  assert.deepEqual(todoWaits(box, t, null, later), []);
  assert.equal(todoReady(box, t, null, later), true);
  assert.deepEqual(queueReadyRows(box, later).map(x => x.id).sort(), [t.id, free.id].sort());
  const v2 = todosView(box, null, {now: later}), row2 = v2.todos.find(x => x.id === t.id);
  assert.equal(row2.blocked, false);
  assert.equal(row2.notBefore, undefined);
  assert.equal(row2.chips, undefined);
  assert.equal(v2.counts.forClaude, 2);
  assert.equal(todosText(v2.todos, {ready: true}).includes("#" + t.id + " "), true);
});

test("the settle marks it ready when the time passes (readyAt, the TODO READY id), never before", () => {
  const box = box0();
  const t = add(box, {notBefore: "2h"});
  assert.equal(t.blk, true);
  const before = todosSettle(box, null, NOW + H);
  assert.deepEqual(before.ready, []);
  assert.equal(t.readyAt, undefined);
  const after = todosSettle(box, null, NOW + 2 * H + 1);
  assert.deepEqual(after.ready, [t.id]);
  assert.equal(t.readyAt, NOW + 2 * H + 1);
  assert.deepEqual(todosSettle(box, null, NOW + 3 * H).ready, [], "once");
});

test("a for-you row waiting on a time is not on the badge until then", () => {
  const box = box0();
  todosAdd(box, {title: "Plug in the iPad", detail: "why", notBefore: "1h"}, NOW);
  assert.equal(todosForYouCount(box, NOW), 0);
  assert.equal(todosForYouCount(box, NOW + H + 1), 1);
});

test("the action notbefore sets, moves and clears the time; a done row and a bad time are refused", () => {
  const box = box0();
  const t = add(box);
  assert.equal(todosAct(box, t.id, "notbefore", NOW, {notBefore: "3h"}).changed, true);
  assert.equal(t.notBefore, NOW + 3 * H);
  assert.equal(todoReady(box, t, null, NOW), false);
  assert.equal(todosAct(box, t.id, "notbefore", NOW, {notBefore: NOW + 3 * H}).changed, false, "the same time again");
  assert.throws(() => todosAct(box, t.id, "notbefore", NOW, {notBefore: "yesterday"}), e => e.code === 400);
  assert.equal(todosAct(box, t.id, "notbefore", NOW, {notBefore: "none"}).changed, true);
  assert.equal(t.notBefore, undefined);
  assert.deepEqual(todosSettle(box, null, NOW).ready, [t.id], "cleared: ready at once (TODO READY)");
  todosAct(box, t.id, "done", NOW);
  assert.throws(() => todosAct(box, t.id, "notbefore", NOW, {notBefore: "1h"}), /is done/);
  assert.throws(() => todosAdd(box0(), {title: "x", detail: "d", kind: "for-claude", notBefore: "2020-01-01T00:00Z"}, NOW), /not in the future/);
});

test("unblock with no list (the apps' Move to ready) drops the start time too; one naming waits leaves it", () => {
  const box = box0();
  const t = add(box, {notBefore: "5h"});
  assert.equal(todosAct(box, t.id, "unblock", NOW, {waitsOn: ["9"]}).changed, false);
  assert.equal(t.notBefore, NOW + 5 * H);
  assert.equal(todosAct(box, t.id, "unblock", NOW).changed, true);
  assert.equal(t.notBefore, undefined);
  assert.equal(todoReady(box, t, null, NOW), true);
});

test("the queue reminder skips a row that is not yet ready, and fires once its time has passed", () => {
  const box = box0();
  add(box, {notBefore: "48h"});
  const st = {prev: null, idleSince: null, readySince: null, lastAt: 0};
  const step = now => queueStep(st, {running: 0, ready: queueReadyRows(box, now).length, now, remindMs: H});
  for (let h = 0; h <= 47; h++) assert.equal(step(NOW + h * H), "", "hour " + h + ": nothing ready, no reminder");
  assert.equal(step(NOW + 48 * H + 1), "", "it just turned ready: TODO READY's job");
  assert.equal(step(NOW + 49 * H + 2), "remind", "an hour later, still waiting: the reminder");
});

test("CLI: --todo-add --not-before and --todo-not-before parse, check the time and send it as typed", () => {
  const soon = new Date(Date.now() + 5 * 24 * H).toISOString().slice(0, 16); // the CLI checks against the real clock
  assert.equal(todoArgs(["--todo-add", "T", "--detail", "d", "--kind", "for-claude", "--not-before", "48h"], "--todo-add").body.notBefore, "48h");
  assert.equal(todoArgs(["--todo-add", "T", "--not-before", soon, "--detail", "d"], "--todo-add").body.notBefore, soon);
  assert.equal(todoArgs(["--todo-add", "T", "--detail", "d"], "--todo-add").body.notBefore, undefined);
  assert.throws(() => todoArgs(["--todo-add", "T", "--detail", "d", "--not-before", "soon"], "--todo-add"), /--not-before/);
  assert.deepEqual(todoArgs(["--todo-not-before", "7", soon], "--todo-not-before"), {method: "POST", path: "/v1/todos/7/action", body: {action: "notbefore", notBefore: soon}});
  assert.deepEqual(todoArgs(["--todo-not-before", "#7", "none"], "--todo-not-before").body, {action: "notbefore", notBefore: "none"});
  assert.throws(() => todoArgs(["--todo-not-before", "7", "2000-01-01T00:00"], "--todo-not-before"), /not in the future/);
  assert.throws(() => cliParse(["--todo-not-before", "7"]), /needs the time or none/);
  assert.equal(cliParse(["--todo-add", "T", "--not-before", "2h"]).get("--not-before"), "2h");
  assert.equal(waitsLine([{todo: 3}, {notBefore: NOW}]), " · waits on #3 · not before " + notBeforeText(NOW));
});
