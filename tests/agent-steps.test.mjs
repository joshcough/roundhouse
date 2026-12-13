// tests/agent-steps.test.mjs — a worker's steps on its Agents row (to-do #301): the brief's numbered list (tools/brief-steps.mjs,
// read by the hook at the spawn and by --agent-start), --agent-steps / --agent-step [--undo] (by row id, Claude agent id or
// worktree path), what the row shows ("Step k of N" and show.bar) and serves (steps: [{text, done}]), and a real bridge.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {briefSteps, STEPS_MAX} from "../tools/brief-steps.mjs";
import {agentsApply, agentsAuto, agentsView} from "../bridge/agents.mjs";
import {agentArgs} from "../bridge/server.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";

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
  assert.match(served(b, "ag1", T0 + 10).show.line, /^All 3 steps done/);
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

test("CLI: --agent-steps and --agent-step arguments (row id, or a worktree path)", () => {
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
    await run({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/night-roll-guitar", permission_mode: "auto", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: id, tool_input: {description: "Build the new feature", prompt, subagent_type: "general-purpose"}}, env);
    return srv.requests.filter(r => r.path === "/v1/agents/auto").map(r => r.json).find(x => x.toolUseId === id);
  };
  assert.deepEqual((await spawnIt(BRIEF, "toolu_s1")).steps, briefSteps(BRIEF));
  assert.equal((await spawnIt("Goal: x\nTests: y\n", "toolu_s2")).steps, undefined);
});

test("bridge: --agent-steps then --agent-step from the worker's worktree; GET /v1/agents serves the steps and the bar", async t => {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-steps-")), port = testPort(), base = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"]});
  t.after(() => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true, maxRetries: 10}); });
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
  const wt = "/tmp/nr-steps-wt-" + port;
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
});
