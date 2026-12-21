// To-do #2167 (thin bridge M5, docs/plans/2026-12-22-thin-m5-served-words.md): the To do chips' time words. The bridge
// serves them in the Mac's time zone (the CLI, termboard and the legacy Swift panels read them); the board makes them
// itself in the DEVICE's zone (views/todos.mjs, by FFI in board/src/Bridge/Types/Todo.js, with no zone: the browser's).
// Two zones: a Mac in New York, an iPad in Manila (13 hours ahead in December).
import {test} from "node:test";
import assert from "node:assert/strict";
import {todosAdd, todosAct, todosView} from "../bridge/todos.mjs";
import {notBeforeText, todoRepeatText, startText, runText} from "../views/todos.mjs";

const MAC = "America/New_York", IPAD = "Asia/Manila";
const H = 3600e3;
const NOW = Date.UTC(2026, 11, 18, 17, 0); // Fri Dec 18 12:00 in New York, Sat Dec 19 01:00 in Manila
const withTz = (tz, f) => { const old = process.env.TZ; process.env.TZ = tz; try { return f(); } finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; } };
// The served rows, from a bridge whose process runs in `tz` (the Mac's zone).
function servedIn(tz) {
  return withTz(tz, () => {
    const box = {last: 0, next: 1, todos: []};
    const a = todosAdd(box, {title: "Renew the certificate", kind: "for-you", noDetail: true, notBefore: String(Date.UTC(2026, 11, 22, 2, 0))}, NOW); // Dec 21 21:00 NY
    const r = todosAdd(box, {title: "Read the digest", detail: "why", kind: "for-claude", every: "daily 07:00"}, NOW);
    const p = todosAdd(box, {title: "Weekly deps", detail: "why", kind: "for-you", every: "mon 09:00"}, NOW);
    todosAct(box, p.id, "pause", NOW);
    const d = todosAdd(box, {title: "Check the backups", detail: "why", kind: "for-claude", every: "24h"}, NOW - 25 * H);
    todosAct(box, d.id, "notbefore", NOW, {notBefore: "none"});
    todosAct(box, d.id, "done", NOW);
    const rows = todosView(box, null, {now: NOW}).todos;
    const of = id => rows.find(x => x.id === id);
    return {start: of(a.id), repeat: of(r.id), paused: of(p.id), run: rows.find(x => x.runOf && x.runOf.todo === d.id)};
  });
}

test("the bridge serves the chips' times in the Mac's zone, byte for byte as before", () => {
  const s = servedIn(MAC);
  assert.equal(s.start.chips[0].text, "from Dec 21 21:00");
  assert.deepEqual(s.start.waits, [{notBefore: Date.UTC(2026, 11, 22, 2, 0), label: "from Dec 21 21:00"}]);
  assert.equal(s.repeat.chips[0].text, "daily 07:00 · next Dec 19 07:00");
  assert.equal(s.paused.chips[0].text, "mon 09:00 · paused");
  assert.equal(s.run.runOf.text, "Run 1 · Dec 18 12:00");
});

test("the board makes them in the device's zone: an iPad in Manila reads its own clock, the Mac's served words are not drawn", () => {
  const s = servedIn(MAC);
  // what the board's FFI calls, from the served row's facts, on an iPad in Manila
  const ipad = f => withTz(IPAD, f);
  assert.equal(ipad(() => startText(s.start.notBefore, false, false, NOW)), "from Dec 22 10:00");
  assert.equal(ipad(() => todoRepeatText(s.repeat.repeat, NOW)), "daily 07:00 · next Dec 19 20:00", "the schedule's words are the Mac's; its next time the iPad's");
  assert.equal(ipad(() => todoRepeatText(s.paused.repeat, NOW)), "mon 09:00 · paused");
  assert.equal(ipad(() => runText(s.run.runOf.n, s.run.doneAt, NOW)), "Run 1 · Dec 19 01:00");
  // a zone named outright (as the device's own) says the same
  assert.equal(startText(s.start.notBefore, false, false, NOW, IPAD), "from Dec 22 10:00");
  assert.equal(notBeforeText(s.start.notBefore, NOW, MAC), "Dec 21 21:00");
});

test("in the same zone the board's words are the served ones (nothing changes for a device beside the Mac)", () => {
  for (const tz of [MAC, IPAD, "UTC", "Pacific/Kiritimati"]) {
    const s = servedIn(tz);
    withTz(tz, () => {
      assert.equal(startText(s.start.notBefore, false, false, NOW), s.start.chips[0].text, tz);
      assert.equal(todoRepeatText(s.repeat.repeat, NOW), s.repeat.chips[0].text, tz);
      assert.equal(todoRepeatText(s.paused.repeat, NOW), s.paused.chips[0].text, tz);
      assert.equal(runText(s.run.runOf.n, s.run.doneAt || s.run.created, NOW), s.run.runOf.text, tz);
    });
  }
});

test("the year shows when the time is not in this year, by the device's calendar", () => {
  const ms = Date.UTC(2027, 0, 1, 2, 0); // Dec 31 2026 21:00 in New York, Jan 1 2027 10:00 in Manila
  const now = Date.UTC(2026, 11, 31, 12, 0); // Dec 31 in both
  assert.equal(notBeforeText(ms, now, MAC), "Dec 31 21:00");
  assert.equal(notBeforeText(ms, now, IPAD), "Jan 1 2027 10:00");
  assert.equal(startText(ms, true, false, now, IPAD), "next Jan 1 2027 10:00");
  assert.equal(startText(ms, true, true, now, IPAD), "paused");
  assert.equal(todoRepeatText({text: "24h", due: ms}, now, IPAD), "24h · due since Jan 1 2027 10:00");
  assert.equal(todoRepeatText({text: "24h"}, now, IPAD), "24h · due now");
});
