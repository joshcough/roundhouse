// Story #361: answering a question in the chat clears it from Questions and To-do. A reply the board marks as an answer
// (answers: true) closes the question with his words; a comment (answers: false) leaves it open; a reply with no mark
// keeps to-do #683's option rule; a plain message answers only the lone open question, and only with an option's words.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import path from "node:path";
import {todosNoteQuestions, todosQuestionsAnswered, todosQuestionsExpire, todosLoneQuestion, todosQuestionCards, QUESTION_FREE_ANSWER_MAX, replyAsks, questionReopenable, todosAct} from "../bridge/todos.mjs";
import {boardMessage} from "../bridge/board.mjs";
import {formatRows} from "../tools/ear-core.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {pairedApp} from "./helpers/app-key.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {addonsBridge} from "./helpers/addons-bridge.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const box = () => ({last: 0, next: 0, todos: []});
const ONE = "built it\nQUESTION: ship it? Options: yes ship (recommended) | wait";
const TWO = "built it\nQUESTION: ship it? Options: yes ship (recommended) | wait\nQUESTION: which icon? Options: blue (recommended) | red";

test("todosQuestionsAnswered: answers true closes with his own words; false is a comment; absent keeps the option rule", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: ONE}, 1);
  const q = b.todos[0];
  assert.deepEqual(todosQuestionsAnswered(b, {note: 7}, 2, "ship it after lunch"), [], "no mark: free words only link (to-do #683)");
  assert.deepEqual(todosQuestionsAnswered(b, {note: 7}, 2, "yes ship", {answers: false}), [], "a comment never closes it, not even an option's words");
  assert.equal(q.done, false);
  assert.deepEqual(todosQuestionsAnswered(b, {note: 7}, 3, "ship it  after\nlunch", {answers: true}), [q.id]);
  assert.deepEqual([q.done, q.outcome, q.doneNote, q.picked], [true, "answered", "Answered: ship it after lunch", "ship it after lunch"]);
  const f = b.todos.find(t => t.id === q.followUp);
  assert.equal(f.title, "Ship it", "the question names the job (roundhouse#485); his own words stay on the question, never in the title (to-do #2469)");
});

test("todosQuestionsAnswered: an option's words with answers true are that option; a long answer is clipped", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: ONE}, 1);
  assert.deepEqual(todosQuestionsAnswered(b, {todo: b.todos[0].id}, 2, "WAIT", {answers: true}).length, 1);
  assert.equal(b.todos[0].picked, "wait");
  const c = box();
  todosNoteQuestions(c, {id: 8, app: "chat", text: ONE}, 1);
  todosQuestionsAnswered(c, {todo: c.todos[0].id}, 2, "x".repeat(5000), {answers: true});
  assert.equal(c.todos[0].done, true);
  assert.equal(c.todos[0].picked.length, QUESTION_FREE_ANSWER_MAX);
  assert.ok(c.todos.find(t => t.id === c.todos[0].followUp), "the follow-up is made, not refused");
});

test("todosQuestionsAnswered: a note with two open questions takes only an option pick; a row named directly takes his words", () => {
  const b = box();
  todosNoteQuestions(b, {id: 9, app: "chat", text: TWO}, 1);
  assert.deepEqual(todosQuestionsAnswered(b, {note: 9}, 2, "whatever you think", {answers: true}), [], "which one? neither closes");
  const icon = b.todos.find(t => t.title.startsWith("which icon?"));
  assert.deepEqual(todosQuestionsAnswered(b, {note: 9}, 2, "red", {answers: true}), [icon.id], "an option still names its question");
  const ship = b.todos.find(t => t.title.startsWith("ship it?"));
  assert.deepEqual(todosQuestionsAnswered(b, {todo: ship.id}, 3, "not today", {answers: true}), [ship.id]);
});

test("todosQuestionsAnswered: a timed-out row takes only an option pick, never free words", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: ONE + " [expires: 5m]"}, 1);
  todosQuestionsExpire(b, 1 + 6 * 60000);
  const q = b.todos[0];
  assert.equal(q.outcome, "timed out");
  assert.deepEqual(todosQuestionsAnswered(b, {todo: q.id}, 2e6, "hmm, let me think", {answers: true}), []);
  assert.equal(q.outcome, "timed out");
  assert.deepEqual(todosQuestionsAnswered(b, {todo: q.id}, 2e6, "wait", {answers: true}), [q.id]);
});

test("todosLoneQuestion: one open question in the app and an option's words; anything else is null", () => {
  const b = box();
  assert.equal(todosLoneQuestion(b, "yes ship"), null);
  todosNoteQuestions(b, {id: 7, app: "chat", text: ONE}, 1);
  const at = {app: "chat", now: 2};
  assert.equal(todosLoneQuestion(b, "sounds good", at), null, "not an option");
  assert.deepEqual(todosLoneQuestion(b, "Yes Ship", at), {row: b.todos[0], pick: "yes ship"});
  assert.equal(todosLoneQuestion(b, "yes ship", {app: "other", now: 2}), null, "another app's question");
  assert.equal(todosLoneQuestion(b, "yes ship", {app: "chat", now: b.todos[0].expiresAt + 1}), null, "past its expiry");
  todosQuestionCards(b, [{id: "card-12345678", app: "chat", questions: [{question: "Which branch?", options: [{label: "main"}, {label: "wait"}]}]}], 2);
  assert.equal(todosLoneQuestion(b, "wait", at), null, "two open: never a guess");
});

test("boardMessage: answers passes only as a strict boolean", () => {
  const m = x => boardMessage("application/json", JSON.stringify({text: "hi", ...x}));
  assert.equal(m({answers: true}).answers, true);
  assert.equal(m({answers: false}).answers, false);
  assert.equal("answers" in m({answers: "true"}), false);
  assert.equal("answers" in m({}), false);
});

test("ear: the TERMINAL MSG line says which question it answered; a card's says the asker already has it", () => {
  const lines = formatRows([{id: 4, app: "chat", text: "ship it", replyTo: {kind: "todo", id: 3, snippet: "ship it?", answered: [{todo: 3, answer: "ship it"}]}},
    {id: 5, app: "chat", text: "main", replyTo: {kind: "todo", id: 6, snippet: "Which branch?", answered: [{todo: 6, answer: "main", card: true}]}}]);
  assert.ok(lines.includes(`  answered: question to-do #3 closed with "ship it"`), lines.join("\n"));
  assert.ok(lines.some(l => l.startsWith(`  answered: question to-do #6 closed with "main" (a card: the answer already went`)), lines.join("\n"));
});

// ---------------------------------------------------------------- a real (throwaway) bridge
function startBridge(t) {
  const jobs = tempDir(t, "nr-chatans-"), port = testPort();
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
const qrows = async B => (await call(B, "GET", "/v1/todos")).body.todos.filter(t => t.source === "question");
const ask = async (B, text, options = ["yes", "no"]) => (await call(B, "POST", "/v1/questions", {text, options, recommended: options[0], app: "chat"})).body;

test("bridge: a reply marked as an answer closes the question with his words; a comment and an unmarked reply leave it open", async t => {
  const B = await startBridge(t), APP = pairedApp(path.join(B.jobs, "state"));
  const a = await ask(B, "Rename the repo?");
  const send = body => call(B, "POST", "/v1/terminal", {app: "chat", ...body}, APP);
  await send({text: "what would it break?", replyTo: {kind: "note", id: a.note.id}, answers: false});
  await send({text: "what about the links?", replyTo: {kind: "note", id: a.note.id}});
  assert.equal((await qrows(B)).find(r => r.id === a.todo.id).done, false, "a comment, marked or not, leaves it open");
  const m = (await send({text: "yes, but keep a redirect", replyTo: {kind: "note", id: a.note.id}, answers: true})).body;
  const row = (await qrows(B)).find(r => r.id === a.todo.id);
  assert.deepEqual([row.done, row.outcome, row.doneNote], [true, "answered", "Answered: yes, but keep a redirect"]);
  assert.deepEqual(m.replyTo.answered, [{todo: a.todo.id, answer: "yes, but keep a redirect"}], "the message tells Claude what it answered");
  const local = await ask(B, "Delete the branch?");
  await call(B, "POST", "/v1/terminal", {app: "chat", text: "yes", replyTo: {kind: "todo", id: local.todo.id}, answers: true}); // no app key: not his
  assert.equal((await qrows(B)).find(r => r.id === local.todo.id).done, false, "only his own message answers");
});

test("bridge: a plain message answers the lone open question only with an option's words, and then quotes its row", async t => {
  const B = await startBridge(t), APP = pairedApp(path.join(B.jobs, "state"));
  const a = await ask(B, "Ship it?");
  const send = text => call(B, "POST", "/v1/terminal", {app: "chat", text}, APP);
  let m = (await send("let me look first")).body;
  assert.equal(m.replyTo, undefined);
  assert.equal((await qrows(B)).find(r => r.id === a.todo.id).done, false, "not an option: nothing closes");
  const b2 = await ask(B, "Merge it?");
  await send("yes");
  assert.deepEqual((await qrows(B)).filter(r => !r.done).map(r => r.id).sort(), [a.todo.id, b2.todo.id].sort(), "two open: never a guess");
  await send("no"); // still two: nothing
  await call(B, "POST", "/v1/todos/" + b2.todo.id + "/action", {action: "done"}, APP); // his tick: one open again
  m = (await send("Yes")).body;
  const row = (await qrows(B)).find(r => r.id === a.todo.id);
  assert.deepEqual([row.done, row.doneNote], [true, "Answered: yes"]);
  assert.deepEqual([m.replyTo.kind, m.replyTo.id, m.replyTo.answered], ["todo", a.todo.id, [{todo: a.todo.id, answer: "yes"}]]);
});

test("bridge: a chat reply on a card's row answers the card; a two-question card and an answered card are left alone", async t => {
  const B = await startBridge(t), APP = pairedApp(path.join(B.jobs, "state"));
  const c = {id: "qcard-" + Date.now(), kind: "question", session: "s1", app: "chat", questions: [{question: "Which branch?", options: [{label: "main"}, {label: "release"}]}]};
  assert.equal((await call(B, "POST", "/v1/asks", c)).status, 200);
  const row = (await qrows(B)).find(r => r.ask === c.id);
  await call(B, "POST", "/v1/terminal", {app: "chat", text: "hmm", replyTo: {kind: "todo", id: row.id}, answers: false}, APP);
  assert.equal((await qrows(B)).find(r => r.id === row.id).done, false, "a comment leaves the card open");
  const m = (await call(B, "POST", "/v1/terminal", {app: "chat", text: "release, after the freeze", replyTo: {kind: "todo", id: row.id}, answers: true}, APP)).body;
  const done = (await qrows(B)).find(r => r.id === row.id);
  assert.deepEqual([done.done, done.outcome, done.doneNote], [true, "answered", "Answered: release, after the freeze"]);
  assert.equal(m.replyTo.answered[0].card, true);
  const polled = (await call(B, "GET", "/v1/asks/" + c.id)).body;
  assert.equal(polled.status, "answered", "the asking hook gets it as if tapped");
  const two = {id: "qtwo-" + Date.now(), kind: "question", session: "s1", app: "chat", questions: [{question: "A?", options: [{label: "x"}, {label: "y"}]}, {question: "B?", options: [{label: "x"}, {label: "y"}]}]};
  await call(B, "POST", "/v1/asks", two);
  const tr = (await qrows(B)).find(r => r.ask === two.id);
  await call(B, "POST", "/v1/terminal", {app: "chat", text: "x", replyTo: {kind: "todo", id: tr.id}, answers: true}, APP);
  await call(B, "POST", "/v1/terminal", {app: "chat", text: "x"}, APP);
  assert.equal((await qrows(B)).find(r => r.id === tr.id).done, false, "two questions on one card: never answered from chat words");
  assert.equal((await call(B, "POST", "/v1/asks/" + two.id, {answers: {"A?": "x", "B?": "y"}})).status, 200);
  const late = (await call(B, "POST", "/v1/terminal", {app: "chat", text: "x"}, APP)).body;
  assert.equal(late.replyTo, undefined, "an answered card is no question any more");
});

test("bridge: the board's own send carries answers: a marked reply closes, a comment and an unmarked reply leave it open", async t => {
  const b = await addonsBridge(t, {dirs: []});
  const q = (await b.local("POST", "/v1/questions", {text: "Rename the repo?", options: ["yes", "no"], recommended: "yes", app: "chat"})).json;
  const open = async () => !(await b.local("GET", "/v1/todos")).json.todos.find(x => x.id === q.todo.id).done;
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "why?", replyTo: {kind: "todo", id: q.todo.id}, answers: false})).status, 200);
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "keep a redirect", replyTo: {kind: "todo", id: q.todo.id}})).status, 200);
  assert.equal(await open(), true, "a board reply with no mark is the old rule: only an option closes it");
  const m = (await b.keyed("POST", "/v1/terminal", {text: "keep a redirect", replyTo: {kind: "todo", id: q.todo.id}, answers: true})).json;
  assert.equal(await open(), false);
  assert.deepEqual(m.replyTo.answered, [{todo: q.todo.id, answer: "keep a redirect"}]);
});

test("todosQuestionsAnswered: picture and file lines are not his answer; a marked answer never closes a timed-out row beside the open one", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: ONE}, 1);
  todosQuestionsAnswered(b, {todo: b.todos[0].id}, 2, "like this one\n(screenshot: /tmp/a.png)\n(file: /tmp/b.txt)", {answers: true});
  assert.equal(b.todos[0].picked, "like this one");
  const c = box();
  todosNoteQuestions(c, {id: 7, app: "chat", text: "x\nQUESTION: old one? Options: wait | go [expires: 5m]\nQUESTION: new one? Options: a | b [expires: 1d]"}, 1);
  todosQuestionsExpire(c, 1 + 6 * 60000);
  const [old, neu] = c.todos;
  assert.deepEqual([old.outcome, neu.done], ["timed out", false]);
  assert.deepEqual(todosQuestionsAnswered(c, {note: 7}, 4e5, "wait", {answers: true}), [neu.id], "the open one takes it; the timed-out one stays as it was");
  assert.equal(old.outcome, "timed out");
});

test("bridge: a plain option word answers a lone card; an unmarked option reply on a card's row answers it; a local program's never does", async t => {
  const B = await startBridge(t), APP = pairedApp(path.join(B.jobs, "state"));
  const c = {id: "qlone-" + Date.now(), kind: "question", session: "s1", app: "chat", questions: [{question: "Which branch?", options: [{label: "main"}, {label: "release"}]}]};
  await call(B, "POST", "/v1/asks", c);
  await call(B, "POST", "/v1/terminal", {app: "chat", text: "main"}); // no app key: a program on this Mac
  assert.equal((await call(B, "GET", "/v1/asks/" + c.id)).body.status, "open", "only his own message answers");
  const m = (await call(B, "POST", "/v1/terminal", {app: "chat", text: "Main"}, APP)).body;
  assert.equal((await call(B, "GET", "/v1/asks/" + c.id)).body.status, "answered");
  assert.deepEqual(m.replyTo.answered, [{todo: m.replyTo.id, answer: "main", card: true}]);
  const d = {id: "qold-" + Date.now(), kind: "question", session: "s1", app: "chat", questions: [{question: "Ship?", options: [{label: "yes"}, {label: "no"}]}]};
  await call(B, "POST", "/v1/asks", d);
  const row = (await qrows(B)).find(r => r.ask === d.id);
  await call(B, "POST", "/v1/terminal", {app: "chat", text: "not sure yet", replyTo: {kind: "todo", id: row.id}}, APP);
  assert.equal((await call(B, "GET", "/v1/asks/" + d.id)).body.status, "open", "an older client's free words only link");
  await call(B, "POST", "/v1/terminal", {app: "chat", text: "no", replyTo: {kind: "todo", id: row.id}}, APP);
  assert.equal((await call(B, "GET", "/v1/asks/" + d.id)).body.status, "answered", "an older client's option word answers, as on a note row");
});

test("bridge → watcher: the stored message keeps `answered`, and the watcher's line names the question", async t => {
  const B = await startBridge(t), APP = pairedApp(path.join(B.jobs, "state"));
  const a = await ask(B, "Ship it?");
  const sent = (await call(B, "POST", "/v1/terminal", {app: "chat", text: "yes"}, APP)).body;
  const polled = (await call(B, "GET", "/v1/terminal?app=chat&since=0")).body;
  const row = (polled.msgs || polled.rows || []).find(x => x.id === sent.id);
  assert.ok(row, JSON.stringify(polled).slice(0, 300));
  assert.ok(formatRows([row]).includes(`  answered: question to-do #${a.todo.id} closed with "yes"`), formatRows([row]).join("\n"));
});

test("story #512: where a screenshot is from is no part of his answer", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: ONE}, 1);
  todosQuestionsAnswered(b, {todo: b.todos[0].id}, 2, "like this one\n(shot from: Work, Now; 390 by 844)\n(screenshot: /tmp/a.png)", {answers: true});
  assert.match(JSON.stringify(b.todos[0]), /like this one/);
  assert.doesNotMatch(JSON.stringify(b.todos[0]), /shot from/);
});

// ---------------------------------------------------------------- to-do #2487: a reply that asks back answers nothing
test("replyAsks: a question mark at the end or a question word first; a plain yes or a plain answer is not one", () => {
  for (const x of ["What does the second one mean", "why not both", "  how long would it take  ", "Which is safer?", "is that safe", "Does it keep the old links", "keep the redirect?", "do we need it?\n(screenshot: /tmp/a.png)", "do we need it?\n(shot from: To do, Needs you; 390 by 844)\n(screenshot: /tmp/a.png)"]) assert.equal(replyAsks(x), true, x);
  for (const x of ["", "yes", "Do it", "ok", "keep a redirect", "whatever you think is best", "doing it now is fine", "isolate it first", "red (recommended)"]) assert.equal(replyAsks(x), false, x);
});

test("todosQuestionsAnswered: a reply that asks back keeps the question open with no follow-up row; an option tap or a plain answer still closes", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: ONE}, 1);
  const q = b.todos[0], rows = b.todos.length;
  assert.deepEqual(todosQuestionsAnswered(b, {note: 7}, 2, "What does wait mean", {answers: true}), []);
  assert.deepEqual(todosQuestionsAnswered(b, {todo: q.id}, 2, "would it break the links?", {answers: true}), []);
  assert.deepEqual([q.done, q.followUp, b.todos.length], [false, undefined, rows], "still open, no follow-up row");
  assert.deepEqual(todosQuestionsAnswered(b, {todo: q.id}, 3, "Yes Ship", {answers: true}), [q.id], "the option tap closes it");
  assert.deepEqual([q.done, q.picked, q.pickedFree], [true, "yes ship", undefined]);
  assert.equal(questionReopenable(q), false, "his option tap: the coordinator may not reopen it");
  const c = box();
  todosNoteQuestions(c, {id: 8, app: "chat", text: ONE}, 1);
  const p = c.todos[0];
  assert.deepEqual(todosQuestionsAnswered(c, {note: 8}, 2, "ship it after lunch", {answers: true}), [p.id], "a plain answer still closes it");
  assert.deepEqual([p.done, p.picked, p.pickedFree], [true, "ship it after lunch", true]);
  assert.ok(c.todos.find(t => t.id === p.followUp), "and makes its follow-up row");
  assert.equal(questionReopenable(p), true, "his free words: the coordinator may reopen it");
  todosAct(c, p.id, "undo", 4);
  assert.deepEqual([p.done, p.picked, p.pickedFree, p.followUp, c.todos.length], [false, undefined, undefined, undefined, 1], "reopened; the untouched follow-up goes with it");
});

test("ear: a reply that asks back says its question is still open", () => {
  const lines = formatRows([{id: 4, app: "chat", text: "what does wait mean", replyTo: {kind: "note", id: 3, snippet: "ship it?", stillOpen: [{todo: 9}]}},
    {id: 5, app: "chat", text: "which is safer?", replyTo: {kind: "todo", id: 6, snippet: "Which branch?", stillOpen: [{todo: 6, card: true}]}}]);
  assert.ok(lines.includes("  still open: question to-do #9 is not answered: his reply asks something back. Answer him; the question closes on his pick or your --question-close"), lines.join("\n"));
  assert.ok(lines.includes("  still open: question to-do #6 is not answered: his reply asks something back. Answer him; the question closes on his pick"), lines.join("\n"));
  assert.ok(!lines.some(l => l.startsWith("  answered:")), lines.join("\n"));
});

test("bridge: a reply that asks back leaves the question open and says so; --todo-undo reopens a free-text close, never an option tap", async t => {
  const B = await startBridge(t), APP = pairedApp(path.join(B.jobs, "state"));
  const send = body => call(B, "POST", "/v1/terminal", {app: "chat", ...body}, APP);
  const a = await ask(B, "Rename the repo?");
  const before = (await call(B, "GET", "/v1/todos")).body.todos.length;
  const m = (await send({text: "What does rename change", replyTo: {kind: "note", id: a.note.id}, answers: true})).body;
  assert.equal((await qrows(B)).find(r => r.id === a.todo.id).done, false, "his question back leaves it open");
  assert.equal((await call(B, "GET", "/v1/todos")).body.todos.length, before, "no follow-up row");
  assert.deepEqual([m.replyTo.stillOpen, m.replyTo.answered, m.replyTo.followUps], [[{todo: a.todo.id}], undefined, undefined]);
  const polled = (await call(B, "GET", "/v1/terminal?app=chat&since=0")).body, row = (polled.msgs || polled.rows || []).find(x => x.id === m.id);
  assert.ok(formatRows([row]).some(l => l.startsWith(`  still open: question to-do #${a.todo.id} is not answered`)), formatRows([row]).join("\n"));
  await send({text: "yes, keep a redirect", replyTo: {kind: "note", id: a.note.id}, answers: true});
  assert.equal((await qrows(B)).find(r => r.id === a.todo.id).done, true, "a plain answer closes it");
  const undo = await call(B, "POST", "/v1/todos/" + a.todo.id + "/action", {action: "undo"}); // the coordinator's --todo-undo
  assert.equal(undo.status, 200, "closed by his free words: the coordinator may reopen it");
  assert.equal((await qrows(B)).find(r => r.id === a.todo.id).done, false);
  await send({text: "no", replyTo: {kind: "note", id: a.note.id}, answers: true}); // his option tap
  assert.equal((await qrows(B)).find(r => r.id === a.todo.id).done, true);
  assert.equal((await call(B, "POST", "/v1/todos/" + a.todo.id + "/action", {action: "undo"})).status, 403, "his option tap: refused");
  const c = {id: "qask-" + Date.now(), kind: "question", session: "s1", app: "chat", questions: [{question: "Which branch?", options: [{label: "main"}, {label: "release"}]}]};
  await call(B, "POST", "/v1/asks", c);
  const cr = (await qrows(B)).find(r => r.ask === c.id);
  const cm = (await send({text: "which one is safer?", replyTo: {kind: "todo", id: cr.id}, answers: true})).body;
  assert.equal((await call(B, "GET", "/v1/asks/" + c.id)).body.status, "open", "a card waits too");
  assert.deepEqual(cm.replyTo.stillOpen, [{todo: cr.id, card: true}]);
});
