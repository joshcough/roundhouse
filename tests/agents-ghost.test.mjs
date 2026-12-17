// tests/agents-ghost.test.mjs — to-do #1287: "--agent-status <worktree path>" made a running row labelled
// "Users<name>...-wt<branch>" (the path, slashes stripped) that nothing ever ended.
// Now a path is never a row id, and a live hand-made row with nothing behind it ends by itself, with a reason.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsApply, agentsReconcile, agentsView, isPathId, AGENT_ORPHAN_QUIET_MS, AGENT_RECONCILE_QUIET_MS} from "../bridge/agents.mjs";

const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id);
const MIN = 60 * 1000, T = 50_000_000;
const WT = "/Users/someone/dev/repo-wt/board-style-leftovers";

test("ghost 1: a folder path is never a row id: every event that names one is refused and makes no row", () => {
  const b = box();
  for (const body of [{id: WT, event: "status"}, {id: WT, event: "status", text: "working"}, {id: WT, event: "done"}, {id: WT, event: "msg", from: "agent", text: "hi"}, {id: WT, event: "progress", done: 1}, {id: WT, event: "start", label: "x"}, {id: "~/dev/x", event: "status", text: "y"}, {id: "a\\b", event: "done"}]) {
    assert.throws(() => agentsApply(b, body, T), e => e.code === 400 && /never a folder path/.test(e.message) && /--self/.test(e.message), JSON.stringify(body));
  }
  assert.equal(b.agents.length, 0, "no row was made");
  assert.equal(isPathId(WT), true);
  assert.equal(isPathId("a6713bb8982c0d3a7"), false);
  assert.equal(isPathId("build-ipad"), false);
});

test("ghost 2: a status with no text for an unknown id makes no row (a lookup is not a report)", () => {
  const b = box();
  assert.throws(() => agentsApply(b, {id: "nosuch", event: "status", text: ""}, T), e => e.code === 404);
  assert.equal(b.agents.length, 0);
  agentsApply(b, {id: "nosuch", event: "status", text: "building"}, T); // with words it still shows, as before
  assert.equal(find(b, "nosuch").status, "building");
});

test("ghost 3: a row never started (made by a status for an unknown id) ends 'never started, no sign of life' after the quiet time", () => {
  const b = box();
  agentsApply(b, {id: "stray", event: "status", text: "looking"}, T);
  assert.deepEqual(agentsReconcile(b, {}, T + AGENT_ORPHAN_QUIET_MS - MIN).ended, [], "not quiet long enough");
  assert.equal(find(b, "stray").state, "running");
  const r = agentsReconcile(b, {}, T + AGENT_ORPHAN_QUIET_MS + MIN);
  assert.deepEqual(r.ended, [{id: "stray", why: "never started, no sign of life"}]);
  const a = agentsView(b, 0, T + AGENT_ORPHAN_QUIET_MS + MIN).agents.find(x => x.id === "stray");
  assert.deepEqual([a.state, a.ended, a.show.group], ["stopped", "never started, no sign of life", "finished"]);
});

test("ghost 4: the row as it was stored (no label, brief, folder or session) ends by itself", () => {
  const b = box();
  b.agents.push({id: "Userssomeonedevrepo-wtsome-branch", label: "Userssomeonedevrepo-wtsome-branch", model: "", state: "running", startedAt: T, brief: "", messages: [], touched: true, rev: 1});
  const r = agentsReconcile(b, {}, T + 9 * 3600e3);
  assert.deepEqual(r.ended.map(e => e.why), ["never started, no sign of life"]);
  assert.equal(b.agents[0].state, "stopped");
});

test("ghost 5: a hand row started with a label keeps running while quiet; its worktree gone (and quiet 15 min) ends it 'worktree gone'", () => {
  const b = box(), dir = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-ghost-")));
  agentsApply(b, {id: "w1", event: "start", label: "Build the thing", worktree: dir}, T);
  agentsApply(b, {id: "w2", event: "start", label: "Plain hand row"}, T);
  const later = T + 10 * 3600e3;
  assert.deepEqual(agentsReconcile(b, {}, later).ended, [], "its folder is there; the plain row has a label: both stay");
  const gone = path.join(dir, "removed");
  agentsApply(b, {id: "w1", event: "update", worktree: gone}, later);
  agentsApply(b, {id: "w1", event: "status", text: "still at it"}, later);
  assert.deepEqual(agentsReconcile(b, {}, later + AGENT_RECONCILE_QUIET_MS - MIN).ended, [], "a fresh sign of life: not yet");
  const r = agentsReconcile(b, {exists: p => p !== gone}, later + 9 * 3600e3);
  assert.deepEqual(r.ended, [{id: "w1", why: "worktree gone"}]);
  assert.equal(find(b, "w2").state, "running", "a started hand row with no folder is never ended by the reconcile");
});

test("ghost 6: a never-started row that keeps reporting stays live", () => {
  const b = box();
  agentsApply(b, {id: "p1", event: "progress", done: 1, total: 9}, T);
  for (let i = 1; i <= 5; i++) agentsApply(b, {id: "p1", event: "progress", done: 1 + i, total: 9}, T + i * 3600e3);
  assert.deepEqual(agentsReconcile(b, {}, T + 5 * 3600e3 + MIN).ended, []);
  assert.equal(find(b, "p1").state, "running");
});
