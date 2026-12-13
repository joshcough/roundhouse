// To-do #283: a to-do's detail as parts (why, steps, doneWhen) so the board and the apps draw a Why line, a numbered list
// and a Done-when line instead of one run-on paragraph. The store, the CLI's flags, its cut of a run-on --detail (or its
// refusal with a hint), and the cut on read for an old row.
import test from "node:test";
import assert from "node:assert/strict";
import {todosAdd, todosView, todoParts, todoPartsText, todoSplitDetail, todoRunOn, TODO_STEPS_MAX} from "../bridge/todos.mjs";
import {todoArgs} from "../bridge/server.mjs";

const box = () => ({last: 0, next: 0, todos: []});
const ta = argv => todoArgs(argv, "--todo-add", () => null, "/cwd");
const RUNON = "Why: the board shows every to-do detail as one long paragraph and Josh cannot read the steps at all. " +
  "Steps: 1) add --why, --step and --done-when to the CLI; 2) store them as fields on the row, build 41. then serve them; " +
  "3) draw them on the board and in the app with `code` in mono. Done when: a structured row shows a numbered list on the board.";

test("todoParts checks the fields: empty ones dropped, at most TODO_STEPS_MAX steps, none at all is null", () => {
  assert.equal(todoParts({title: "T"}), null);
  assert.equal(todoParts({why: " ", steps: ["", " "]}), null);
  assert.deepEqual(todoParts({why: " w ", steps: ["a", "", "b"], doneWhen: "d"}), {why: "w", steps: ["a", "b"], doneWhen: "d"});
  assert.deepEqual(todoParts({steps: "one"}), {steps: ["one"]});
  assert.throws(() => todoParts({steps: Array(TODO_STEPS_MAX + 1).fill("x")}), e => e.code === 400);
  assert.throws(() => todoParts({why: "x".repeat(2000)}), e => e.code === 400);
});

test("todosAdd stores the parts and a detail made from them; a detail and parts together are refused; parts count as a detail", () => {
  const b = box();
  const t = todosAdd(b, {title: "T", kind: "for-claude", why: "w", steps: ["run `npm test`", "b"], doneWhen: "d"}, 1, undefined, undefined, {posted: true});
  assert.deepEqual([t.why, t.steps, t.doneWhen, t.noDetail], ["w", ["run `npm test`", "b"], "d", undefined]);
  assert.equal(t.detail, "Why: w\n\nSteps:\n1. run `npm test`\n2. b\n\nDone when: d");
  assert.equal(todoPartsText({steps: ["a"]}), "Steps:\n1. a");
  assert.throws(() => todosAdd(b, {title: "U", detail: "x", why: "w"}, 2), e => e.code === 400 && /not both/.test(e.message));
  const v = todosView(b).todos.find(x => x.id === t.id);
  assert.deepEqual([v.why, v.steps, v.doneWhen], ["w", ["run `npm test`", "b"], "d"], "served as stored");
});

test("todoSplitDetail cuts a run-on detail at its labels and numbered steps; an unclean one is null", () => {
  assert.deepEqual(todoSplitDetail(RUNON), {
    why: "the board shows every to-do detail as one long paragraph and Josh cannot read the steps at all.",
    steps: ["add --why, --step and --done-when to the CLI", "store them as fields on the row, build 41. then serve them", "draw them on the board and in the app with `code` in mono."],
    doneWhen: "a structured row shows a numbered list on the board."});
  assert.deepEqual(todoSplitDetail("It broke. 1) do a 2) do b"), {why: "It broke.", steps: ["do a", "do b"]}, "no labels: the words before 1) are the why");
  assert.equal(todoSplitDetail("Steps: do a, then b"), null, "no numbered steps");
  assert.equal(todoSplitDetail("Done when: x. Steps: 1) a 2) b"), null, "Done when before the steps");
  assert.equal(todoSplitDetail("Steps: 1) a 2) b Why: late"), null, "Why after the steps");
  assert.equal(todoRunOn(RUNON), true);
  assert.equal(todoRunOn("Why: x\nSteps:\n1. a"), false, "line breaks: already readable");
  assert.equal(todoRunOn("Just words."), false);
});

test("CLI: --why / --step (in order) / --done-when; with --detail refused; a long run-on --detail is cut, an unclean one refused with the flags", () => {
  assert.deepEqual(ta(["--todo-add", "T", "--why", "w", "--step", "a", "--step", "b", "--done-when", "d"]).body, {title: "T", why: "w", steps: ["a", "b"], doneWhen: "d"});
  assert.deepEqual(ta(["--todo-add", "T", "--step", "only"]).body, {title: "T", steps: ["only"]}, "a step alone is a detail: no --no-detail needed");
  assert.throws(() => ta(["--todo-add", "T", "--detail", "x", "--why", "w"]), /not both/);
  const cut = ta(["--todo-add", "T", "--detail", RUNON]).body;
  assert.equal(cut.detail, undefined);
  assert.deepEqual([cut.why.slice(0, 9), cut.steps.length, cut.doneWhen.slice(0, 12)], ["the board", 3, "a structured"]);
  const bad = "Steps: " + "do the long thing that has no numbers in it at all and keeps going ".repeat(6);
  assert.throws(() => ta(["--todo-add", "T", "--detail", bad]), e => /one long line/.test(e.message) && /--why .*--step .*--done-when/.test(e.message));
  assert.deepEqual(ta(["--todo-add", "T", "--detail", "Steps: 1) a 2) b"]).body, {title: "T", detail: "Steps: 1) a 2) b"}, "a short one is left as written");
  assert.deepEqual(ta(["--todo-add", "T", "--detail", "Why: x\nSteps:\n1. a"]).body.detail, "Why: x\nSteps:\n1. a", "one with line breaks is left as written");
});

test("todosView serves an old run-on row cut into parts (stored text unchanged); one that cannot be cut is served as it is", () => {
  const b = {last: 3, next: 3, todos: [
    {id: 1, title: "old", kind: "for-you", created: 1, done: false, rev: 1, detail: RUNON},
    {id: 2, title: "odd", kind: "for-you", created: 2, done: false, rev: 2, detail: "Steps: no numbers here"},
    {id: 3, title: "lines", kind: "for-you", created: 3, done: false, rev: 3, detail: "Why: x\nSteps: 1) a 2) b"},
  ]};
  const v = new Map(todosView(b).todos.map(t => [t.id, t]));
  assert.equal(v.get(1).steps.length, 3); assert.equal(v.get(1).detail, RUNON);
  assert.equal(b.todos[0].steps, undefined, "the store is not changed");
  assert.equal(v.get(2).steps, undefined);
  assert.equal(v.get(3).steps, undefined);
});
