// Story #460 (AC7): `stories.mjs parts` makes a story's parts as GitHub sub-issues and gives the story's to-do the
// matching parts, in one command (script, not model work). GitHub is the fake gh (tests/helpers/fake-gh-stories.mjs);
// the bridge is an http server in this test that runs the real to-do code (bridge/todos.mjs) on a box in memory.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {FAKE, issue} from "./helpers/fake-gh-stories.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {run, partsActions, partsTodo} from "../tools/stories.mjs";
import {todosAdd, todosAct, todosView} from "../bridge/todos.mjs";

const T0 = 1_800_000_000_000;
const STORY = "## Why\nBecause.\n\n## Acceptance criteria\n- [ ] AC1: It works\n";

// A bridge with the real to-do code. → {url, box, calls, close}
async function bridge(t, box = {last: 0, next: 0, todos: []}) {
  const calls = [];
  const view = () => todosView(box, null, {now: T0});
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", d => { raw += d; });
    req.on("end", () => {
      const send = (code, j) => { res.writeHead(code, {"content-type": "application/json"}); res.end(JSON.stringify(j)); };
      const b = raw ? JSON.parse(raw) : null;
      calls.push(req.method + " " + req.url + (b ? " " + JSON.stringify(b) : ""));
      try {
        if (req.url === "/v1/todos" && req.method === "GET") return send(200, view());
        if (req.url === "/v1/todos" && req.method === "POST") { const x = todosAdd(box, b, T0); return send(200, {todo: view().todos.find(y => y.id === x.id)}); }
        const m = /^\/v1\/todos\/(\d+)\/action$/.exec(req.url);
        if (m && req.method === "POST") { todosAct(box, +m[1], b.action, T0, b, () => null, () => null); return send(200, {todo: view().todos.find(y => y.id === +m[1])}); }
        send(404, {error: {message: "no route"}});
      } catch (err) { send(err.code || 500, {error: {message: err.message}}); }
    });
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  return {url: "http://127.0.0.1:" + srv.address().port, box, calls};
}

function forge(t, issues, extra = {}) {
  const dir = tempDir(t, "rh-parts-"), file = path.join(dir, "forge.json");
  fs.writeFileSync(file, JSON.stringify({repos: {"o/pub": {private: false, labels: ["story"]}}, log: [], issues, ...extra}));
  const state = () => JSON.parse(fs.readFileSync(file, "utf8"));
  const go = async (bridgeUrl, ...args) => {
    const out = [], err = [];
    let status;
    try { status = await run([...args, "--gh", `"${process.execPath}" "${FAKE}" "${file}"`, "--state-dir", path.join(dir, "state"), "--repos", "o/pub", "--lock-wait", "1", "--bridge", bridgeUrl, "--no-labels"], {out: s => out.push(s), err: s => err.push(s)}); }
    catch (e) { status = 1; err.push(e.message); }
    return {status, out: out.join("\n"), err: err.join("\n")};
  };
  return {state, go};
}
const ok = r => { assert.equal(r.status, 0, r.err + "\n" + r.out); return r; };

test("parts: each part a sub-issue of the story and a part of its to-do (the notes' To-do), with its issue", async t => {
  const b = await bridge(t);
  const row = todosAdd(b.box, {title: "Job", kind: "for-claude", why: "w"}, T0);
  const f = forge(t, [issue("o/pub", 2, {title: "Two", body: STORY + "\n## Notes\nTo-do " + row.id + "\n"})]);
  const r = ok(await f.go(b.url, "parts", "o/pub#2", "--part", "Store parts", "--part", "Draw the card"));
  assert.match(r.out, /o\/pub#2 parts:\n {2}1\. o\/pub#3 Store parts \(new\)\n {2}2\. o\/pub#4 Draw the card \(new\)/);
  assert.match(r.out, new RegExp("to-do #" + row.id + ": 2 parts \\(2 added or linked\\)"));
  const s = f.state();
  assert.deepEqual(s.issues.filter(i => i.parent).map(i => [i.number, i.parent, i.labels.length]), [[3, "o/pub#2", 0], [4, "o/pub#2", 0]], "sub-issues, no story label");
  assert.match(s.issues.find(i => i.number === 3).body, /^Part 1 of #2 \(Two\)/);
  assert.deepEqual(s.log, ["POST repos/o/pub/issues", "POST repos/o/pub/issues/2/sub_issues", "POST repos/o/pub/issues", "POST repos/o/pub/issues/2/sub_issues"]);
  assert.deepEqual(row.parts, [{n: 1, title: "Store parts", issue: "o/pub#3"}, {n: 2, title: "Draw the card", issue: "o/pub#4"}]);
  assert.deepEqual(todosView(b.box, null, {now: T0}).todos[0].parts.map(p => p.issue), ["o/pub#3", "o/pub#4"], "served with its issue");

  // again, with one more: nothing made twice, the new one added after
  const again = ok(await f.go(b.url, "parts", "o/pub#2", "--part", "store parts", "--part", "Draw the card", "--part", "Skill line"));
  assert.match(again.out, /3\. o\/pub#5 Skill line \(new\)/);
  assert.equal(f.state().issues.filter(i => i.parent).length, 3);
  assert.deepEqual(row.parts.map(p => [p.n, p.issue]), [[1, "o/pub#3"], [2, "o/pub#4"], [3, "o/pub#5"]]);
  const none = ok(await f.go(b.url, "parts", "o/pub#2", "--part", "Skill line"));
  assert.match(none.out, /3 parts, nothing to add/);
});

test("parts: no to-do on the story makes one (for-claude, on the story); an open one on the story is used", async t => {
  const b = await bridge(t);
  const f = forge(t, [issue("o/pub", 2, {title: "Two", body: STORY})]);
  const r = ok(await f.go(b.url, "parts", "o/pub#2", "--part", "A"));
  assert.match(r.out, /to-do #1 \(new\): 1 parts/);
  assert.deepEqual([b.box.todos[0].kind, b.box.todos[0].story, b.box.todos[0].parts[0].issue], ["for-claude", "o/pub#2", "o/pub#3"]);
  ok(await f.go(b.url, "parts", "o/pub#2", "--part", "B"));
  assert.equal(b.box.todos.length, 1, "the story's open to-do is found, not a second one made");
  assert.deepEqual(b.box.todos[0].parts.map(p => p.title), ["A", "B"]);
});

test("parts: a to-do part of the same title gets the issue, not a twin; --todo names the row; a done one is refused", async t => {
  const b = await bridge(t);
  const row = todosAdd(b.box, {title: "Job", kind: "for-claude", why: "w", parts: ["Store parts"]}, T0);
  const f = forge(t, [issue("o/pub", 2, {title: "Two", body: STORY})]);
  ok(await f.go(b.url, "parts", "o/pub#2", "--part", "Store parts", "--todo", "#" + row.id));
  assert.deepEqual(row.parts, [{n: 1, title: "Store parts", issue: "o/pub#3"}]);
  todosAct(b.box, row.id, "done", T0, {}, () => null, () => null);
  const r = await f.go(b.url, "parts", "o/pub#2", "--part", "More", "--todo", String(row.id));
  assert.equal(r.status, 1);
  assert.match(r.err, /is done/);
});

test("parts: GitHub refusing the sub-issue link is said, the issue stays; --bridge none skips the to-do; limits", async t => {
  const f = forge(t, [issue("o/pub", 2, {title: "Two", body: STORY}), issue("o/pub", 7, {title: "Shut", state: "CLOSED", body: STORY})], {refuseSubIssues: true});
  const r = ok(await f.go("none", "parts", "o/pub#2", "--part", "A"));
  assert.match(r.err, /refused o\/pub#8 as a sub-issue/);
  assert.match(r.err, /--bridge none/);
  assert.equal(f.state().issues.find(i => i.number === 8).title, "A");
  ok(await f.go("none", "parts", "o/pub#2", "--part", "A"));
  assert.equal(f.state().issues.filter(i => i.title === "A").length, 1, "the refused one is found again, not made twice");
  assert.equal((await f.go("none", "parts", "o/pub#7", "--part", "A")).status, 1, "a closed story gets no parts");
  const many = await f.go("none", "parts", "o/pub#2", ...Array.from({length: 13}, (_, i) => ["--part", "P" + i]).flat());
  assert.equal(many.status, 1);
  assert.match(many.err, /at most 12/);
  assert.equal((await f.go("none", "parts", "o/pub#2")).status, 1, "no --part");
});

test("partsActions and partsTodo: matched by issue, then title; notes, then the story's row", () => {
  const subs = [{ref: "o/r#3", title: "A"}, {ref: "o/r#4", title: "B"}, {ref: "o/r#5", title: "C"}];
  assert.deepEqual(partsActions({parts: [{n: 1, title: "x", issue: "O/R#3"}, {n: 2, title: "b"}]}, subs),
    [{action: "part", n: 2, issue: "o/r#4"}, {action: "part", title: "C", issue: "o/r#5"}]);
  const s = {repo: "o/r", number: 2, parsed: {notes: "To-do #9"}};
  const todos = [{id: 9, kind: "for-claude", done: true}, {id: 10, kind: "for-you", story: "o/r#2"}, {id: 11, kind: "open", story: "o/r#2"}];
  assert.equal(partsTodo(todos, s, null).id, 11, "the notes' row is done: the story's open work row");
  assert.equal(partsTodo([], s, null), null);
});
