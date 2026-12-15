// tests/todo-rows-done.test.mjs — rows that are not something to do leave the To-do column: a result row is born done, an
// answered question row is ticked with the answer kept on it, and a startup sweep ticks what an older bridge left open.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {todosAdd, todosAct, todosView, todosNoteQuestions, todosQuestionsAnswered, todosQuestionsExpire, todosQuestionCards, todosSweepResults, RESULT_NOTE} from "../bridge/todos.mjs";
import {testPort} from "./helpers/port.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const box = () => ({last: 0, next: 0, todos: []});

test("a result row is born done and seen (routine, to-do #150) unless flagged; it never waits or blocks the open cap", () => {
  const b = box();
  const r = todosAdd(b, {title: "Worker finished: scroll fix", kind: "result", detail: "merged"}, 100);
  assert.deepEqual([r.kind, r.done, r.doneAt, r.doneBy, r.doneNote, r.unseen], ["result", true, 100, "claude", RESULT_NOTE, undefined]);
  const w = todosAdd(b, {title: "Other", kind: "result", blockedBy: ["1"]}, 101);
  assert.equal(w.blockedBy, undefined, "a record waits on nothing");
  assert.equal(todosView(b).todos.filter(t => !t.done).length, 0, "nothing open: no To-do column row");
  const f = todosAdd(b, {title: "Emailed the band", kind: "result", attention: "others"}, 102);
  assert.deepEqual([f.unseen, f.catchUp, f.attention], [true, "others", "others"], "flagged: Catch up");
  assert.equal(todosAct(b, f.id, "seen", 102).todo.unseen, undefined, "he marks it seen: Done");
  assert.equal(f.catchUp, "others", "why stays on the record");
  assert.throws(() => todosAdd(b, {title: "x", kind: "result", attention: "nope"}, 102), e => e.code === 400);
  assert.equal(todosAdd(b, {title: "mine"}, 103).done, false, "a for-you row stays open");
});

test("todosSweepResults: an open result row (an older bridge's) is ticked; other rows are left alone", () => {
  const b = {last: 5, next: 3, todos: [
    {id: 1, title: "old result", kind: "result", created: 1, done: false, rev: 1},
    {id: 2, title: "mine", kind: "for-you", created: 2, done: false, rev: 2},
    {id: 3, title: "done result", kind: "result", created: 3, done: true, doneAt: 4, rev: 3}]};
  assert.deepEqual(todosSweepResults(b, 10), [1]);
  assert.deepEqual(b.todos.map(t => [t.id, t.done]), [[1, true], [2, false], [3, true]]);
  assert.equal(b.todos[0].unseen, undefined, "a result is routine: born seen");
  assert.deepEqual(todosSweepResults(b, 11), [], "a second sweep finds nothing");
});

test("an answered note question is ticked and keeps the answer text on the row; an expired one keeps its default", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: "QUESTION: ship it? Options: the blue one (recommended) | wait [default: wait; expires: 30m]\nQUESTION: which icon? Options: the blue one (recommended) | red"}, 1000);
  assert.deepEqual(todosQuestionsAnswered(b, {note: 7}, 2000, "the   blue\none"), [1, 2]);
  assert.deepEqual([b.todos[0].done, b.todos[0].outcome, b.todos[0].doneNote], [true, "answered", "Answered: the blue one"]);
  const c = box();
  todosNoteQuestions(c, {id: 8, text: "QUESTION: go? [default: wait; expires: 30m]"}, 1000);
  todosQuestionsExpire(c, 1000 + 31 * 60000);
  assert.deepEqual([c.todos[0].done, c.todos[0].outcome, c.todos[0].doneNote], [true, "timed out", "Claude went with: wait"]);
  assert.equal(todosView(c).todos.filter(t => !t.done).length, 0);
});

test("a card answer (the board's Submit) ticks the card row with the answers kept", () => {
  const b = box();
  todosQuestionCards(b, [{id: "card-aaaaaa", app: "chat", questions: [{question: "Which branch?", options: [{label: "main"}]}]}], 1);
  todosQuestionCards(b, [], 2, () => ({status: "answered", answers: {"Which branch?": "main"}}));
  assert.deepEqual([b.todos[0].done, b.todos[0].outcome, b.todos[0].doneNote], [true, "answered", "Answered: main"]);
});

function startSeeded(t, rows) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-rowsdone-")), port = testPort();
  mkdirSync(path.join(jobs, "state"), {recursive: true});
  writeFileSync(path.join(jobs, "state", "todos.json"), JSON.stringify({last: rows.length, next: rows.length, todos: rows}));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: ""}});
    let out = "";
    t.after(() => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true}); });
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({base: "http://127.0.0.1:" + port, out: () => out}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), 8000);
  });
}

test("bridge: the startup sweep ticks open result rows and settles dead question rows; a for-you row stays open", async t => {
  const past = Date.now() - 3600000;
  const B = await startSeeded(t, [
    {id: 1, title: "old result", kind: "result", created: 1, done: false, rev: 1},
    {id: 2, title: "Sign in", kind: "for-you", created: 2, done: false, rev: 2, detail: "x"},
    {id: 3, title: "Ship it?", kind: "for-you", created: 3, done: false, rev: 3, source: "question", ext: "question:note:5:0", note: 5, expiresAt: past, default: "wait"},
    {id: 4, title: "Which branch?", kind: "for-you", created: 4, done: false, rev: 4, source: "question", ext: "question:ask:lostcard-1", ask: "lostcard-1"}]);
  const rows = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  const by = id => rows.find(r => r.id === id);
  assert.deepEqual(rows.filter(r => !r.done).map(r => r.id), [2], "only the for-you row is still open");
  assert.equal(by(1).doneNote, RESULT_NOTE);
  assert.equal(by(3).outcome, "timed out");
  assert.equal(by(4).outcome, "closed");
  assert.match(B.out(), /to-do #1 \[result\] ticked at startup/);
});
