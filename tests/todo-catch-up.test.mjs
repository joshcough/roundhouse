// tests/todo-catch-up.test.mjs — Catch up (docs/plans/2026-12-11-todo-catch-up.md): a done row he did not finish himself
// is `unseen` until he marks it seen. The store's who-finished rule, the old rows, mark seen / mark all, and on a real
// bridge: the board and an app may mark seen, the CLI may not.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync, mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {testPort} from "./helpers/port.mjs";
import {todosAdd, todosAct, todosView, todosSettle, todosSync, todosQuestionCards, todosNoteQuestions, todosQuestionsAnswered, todosQuestionsExpire, todosSeen, todosGraph, todosText, TODOS_DONE_MAX, TODO_SEEN_MAX} from "../bridge/todos.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {pairedApp} from "./helpers/app-key.mjs";

const box = () => ({last: 0, next: 0, todos: []});
const row = (b, id) => b.todos.find(t => t.id === id);
const served = (b, id) => todosView(b).todos.find(t => t.id === id);

test("catch up: his own tick is seen; a CLI tick is unseen (doneBy claude); undo drops it; a re-tick by him is seen", () => {
  const b = box();
  const a = todosAdd(b, {title: "Mine"}, 1), c = todosAdd(b, {title: "Claude's"}, 2);
  todosAct(b, a.id, "done", 10, {}, undefined, undefined, true);
  assert.equal(row(b, a.id).unseen, undefined); assert.equal(row(b, a.id).doneBy, undefined);
  todosAct(b, c.id, "done", 11, {}, undefined, undefined, false);
  assert.equal(row(b, c.id).unseen, true); assert.equal(row(b, c.id).doneBy, "claude");
  assert.equal(served(b, c.id).unseen, true, "served on the done row");
  assert.match(todosText(todosView(b).todos, {all: true}), /Claude's · not seen yet/);
  todosAct(b, c.id, "undo", 12);
  assert.equal(row(b, c.id).unseen, undefined); assert.equal(row(b, c.id).doneBy, undefined);
  todosAct(b, c.id, "done", 13); // the store's default: his own
  assert.equal(row(b, c.id).unseen, undefined);
});

test("catch up: closes-on on his for-you row is unseen (yours); a source tick is routine; a sync reopen drops it", () => {
  const b = box();
  const t = todosAdd(b, {title: "Auto"}, 1, () => ({id: "w1", state: "running", label: "W"}), undefined);
  todosAct(b, t.id, "closes", 2, {closesOn: ["agent:w1"]}, () => ({id: "w1", state: "running", label: "W"}));
  todosSettle(b, [{id: "w1", state: "done", label: "W"}], 3);
  assert.equal(row(b, t.id).doneBy, "auto"); assert.equal(row(b, t.id).unseen, true);
  const s = {source: "issue", repos: ["o/r"], rows: [{ext: "issue:github:o/r#1", repo: "o/r", title: "Issue", url: "https://x.example/1"}]};
  const id = todosSync(b, s, 4).added[0];
  todosSync(b, {...s, rows: []}, 5);
  assert.equal(row(b, id).doneBy, "source"); assert.equal(row(b, id).unseen, undefined, "closed at its source: routine");
  todosSync(b, s, 6);
  assert.equal(row(b, id).done, false); assert.equal(row(b, id).unseen, undefined, "reopened: not unseen");
});

test("catch up: question outcomes — answered, timed out and Claude decided are seen; withdrawn, closed, superseded are unseen (failure); against-pref is unseen", () => {
  const b = box();
  const card = id => ({id, questions: [{question: "Q " + id + "?", options: [{label: "A"}, {label: "B"}]}]});
  todosQuestionCards(b, [card("card-aaaa1"), card("card-bbbb2"), card("card-cccc3"), card("card-dddd4")], 1);
  const st = {"card-aaaa1": {status: "answered", answers: {"Q?": "A"}}, "card-bbbb2": "expired", "card-cccc3": "gone", "card-dddd4": ""};
  todosQuestionCards(b, [], 2, id => st[id]);
  const byAsk = a => b.todos.find(t => t.ask === a);
  assert.equal(byAsk("card-aaaa1").unseen, undefined, "his answer");
  assert.equal(byAsk("card-bbbb2").unseen, undefined, "timed out on its default: routine");
  for (const a of ["card-cccc3", "card-dddd4"]) { assert.equal(byAsk(a).unseen, true, a + " " + byAsk(a).outcome); assert.equal(byAsk(a).catchUp, "failure"); }
  todosQuestionCards(b, [card("card-cccc3")], 3);
  assert.equal(byAsk("card-cccc3").unseen, undefined, "reopened card"); assert.equal(byAsk("card-cccc3").catchUp, undefined);

  todosNoteQuestions(b, {id: 7, text: "QUESTION: Ship? Options: yes (recommended) | no [expires: 10m]\nQUESTION: Name it? [expires: never]"}, 10);
  const [n1, n2] = b.todos.filter(t => t.note === 7);
  todosQuestionsExpire(b, 10 + 11 * 60000);
  assert.equal(row(b, n1.id).outcome, "timed out"); assert.equal(row(b, n1.id).unseen, undefined);
  todosQuestionsAnswered(b, {todo: n1.id}, 20 * 60000, "no");
  assert.equal(row(b, n1.id).outcome, "answered"); assert.equal(row(b, n1.id).unseen, undefined, "his late answer: seen");
  todosNoteQuestions(b, {id: 8, text: "QUESTION: Colour?"}, 30 * 60000);
  const n3 = b.todos.find(t => t.note === 8);
  todosAct(b, n2.id, "decide", 30 * 60000, {decided: "call it Moon"});
  assert.equal(row(b, n2.id).unseen, undefined, "Claude decided: routine");
  todosAct(b, n3.id, "decide", 30 * 60000, {decided: "red, though he said he likes blue", attention: "against-pref"});
  assert.deepEqual([row(b, n3.id).unseen, row(b, n3.id).catchUp], [true, "against-pref"]);

  const many = box();
  todosNoteQuestions(many, {id: 1, text: Array.from({length: 10}, (_, k) => "QUESTION: q" + k).join("\n")}, 1);
  for (let n = 2; n <= 6; n++) todosNoteQuestions(many, {id: n, text: Array.from({length: 10}, (_, k) => "QUESTION: n" + n + " q" + k).join("\n")}, n);
  const sup = many.todos.filter(t => t.outcome === "superseded");
  assert.ok(sup.length > 0 && sup.every(t => t.unseen === true), "superseded rows are unseen");
});

test("catch up: rows done before this (no field) read as seen; seen and mark all; the done cap drops seen rows first", () => {
  const b = box();
  b.todos.push({id: 1, title: "Old", kind: "for-you", created: 1, done: true, doneAt: 2, doneBy: "auto", rev: 1});
  b.next = 1; b.last = 1;
  assert.equal(served(b, 1).unseen, undefined, "migration: an old done row is seen");
  assert.equal(todosAct(b, 1, "seen", 3).changed, false, "an old done row is already seen");
  const t = todosAdd(b, {title: "New"}, 4);
  assert.throws(() => todosAct(b, t.id, "seen", 5), e => e.code === 400, "an open row is not marked seen");
  todosAct(b, t.id, "done", 6, {}, undefined, undefined, false);
  const last = b.last;
  assert.deepEqual(todosAct(b, t.id, "seen", 7), {todo: row(b, t.id), changed: true});
  assert.ok(b.last > last); assert.equal(row(b, t.id).unseen, undefined);
  assert.equal(todosAct(b, t.id, "seen", 8).changed, false, "a repeat changes nothing");

  const m = box();
  const ids = [1, 2, 3].map(k => todosAdd(m, {title: "r" + k}, k).id);
  for (const id of ids) todosAct(m, id, "done", 10 + id, {}, undefined, undefined, false);
  assert.deepEqual(todosSeen(m, [ids[0], ids[1], 999]), [ids[0], ids[1]], "only the ids given (a row that came since stays)");
  assert.equal(row(m, ids[2]).unseen, true);
  for (const bad of [null, "1", [0], [1.5], Array.from({length: TODO_SEEN_MAX + 1}, (_, k) => k + 1)]) assert.throws(() => todosSeen(m, bad), e => e.code === 400, JSON.stringify(bad).slice(0, 30));

  const c = box();
  const un = todosAdd(c, {title: "unseen first done"}, 1).id;
  todosAct(c, un, "done", 2, {}, undefined, undefined, false);
  for (let k = 0; k < TODOS_DONE_MAX; k++) { const id = todosAdd(c, {title: "seen " + k}, 10 + k).id; todosAct(c, id, "done", 1000 + k); }
  assert.ok(row(c, un), "the oldest done row is unseen: a seen one goes instead");
  assert.equal(c.todos.filter(t => t.done).length, TODOS_DONE_MAX);
  const full = box(); // 200 unseen done rows: his own tick is never the one dropped (code review)
  for (let k = 0; k < TODOS_DONE_MAX; k++) { const id = todosAdd(full, {title: "u" + k}, k).id; todosAct(full, id, "done", 100 + k, {}, undefined, undefined, false); }
  const mine = todosAdd(full, {title: "mine"}, 999).id;
  todosAct(full, mine, "done", 5000);
  assert.ok(row(full, mine) && row(full, mine).done, "his tick stays");
  assert.equal(full.todos.filter(t => t.done).length, TODOS_DONE_MAX, "the oldest unseen one went instead");
});

test("catch up: the graph marks done unseen nodes", () => {
  const b = box();
  const a = todosAdd(b, {title: "A"}, 1), w = todosAdd(b, {title: "W", blockedBy: [String(a.id)]}, 2);
  todosAct(b, a.id, "done", 3, {}, undefined, undefined, false);
  const g = todosGraph(b, null, 4);
  assert.equal(g.nodes.find(n => n.todo === a.id).unseen, true);
  assert.equal(g.nodes.find(n => n.todo === w.id).unseen, undefined);
});

// ---------------------------------------------------------------- a real bridge
const sleep = ms => new Promise(r => setTimeout(r, ms));
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : typeof body === "string" ? body : JSON.stringify(body);
    const r = http.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-catchup-"));
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TESTS_PEER_HEADER: "x-test-peer", NR_TEST_PROFILE: "{}"}, stdio: ["ignore", "pipe", "pipe"]});
  t.after(() => { child.kill("SIGKILL"); rmSync(dir, {recursive: true, force: true, maxRetries: 10}); });
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const b = {port, state: path.join(dir, "jobs", "state")};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.keyed = async (method, p, body) => {
    if (!b.key) b.key = (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1];
    return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + port, "content-type": "application/json"}, body);
  };
  return b;
}
const local = {"content-type": "application/json"};

test("catch up on a bridge: a CLI tick is unseen; the CLI may not mark seen (403, either route); the board and an app may", async t => {
  const b = await bridge(t);
  const add = async title => JSON.parse((await b.req("POST", "/v1/todos", local, {title, detail: "why", kind: "for-you"})).text).todo.id;
  const [x, y, z, me] = [await add("x"), await add("y"), await add("z"), await add("me")];
  for (const id of [x, y, z]) assert.equal((await b.req("POST", `/v1/todos/${id}/action`, local, {action: "done"})).status, 200);
  assert.equal((await b.keyed("POST", `/v1/todos/${me}/action`, {action: "done"})).status, 200, "his tick on the board");
  const rows = async () => JSON.parse((await b.req("GET", "/v1/todos", local)).text).todos;
  const of = async id => (await rows()).find(t => t.id === id);
  assert.equal((await of(x)).unseen, true); assert.equal((await of(x)).doneBy, "claude");
  assert.equal((await of(me)).unseen, undefined);

  const cli1 = await b.req("POST", `/v1/todos/${x}/action`, local, {action: "seen"});
  assert.equal(cli1.status, 403, cli1.text);
  const cli2 = await b.req("POST", "/v1/todos/seen", local, {ids: [x, y, z]});
  assert.equal(cli2.status, 403, cli2.text);
  assert.equal((await of(x)).unseen, true, "nothing changed");

  const board = await b.keyed("POST", `/v1/todos/${x}/action`, {action: "seen"});
  assert.equal(board.status, 200, board.text); assert.equal(JSON.parse(board.text).todo.unseen, undefined);
  assert.equal((await b.req("POST", `/v1/todos/${y}/action`, {...local, "x-nr-app": "agent-console", "x-nr-device": "mac-1"}, {action: "seen"})).status, 403, "the app's header alone is not his tap");
  const app = await b.req("POST", `/v1/todos/${y}/action`, {...local, ...pairedApp(b.state, {app: "agent-console", device: "mac-1"})}, {action: "seen"});
  assert.equal(app.status, 200, app.text);
  const all = await b.keyed("POST", "/v1/todos/seen", {ids: [x, y, z]});
  assert.equal(all.status, 200, all.text); assert.deepEqual(JSON.parse(all.text).seen, [z]);
  assert.ok((await rows()).every(t => !t.unseen));
  assert.equal((await b.keyed("POST", "/v1/todos/seen", {ids: "all"})).status, 400);
  assert.equal((await b.req("POST", "/v1/todos/seen", {"content-type": "text/plain", ...pairedApp(b.state, {device: "mac-2"})}, JSON.stringify({ids: [x]}))).status, 415);
});
