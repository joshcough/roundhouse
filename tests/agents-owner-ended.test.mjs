// tests/agents-owner-ended.test.mjs — a job whose owner ended closes itself (msg 213): bridge/agents.mjs agentsSweep's
// 'owner ended' rule (AGENT_TASK_OWNER_QUIET_MS), the archived owners it remembers (box.ownerEnded), and the output-gone
// close. Fixture: tests/fixtures/owner-ended.json, the real rows scrubbed.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync, realpathSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsAuto, agentsSweep, agentsLoad, agentsSave, AGENT_TASK_OWNER_QUIET_MS, AGENTS_FINISHED_HOT, WHY} from "../bridge/agents.mjs";

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-owner-")));
process.env.BRIDGE_TASKS_BASE = BASE;
const DIR = path.join(BASE, "-proj", "s1", "tasks");
mkdirSync(DIR, {recursive: true});
test.after(() => rmSync(BASE, {recursive: true, force: true}));
const FIX = JSON.parse(readFileSync(new URL("./fixtures/owner-ended.json", import.meta.url), "utf8"));
const MIN = 60 * 1000;
let T = 80_000_000;
const outOf = id => path.join(DIR, id + ".output");
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id);
// the worker finished at `done`; its waits' output last changed at `wrote`; the main session's Stop lists them at `seen`
function scene({done, wrote, seen, ownerState = "done"}) {
  const owner = {...structuredClone(FIX.owner), startedAt: done - 60 * MIN, lastAt: done, stateAt: done, state: ownerState};
  if (ownerState === "done") { owner.finishedAt = done; owner.endedAt = done; }
  const b = {last: 0, agents: [owner], young: [], spawns: [], made: []};
  const tasks = FIX.listed.map(t => {
    writeFileSync(outOf(t.id), "waiting\n");
    utimesSync(outOf(t.id), wrote / 1000, wrote / 1000);
    return {...t, out: outOf(t.id)};
  });
  agentsAuto(b, {event: "tasks", session: "s1", tasks}, seen);
  return {b, tasks};
}
const states = (b, ids) => ids.map(id => { const a = find(b, id); return [a.state, a.ended || ""]; });

test("owner ended: a job made from the session's list (no parent) whose owner reported ends 'owner ended' 20 min after it was last seen alive; the main session's own job is left", () => {
  const t0 = (T += 24 * 3600e3);
  const seen = t0 + 3600e3;
  const {b, tasks} = scene({done: t0, wrote: t0 - 30 * MIN, seen});
  assert.equal(find(b, "b13vtupw2").parent, undefined, "the Stop list names no owner");
  agentsSweep(b, seen + 5 * MIN);
  assert.deepEqual(states(b, ["b13vtupw2", "bmmvusuwf"]), [["running", ""], ["running", ""]], "not before 20 min");
  agentsAuto(b, {event: "tasks", session: "s1", tasks}, seen + 15 * MIN); // listed again: the session's list is no sign of the job's own life
  agentsSweep(b, seen + AGENT_TASK_OWNER_QUIET_MS + MIN);
  assert.deepEqual(states(b, ["b13vtupw2", "bmmvusuwf", "bmain0001"]), [["stopped", WHY.owner], ["stopped", WHY.owner], ["running", ""]]);
  assert.equal(WHY.owner, "owner ended");
  assert.equal(find(b, "b13vtupw2").act.text, "Its owner ended");
});

test("owner ended: never while the owner runs, however long the job is quiet", () => {
  const t0 = (T += 24 * 3600e3);
  const {b} = scene({done: t0, wrote: t0 - 30 * MIN, seen: t0, ownerState: "running"});
  agentsSweep(b, t0 + 4 * 3600e3);
  assert.deepEqual(states(b, ["b13vtupw2", "bmmvusuwf"]), [["running", ""], ["running", ""]]);
  const o = find(b, FIX.owner.id); o.state = "waiting"; // waiting on its own background work: still its owner's
  agentsSweep(b, t0 + 4.5 * 3600e3);
  assert.equal(find(b, "b13vtupw2").state, "running");
});

test("owner ended: a job still writing output is left until it has been quiet 20 min", () => {
  const t0 = (T += 24 * 3600e3);
  const {b} = scene({done: t0, wrote: t0 - 30 * MIN, seen: t0 + MIN});
  const now = t0 + 40 * MIN;
  writeFileSync(outOf("b13vtupw2"), "waiting\nstill going\n");
  utimesSync(outOf("b13vtupw2"), (now - 2 * MIN) / 1000, (now - 2 * MIN) / 1000);
  agentsSweep(b, now);
  assert.deepEqual(states(b, ["b13vtupw2", "bmmvusuwf"]), [["running", ""], ["stopped", WHY.owner]]);
  agentsSweep(b, now + AGENT_TASK_OWNER_QUIET_MS);
  assert.deepEqual(states(b, ["b13vtupw2"]), [["stopped", WHY.owner]]);
});

test("owner ended: an owner moved to the archive still counts (box.ownerEnded, kept across a save and load)", () => {
  const t0 = (T += 24 * 3600e3);
  const {b} = scene({done: t0, wrote: t0 - 30 * MIN, seen: t0 + 3 * 3600e3});
  // enough newer finished rows to push the owner out of the hot list
  for (let i = 0; i < AGENTS_FINISHED_HOT + 1; i++) b.agents.push({id: "old" + i, auto: true, label: "x", state: "done", startedAt: t0 + MIN, finishedAt: t0 + 2 * MIN + i, brief: "", messages: [], turns: 0});
  agentsSweep(b, t0 + 3 * 3600e3 + MIN);
  assert.equal(b.agents.some(a => a.id === FIX.owner.id), false, "archived");
  assert.equal(find(b, "b13vtupw2").state, "running");
  const dir = mkdtempSync(path.join(tmpdir(), "nr-owner-store-")), file = path.join(dir, "agents.json");
  try {
    agentsSave(file, b);
    const b2 = agentsLoad(file);
    assert.equal(b2.ownerEnded.b13vtupw2, t0);
    agentsSweep(b2, t0 + 3 * 3600e3 + AGENT_TASK_OWNER_QUIET_MS + MIN);
    assert.deepEqual(states(b2, ["b13vtupw2", "bmmvusuwf", "bmain0001"]), [["stopped", WHY.owner], ["stopped", WHY.owner], ["running", ""]]);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test("output gone: a job whose output file is gone closes on the next sweep, owner or not", () => {
  const t0 = (T += 24 * 3600e3);
  const {b} = scene({done: t0, wrote: t0, seen: t0, ownerState: "running"});
  rmSync(outOf("bmain0001"));
  agentsSweep(b, t0 + 2 * MIN);
  assert.deepEqual(states(b, ["bmain0001", "b13vtupw2"]), [["stopped", "output gone"], ["running", ""]]);
});
