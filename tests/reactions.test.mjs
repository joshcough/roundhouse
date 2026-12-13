// tests/reactions.test.mjs — tapbacks (#1814, #1817): his reaction on a note (POST /v1/inbox/react) is stored on the note
// and queued as a kind:"reaction" row the watcher prints as REACTION, never owed; the AI's reaction on his row
// (--react n ❤️ → POST /v1/terminal/react) is stored on the row, marks it done and read, sends no note, and rides the ticks.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
async function bridge(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-bridge-react-"));
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  t.after(() => { child.kill("SIGKILL"); rmSync(dir, {recursive: true, force: true, maxRetries: 10}); });
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  return {port, B,
    post: (p, o) => fetch(B + p, {method: "POST", headers: H, body: JSON.stringify(o)}).then(async r => ({status: r.status, json: await r.json()})),
    get: p => fetch(B + p).then(r => r.json())};
}
const HEART = "❤️", UP = "\u{1F44D}";

test("his reaction on a note: stored on the note, one REACTION row (not acked, never owed), a repeat queues nothing, removing sends an un-react row; bad emoji 400, unknown note 404", async t => {
  const b = await bridge(t);
  const note = (await b.post("/v1/inbox", {text: "Shall I make the Agents column wider?\nIt is 220 now.", app: "chat"})).json;
  const before = (await b.get("/v1/terminal?since=0&app=chat")).last;
  let r = await b.post("/v1/inbox/react", {note: note.id, emoji: HEART});
  assert.equal(r.status, 200); assert.equal(r.json.reaction, HEART); assert.ok(r.json.row > before);
  assert.equal((await b.get("/v1/inbox?app=chat")).notes.find(n => n.id === note.id).reaction, HEART);
  const rows = (await b.get("/v1/terminal?since=" + before + "&app=chat")).msgs;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "reaction"); assert.deepEqual(rows[0].react, {note: note.id, emoji: HEART});
  assert.equal(rows[0].text, "Shall I make the Agents column wider? It is 220 now.");
  assert.equal(rows[0].acked, undefined, "no ticks, no canned ack");
  assert.equal((await b.post("/v1/inbox/react", {note: note.id, emoji: "❤"})).json.row, null, "the same heart (even without FE0F) again queues nothing");
  r = await b.post("/v1/inbox/react", {note: note.id, emoji: UP});
  assert.equal(r.json.reaction, UP, "one reaction per note: the new one replaces it");
  r = await b.post("/v1/inbox/react", {note: note.id, emoji: ""});
  assert.equal(r.json.reaction, null);
  const all = (await b.get("/v1/terminal?since=" + before + "&app=chat")).msgs;
  assert.deepEqual(all.map(m => m.react), [{note: note.id, emoji: HEART}, {note: note.id, emoji: UP}, {note: note.id, emoji: UP, off: true}]);
  assert.equal((await b.get("/v1/inbox?app=chat")).notes.find(n => n.id === note.id).reaction, undefined);
  assert.equal((await b.post("/v1/inbox/react", {note: note.id, emoji: "\u{1F600}"})).status, 400);
  assert.equal((await b.post("/v1/inbox/react", {note: 99999, emoji: HEART})).status, 404);
  assert.equal((await b.post("/v1/terminal/read", {id: all[0].id})).status, 200, "--read acks it");
});

test("--react n ❤️: the row gets the reaction, is done and read, no note is sent; the app's poll carries it in ticks; a bad emoji fails", async t => {
  const b = await bridge(t);
  await b.get("/v1/terminal?since=0&app=chat"); // a watcher: his message is acked live
  const m = (await b.post("/v1/terminal", {text: "[NR Chat] make it blue", app: "chat"})).json;
  const notesBefore = (await b.get("/v1/inbox?app=chat")).notes.length;
  const cli = (...args) => new Promise(resolve => {
    const c = spawn(process.execPath, [RUN, "--port", String(b.port), ...args], {stdio: ["ignore", "pipe", "pipe"]});
    let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; });
    c.on("exit", code => resolve({code, o}));
  });
  const ok = await cli("--react", String(m.id), HEART);
  assert.equal(ok.code, 0, ok.o); assert.match(ok.o, new RegExp("#" + m.id + " reacted " + HEART));
  assert.equal((await b.get("/v1/inbox?app=chat")).notes.length, notesBefore, "no note");
  const tick = (await b.get("/v1/inbox?app=chat")).ticks.find(x => x.id === m.id);
  assert.equal(tick.reaction, HEART); assert.ok(tick.readAt, "read");
  const row = (await b.get("/v1/terminal?since=0&app=chat")).msgs.find(x => x.id === m.id);
  assert.ok(row.done, "done");
  const bad = await cli("--react", String(m.id), "\u{1F600}");
  assert.equal(bad.code, 1);
  assert.equal((await cli("--react", "x")).code, 2);
});

test("--react on a row he did not type (his REACTION row, #1826) is refused: it has no bubble, so the tapback would vanish", async t => {
  const b = await bridge(t);
  await b.get("/v1/terminal?since=0&app=chat");
  const note = (await b.post("/v1/inbox", {text: "Mostly yes: smooth scroll is shared code.", app: "chat"})).json;
  const rx = (await b.post("/v1/inbox/react", {note: note.id, emoji: HEART})).json;
  const r = await b.post("/v1/terminal/react", {id: rx.row, emoji: UP});
  assert.equal(r.status, 409); assert.match(r.json.error.message, /reaction row/);
  const row = (await b.get("/v1/terminal?since=0&app=chat")).msgs.find(x => x.id === rx.row);
  assert.equal(row.reaction, undefined, "nothing stored");
});
