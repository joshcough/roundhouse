// To-do #2195: a waiting row says why, closed (one short line) and opened (a line per wait, each with where a tap
// jumps), from what GET /v1/todos serves for it and the board's changes (a change's title is never on the row).
import {test} from "node:test";
import assert from "node:assert/strict";
import {blockedWhy, dayText} from "../views/todos.mjs";
import {todosView, todosAdd, todosAct} from "../bridge/todos.mjs";

const Z = "Asia/Manila";
const NOW = Date.UTC(2026, 11, 22, 4, 0); // Dec 22 12:00 in Manila
const JAN10 = Date.UTC(2027, 0, 9, 16, 0); // Jan 10 2027 00:00 in Manila
const opts = {now: NOW, zone: Z, one: "PR", changes: [{id: "gh:o/r#462", ref: "#462", title: "Fit the top bar"}]};
// the pieces of the closed line (`parts`) have their own test below
const why = waits => { const w = blockedWhy({id: 9, title: "T", waits}, opts); if (!w) return w; const {parts, ...rest} = w; return rest; };

test("a row that waits on a date only: dated, its day closed, the day and time opened, in the device's zone", () => {
  const w = why([{notBefore: JAN10, label: "from MAC WORDS"}]);
  assert.deepEqual(w, {dated: true, until: JAN10, short: "Waits until Jan 10 2027", lines: [{text: "Waits until Jan 10 2027 00:00", target: "", warn: false}]});
  assert.equal(blockedWhy({waits: [{notBefore: JAN10}]}, {...opts, zone: "America/New_York"}).lines[0].text, "Waits until Jan 9 2027 11:00");
  // this year: no year; today: the time only
  assert.equal(why([{notBefore: Date.UTC(2026, 11, 24, 1, 0)}]).short, "Waits until Dec 24");
  assert.equal(why([{notBefore: Date.UTC(2026, 11, 22, 13, 0)}]).short, "Waits until 21:00");
});

test("one row, two rows: their numbers and titles closed (cut where the line ends), each number and title opened, each a jump", () => {
  assert.deepEqual(why([{todo: 2194, title: "Ship the fix"}]), {dated: false, until: 0, short: "Waits on #2194 Ship the fix", lines: [{text: "Waits on #2194 Ship the fix", target: "todo:2194", warn: false}]});
  const two = why([{todo: 2194, title: "Ship the fix"}, {todo: 2196, title: "Check it"}]);
  assert.equal(two.short, "Waits on #2194 Ship the fix, #2196 Check it");
  assert.deepEqual(two.lines.map(l => l.text), ["Waits on #2194 Ship the fix", "Waits on #2196 Check it"]);
  assert.deepEqual(two.lines.map(l => l.target), ["todo:2194", "todo:2196"]);
});

test("an agent by its label, a change by its title (the ref alone when the board has not got it), a problem in warn", () => {
  assert.deepEqual(why([{agent: "a1", label: "blocked-why"}]), {dated: false, until: 0, short: "Waits on agent blocked-why", lines: [{text: "Waits on agent blocked-why", target: "agent:a1", warn: false}]});
  assert.deepEqual(why([{agent: "a1", label: "build", problem: "failed"}]), {dated: false, until: 0, short: "Waits on agent build (failed)", lines: [{text: "Waits on agent build · failed", target: "agent:a1", warn: true}]});
  assert.deepEqual(why([{change: "gh:o/r#462", label: "#462"}]), {dated: false, until: 0, short: "Waits on PR #462", lines: [{text: "Waits on PR #462 Fit the top bar", target: "change:gh:o/r#462", warn: false}]});
  assert.equal(why([{change: "gh:o/r#9", label: "#9", problem: "closed"}]).lines[0].text, "Waits on PR #9 · closed");
  assert.equal(blockedWhy({waits: [{change: "c", label: "!3"}]}, {now: NOW}).short, "Waits on Change !3"); // no word for a change: "Change"
});

test("a mix: rows, changes, agents, then the date after a dot; a kind this board does not know by its label", () => {
  const w = why([{agent: "a1", label: "x"}, {todo: 3, title: "A"}, {notBefore: JAN10}, {change: "gh:o/r#462", label: "#462"}]);
  assert.equal(w.short, "Waits on #3 A, PR #462, agent x · until Jan 10 2027");
  assert.equal(w.dated, false);
  assert.deepEqual(w.lines.map(l => l.text), ["Waits on #3 A", "Waits on PR #462 Fit the top bar", "Waits on agent x", "Waits until Jan 10 2027 00:00"]);
  assert.deepEqual(why([{label: "a robot"}]).lines, [{text: "Waits on a robot", target: "", warn: false}]);
});

test("to-do #2204: the closed line in pieces, each wait with the words before it, joined they are the line", () => {
  const w = blockedWhy({waits: [{agent: "a1", label: "x"}, {todo: 3, title: "A"}, {notBefore: JAN10}, {change: "gh:o/r#462", label: "#462"}]}, opts);
  assert.deepEqual(w.parts, [{sep: "Waits on ", text: "#3 A"}, {sep: ", ", text: "PR #462"}, {sep: ", ", text: "agent x"}, {sep: " · ", text: "until Jan 10 2027"}]);
  assert.equal(w.parts.map(p => p.sep + p.text).join(""), w.short);
  assert.deepEqual(blockedWhy({waits: [{notBefore: JAN10}]}, opts).parts, [{sep: "Waits until ", text: "Jan 10 2027"}]);
});

test("nothing to say: no waits, a done row, junk", () => {
  assert.equal(blockedWhy({id: 1, title: "T"}), null);
  assert.equal(blockedWhy({id: 1, done: true, waits: [{todo: 2}]}), null);
  assert.equal(blockedWhy({id: 1, waits: [null, 3]}), null);
  assert.equal(blockedWhy(null), null);
});

test("from what the bridge serves: a dated row and a row waiting on another", () => {
  const box = {last: 0, next: 1, todos: []};
  const a = todosAdd(box, {title: "First", kind: "for-claude"}, NOW);
  todosAdd(box, {title: "Later on", kind: "for-claude", notBefore: new Date(JAN10).toISOString()}, NOW);
  const c = todosAdd(box, {title: "After", kind: "for-claude"}, NOW);
  todosAct(box, c.id, "block", NOW, {waitsOn: [String(a.id)]});
  const served = new Map(todosView(box, null, {now: NOW}).todos.map(r => [r.title, r]));
  assert.deepEqual(blockedWhy(served.get("Later on"), opts), {dated: true, until: JAN10, short: "Waits until Jan 10 2027", parts: [{sep: "Waits until ", text: "Jan 10 2027"}], lines: [{text: "Waits until Jan 10 2027 00:00", target: "", warn: false}]});
  assert.equal(blockedWhy(served.get("After"), opts).lines[0].text, "Waits on #" + a.id + " First");
  assert.equal(blockedWhy(served.get("First"), opts), null);
});

test("dayText: the day, the year when not this year's, the time when today", () => {
  assert.equal(dayText(JAN10, NOW, Z), "Jan 10 2027");
  assert.equal(dayText(Date.UTC(2026, 11, 22, 13, 5), NOW, Z), "21:05");
});
