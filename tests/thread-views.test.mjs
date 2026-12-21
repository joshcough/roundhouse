// tests/thread-views.test.mjs: thin bridge M9 (docs/plans/2026-12-22-thin-m9-thread.md). The chat thread's order and the
// Ask row's words are views/thread.mjs; the board runs them by FFI (board/test/Test/ThreadViewsSpec.purs), the bridge
// serves its window, pages and the transcript by the same file, and the served fields stay as they were.
import test from "node:test";
import assert from "node:assert/strict";
import {threadOrder, askWork, askWords, askText} from "../views/thread.mjs";
import {boardThread} from "../bridge/board.mjs";
import {rowOrder} from "../bridge/transcript.mjs";

// The order boardThread used before M9, written out: the shared one must equal it.
const oldOrder = (a, b) => a.t - b.t || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id - b.id);

test("threadOrder: time, then msg before note, then id by number; the same as the bridge's old order on shuffled rows", () => {
  const rows = [];
  for (let i = 0; i < 60; i++) rows.push({kind: i % 3 ? "msg" : "note", id: (i * 7919) % 101 + 1, t: 1000 + (i % 5) * 10});
  for (let n = 0; n < 20; n++) {
    const shuffled = rows.map(r => [Math.sin(n * 31 + r.id * 17 + r.t), r]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
    assert.deepEqual([...shuffled].sort(threadOrder), [...shuffled].sort(oldOrder));
  }
  assert.deepEqual([{kind: "msg", id: 10, t: 1}, {kind: "note", id: 2, t: 1}, {kind: "msg", id: 9, t: 1}].sort(threadOrder).map(r => r.kind + r.id), ["msg9", "msg10", "note2"]);
  assert.equal(rowOrder, threadOrder, "the transcript's order is the shared one");
});

test("askWords / askText: job or agent (anything else reads as an agent); the served text keeps the ❓", () => {
  assert.equal(askWork("job"), "job");
  assert.equal(askWork("agent"), "agent");
  assert.equal(askWork(undefined), "agent");
  assert.equal(askWords("job"), "What is going on with this job?");
  assert.equal(askText("agent"), "\u2753 What is going on with this agent?");
});

test("boardThread: an Ask row carries ask (the board's words) and the same text as before; other rows gain nothing; rows in the shared order", () => {
  const term = {msgs: [
    {id: 3, t: 100, app: "chat", acked: true, text: "hi", receivedAt: 100},
    {id: 7, t: 100, app: "chat", kind: "reaction", react: {agent: "bj1", work: "job", emoji: "\u2753"}, text: "Run the UI tests", receivedAt: 100},
    {id: 12, t: 90, app: "chat", acked: true, text: "first", receivedAt: 90},
  ]};
  const inbox = {notes: [{id: 2, t: 100, app: "chat", from: "terminal", text: "a note"}]};
  const r = boardThread(term, inbox, "chat");
  assert.deepEqual(r.rows.map(x => x.kind + x.id), ["msg12", "msg3", "msg7", "note2"]);
  const ask = r.rows.find(x => x.id === 7);
  assert.equal(ask.ask, "job");
  assert.equal(ask.text, "\u2753 What is going on with this job?", "an older board draws the served text");
  assert.equal(ask.replyTo.work, "job");
  for (const x of r.rows.filter(x => x.id !== 7)) assert.equal("ask" in x, false);
});
