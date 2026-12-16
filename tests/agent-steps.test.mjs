// tests/agent-steps.test.mjs — a worker's steps on its Agents row (to-do #301): the brief's numbered list (tools/brief-steps.mjs,
// read by the hook at the spawn and by --agent-start), --agent-steps / --agent-step [--undo] (by row id, Claude agent id or
// worktree path), what the row shows ("Step k of N" and show.bar) and serves (steps: [{text, done}]), and a real bridge.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {tmpdir} from "node:os";
import path from "node:path";
import {briefSteps, STEPS_MAX} from "../tools/brief-steps.mjs";
import {agentsApply, agentsAuto, agentsView, agentsSweep, activityQuiet, AGENT_TICK_LATE_MS, AGENT_STALL_SILENT_MS} from "../bridge/agents.mjs";
import {agentArgs, agentStepsWarning} from "../bridge/server.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const T0 = 1_700_000_000_000;
const box = () => ({last: 0, agents: []});
const served = (b, id, now = T0) => agentsView(b, 0, now).agents.find(a => a.id === id);
const BRIEF = "Goal: progress bars.\nBuild (keep it cheap):\n1. Parse the **steps** from the brief.\n   more words for step one\n2. Tick them with `--agent-step`.\n- a sub bullet\n3) Draw the bar.\nTests:\n1. unrelated second list\n";

test("briefSteps: the first numbered list, in order; wrapped lines skipped; markdown dropped; fewer than 2 is no list", () => {
  assert.deepEqual(briefSteps(BRIEF), ["Parse the steps from the brief.", "Tick them with --agent-step.", "Draw the bar."]);
  assert.equal(briefSteps("Goal: x\n1. only one step\n"), null);
  assert.equal(briefSteps("no list here"), null);
  assert.equal(briefSteps(null), null);
  assert.deepEqual(briefSteps("1. a lone one\nprose\n1. real one\n2. real two\n"), ["real one", "real two"], "a lone 1. before it was not the list");
  assert.deepEqual(briefSteps("1. a\n2. b\n4. skipped a number\n"), ["a", "b"], "the list ends at a number out of order");
  const many = Array.from({length: 30}, (_, i) => (i + 1) + ". step " + (i + 1)).join("\n");
  assert.equal(briefSteps(many).length, STEPS_MAX);
  const long = briefSteps("1. " + "word ".repeat(60) + "\n2. b\n")[0];
  assert.ok(long.length <= 120 && long.endsWith("..."), long);
});

test("store: the spawn's steps land on the row; --agent-step ticks and --undo unticks; the row shows Step k of N and the bar", () => {
  const b = box();
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tu1", description: "Build it", agentType: "general-purpose", prompt: BRIEF, steps: briefSteps(BRIEF), worktree: "/Users/x/wt/feat"}, T0);
  agentsAuto(b, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, T0 + 1);
  agentsApply(b, {id: "ag1", event: "status", text: "x"}, T0 + 2); // a hand touch lists the young row
  let v = served(b, "ag1", T0 + 3);
  assert.deepEqual(v.steps, [{text: "Parse the steps from the brief.", done: false}, {text: "Tick them with --agent-step.", done: false}, {text: "Draw the bar."}].map(x => ({...x, done: false})));
  assert.match(v.show.line, /^Step 1 of 3/);
  assert.deepEqual(v.show.bar, {done: 0, total: 3});
  agentsApply(b, {id: "ag1", event: "step", n: 1}, T0 + 4);
  agentsApply(b, {id: "ag1", event: "step", n: 2}, T0 + 5);
  v = served(b, "ag1", T0 + 6);
  assert.match(v.show.line, /^Step 3 of 3/); assert.deepEqual(v.show.bar, {done: 2, total: 3});
  assert.deepEqual(v.steps.map(x => x.done), [true, true, false]);
  assert.ok(!("at" in v.steps[0]), "tick times stay on the Mac");
  agentsApply(b, {id: "ag1", event: "step", n: 2, undo: true}, T0 + 7);
  assert.deepEqual(served(b, "ag1", T0 + 8).show.bar, {done: 1, total: 3});
  for (const n of [2, 3]) agentsApply(b, {id: "ag1", event: "step", n}, T0 + 9);
  assert.equal(served(b, "ag1", T0 + 10).show.line, "Steps done \u00b7 finishing up", "never 'done' before its report (to-do #324)");
  assert.throws(() => agentsApply(b, {id: "ag1", event: "step", n: 4}), e => e.code === 409);
  assert.throws(() => agentsApply(b, {id: "ag1", event: "step", n: 0}), e => e.code === 400);
  assert.throws(() => agentsApply(b, {id: "nobody", event: "step", n: 1}), e => e.code === 404, "a typo makes no row");
  agentsApply(b, {id: "ag1", event: "done", state: "done", report: "ok"}, T0 + 11);
  v = served(b, "ag1", T0 + 12);
  assert.equal(v.show.bar, undefined, "a finished row draws no bar"); assert.equal(v.steps.length, 3, "its steps stay to read");
});

test("store: --agent-steps sets the list (keeping ticks of unchanged steps; none clears); a worker ticks by its worktree path", () => {
  const b = box();
  agentsApply(b, {id: "w1", event: "start", label: "Worker", worktree: "/Users/x/wt/one"}, T0);
  agentsApply(b, {id: "w2", event: "start", label: "Other", worktree: "/Users/x/wt/two"}, T0);
  assert.throws(() => agentsApply(b, {id: "w1", event: "step", n: 1}), e => e.code === 409 && /no steps/.test(e.message));
  agentsApply(b, {id: "w1", event: "steps", steps: ["a", "b"]}, T0 + 1);
  agentsApply(b, {worktree: "/Users/x/wt/one/sub/dir", event: "step", n: 1}, T0 + 2);
  assert.deepEqual(served(b, "w1").steps.map(x => x.done), [true, false]);
  assert.equal(served(b, "w2").steps, undefined, "the other worker's row is untouched");
  agentsApply(b, {id: "w1", event: "steps", steps: ["a", "c", "d"]}, T0 + 3);
  assert.deepEqual(served(b, "w1").steps, [{text: "a", done: true}, {text: "c", done: false}, {text: "d", done: false}]);
  assert.throws(() => agentsApply(b, {worktree: "/Users/x/elsewhere", event: "step", n: 1}), e => e.code === 404);
  assert.throws(() => agentsApply(b, {event: "steps"}), e => e.code === 400);
  agentsApply(b, {id: "w1", event: "steps", steps: []}, T0 + 4);
  assert.equal(served(b, "w1").steps, undefined);
  // an --agent-start brief gives the steps too
  agentsApply(b, {id: "w3", event: "start", label: "Third", brief: BRIEF}, T0 + 5);
  assert.equal(served(b, "w3").steps.length, 3);
});

test("CLI: --agent-steps and --agent-step arguments (row id, or a worktree path)", t => {
  const keep = process.env.CLAUDE_CODE_SESSION_ID; // a path sends the caller's session too (tests/agent-self.test.mjs)
  t.after(() => { if (keep != null) process.env.CLAUDE_CODE_SESSION_ID = keep; });
  delete process.env.CLAUDE_CODE_SESSION_ID;
  assert.deepEqual(agentArgs(["--agent-steps", "w1", "Parse", "Tick"], "--agent-steps"), {id: "w1", event: "steps", steps: ["Parse", "Tick"]});
  assert.deepEqual(agentArgs(["--agent-steps", "w1", "none"], "--agent-steps"), {id: "w1", event: "steps", steps: []});
  assert.deepEqual(agentArgs(["--agent-step", "w1", "2"], "--agent-step"), {id: "w1", event: "step", n: 2});
  assert.deepEqual(agentArgs(["--agent-step", "w1", "2", "--undo"], "--agent-step"), {id: "w1", event: "step", n: 2, undo: true});
  assert.deepEqual(agentArgs(["--agent-step", "/Users/x/wt/one", "1"], "--agent-step"), {worktree: "/Users/x/wt/one", event: "step", n: 1});
  assert.deepEqual(agentArgs(["--agent-step", ".", "1"], "--agent-step"), {worktree: process.cwd(), event: "step", n: 1});
  assert.throws(() => agentArgs(["--agent-step", "w1", "two"], "--agent-step"));
  assert.throws(() => agentArgs(["--agent-step", "w1"], "--agent-step"));
});

test("hook: the Agent spawn carries the brief's numbered list as steps; a brief with none carries no steps", async t => {
  const sb = sandbox();
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  const env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const spawnIt = async (prompt, id) => {
    await run({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/demo-app", permission_mode: "auto", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: id, tool_input: {description: "Build the new feature", prompt, subagent_type: "general-purpose"}}, env);
    return srv.requests.filter(r => r.path === "/v1/agents/auto").map(r => r.json).find(x => x.toolUseId === id);
  };
  assert.deepEqual((await spawnIt(BRIEF, "toolu_s1")).steps, briefSteps(BRIEF));
  assert.equal((await spawnIt("Goal: x\nTests: y\n", "toolu_s2")).steps, undefined);
});

test("bridge: --agent-steps then --agent-step from the worker's worktree; GET /v1/agents serves the steps and the bar", async t => {
  const jobs = tempDir(t, "nr-steps-"), port = testPort(), base = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve(); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
  const cli = (...args) => new Promise(resolve => {
    const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: tmpdir(), stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_CLI_RETRY_MS: "3000"}});
    let out = "", err = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
    c.on("exit", code => resolve({code, out, err}));
  });
  const wt = "/tmp/nr-steps-wt-" + port + "-" + process.pid; // a name no other run (another worktree's suite) can share
  let r = await cli("--agent-start", "wk", "--label", "Worker", "--worktree", wt);
  assert.equal(r.code, 0, r.err);
  r = await cli("--agent-steps", "wk", "Parse", "Tick", "Draw");
  assert.equal(r.code, 0, r.err); assert.match(r.out, /0 of 3 steps done/);
  r = await cli("--agent-step", wt, "1");
  assert.equal(r.code, 0, r.err); assert.match(r.out, /agent wk: running, 1 of 3 steps done/);
  r = await cli("--agent-step", "wk", "9");
  assert.equal(r.code, 1); assert.match(r.err, /has 3 steps; no step 9/);
  const row = (await (await fetch(base + "/v1/agents")).json()).agents.find(a => a.id === "wk");
  assert.deepEqual(row.steps, [{text: "Parse", done: true}, {text: "Tick", done: false}, {text: "Draw", done: false}]);
  assert.deepEqual(row.show.bar, {done: 1, total: 3});
  assert.match(row.show.line, /^Step 2 of 3/);
  // msgs #761-#762: done with 2 steps unticked → served missed, and --agent-done names how many were not reported
  r = await cli("--agent-done", "wk", "--state", "done", "--report", "ok");
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /warning: 2 of 3 steps were not reported \(never ticked with --agent-step\)/);
  const fin = (await (await fetch(base + "/v1/agents")).json()).agents.find(a => a.id === "wk");
  assert.deepEqual(fin.steps, [{text: "Parse", done: true}, {text: "Tick", done: false, missed: true}, {text: "Draw", done: false, missed: true}]);
  // every step ticked: no warning
  await cli("--agent-start", "wk2", "--label", "Worker 2");
  await cli("--agent-steps", "wk2", "One", "Two");
  await cli("--agent-step", "wk2", "1"); await cli("--agent-step", "wk2", "2");
  r = await cli("--agent-done", "wk2", "--report", "ok");
  assert.equal(r.code, 0, r.err); assert.doesNotMatch(r.err, /not reported/);
});

test("served: only a row in state done marks its unticked steps missed (failed, stopped and running rows do not); agentStepsWarning counts them", () => {
  const b = box();
  for (const [id, state] of [["d", "done"], ["f", "failed"], ["s", "stopped"], ["r", null]]) {
    agentsApply(b, {id, event: "start", label: id}, T0);
    agentsApply(b, {id, event: "steps", steps: ["A", "B"]}, T0);
    agentsApply(b, {id, event: "step", n: 1}, T0 + 1);
    if (state) agentsApply(b, {id, event: "done", state}, T0 + 2);
  }
  assert.deepEqual(served(b, "d", T0 + 3).steps, [{text: "A", done: true}, {text: "B", done: false, missed: true}]);
  for (const id of ["f", "s", "r"]) assert.ok(served(b, id, T0 + 3).steps.every(x => !x.missed), id);
  assert.equal(agentStepsWarning(served(b, "d", T0 + 3)), "warning: 1 of 2 steps was not reported (never ticked with --agent-step); the board shows it as not reported.");
  assert.equal(agentStepsWarning(served(b, "f", T0 + 3)), "");
  assert.equal(agentStepsWarning({}), "");
});

// to-dos #313 and #324: honest progress. A worker that works but does not tick says so; all steps ticked is not done.
const MIN = 60 * 1000;
const stepsRow = (b, wt = "/Users/x/wt/h") => {
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tuh", description: "Build it", agentType: "general-purpose", prompt: BRIEF, steps: briefSteps(BRIEF), worktree: wt}, T0);
  agentsAuto(b, {event: "start", session: "s1", agentId: "agh", agentType: "general-purpose"}, T0 + 1);
  agentsApply(b, {id: "agh", event: "status", text: "x"}, T0 + 2);
};

test("store: a steps row active but not ticking reads 'Working · active {last-ago} · no steps checked off yet' / '· step k of N checked off {tick} ago'; the sweep bumps rev when time alone turns it", () => {
  const b = box(); stepsRow(b);
  assert.match(served(b, "agh", T0 + MIN).show.line, /^Step 1 of 3/);
  agentsAuto(b, {event: "activity", agentId: "agh", what: "Edit a.mjs"}, T0 + 2 * MIN);
  assert.match(served(b, "agh", T0 + 3 * MIN).show.line, /^Step 1 of 3/, "not late yet");
  const rev = b.last;
  assert.ok(agentsSweep(b, T0 + AGENT_TICK_LATE_MS + MIN));
  assert.ok(b.last > rev, "time alone changed the line: the sweep bumps rev");
  let v = served(b, "agh", T0 + AGENT_TICK_LATE_MS + MIN);
  assert.equal(v.show.line, "Working · active {last-ago} · no steps checked off yet"); assert.equal(v.show.kind, "working"); assert.deepEqual(v.show.bar, {done: 0, total: 3});
  assert.ok(!("tq" in v) && !("ciAt" in v), "store-only fields are not served");
  agentsApply(b, {id: "agh", event: "step", n: 1}, T0 + 10 * MIN);
  v = served(b, "agh", T0 + 11 * MIN);
  assert.match(v.show.line, /^Step 2 of 3/, "a tick is fresh"); assert.equal(v.tickAt, T0 + 10 * MIN);
  agentsSweep(b, T0 + 11 * MIN); assert.ok(!b.agents.find(a => a.id === "agh").tq, "the sweep clears the flag");
  assert.match(served(b, "agh", T0 + 25 * MIN).show.line, /^Step 2 of 3/, "no tick and no activity: not 'working', the {last-ago} shows its age");
  agentsAuto(b, {event: "activity", agentId: "agh", what: "Run the tests"}, T0 + 20 * MIN);
  v = served(b, "agh", T0 + 22 * MIN);
  assert.equal(v.show.line, "Working · active {last-ago} · step 1 of 3 checked off {tick} ago"); assert.equal(v.tickAt, T0 + 10 * MIN);
});

// To-do #532 (msg #692): "Working · last step checked off 24m ago" while the worker had acted 2 minutes earlier looked
// stalled. The line leads with the last activity; the old tick is the second part; only no activity at all warns.
test("activity line: recent activity leads the line, green; the served lastAt is that activity", () => {
  const b = box(); stepsRow(b);
  agentsAuto(b, {event: "activity", agentId: "agh", what: "Edit a.mjs"}, T0 + 2 * MIN);
  const v = served(b, "agh", T0 + 2 * MIN + 40000);
  assert.equal(v.show.line, "Step 1 of 3 · active {last-ago}");
  assert.equal(v.show.tone, "green");
  assert.equal(v.lastAt, T0 + 2 * MIN, "the activity time the clients fill {last-ago} from");
});

test("activity line: a step checked off 24m ago with activity 2m ago is 'Working · active …', green, no warning", () => {
  const b = box(); stepsRow(b);
  agentsApply(b, {id: "agh", event: "step", n: 1}, T0 + MIN);
  agentsApply(b, {id: "agh", event: "step", n: 2}, T0 + 2 * MIN);
  for (let m = 3; m <= 24; m += 3) agentsAuto(b, {event: "activity", agentId: "agh", what: "Edit " + m + ".mjs"}, T0 + m * MIN);
  const v = served(b, "agh", T0 + 26 * MIN);
  assert.equal(v.show.line, "Working · active {last-ago} · step 2 of 3 checked off {tick} ago");
  assert.equal(v.show.tone, "green"); assert.equal(v.show.group, "working");
  assert.equal(v.lastAt, T0 + 24 * MIN); assert.equal(v.tickAt, T0 + 2 * MIN);
  assert.deepEqual(v.show.bar, {done: 2, total: 3});
});

test("activity line: the same tool call again after a minute moves lastAt and bumps rev, so a board polling ?since= gets the new time", () => {
  const b = box(); stepsRow(b);
  agentsAuto(b, {event: "activity", agentId: "agh", what: "Run the tests"}, T0 + MIN);
  const rev = b.last;
  assert.equal(agentsAuto(b, {event: "activity", agentId: "agh", what: "Run the tests"}, T0 + MIN + 30000).changed, false, "inside a minute: nothing to save");
  assert.equal(agentsAuto(b, {event: "activity", agentId: "agh", what: "Run the tests"}, T0 + 3 * MIN).changed, true);
  assert.ok(b.last > rev, "a new rev");
  assert.deepEqual(agentsView(b, rev, T0 + 3 * MIN).agents.map(a => [a.id, a.lastAt]), [["agh", T0 + 3 * MIN]]);
});

test("activity line: no activity for AGENT_STALL_SILENT_MS warns 'Working · quiet for {last}' in orange; the sweep bumps rev; activity clears it", () => {
  const b = box(); stepsRow(b);
  agentsApply(b, {id: "agh", event: "step", n: 1}, T0 + MIN);
  agentsAuto(b, {event: "activity", agentId: "agh", what: "Edit a.mjs"}, T0 + 2 * MIN);
  agentsSweep(b, T0 + 2 * MIN + AGENT_STALL_SILENT_MS - 1000);
  assert.equal(served(b, "agh", T0 + 2 * MIN + AGENT_STALL_SILENT_MS - 1000).show.tone, "green", "not yet: just under the threshold");
  const rev = b.last;
  assert.ok(agentsSweep(b, T0 + 2 * MIN + AGENT_STALL_SILENT_MS));
  assert.ok(b.last > rev, "time alone turned the line: the board must hear it");
  let v = served(b, "agh", T0 + 2 * MIN + AGENT_STALL_SILENT_MS);
  assert.equal(v.show.line, "Working · quiet for {last} · step 1 of 3 checked off {tick} ago");
  assert.equal(v.show.tone, "orange"); assert.equal(v.show.group, "working");
  agentsAuto(b, {event: "activity", agentId: "agh", what: "Edit b.mjs"}, T0 + 30 * MIN);
  v = served(b, "agh", T0 + 30 * MIN);
  assert.equal(v.show.tone, "green"); assert.match(v.show.line, /^Working · active \{last-ago\} · step 1 of 3/);
  // a waiting row (its own tests or background work) is quiet by design: never this warning
  const w = {id: "w1", auto: true, state: "waiting", startedAt: T0, lastAt: T0, steps: [{text: "a"}, {text: "b"}]};
  assert.equal(activityQuiet(w, T0 + AGENT_STALL_SILENT_MS + MIN), false);
  assert.equal(activityQuiet({...w, state: "running"}, T0 + AGENT_STALL_SILENT_MS + MIN), true);
  assert.equal(activityQuiet({...w, state: "running"}, T0 + AGENT_STALL_SILENT_MS - MIN), false);
  assert.equal(activityQuiet({...w, state: "running", auto: false}, T0 + AGENT_STALL_SILENT_MS + MIN), false, "a hand-made row: the main session's, no hook to hear it");
});

test("store: every step ticked is 'Steps done · finishing up', 'waiting on GitHub's tests' after a push, PR or CI wait; an open bar; Done only on the report", () => {
  const b = box(); stepsRow(b);
  for (const n of [1, 2, 3]) agentsApply(b, {id: "agh", event: "step", n}, T0 + n * MIN);
  let v = served(b, "agh", T0 + 4 * MIN);
  assert.equal(v.show.line, "Steps done · finishing up"); assert.equal(v.show.group, "working"); assert.equal(v.show.tone, "green");
  assert.deepEqual(v.show.bar, {done: 3, total: 3, open: true}, "never a full green bar before the report");
  assert.equal(v.steps.length, 3, "no synthetic step is added");
  agentsAuto(b, {event: "activity", agentId: "agh", what: "Push the branch", ci: true}, T0 + 5 * MIN);
  v = served(b, "agh", T0 + 6 * MIN);
  assert.equal(v.show.line, "Steps done · waiting on GitHub's tests");
  const rev = b.last;
  agentsAuto(b, {event: "activity", agentId: "agh", what: "Push the branch", ci: true}, T0 + 5 * MIN + 1000);
  assert.equal(b.last, rev, "the same CI step again inside a minute is no change");
  agentsAuto(b, {event: "handback", agentId: "agh", phase: "post", text: "done"}, T0 + 7 * MIN);
  v = served(b, "agh", T0 + 8 * MIN);
  assert.equal(v.show.group, "finished"); assert.match(v.show.line, /^Done/); assert.equal(v.show.bar, undefined);
});

test("store: a CI step before the steps are all ticked changes nothing until they are", () => {
  const b = box(); stepsRow(b);
  agentsAuto(b, {event: "activity", agentId: "agh", what: "Push the branch", ci: true}, T0 + MIN);
  assert.match(served(b, "agh", T0 + 2 * MIN).show.line, /^Step 1 of 3/);
  for (const n of [1, 2, 3]) agentsApply(b, {id: "agh", event: "step", n}, T0 + 3 * MIN);
  assert.equal(served(b, "agh", T0 + 4 * MIN).show.line, "Steps done · waiting on GitHub's tests");
});

test("hook: a worker's Bash that pushes, opens a PR or waits on CI carries ci: true; other Bash does not", async t => {
  const sb = sandbox();
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  const env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const bash = async (command, i) => {
    await run({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/demo-app", hook_event_name: "PreToolUse", agent_id: "agci", tool_name: "Bash", tool_use_id: "toolu_c" + i, tool_input: {command, description: "Step " + i}}, env);
    return srv.requests.filter(r => r.path === "/v1/agents/auto").map(r => r.json).find(x => x.what === "Step " + i);
  };
  const cases = [["git push -u origin feat", true], ["git -C /x/wt push", true], ["cd x; gh pr create --fill", true], ["gh pr checks 12 --watch", true], ["gh run watch 99", true], ["gh pr merge 12 --squash", true],
    ["git commit -m 'git push later'", false], ["npm test", false], ["git status", false], ["gh pr view 12", false]];
  for (const [i, [cmd, ci]] of cases.entries()) {
    const body = await bash(cmd, i);
    assert.ok(body, "an activity for " + cmd);
    assert.equal(body.ci === true, ci, cmd);
  }
});

test("hook: an Agent brief with steps but no tick command is refused with the exact line to add (msgs #761-#762: a deny, never a rewrite), and leaves no row; others go through", async t => {
  const sb = sandbox();
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  const cli = "/Users/x/home-bridge/roundhouse/tools/bridge.mjs";
  const env = hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_CLI: cli});
  const spawnIt = (prompt, id) => run({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/demo-app", permission_mode: "auto", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: id, tool_input: {description: "Build the new feature", prompt, subagent_type: "general-purpose", run_in_background: true}}, env);
  const spawned = id => srv.requests.some(r => r.path === "/v1/agents/auto" && r.json && r.json.event === "spawn" && r.json.toolUseId === id);
  const plain = BRIEF.replace("`--agent-step`", "a tick"); // BRIEF names --agent-step: that counts as spelled out
  const line = "Tick each step in the command that finishes it: `<cmd> && node " + cli + " --agent-step --self <n>`.";
  for (const [prompt, id] of [[plain + "Worktree: /Users/x/wt/feat Branch: feat\n", "toolu_b1"], [plain, "toolu_b2"], ["Goal: x\nTo-dos: #41, #42\n", "toolu_b5"]]) {
    const r = await spawnIt(prompt, id);
    const o = r.json && r.json.hookSpecificOutput;
    assert.ok(o, "an output: " + r.out);
    assert.equal(o.permissionDecision, "deny", r.out);
    assert.equal(o.updatedInput, undefined, "never a rewrite");
    assert.ok(o.permissionDecisionReason.includes(line), o.permissionDecisionReason);
    assert.equal(spawned(id), false, "a refused spawn makes no row");
  }
  // with the line added, word for word, it goes through (and its row is made)
  assert.equal((await spawnIt(plain + line + "\n", "toolu_b6")).out, "", "the refusal's own line: through");
  assert.ok(spawned("toolu_b6"));
  assert.equal((await spawnIt("Goal: x\nWorktree: /Users/x/wt/feat\n", "toolu_b3")).out, "", "no steps: nothing");
  assert.equal((await spawnIt(plain + "Tick: node /a/bridge.mjs --agent-step /Users/x/wt/feat <n>\n", "toolu_b4")).out, "", "a worktree tick line: through");
  // a CLI path the hook cannot name: still refused, with a placeholder to fill
  const r = await run({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/demo-app", hook_event_name: "PreToolUse", tool_name: "Task", tool_use_id: "toolu_b7", tool_input: {description: "Build the new feature", prompt: plain}}, hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_CLI: "bridge.mjs"}));
  assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /`<cmd> && node <absolute path>\/roundhouse\/tools\/bridge\.mjs --agent-step --self <n>`/);
});
