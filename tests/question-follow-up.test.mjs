// tests/question-follow-up.test.mjs — to-do #1052: an answered question never just disappears. His option pick on a note
// question makes a linked follow-up row ("Doing: <answer>"), for Claude, or for him when Claude marked that answer as his
// step ([your step: ...], --ask --your-step); none for an answer marked [no work: ...]. A row that already waits on the
// question is the follow-up (no twin). The follow-up closes on its own signal (a worker's done report, a merge: the
// existing work rule) or by hand; his un-tick of the question takes back an untouched follow-up. On a real bridge: the
// reply's watcher line names the follow-up row, and the view serves both links.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import path from "node:path";
import {todosAdd, todosAct, todosView, todosText, todosNoteQuestions, todosQuestionsAnswered, noteQuestion, noteQuestionsFull, questionNote, todosQuestionCards, todoTag} from "../bridge/todos.mjs";
import {formatRows} from "../tools/ear-core.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {pairedApp} from "./helpers/app-key.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const box = () => ({last: 0, next: 0, todos: []});
const row = (b, id) => b.todos.find(t => t.id === id);

test("noteQuestion: [your step: a | b] and [no work: c] name options; unknown words are dropped", () => {
  const q = noteQuestion(" Narrow the deny rule? Options: Yes, narrow it (recommended) | Keep it as is | Later [default: Keep it as is; your step: Yes, narrow it | nope; no work: keep it as is]");
  assert.deepEqual([q.options, q.optionsYours, q.optionsNoWork], [["Yes, narrow it", "Keep it as is", "Later"], ["Yes, narrow it"], ["Keep it as is"]]);
  assert.equal(q.default, "Keep it as is");
  const plain = noteQuestion("ship it? Options: yes (recommended) | no");
  assert.deepEqual([plain.optionsYours, plain.optionsNoWork], [undefined, undefined], "nothing marked: no lists");
});

test("questionNote: yourStep and noWork are options, never both; the note reads back the same", () => {
  const ask = {text: "Narrow the deny rule?", options: ["Yes, narrow it", "Keep it as is"], recommended: "Yes, narrow it", yourStep: ["Yes, narrow it"], noWork: ["Keep it as is"]};
  const note = questionNote(ask);
  assert.match(note, /your step: Yes, narrow it/);
  assert.match(note, /no work: Keep it as is/);
  const [q] = noteQuestionsFull(note);
  assert.deepEqual([q.optionsYours, q.optionsNoWork], [["Yes, narrow it"], ["Keep it as is"]]);
  assert.throws(() => questionNote({...ask, yourStep: ["Maybe"]}), /^Error: yourStep: /);
  assert.throws(() => questionNote({...ask, noWork: ["Yes, narrow it"]}), /^Error: noWork: /);
  assert.throws(() => questionNote({...ask, yourStep: "Yes, narrow it"}), /^Error: yourStep: /);
});

test("an option pick makes a linked follow-up row for Claude; a [your step] answer's is his; a [no work] answer makes none", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: "The rule blocks greps.\nQUESTION: Narrow it? Options: Yes, narrow it (recommended) | Keep it as is [your step: Yes, narrow it; no work: Keep it as is]\nQUESTION: Ship the fix? Options: yes (recommended) | no"}, 1);
  const [narrow, ship] = b.todos.map(t => t.id);
  assert.deepEqual(todosQuestionsAnswered(b, {todo: ship}, 5, "yes"), [ship], "the question itself is answered (done)");
  const q = row(b, ship);
  assert.ok(q.followUp > 0, "the answered question names its follow-up");
  const f = row(b, q.followUp);
  assert.deepEqual([f.title, f.kind, f.done, f.followUpOf, f.app, f.note], ["Doing: yes", "for-claude", false, ship, "chat", 7]);
  assert.match(f.detail, /^Claude's to do: it closes when that work lands.*\nAsked: Ship the fix\?/);
  assert.equal(todoTag(f), "Follow-up");
  todosQuestionsAnswered(b, {todo: narrow}, 6, "Yes, narrow it");
  const mine = row(b, row(b, narrow).followUp);
  assert.deepEqual([mine.title, mine.kind], ["Your step: Yes, narrow it", "for-you"], "his own step: his lane, where the question was, and it says so");
  assert.match(mine.detail, /^Your step: it closes when you tick it\./);
  const c = box();
  todosNoteQuestions(c, {id: 8, text: "QUESTION: Narrow it? Options: Yes, narrow it (recommended) | Keep it as is [no work: Keep it as is]"}, 1);
  todosQuestionsAnswered(c, {note: 8}, 2, "keep it as is");
  assert.deepEqual([c.todos.length, c.todos[0].done, c.todos[0].followUp], [1, true, undefined], "nothing to do: no follow-up");
});

test("the follow-up is served where the question was: linked both ways, under the Questions lane; --todo-list says so", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: "QUESTION: Ship the fix? Options: yes (recommended) | no"}, 1);
  todosQuestionsAnswered(b, {note: 7}, 5, "yes");
  const v = todosView(b, null, {now: 6});
  const q = v.todos.find(t => t.source === "question"), f = v.todos.find(t => t.followUpOf);
  assert.deepEqual(f.followUpOf, {todo: q.id, title: "Ship the fix?", answer: "yes", for: "claude"});
  assert.deepEqual(q.followUp, {todo: f.id, title: "Doing: yes", answer: "yes", done: false, for: "claude"});
  assert.equal(f.tab, "forClaude");
  assert.equal(f.followUpMade, undefined, "the bookkeeping flag is never served");
  const text = todosText(v.todos, {all: true, short: true});
  assert.match(text, new RegExp(`#${f.id} \\[for Claude\\] Doing: yes.* · answer to #${q.id}`));
  assert.match(text, new RegExp(`#${q.id} \\[done\\].* · follow-up #${f.id} \\(open\\)`));
});

test("the follow-up closes on its own signal or by hand, never with the question; the question's link then says done", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, text: "QUESTION: Ship the fix? Options: yes (recommended) | no"}, 1);
  todosQuestionsAnswered(b, {note: 7}, 5, "yes");
  const fid = row(b, 1).followUp;
  assert.equal(row(b, fid).done, false, "answered is not done: the work is still to do");
  todosAct(b, fid, "start", 6, {agent: "a-1"}, id => ({id, label: "Ship it", state: "running"}));
  assert.equal(todosView(b).todos.find(t => t.id === fid).stage, "started", "a worker on it: the normal started rule");
  assert.throws(() => todosAct(b, fid, "done", 7, {}, () => null, () => null, false), /started/, "the CLI cannot tick it at start");
  todosAct(b, fid, "done", 8); // his tap (or the worker's done report through the settle)
  const v = todosView(b).todos;
  assert.deepEqual(v.find(t => t.id === 1).followUp, {todo: fid, title: "Done: yes", answer: "yes", done: true, for: "claude"}, "finished: it reads done, never 'Doing'");
  assert.equal(v.find(t => t.id === fid).title, "Done: yes");
  assert.match(v.find(t => t.id === fid).detail, /^Done\.\nAsked: Ship the fix\?/, "its detail says it is done too");
  todosAct(b, fid, "undo", 9);
  assert.equal(todosView(b).todos.find(t => t.id === fid).title, "Doing: yes", "un-ticked: Doing again");
});

test("a row already waiting on the question is its follow-up: no twin", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, text: "QUESTION: Ship the fix? Options: yes (recommended) | no"}, 1);
  const w = todosAdd(b, {title: "Ship the login fix", kind: "for-claude", detail: "after his yes", blockedBy: "1"}, 2);
  todosQuestionsAnswered(b, {note: 7}, 5, "yes");
  assert.equal(b.todos.length, 2, "no new row");
  assert.deepEqual([row(b, 1).followUp, row(b, w.id).followUpOf], [w.id, 1]);
});

test("his un-tick of the question takes back an untouched follow-up; a started one stays; a waiting row is only unlinked", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, text: "QUESTION: Ship the fix? Options: yes (recommended) | no"}, 1);
  todosQuestionsAnswered(b, {note: 7}, 5, "yes");
  const fid = row(b, 1).followUp;
  todosAct(b, 1, "undo", 6);
  assert.equal(row(b, fid), undefined, "the follow-up made for that answer is gone");
  assert.equal(row(b, 1).followUp, undefined);
  todosQuestionsAnswered(b, {note: 7}, 7, "no");
  const f2 = row(b, 1).followUp;
  assert.equal(row(b, f2).title, "Doing: no", "a new answer: a new follow-up");
  todosAct(b, f2, "start", 8, {agent: "a-2"}, id => ({id, label: "x", state: "running"}));
  todosAct(b, 1, "undo", 9);
  assert.ok(row(b, f2), "a worker is on it: kept");
  const c = box();
  todosNoteQuestions(c, {id: 7, text: "QUESTION: Ship the fix? Options: yes (recommended) | no"}, 1);
  const w = todosAdd(c, {title: "Ship it", kind: "for-claude", detail: "d", blockedBy: "1"}, 2);
  todosQuestionsAnswered(c, {note: 7}, 5, "yes");
  todosAct(c, 1, "undo", 6);
  assert.deepEqual([!!row(c, w.id), row(c, w.id).followUpOf], [true, undefined], "his own row stays, only unlinked");
});

test("a card row's answer is left to the asking session (no follow-up): only note questions he answers on the board make one", () => {
  const b = box();
  todosQuestionCards(b, [{id: "card-aaaaaa", app: "chat", questions: [{question: "Which?", options: [{label: "a"}, {label: "b"}]}]}], 1);
  todosQuestionCards(b, [], 2, () => ({status: "answered", answers: {"Which?": "a"}}));
  assert.equal(b.todos.length, 1);
});

test("the watcher line for his pick names the follow-up row and how it closes", () => {
  const lines = formatRows([{id: 9, app: "chat", text: "yes", replyTo: {kind: "todo", id: 4, snippet: "Ship the fix?", followUps: [{todo: 5, for: "claude", title: "Doing: yes"}, {todo: 6, for: "you", title: "Doing: Yes, narrow it"}]}}]);
  const all = lines.join("\n");
  assert.match(all, /answered: follow-up to-do #5 "Doing: yes" is yours to do .*To-do: #5/);
  assert.match(all, /answered: follow-up to-do #6 "Doing: Yes, narrow it" is his step/);
});

// ---------------------------------------------------------------- a real (throwaway) bridge
function startBridge(t) {
  const jobs = tempDir(t, "nr-followup-"), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: ""}});
    let out = "";
    stopFirst(t, child);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port, jobs}); });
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

test("bridge: his option pick makes the follow-up; the message names it; --ask --your-step makes his; the board's view links both", async t => {
  const B = await startBridge(t);
  const APP = pairedApp(path.join(B.jobs, "state"));
  const asked = await call(B, "POST", "/v1/questions", {text: "Narrow the deny rule?", options: ["Yes, narrow it", "Keep it as is"], recommended: "Yes, narrow it", yourStep: ["Yes, narrow it"], noWork: ["Keep it as is"], app: "chat"});
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const q = asked.body.todo.id;
  const m = (await call(B, "POST", "/v1/terminal", {text: "Yes, narrow it", app: "chat", replyTo: {kind: "todo", id: q}}, APP)).body;
  const todos = (await call(B, "GET", "/v1/todos")).body.todos;
  const qr = todos.find(x => x.id === q), f = todos.find(x => x.followUpOf && x.followUpOf.todo === q);
  assert.equal(qr.done, true);
  assert.ok(f, "a follow-up row exists");
  assert.deepEqual([f.title, f.kind, f.tab, f.done, f.tag], ["Your step: Yes, narrow it", "for-you", "forYou", false, "Follow-up"]);
  assert.deepEqual(qr.followUp, {todo: f.id, title: "Your step: Yes, narrow it", answer: "Yes, narrow it", done: false, for: "you"});
  assert.deepEqual(m.replyTo.followUps, [{todo: f.id, for: "you", title: "Your step: Yes, narrow it"}], "the message to Claude names the follow-up");
  const q2 = (await call(B, "POST", "/v1/questions", {text: "Ship the fix?", options: ["yes", "no"], recommended: "yes", app: "chat"})).body.todo.id;
  await call(B, "POST", "/v1/terminal", {text: "yes", app: "chat", replyTo: {kind: "todo", id: q2}}, APP);
  const f2 = (await call(B, "GET", "/v1/todos")).body.todos.find(x => x.followUpOf && x.followUpOf.todo === q2);
  assert.deepEqual([f2.kind, f2.tab], ["for-claude", "forClaude"]);
  assert.equal((await call(B, "POST", "/v1/todos/" + f2.id + "/action", {action: "done"})).status, 200, "Claude may tick its own follow-up by hand (not a question row)");
  assert.equal((await call(B, "GET", "/v1/todos")).body.todos.find(x => x.id === q2).followUp.done, true);
});
