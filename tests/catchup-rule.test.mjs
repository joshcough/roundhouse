// tests/catchup-rule.test.mjs — the Catch up rule (to-do #150, bridge/catchup.mjs): only rows worth his time go to Catch up;
// the rest are recorded, born seen. The rule as a table, the store using it, the daily digest, --attention on the CLI,
// and the one-off backlog script (tools/catchup-migrate.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {catchUpReason, catchUpDigest, parseAttention, CATCH_UP_REASONS} from "../bridge/catchup.mjs";
import {todosAdd, todosAct} from "../bridge/todos.mjs";
import {todoArgs as todoArgsAt} from "../bridge/server.mjs";
import {catchUpPlan, catchUpApply, catchUpRevert} from "../tools/catchup-migrate.mjs";

const todoArgs = (argv, cmd) => todoArgsAt(argv, cmd, () => null, "/");
const done = o => ({id: 1, title: "t", kind: "for-claude", done: true, doneAt: 1, ...o});

test("catchUpReason: the table", () => {
  const rows = [
    // [what, row, why]
    ["open row", {kind: "for-you", done: false}, ""],
    ["his hand tick", done({kind: "for-you"}), ""],
    ["his answer", done({kind: "for-you", source: "question", doneBy: "source", outcome: "answered"}), ""],
    ["Claude ticks its own work", done({doneBy: "claude"}), ""],
    ["own work closed by its change", done({doneBy: "auto", doneNote: "closed by change o/r#1 merged"}), ""],
    ["open-kind row ticked by Claude", done({kind: "open", doneBy: "claude"}), ""],
    ["result", done({kind: "result", doneBy: "claude"}), ""],
    ["CI green again", done({source: "ci", doneBy: "source"}), ""],
    ["issue closed at source", done({kind: "for-you", source: "issue", doneBy: "source"}), ""],
    ["plan line ticked", done({kind: "for-you", source: "plan", doneBy: "source"}), ""],
    ["question timed out on its default", done({kind: "for-you", source: "question", doneBy: "source", outcome: "timed out"}), ""],
    ["question Claude decided", done({kind: "for-you", source: "question", doneBy: "source", outcome: "decided by Claude"}), ""],
    ["question withdrawn", done({kind: "for-you", source: "question", doneBy: "source", outcome: "withdrawn"}), "failure"],
    ["question lost to a restart", done({kind: "for-you", source: "question", doneBy: "source", outcome: "closed"}), "failure"],
    ["question superseded", done({kind: "for-you", source: "question", doneBy: "source", outcome: "superseded"}), "failure"],
    ["his for-you row ticked by Claude", done({kind: "for-you", doneBy: "claude"}), "yours"],
    ["his for-you row auto-closed", done({kind: "for-you", doneBy: "auto"}), "yours"],
    ["default against his preference", done({kind: "for-you", source: "question", doneBy: "source", outcome: "timed out", attention: "against-pref"}), "against-pref"],
    ["result: money", done({kind: "result", doneBy: "claude", attention: "money"}), "money"],
    ["result: his data", done({kind: "result", doneBy: "claude", attention: "data"}), "data"],
    ["sent to others", done({doneBy: "claude", attention: "others"}), "others"],
    ["irreversible", done({doneBy: "auto", attention: "irreversible"}), "irreversible"],
    ["failure", done({doneBy: "claude", attention: "failure"}), "failure"],
    ["a flag on his own tick", done({attention: "money"}), ""],
    ["a stray flag value", done({doneBy: "claude", attention: "bogus"}), ""],
  ];
  for (const [what, row, why] of rows) assert.equal(catchUpReason(row), why, what);
});

test("parseAttention: the six reasons, any case; empty is none; anything else is 400", () => {
  for (const r of CATCH_UP_REASONS) assert.equal(parseAttention(" " + r.toUpperCase() + " "), r);
  assert.equal(parseAttention(""), ""); assert.equal(parseAttention(null), "");
  assert.throws(() => parseAttention("urgent"), e => e.code === 400);
});

test("store: a routine tick is recorded but born seen; a flagged one goes to Catch up with its why; undo drops it", () => {
  const b = {last: 0, next: 0, todos: []};
  const w = todosAdd(b, {title: "Fix flaky test", kind: "for-claude", detail: "d"}, 1);
  todosAct(b, w.id, "done", 2, {}, undefined, undefined, false);
  assert.deepEqual([w.done, w.doneBy, w.unseen, w.catchUp], [true, "claude", undefined, undefined]);
  const e = todosAdd(b, {title: "Email the venue", kind: "for-claude", detail: "d", attention: "others"}, 3);
  assert.equal(e.attention, "others");
  todosAct(b, e.id, "done", 4, {}, undefined, undefined, false);
  assert.deepEqual([e.unseen, e.catchUp], [true, "others"], "the flag from the add counts at the tick");
  const d = todosAdd(b, {title: "Drop the old table", kind: "for-claude", detail: "d"}, 5);
  todosAct(b, d.id, "done", 6, {attention: "irreversible"}, undefined, undefined, false);
  assert.deepEqual([d.unseen, d.catchUp], [true, "irreversible"], "--todo-done --attention");
  assert.throws(() => todosAct(b, w.id, "undo", 7) && todosAct(b, w.id, "done", 8, {attention: "x"}, undefined, undefined, false), e => e.code === 400);
  todosAct(b, d.id, "undo", 9);
  assert.deepEqual([d.unseen, d.catchUp], [undefined, undefined]);
});

test("digest: once a local day, yesterday's ticks split routine / worth a look; quiet day: no text", () => {
  const now = new Date(2026, 11, 12, 9, 0).getTime(), y = new Date(2026, 11, 11, 15, 0).getTime(), older = new Date(2026, 11, 9).getTime();
  const b = {last: 0, next: 0, todos: [
    done({id: 1, doneAt: y, doneBy: "claude"}),
    done({id: 2, doneAt: y, doneBy: "auto"}),
    done({id: 3, doneAt: y, kind: "result", doneBy: "claude"}),
    done({id: 4, doneAt: y, kind: "for-you", doneBy: "claude", catchUp: "yours"}), // seen since: still counted worth a look
    done({id: 5, doneAt: y, kind: "for-you"}), // his own: not a decision
    done({id: 6, doneAt: older, doneBy: "claude"}),
    {id: 7, title: "open", kind: "for-claude", done: false}]};
  const d = catchUpDigest(b, now);
  assert.deepEqual([d.day, d.routine, d.worth], ["2026-12-11", 3, 1]);
  assert.equal(d.text, "Yesterday: 3 routine decisions (recorded under Done), 1 worth a look (Catch up).");
  assert.equal(b.digestDay, "2026-12-12");
  assert.equal(catchUpDigest(b, now + 3600000), null, "once a day");
  const q = catchUpDigest({todos: []}, now);
  assert.equal(q.text, "", "nothing ticked: no note");
});

test("--attention on --todo-add, --todo-done and --question-close", () => {
  assert.equal(todoArgs(["--todo-add", "T", "--detail", "d", "--attention", "Money"], "--todo-add").body.attention, "money");
  assert.deepEqual(todoArgs(["--todo-done", "4", "--attention", "others"], "--todo-done").body, {action: "done", attention: "others"});
  assert.deepEqual(todoArgs(["--todo-done", "4", "--force"], "--todo-done").body, {action: "done", force: true});
  assert.equal(todoArgs(["--question-close", "4", "--decided", "red", "--attention", "against-pref"], "--question-close").body.attention, "against-pref");
  assert.throws(() => todoArgs(["--todo-add", "T", "--detail", "d", "--attention", "urgent"], "--todo-add"), /--attention takes money, data/);
});

test("migration: routine rows marked seen (never deleted), worth-a-look rows kept with their why; dry run writes nothing; revert", () => {
  const box = () => ({last: 10, next: 6, todos: [
    done({id: 1, doneBy: "claude", unseen: true}),
    done({id: 2, kind: "result", doneBy: "claude", unseen: true}),
    done({id: 3, kind: "for-you", doneBy: "claude", unseen: true}),
    done({id: 4, kind: "for-you", source: "question", doneBy: "source", outcome: "withdrawn", unseen: true}),
    done({id: 5, kind: "for-you"}),
    {id: 6, title: "open", kind: "for-claude", done: false}]});
  const b = box(), plan = catchUpPlan(b);
  assert.deepEqual([plan.before, plan.after, plan.seen], [4, 2, [1, 2]]);
  assert.deepEqual(plan.keep.map(x => [x.id, x.why]), [[3, "yours"], [4, "failure"]]);
  assert.equal(catchUpApply(b, plan), 4);
  assert.equal(b.todos.length, 6, "nothing deleted");
  assert.deepEqual(b.todos.map(t => [t.id, t.unseen || false, t.catchUp || ""]), [[1, false, ""], [2, false, ""], [3, true, "yours"], [4, true, "failure"], [5, false, ""], [6, false, ""]]);
  assert.deepEqual(catchUpRevert(b, box()), [1, 2]);

  const dir = mkdtempSync(path.join(tmpdir(), "catchup-mig-"));
  try {
    const f = path.join(dir, "todos.json"), tool = new URL("../tools/catchup-migrate.mjs", import.meta.url).pathname;
    writeFileSync(f, JSON.stringify(box()));
    const before = readFileSync(f, "utf8");
    const dry = spawnSync(process.execPath, [tool, f], {encoding: "utf8"});
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Catch up before: 4; after: 2/);
    assert.match(dry.stdout, /#3 \[your to-do, ticked by Claude\]/);
    assert.match(dry.stdout, /dry run: nothing written/);
    assert.equal(readFileSync(f, "utf8"), before, "dry run writes nothing");
    const run = spawnSync(process.execPath, [tool, f, "--apply"], {encoding: "utf8"});
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).todos.filter(t => t.unseen).map(t => t.id), [3, 4]);
    const copy = readdirSync(dir).find(n => n.startsWith("todos.json.pre-catchup-"));
    assert.ok(copy, "a copy first");
    const back = spawnSync(process.execPath, [tool, f, "--revert", path.join(dir, copy)], {encoding: "utf8"});
    assert.equal(back.status, 0, back.stderr);
    assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).todos.filter(t => t.unseen).map(t => t.id), [1, 2, 3, 4]);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
