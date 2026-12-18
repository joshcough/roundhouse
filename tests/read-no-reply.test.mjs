// tests/read-no-reply.test.mjs — #1554 (Roundhouse #293): a bare --read on a message he typed in a chat app is refused
// (the AI answered "thanks" only in the terminal and the chat kept its typing dots); --read --no-reply passes and the row
// says noReply, which ends the dots; rows not from a person (REACTION, hand-offs) keep the plain --read.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import path from "node:path";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {boardThread} from "../bridge/board.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
async function bridge(t) {
  const dir = tempDir(t, "nr-bridge-read-");
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  const cli = (...args) => new Promise(resolve => {
    const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {stdio: ["ignore", "pipe", "pipe"]});
    let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; });
    c.on("exit", code => resolve({code, o}));
  });
  return {port, B, cli,
    post: (p, o) => fetch(B + p, {method: "POST", headers: H, body: JSON.stringify(o)}).then(async r => ({status: r.status, json: await r.json()})),
    get: p => fetch(B + p).then(r => r.json())};
}

test("a bare --read on his chat message is refused and marks nothing; --read --no-reply reads it and the tick says noReply", async t => {
  const b = await bridge(t);
  await b.get("/v1/terminal?since=0&app=chat"); // a watcher: his message is acked live
  const m = (await b.post("/v1/terminal", {text: "[NR Chat] thanks", app: "chat"})).json;
  const bare = await b.cli("--read", String(m.id));
  assert.equal(bare.code, 3, bare.o);
  assert.match(bare.o, /--read refused/);
  assert.match(bare.o, new RegExp("--done " + m.id + " \"text\""), "it says to answer with --done");
  assert.match(bare.o, /--no-reply/);
  let tick = (await b.get("/v1/inbox?app=chat")).ticks.find(x => x.id === m.id);
  assert.equal(tick.noReply, undefined);
  const notesBefore = (await b.get("/v1/inbox?app=chat")).notes.length;
  const ok = await b.cli("--read", String(m.id), "--no-reply");
  assert.equal(ok.code, 0, ok.o);
  assert.match(ok.o, new RegExp("#" + m.id + " read, no reply"));
  tick = (await b.get("/v1/inbox?app=chat")).ticks.find(x => x.id === m.id);
  assert.ok(tick.readAt, "read");
  assert.equal(tick.noReply, true, "the dots end");
  assert.equal((await b.get("/v1/inbox?app=chat")).notes.length, notesBefore, "no note");
});

test("rows not from a person keep the plain --read: his REACTION row and a hand-off from another app", async t => {
  const b = await bridge(t);
  await b.get("/v1/terminal?since=0&app=chat");
  const note = (await b.post("/v1/inbox", {text: "Shall I?", app: "chat"})).json;
  const rx = (await b.post("/v1/inbox/react", {note: note.id, emoji: "❤️"})).json;
  const r1 = await b.cli("--read", String(rx.row));
  assert.equal(r1.code, 0, r1.o); assert.match(r1.o, new RegExp("#" + rx.row + " read$", "m"));
  const fwd = (await b.post("/v1/terminal", {text: "from tuner", app: "chat", fwd: "tuner"})).json;
  const r2 = await b.cli("--read", String(fwd.id));
  assert.equal(r2.code, 0, r2.o);
});

test("a row already answered with --done takes a plain --read", async t => {
  const b = await bridge(t);
  await b.get("/v1/terminal?since=0&app=chat");
  const m = (await b.post("/v1/terminal", {text: "[NR Chat] is it signed?", app: "chat"})).json;
  assert.equal((await b.post("/v1/terminal/done", {id: m.id, text: "Yes, signed."})).status, 200);
  assert.equal((await b.post("/v1/terminal/read", {id: m.id})).status, 200);
});

test("the board's thread carries noReply on his message, so its typing dots end", () => {
  const box = {msgs: [
    {id: 1, t: 1000, app: "chat", acked: true, text: "thanks", receivedAt: 1000, deliveredAt: 1100, readAt: 1200, noReply: 1200},
    {id: 2, t: 2000, app: "chat", acked: true, text: "and this?", receivedAt: 2000, deliveredAt: 2100, readAt: 2200},
  ]};
  const rows = boardThread(box, {notes: []}, "chat").rows;
  assert.equal(rows.find(r => r.id === 1).noReply, true);
  assert.equal(rows.find(r => r.id === 2).noReply, undefined);
});
