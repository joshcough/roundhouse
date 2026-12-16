// tests/agents-busy.test.mjs — to-do #750 (msg #887: a guitar test run showed "Stuck: no output since it started, 28m"
// under Needs a look while xcodebuild was at work and wrote to its own log file). bridge/agents.mjs: a job whose
// processes use the CPU, or write to files of their own, is at work whatever it prints: "Running · quiet {last}" under
// Working. A job with no CPU use and no growth for 20 minutes is stuck as before (to-do #1054: grey under Working, "Quiet
// for {last}"); a wait that only polls is a wait ("Waiting on <thing>"), never stuck.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync, realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import * as agents from "../bridge/agents.mjs";
const {agentsAuto, agentsSweep, agentsView, agentsReconcile, agentsStalls, agentStuck} = agents;

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "rh-busy-")));
process.env.BRIDGE_TASKS_BASE = BASE;
const DIR = path.join(BASE, "-proj", "s1", "tasks");
mkdirSync(DIR, {recursive: true});
const outOf = id => path.join(DIR, id + ".output");
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const MIN = 60 * 1000;
let T = 190_000_000;
const row = (b, id, now) => { agentsSweep(b, now); return agentsView(b, 0, now).agents.find(a => a.id === id); };
const job = (b, id, label, t0, more = {}) => { writeFileSync(outOf(id), ""); utimesSync(outOf(id), new Date(t0), new Date(t0)); agentsAuto(b, {event: "task", session: "s1", taskId: id, type: "shell", label, out: outOf(id), ...more}, t0); };
// the reconcile, once a minute from `from` to `to`, told what the machine says of the job's processes
const passes = (b, t0, from, to, busy) => { for (let m = from; m <= to; m++) { agentsReconcile(b, {held: () => true, busy: () => busy, sessionAlive: () => true}, t0 + m * MIN); agentsSweep(b, t0 + m * MIN + 1); } };

test("a job that prints nothing for 30 min while its processes work is not Stuck: 'Running · quiet {last}' under Working", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "bx1", "Run the guitar tests", t0);
  passes(b, t0, 1, 28, true);
  const r = row(b, "bx1", t0 + 28 * MIN + 5000);
  assert.deepEqual([r.show.group, r.show.kind, r.show.tone, r.show.line], ["working", "working", "green", "Running · quiet {last}"]);
  assert.equal(r.lastAt, t0, "{last} counts from its last new output (here its start): quiet 28m");
  assert.equal(r.quietSince, t0, "the opened row's 'quiet since'");
  assert.equal(agentStuck(b.agents.find(a => a.id === "bx1"), t0 + 28 * MIN + 5000), null, "its to-do does not say stuck either");
  assert.equal(agentsView(b, 0, t0 + 28 * MIN + 5000).agents.filter(a => a.show.group === "look").length, 0, "nothing under Needs a look");
  passes(b, t0, 29, 31, true);
  assert.equal(row(b, "bx1", t0 + 31 * MIN + 5000).show.group, "working", "past a test run's usual 30 min and at work: still not 'may be stuck'");
});

test("no CPU use and no growth for 20 min is Stuck as before; a busy job that stops working is stuck 20 min later", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "bx2", "Build the app", t0);
  passes(b, t0, 1, 28, false);
  const r = row(b, "bx2", t0 + 28 * MIN + 5000);
  assert.deepEqual([r.show.group, r.show.kind, r.show.tone, r.show.line, r.lastAt], ["working", "stalled", "grey", "Quiet for {last} \u00b7 no output since it started", t0]);
  // unknown (ps or lsof failed, or the first pass) is no sign of life either
  job(b, "bx3", "Build the other app", t0);
  passes(b, t0, 1, 28, null);
  assert.equal(row(b, "bx3", t0 + 28 * MIN + 5000).show.kind, "stalled");
  // at work for 30 min, then idle
  const b2 = box();
  job(b2, "bx4", "Build the app", t0);
  passes(b2, t0, 1, 30, true);
  passes(b2, t0, 31, 49, false);
  const mid = row(b2, "bx4", t0 + 49 * MIN + 5000);
  assert.deepEqual([mid.show.group, mid.show.line.startsWith("Running in the background")], ["working", true], "no longer at work, not yet 20 min: the plain line again");
  passes(b2, t0, 50, 51, false);
  const late = row(b2, "bx4", t0 + 51 * MIN);
  assert.deepEqual([late.show.group, late.show.kind, late.show.line], ["working", "stalled", "Quiet for {last} \u00b7 no output since it started"]);
  assert.equal(late.lastAt, t0 + 30 * MIN, "{last} counts from the last time it was seen at work");
});

test("the board hears the line change (rev), new output ends the quiet line, and a busy job never says 'may be stuck' (to-do #1054)", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "bx5", "Run the tests", t0);
  passes(b, t0, 1, 19, true);
  const before = row(b, "bx5", t0 + 19 * MIN + 5000);
  assert.equal(before.show.line.startsWith("Running in the background"), true, "under 20 min quiet: the plain line");
  passes(b, t0, 20, 21, true);
  const after = row(b, "bx5", t0 + 21 * MIN + 5000);
  assert.equal(after.show.line, "Running · quiet {last}");
  assert.ok(after.rev > before.rev, "rev moved with the line");
  appendFileSync(outOf("bx5"), "Test Suite 'All tests' started\n"); utimesSync(outOf("bx5"), new Date(t0 + 22 * MIN), new Date(t0 + 22 * MIN));
  passes(b, t0, 23, 23, true);
  assert.equal(row(b, "bx5", t0 + 23 * MIN + 5000).show.line.startsWith("Running in the background"), true, "it printed: no longer quiet");
  passes(b, t0, 24, 91, true);
  assert.equal(row(b, "bx5", t0 + 89 * MIN).show.group, "working");
  const long = row(b, "bx5", t0 + 91 * MIN + 5000);
  assert.deepEqual([long.show.group, long.show.kind], ["working", "working"], "three times a test run's 30 min and at work: no 'may be stuck' (the Work check judges deadlines and hangs)");
});

test("a wait only polls: it reads 'Waiting on <thing>', never stuck (to-do #1054); a service is never quiet or stuck", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "bx6", "Wait for main CI run", t0);
  job(b, "bx7", "Check the run", t0, {cmd: "gh run watch 4924758 --exit-status"});
  job(b, "bx8", "Dev bridge on port 24555", t0);
  passes(b, t0, 1, 28, true);
  assert.deepEqual([row(b, "bx6", t0 + 28 * MIN + 5000).show.kind, row(b, "bx6", t0 + 28 * MIN + 5000).show.line], ["waiting", "Waiting on main CI run \u00b7 {state}"]);
  assert.deepEqual([row(b, "bx7", t0 + 28 * MIN + 5000).show.kind, row(b, "bx7", t0 + 28 * MIN + 5000).show.line], ["waiting", "Waiting on GitHub run 4924758 \u00b7 {state}"]);
  const s = row(b, "bx8", t0 + 28 * MIN + 5000);
  assert.deepEqual([s.show.kind, s.show.line.includes("quiet")], ["working", false]);
});

test("an agent whose own job is at work is not Stuck either", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "w9", agentType: "general-purpose"}, t0);
  job(b, "bx9", "Run the guitar tests", t0 + MIN, {agentId: "w9"});
  for (let m = 2; m <= 30; m++) { passes(b, t0, m, m, true); agentsStalls(b, t0 + m * MIN + 2); }
  assert.equal(agentStuck(b.agents.find(a => a.id === "w9"), t0 + 30 * MIN + 5), null);
  assert.equal(row(b, "w9", t0 + 30 * MIN + 5).show.group, "working");
});

test("what the machine says: one ps parsed, each job's process tree, and busy = CPU used or a file of its own grown since the last pass", () => {
  const {psParse, procTrees, jobBusy, AGENT_BUSY_CPU} = agents;
  // macOS and Linux time columns
  const ps = psParse("  100     1   0:00.03\n  200   100  12:34.56\n  201   200 1-02:03:04\n  300     1   0:01.00\n garbage\n");
  assert.deepEqual([...ps], [[100, {ppid: 1, cpu: 0.03}], [200, {ppid: 100, cpu: 754.56}], [201, {ppid: 200, cpu: 93784}], [300, {ppid: 1, cpu: 1}]]);
  const trees = procTrees(ps, new Map([["a.output", [100]], ["b.output", [300, 999]]]));
  assert.deepEqual([...trees.get("a.output").keys()].sort(), [100, 200, 201], "the shell that holds the file and every descendant");
  assert.deepEqual([...trees.get("b.output")], [[300, 1]], "a pid that is gone is left out");
  const at = 1000000, s = (dt, cpu, sizes = []) => ({at: at + dt, cpu: new Map(cpu), sizes: new Map(sizes)});
  assert.equal(jobBusy(null, s(0, [[100, 0.03]])), null, "the first pass: unknown");
  assert.equal(jobBusy(s(0, [[100, 0.03]]), s(30000, [])), null, "no process known");
  // zsh running `xcodebuild test > log 2>&1`: the shell sleeps, its child works
  assert.equal(jobBusy(s(0, [[100, 0.03], [200, 40]]), s(30000, [[100, 0.03], [200, 52.5]])), true);
  assert.equal(AGENT_BUSY_CPU, 0.01);
  assert.equal(jobBusy(s(0, [[100, 0.03], [200, 40]]), s(30000, [[100, 0.03], [200, 40.5]])), true, "over 1% of the time between");
  // `until gh run view …; do sleep 30; done`: the shell is idle, and each pass sees another short-lived child
  assert.equal(jobBusy(s(0, [[100, 0.03], [400, 0.2]]), s(30000, [[100, 0.04], [401, 0.25]])), false, "a child seen once says nothing");
  assert.equal(jobBusy(s(0, [[100, 0.03]]), s(30000, [[100, 0.03]])), false, "asleep");
  // no CPU to speak of, but its own log file grew
  assert.equal(jobBusy(s(0, [[100, 0.03]], [["/tmp/x.log", 10]]), s(30000, [[100, 0.03]], [["/tmp/x.log", 4096]])), true);
  assert.equal(jobBusy(s(0, [[100, 0.03]], [["/tmp/x.log", 10]]), s(30000, [[100, 0.03]], [["/tmp/x.log", 10], ["/tmp/new.log", 500]])), false, "a file seen once says nothing; the same size is not growth");
});
