// tests/agents-ends.test.mjs — rows that end stay ended (to-do #187). On the live home bridge a worker closed with
// --agent-done and then stopped (TaskStop) read 'running' 3 h later and was flagged 'silent since 12:21': the stop sent a
// SubagentStart that reopened it. And ~20 background-job rows of long-gone workers read running: a wait loop that outlived
// its worker's row was listed again by the main session's next Stop list each time its old row left agents.json. One table
// on a fake clock drives the real event, sweep and stall functions; then the one-time cleanup and its tool.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, rmSync, writeFileSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {agentsAuto, agentsApply, agentsSweep, agentsStalls, agentsFind, agentsJobsCleanup, agentsSave, agentsLoad, AGENTS_FINISHED_HOT, REOPENS} from "../bridge/agents.mjs";

const MIN = 60 * 1000, T0 = Date.UTC(2026, 11, 12, 12, 0, 0);
const at = m => T0 + m * MIN;
const fresh = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("only a real tool call (or a hand resume) reopens a finished row", () => assert.deepEqual(REOPENS, ["activity"]));

// [what happens, step(box, now), minute, expected {id: state} | null, STALLED ids at that minute]
test("done stays done; a parent's end ends its jobs; a job is never 'silent'; a silent agent still is", () => {
  const box = fresh();
  const ev = (now, e) => agentsAuto(box, {session: "s1", ...e}, now);
  const state = id => (agentsFind(box, id) || {}).state;
  const steps = [
    ["the worker starts", n => ev(n, {event: "start", agentId: "w1", agentType: "general-purpose"}), 0],
    ["a second worker starts (it will go silent)", n => ev(n, {event: "start", agentId: "w2", agentType: "general-purpose"}), 0],
    ["w1 starts a background wait", n => ev(n, {event: "task", taskId: "bwait1", agentId: "w1", type: "shell", label: "Wait for pr-ship to end"}), 1],
    ["w1 starts a monitor", n => ev(n, {event: "task", taskId: "bmon1", agentId: "w1", type: "monitor", label: "Watch for ship output"}), 1],
    ["a main-session job with no parent", n => ev(n, {event: "task", taskId: "bmain", type: "shell", label: "Wait for final loaded proof"}), 1],
    ["w1 works", n => ev(n, {event: "activity", agentId: "w1", what: "Running tests"}), 5, {w1: "running", bwait1: "running", bmon1: "running"}],
    ["the coordinator closes w1 by hand; w2, silent 20 min, is stuck", n => agentsApply(box, {id: "w1", event: "done", state: "done"}, n), 20, {w1: "done"}, ["w2"]],
    ["the TaskStop's late SubagentStart", n => ev(n, {event: "start", agentId: "w1", agentType: "general-purpose"}), 21, {w1: "done"}],
    ["a late SubagentStop", n => ev(n, {event: "stop", agentId: "w1", inFlight: ["bwait1"]}), 21, {w1: "done"}],
    ["the killed notice (a task list naming it killed)", n => ev(n, {event: "tasks", tasks: [{id: "w1", status: "killed"}, {id: "bwait1", status: "running"}, {id: "bmon1", status: "running"}, {id: "bmain", status: "running"}]}), 21, {w1: "done"}],
    ["a late hand-back and launched", n => { ev(n, {event: "handback", agentId: "w1", phase: "post", text: "report"}); ev(n, {event: "launched", agentId: "w1", status: "completed", content: "report"}); }, 22, {w1: "done"}],
    ["the sweep: w1's jobs end with it ('parent finished')", n => agentsSweep(box, n), 22, {w1: "done", bwait1: "stopped", bmon1: "stopped", bmain: "running"}],
    ["the session's next Stop list still names the wait as running: no revival", n => ev(n, {event: "tasks", tasks: [{id: "bwait1", status: "running"}, {id: "bmain", status: "running"}]}), 23, {bwait1: "stopped"}],
    ["3 h on: w1 is not 'silent', the job never is; w2 still is (no second line)", n => agentsSweep(box, n), 200, {w1: "done", bmain: "running", w2: "running"}, []],
    ["a hand --agent-resumed reopens it", n => agentsApply(box, {id: "w1", event: "upsert", state: "running"}, n), 201, {w1: "running"}],
    ["closed by hand again: a start, a tool call, a prompt from it leave a hand close alone", n => { agentsApply(box, {id: "w1", event: "done", state: "done"}, n); ev(n, {event: "start", agentId: "w1"}); ev(n, {event: "activity", agentId: "w1", what: "Editing a file"}); ev(n, {event: "prompt", agentId: "w1", what: "Bash: git push", key: "b".repeat(32)}); }, 202, {w1: "done"}],
    ["a worker whose own hand-back ended it", n => { ev(n, {event: "start", agentId: "w3"}); ev(n, {event: "handback", agentId: "w3", phase: "post", text: "report"}); }, 203, {w3: "done"}],
    ["a late SubagentStart and Stop leave it done", n => { ev(n, {event: "start", agentId: "w3"}); ev(n, {event: "stop", agentId: "w3", inFlight: []}); }, 204, {w3: "done"}],
    ["its own next tool call (a real resume) reopens it", n => ev(n, {event: "activity", agentId: "w3", what: "Editing a file"}), 205, {w3: "running"}],
  ];
  const stalledEver = new Set();
  for (const [what, step, m, want, stalls] of steps) {
    step(at(m));
    const st = agentsStalls(box, at(m));
    for (const f of st.fresh) stalledEver.add(f.id);
    if (want) for (const [id, s] of Object.entries(want)) assert.equal(state(id), s, `${what}: ${id}`);
    if (stalls) assert.deepEqual(st.fresh.map(f => f.id), stalls, what + ": STALLED lines");
  }
  assert.ok(!stalledEver.has("bmain") && !stalledEver.has("bwait1") && !stalledEver.has("bmon1"), "a background job is never flagged silent");
  assert.ok(!stalledEver.has("w1"), "a done row is never flagged");
  assert.equal(agentsFind(box, "bwait1").ended, "parent finished");
});

test("a job id that ended and was archived never comes back as a new row", () => {
  const box = fresh();
  const ev = (now, e) => agentsAuto(box, {session: "s1", ...e}, now);
  ev(at(0), {event: "task", taskId: "bold", type: "shell", label: "Wait for final loaded proof"});
  agentsSweep(box, at(2)); // listed
  ev(at(3), {event: "tasks", tasks: [{id: "bold", status: "killed"}]});
  assert.equal(agentsFind(box, "bold").state, "stopped");
  for (let i = 0; i <= AGENTS_FINISHED_HOT; i++) { agentsApply(box, {id: "h" + i, event: "start"}, at(10) + i); agentsApply(box, {id: "h" + i, event: "done"}, at(20) + i); }
  agentsSweep(box, at(30)); // archives the oldest finished row: the job
  assert.equal(agentsFind(box, "bold"), null, "archived");
  assert.ok(box.jobsEnded && box.jobsEnded.bold, "its id is remembered");
  ev(at(31), {event: "tasks", tasks: [{id: "bold", status: "running"}]});
  assert.equal(agentsFind(box, "bold"), null, "the main session's Stop list does not revive it");
});

test("the one-time cleanup: ends revived jobs and jobs of finished agents, leaves the rest, says what it ended", () => {
  const job = (id, more = {}) => ({id, auto: true, label: "Wait " + id, state: "running", startedAt: at(0), lastAt: at(0), session: "s1", task: {type: "shell"}, messages: [], ...more});
  const box = {last: 5, agents: [
    {id: "wdone", auto: true, label: "done worker", state: "done", startedAt: at(0), finishedAt: at(5), messages: [], bg: ["bowned"]},
    {id: "wlive", auto: true, label: "live worker", state: "running", startedAt: at(0), lastAt: at(9), messages: []},
    job("bkid", {parent: "wdone"}), job("blive", {parent: "wlive"}), job("bowned"), job("brevived"), job("bmain"), job("bgone", {parent: "warch"}),
  ], young: [], spawns: [], made: [], ownerEnded: {warch: at(1)}};
  const archive = [{id: "brevived", state: "stopped", finishedAt: at(1), task: {type: "shell"}}, {id: "warch", state: "done", finishedAt: at(1)}];
  const ended = agentsJobsCleanup(box, {archive, now: at(10)});
  assert.deepEqual(ended.map(e => [e.id, e.why]).sort(), [["bgone", "owner ended"], ["bkid", "parent finished"], ["bowned", "owner ended"], ["brevived", "ended earlier"]]);
  for (const id of ["bkid", "bowned", "brevived", "bgone"]) assert.equal(agentsFind(box, id).state, "stopped", id);
  for (const id of ["blive", "bmain", "wlive"]) assert.equal(agentsFind(box, id).state, "running", id);
  assert.deepEqual(agentsJobsCleanup(box, {archive, now: at(11)}), [], "a second run ends nothing");
});

test("tools/agent-sweep.mjs: a dry run prints what it would end and writes nothing", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agent-sweep-"));
  try {
    const file = path.join(dir, "agents.json");
    agentsSave(file, {last: 3, agents: [
      {id: "wdone", auto: true, label: "done worker", state: "done", startedAt: at(0), finishedAt: at(5), messages: []},
      {id: "bkid", auto: true, label: "Wait for pr-ship to end", state: "running", startedAt: at(0), lastAt: at(0), session: "s1", parent: "wdone", task: {type: "monitor"}, messages: []},
    ], young: [], spawns: [], made: []});
    const before = readFileSync(file, "utf8");
    const env = {...process.env, HOME: dir, CLAUDE_CONFIG_DIR: path.join(dir, ".claude")};
    const out = execFileSync(process.execPath, [path.join(ROOT, "tools", "agent-sweep.mjs"), file], {env, encoding: "utf8"});
    assert.match(out, /would end bkid "Wait for pr-ship to end" \(parent finished, parent wdone\)/);
    assert.match(out, /1 job row would end \(dry run: nothing written\)/);
    assert.equal(readFileSync(file, "utf8"), before, "dry run: the file is untouched");
    const out2 = execFileSync(process.execPath, [path.join(ROOT, "tools", "agent-sweep.mjs"), file, "--write"], {env, encoding: "utf8"});
    assert.match(out2, /^ended bkid/m);
    assert.equal(agentsFind(agentsLoad(file), "bkid").state, "stopped");
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
