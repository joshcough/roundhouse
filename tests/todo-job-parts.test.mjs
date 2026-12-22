// Story #460 (AC1, AC3, AC4): a job in parts. A to-do's parts each name a worker and a PR; the settle ticks a part when
// its PR merges (a script, never a model turn) and the row only when the last part is done; a parked part shows as
// parked and keeps the row open; the row's own worker no longer closes it while a part is open.
import test from "node:test";
import assert from "node:assert/strict";
import {todosAdd, todosAct, todosSettle, todosStart, todosView, todosNeedAgents, todosNeedChanges} from "../bridge/todos.mjs";
import {jobPartsParse, JOB_PARTS_MAX, jobPartReadyText} from "../bridge/todo-job-parts.mjs";
import {briefPart} from "../tools/brief-steps.mjs";
import {agentsAuto, agentsSweep, agentsView, AGENT_YOUNG_MS} from "../bridge/agents.mjs";
import {todoArgs} from "../bridge/server.mjs";

const box = () => ({last: 0, next: 0, todos: []});
const T0 = 1_800_000_000_000;
const add = (b, parts = ["Store parts", "Draw the card", "Skill line"]) => todosAdd(b, {title: "Job", kind: "for-claude", why: "one card", parts}, T0);
const agent = (id, state, more = {}) => ({id, label: "Worker " + id, state, ...more});
const served = (b, id) => todosView(b, null, {now: T0}).todos.find(t => t.id === id);

test("a to-do is added with parts, each numbered; too many or on a for-you row is refused", () => {
  const b = box(), t = add(b);
  assert.deepEqual(t.parts, [{n: 1, title: "Store parts"}, {n: 2, title: "Draw the card"}, {n: 3, title: "Skill line"}]);
  assert.deepEqual(served(b, t.id).parts.map(p => p.n), [1, 2, 3]);
  assert.throws(() => jobPartsParse(Array(JOB_PARTS_MAX + 1).fill("x")), e => e.code === 400);
  assert.throws(() => todosAdd(b, {title: "Mine", kind: "for-you", detail: "d", parts: ["a"]}, T0), e => e.code === 400 && /for-claude or open/.test(e.message));
  assert.equal(add(box(), []).parts, undefined, "no parts: no field");
});

test("action part: adds one, names its worker and PR, parks it; a bad part number is a 404", () => {
  const b = box(), t = add(b);
  const ag = id => id === "w2" ? agent("w2", "running") : null;
  const ch = id => id === "o/r#12" ? {id: "o/r#12", url: "https://github.com/o/r/pull/12", state: "open"} : null;
  assert.equal(todosAct(b, t.id, "part", T0, {title: "Fourth"}, ag, ch).todo.parts[3].n, 4);
  const p = todosAct(b, t.id, "part", T0, {n: 2, agent: "w2", change: "o/r#12"}, ag, ch).todo.parts[1];
  assert.deepEqual([p.agent, p.label, p.change, p.url], ["w2", "Worker w2", "o/r#12", "https://github.com/o/r/pull/12"]);
  assert.equal(todosAct(b, t.id, "part", T0, {n: 3, park: true}, ag, ch).todo.parts[2].parked, true);
  assert.equal(served(b, t.id).parts[2].parked, true, "served parked");
  assert.throws(() => todosAct(b, t.id, "part", T0, {n: 9, park: true}, ag, ch), e => e.code === 404);
  assert.throws(() => todosAct(b, t.id, "part", T0, {n: 1, agent: "nobody"}, ag, ch), e => e.code === 400);
});

test("a worker that starts on the row takes the next open part; its merge ticks that part, not the row", () => {
  const b = box(), t = add(b);
  todosStart(b, [t.id], agent("w1", "running"), T0);
  assert.deepEqual([t.parts[0].agent, t.parts[1].agent], ["w1", undefined]);
  assert.ok(todosNeedAgents(b) && todosNeedChanges(b));
  // the worker reports done with its PR; the PR is open: nothing ticks
  const agents = [agent("w1", "done", {change: "o/r#1", result: {status: "done"}})];
  todosSettle(b, agents, T0 + 1, [{id: "o/r#1", state: "open", url: "https://x/1"}]);
  assert.deepEqual([t.parts[0].change, t.parts[0].done, t.done], ["o/r#1", undefined, false]);
  // it merges: part 1 ticks, the row stays open, its worker is dropped (ready for part 2's)
  todosSettle(b, agents, T0 + 2, [{id: "o/r#1", state: "merged", url: "https://x/1"}]);
  assert.equal(t.parts[0].done, true);
  assert.match(t.parts[0].doneNote, /merged/);
  assert.equal(t.done, false);
  assert.equal(t.work, undefined);
  // the next worker takes part 2
  todosStart(b, [t.id], agent("w2", "running"), T0 + 3);
  assert.equal(t.parts[1].agent, "w2");
  const s = served(b, t.id);
  assert.deepEqual(s.parts.map(p => [p.n, !!p.done, p.agent || ""]), [[1, true, "w1"], [2, false, "w2"], [3, false, ""]]);
});

test("the row ticks only when its last part is done; a parked part keeps it open", () => {
  const b = box(), t = add(b, ["a", "b"]);
  todosAct(b, t.id, "part", T0, {n: 1, change: "o/r#1"}, () => null, () => null);
  todosAct(b, t.id, "part", T0, {n: 2, change: "o/r#2"}, () => null, () => null);
  todosAct(b, t.id, "part", T0, {n: 2, park: true}, () => null, () => null);
  todosSettle(b, [], T0 + 1, [{id: "o/r#1", state: "merged"}, {id: "o/r#2", state: "open"}]);
  assert.equal(t.parts[0].done, true);
  assert.equal(t.done, false, "part 2 is parked: the row stays open");
  todosAct(b, t.id, "part", T0, {n: 2, park: false}, () => null, () => null);
  const r = todosSettle(b, [], T0 + 2, [{id: "o/r#1", state: "merged"}, {id: "o/r#2", state: "merged"}]);
  assert.equal(t.done, true);
  assert.equal(t.doneNote, "all 2 parts done");
  assert.deepEqual(r.closed, [t.id]);
});

test("a swept change still ticks its part; a worker done with no PR ticks its part", () => {
  const b = box(), t = add(b, ["a", "b"]);
  todosAct(b, t.id, "part", T0, {n: 1, change: "o/r#1"}, () => null, () => null);
  todosSettle(b, [], T0 + 1, [], [{at: T0, row: {id: "o/r#1", state: "merged"}}]);
  assert.equal(t.parts[0].done, true);
  todosStart(b, [t.id], agent("w2", "running"), T0);
  todosSettle(b, [agent("w2", "done", {result: {status: "done"}})], T0 + 2, []);
  assert.equal(t.parts[1].done, true);
  assert.equal(t.done, true);
});

test("CLI: --part at add; --todo-part adds, sets worker / PR / park / done; nothing to change is refused", () => {
  const ta = argv => todoArgs(argv, argv[0], () => null, "/cwd");
  assert.deepEqual(ta(["--todo-add", "Job", "--kind", "for-claude", "--why", "w", "--part", "one", "--part", "two"]).body.parts, ["one", "two"]);
  assert.deepEqual(ta(["--todo-part", "7", "Third part"]).body, {action: "part", title: "Third part"});
  assert.deepEqual(ta(["--todo-part", "7", "2", "--agent", "w2", "--change", "o/r#3"]).body, {action: "part", n: 2, agent: "w2", change: "o/r#3"});
  assert.deepEqual(ta(["--todo-part", "7", "3", "--park"]).body, {action: "part", n: 3, park: true});
  assert.deepEqual(ta(["--todo-part", "7", "3", "--undo"]).body, {action: "part", n: 3, done: false});
  assert.throws(() => ta(["--todo-part", "7", "3"]), /needs what to change/);
  assert.throws(() => ta(["--todo-part", "7", "3", "--park", "--unpark"]), /not both/);
});

// Story #460 AC8: one worker per part, in order. "Part: n" in the brief ties a worker to its part; a part's merge makes
// the row ready again for the next part (TODO READY names it), by the settle alone.
test("AC8: the brief's 'Part: n' line reaches the agent row (never served) and puts the worker on that part", () => {
  assert.equal(briefPart("Goal: x\nTo-do: #7\nPart: 2\n"), 2);
  assert.equal(briefPart("- part: #3."), 3);
  assert.equal(briefPart("Part: two"), null);
  assert.equal(briefPart("Part of o/r#460"), null, "a PR body line is not a part line");
  assert.equal(briefPart(null), null);
  const ab = {last: 0, agents: [], young: [], spawns: [], made: []}, T = 10_000_000;
  agentsAuto(ab, {event: "spawn", session: "s1", toolUseId: "tu1", description: "Part two", model: "opus", agentType: "general-purpose", prompt: "brief", todos: [7], part: 2}, T);
  agentsAuto(ab, {event: "start", session: "s1", agentId: "a1", agentType: "general-purpose", toolUseId: "tu1"}, T + 100);
  agentsSweep(ab, T + AGENT_YOUNG_MS + 200);
  const row = [...ab.agents, ...ab.young].find(x => x.id === "a1");
  assert.deepEqual([row.todoIds, row.todoPart], [[7], 2]);
  assert.equal("todoPart" in agentsView(ab).agents.find(x => x.id === "a1"), false, "never served");
  const b = box(), t = add(b);
  todosStart(b, [t.id], agent("w2", "running", {todoPart: 2}), T0);
  assert.deepEqual(t.parts.map(p => p.agent), [undefined, "w2", undefined], "part 2, not the first open one");
  todosStart(b, [t.id], agent("w9", "running", {todoPart: 2}), T0);
  assert.deepEqual(t.parts.map(p => p.agent), [undefined, "w2", undefined], "part 2 is taken: on no part, never another one");
});

test("AC8: a part's merge makes the row ready for the next part (TODO READY names it); the last one closes the row", () => {
  const b = box(), t = add(b, ["Store parts", "Draw the card"]);
  todosAct(b, t.id, "part", T0, {n: 2, issue: "o/r#462"}, () => null, () => null);
  assert.equal(served(b, t.id).parts[1].issue, "o/r#462", "the part's sub-issue, served");
  assert.throws(() => todosAct(b, t.id, "part", T0, {n: 2, issue: "not an issue"}, () => null, () => null), e => e.code === 400);
  todosStart(b, [t.id], agent("w1", "running", {todoPart: 1}), T0);
  const agents = [agent("w1", "done", {change: "o/r#1", result: {status: "done"}})];
  assert.deepEqual(todosSettle(b, agents, T0 + 1, [{id: "o/r#1", state: "open"}]).ready, [], "not merged: not ready");
  const r = todosSettle(b, agents, T0 + 2, [{id: "o/r#1", state: "merged"}]);
  assert.deepEqual(r.ready, [t.id], "part 1 merged: ready for part 2, no model turn");
  assert.equal(jobPartReadyText(t), "Job · part 2 of 2: Draw the card (o/r#462)");
  assert.deepEqual(todosSettle(b, agents, T0 + 3, [{id: "o/r#1", state: "merged"}]).ready, [], "once");
  todosStart(b, [t.id], agent("w2", "running", {todoPart: 2}), T0 + 4);
  const last = todosSettle(b, [...agents, agent("w2", "done", {change: "o/r#2", result: {status: "done"}})], T0 + 5, [{id: "o/r#1", state: "merged"}, {id: "o/r#2", state: "merged"}]);
  assert.deepEqual([last.ready, last.closed, t.done], [[], [t.id], true]);
  assert.equal(jobPartReadyText({title: "Plain"}), "Plain");
});
