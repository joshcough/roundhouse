// tests/todo-full-titles.test.mjs — to-do #2190 (Josh #2062): a to-do never loses the words of its title. Row #1976 ended
// mid-word ("retro-player#5 (Play a") because a worker's handoff `what` was cut at 200 characters and the rest dropped.
// The bridge stores the title whole (the board clamps it at 2 lines); one past TODO_TITLE_MAX is split at a sentence,
// clause or word, and the rest leads the detail (or the why, for a row with parts): nothing is dropped.
import test from "node:test";
import assert from "node:assert/strict";
import {reportResult} from "../tools/report-result.mjs";
import {todosAdd, TODO_TITLE_MAX, todoTitleSplit} from "../bridge/todos.mjs";

const box = () => ({next: 0, last: 0, todos: []});
const words = n => Array.from({length: n}, (_, i) => "word" + i).join(" ");
const LONG = ("Play a retro-player#5 track from the start, then check the loop point lands on the beat; " + words(60)).slice(0, 400).trim();

test("a 400-character handoff what makes a row with the whole title", () => {
  assert.ok(LONG.length >= 390);
  const r = reportResult(JSON.stringify({status: "done", proof: "p", handoff: [{who: "coordinator", what: LONG}]}));
  assert.equal(r.handoff[0].what, LONG, "the report keeps every word of what");
  const t = todosAdd(box(), {title: r.handoff[0].what, kind: "for-claude", detail: "d", from: {agent: "w1"}}, 1, id => ({id}), () => null, {posted: true});
  assert.equal(t.title, LONG, "the row's title is the whole text");
  assert.equal(t.detail, "d");
});

test("a title past the cap: split at a clause, the rest leads the detail, no word lost", () => {
  const head = "First part of a very long title, " + words(400);
  const t = todosAdd(box(), {title: head, detail: "the detail"});
  assert.ok(t.title.length <= TODO_TITLE_MAX && t.title.endsWith("…"));
  assert.match(t.detail, /^…/);
  const rest = t.detail.split("\n\n")[0].slice(1);
  assert.equal((t.title.slice(0, -1) + " " + rest).replace(/\s+/g, " "), head, "title + detail rest = the words given");
  assert.ok(t.detail.endsWith("\n\nthe detail"));
});

test("a title past the cap on a row with parts: the rest leads the why", () => {
  const head = words(400);
  const t = todosAdd(box(), {title: head, why: "because", steps: ["one"]});
  assert.ok(t.title.length <= TODO_TITLE_MAX);
  assert.match(t.why, /^…word\d+/); assert.ok(t.why.endsWith("\n\nbecause"));
  assert.match(t.detail, /^Why: …word/);
});

test("todoTitleSplit: whole when it fits, a sentence or clause end before a bare word, an unbroken word hard-cut", () => {
  assert.deepEqual(todoTitleSplit("short"), {title: "short", more: ""});
  const s = todoTitleSplit("x ".repeat(30) + "End here. " + "y ".repeat(100), 100);
  assert.equal(s.title, "x ".repeat(30) + "End here.…"); assert.equal(s.more, "y ".repeat(100).trim());
  const w = todoTitleSplit("z ".repeat(200), 100);
  assert.ok(w.title.length <= 100 && w.title.endsWith("z…"));
  assert.equal(w.title.slice(0, -1) + " " + w.more, "z ".repeat(200).trim());
  const u = todoTitleSplit("y".repeat(250), 100);
  assert.equal(u.title, "y".repeat(99) + "…"); assert.equal(u.more, "y".repeat(151));
});

test("a retried add of an over-long title finds the first row", () => {
  const b = box(), title = words(500), find = id => ({id});
  const a = todosAdd(b, {title, kind: "for-claude", detail: "d", from: {agent: "w1"}}, 1, find, () => null, {posted: true});
  const o = {posted: true};
  const c = todosAdd(b, {title, kind: "for-claude", detail: "d", from: {agent: "w1"}}, 2, find, () => null, o);
  assert.equal(c.id, a.id); assert.equal(o.dup, a.id);
});
