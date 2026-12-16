// tests/agent-self-nested.test.mjs — to-do #1104: a worker's own subagents (UI reviewers it started in the foreground)
// ran `--agent-step --self <n>`, and the answer said the step was ticked on OTHER workers' rows (one a worker in another
// repo). The CLI's request knows only its session, and every worker and every worker's subagent shares the coordinator's
// session: it was matched to another worker's noted call, kept 11 minutes after that worker's command had ended. Now a
// note lives only while its Bash runs (the hook's PostToolUse ends it), a subagent with no row of its own is noted too
// (so its request is refused, never matched to another's), and a request that could be several agents' changes nothing
// and never names another agent's row. Each tick lands on the caller's own row or is refused.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {readFileSync} from "node:fs";
import path from "node:path";
import {agentsApply, agentsAuto, agentsSelf} from "../bridge/agents.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, stopProc, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const CLI = "/a/roundhouse/tools/bridge.mjs"; // only named in the commands the hook reads
const T0 = 1_700_000_000_000;
const S = "sess-coord"; // the coordinator's session: its workers and their subagents all run in it
const row = (b, id) => [...b.agents, ...(b.young || [])].find(a => a.id === id);
const ticks = (b, id) => (row(b, id).steps || []).map(s => !!s.at);
let tu = 0;
// an Agent call (by `parent`, or the coordinator) and the SubagentStart of the agent it made
function agent(b, id, at, {parent, steps} = {}) {
  const t = "tu-" + id;
  agentsAuto(b, {event: "spawn", session: S, toolUseId: t, description: "Agent " + id, agentType: "general-purpose", prompt: "go", ...(parent ? {parent} : {}), ...(steps ? {steps} : {})}, at);
  agentsAuto(b, {event: "start", session: S, agentId: id, agentType: "general-purpose", toolUseId: t}, at + 1);
}
// Two workers at once, each with a nested subagent (a UI reviewer). w1 and r1 have steps; w2 has steps, r2 has none.
function world() {
  const b = {last: 0, agents: []};
  agent(b, "w1", T0, {steps: ["plan", "build", "review", "ship"]});
  agent(b, "w2", T0 + 2, {steps: ["find", "fix", "ship"]});
  agent(b, "r1", T0 + 4, {parent: "w1", steps: ["walk", "judge"]});
  agent(b, "r2", T0 + 6, {parent: "w2"});
  return b;
}
// a Bash call that ticks: the hook's PreToolUse activity (with its tool use id), the CLI's own request, the PostToolUse
const pre = (b, agentId, n, at, more = {}) => { const callId = more.callId || "toolu_" + (++tu); agentsAuto(b, {event: "activity", agentId, what: "Tick step " + n, session: S, callId, step: {n, self: true}, ...more}, at); return callId; };
const cli = (b, n, at) => { const me = agentsSelf(b, {self: true, session: S, event: "step", n}, at); return me.id ? {...me, row: agentsApply(b, {id: me.id, event: "step", n}, at)} : me; };
const post = (b, agentId, callId, at) => agentsAuto(b, {event: "call-end", agentId, callId, session: S}, at);

test("the 2026-12-16 case: a worker's chain ended before its tick; another worker's reviewer --self never lands on it", () => {
  const b = world();
  const c = pre(b, "w2", 1, T0 + 100);           // w2: `make test && bridge.mjs --agent-step --self 1`, the tests failed: no CLI request
  post(b, "w2", c, T0 + 160);                    // its Bash ended
  assert.deepEqual(ticks(b, "w2"), [true, false, false], "w2's own hook ticked its own row");
  pre(b, "r2", 1, T0 + 200);                     // 40 s later w2's reviewer r2 (no steps) ticks 1
  assert.throws(() => cli(b, 1, T0 + 201), e => /row r2 has no steps/.test(e.message) && !/w1|w2|r1/.test(e.message), "its own row answers, with the reason");
  assert.deepEqual([ticks(b, "w1"), ticks(b, "w2"), ticks(b, "r1"), row(b, "r2").steps], [[false, false, false, false], [true, false, false], [false, false], undefined]);
});

test("two workers at once, each with a nested subagent: each tick lands on its caller's own row or is refused", () => {
  const b = world();
  // w1 runs a long test with step 2 chained, still running, while its reviewer r1 and w2 tick their own step 1s
  const w1Long = pre(b, "w1", 2, T0 + 100);
  const c1 = pre(b, "r1", 1, T0 + 110);
  const r1 = cli(b, 1, T0 + 111);
  assert.equal(r1.id, "r1");
  post(b, "r1", c1, T0 + 112);
  const c2 = pre(b, "w2", 1, T0 + 120);
  assert.equal(cli(b, 1, T0 + 121).id, "w2");
  post(b, "w2", c2, T0 + 122);
  // w2's reviewer (no steps) ticks 2 while w1's step-2 command still runs: two agents could be calling, so nothing is
  // changed by the request and no other row is named
  pre(b, "r2", 2, T0 + 130);
  assert.throws(() => cli(b, 2, T0 + 131), e => e.code === 409 && /cannot tell which agent is calling/.test(e.message) && /nothing was changed/.test(e.message) && !/w1|w2|r1|r2/.test(e.message));
  // w1's test run ends and its own request arrives (its hook ticked its row long ago): the request is answered for it
  // without a guess. r2's call is still in flight, and r2's row has no step 2, so this is refused too; the row is ticked.
  assert.throws(() => cli(b, 2, T0 + 140), e => e.code === 409);
  post(b, "r2", "toolu_" + tu, T0 + 141);       // r2's Bash ended
  assert.equal(cli(b, 2, T0 + 142).id, "w1", "alone again: w1's own row");
  post(b, "w1", w1Long, T0 + 143);
  // both reviewers tick step 2 at the same moment: r1 has one, r2 has none
  const a = pre(b, "r1", 2, T0 + 150), z = pre(b, "r2", 2, T0 + 150);
  assert.throws(() => cli(b, 2, T0 + 151), e => e.code === 409 && !/r1|r2|w1|w2/.test(e.message));
  post(b, "r2", z, T0 + 152);
  assert.equal(cli(b, 2, T0 + 153).id, "r1");
  post(b, "r1", a, T0 + 154);
  assert.deepEqual([ticks(b, "w1"), ticks(b, "w2"), ticks(b, "r1"), row(b, "r2").steps], [[false, true, false, false], [true, false, false], [true, true], undefined], "every tick on its caller's own row, none elsewhere");
  assert.deepEqual(b.calls, [], "every note ended with its command");
});

test("a subagent with no row of its own is refused, never matched to another agent's call", () => {
  const b = world();
  const w = pre(b, "w1", 1, T0 + 100);          // w1's tick command is still running
  pre(b, "ghost", 1, T0 + 110);                 // a nested agent whose SubagentStart the bridge never saw
  assert.equal(row(b, "ghost"), undefined, "no row is made for it");
  assert.throws(() => cli(b, 1, T0 + 111), e => e.code === 409 && !/w1/.test(e.message), "two could be calling");
  post(b, "w1", w, T0 + 112);
  assert.throws(() => cli(b, 1, T0 + 113), e => e.code === 404 && /ghost .*has no row/.test(e.message), "alone: its own call, and it has no row");
  assert.deepEqual(ticks(b, "w1"), [true, false, false, false], "w1 has only its own tick");
});

test("a note ends with its Bash: PostToolUse, the agent's next Bash, its stop; a background one keeps its time", () => {
  const b = world();
  pre(b, "w2", 1, T0 + 100);
  agentsAuto(b, {event: "activity", agentId: "w2", what: "ls", callId: "toolu_next"}, T0 + 110); // its next Bash: the tick's command has ended
  assert.equal((b.calls || []).length, 0);
  pre(b, "w2", 2, T0 + 120);
  agentsAuto(b, {event: "stop", agentId: "w2"}, T0 + 130);
  assert.equal((b.calls || []).length, 0, "a stopped agent has no call running");
  const bg = pre(b, "w1", 1, T0 + 140, {callBg: true});
  agentsAuto(b, {event: "activity", agentId: "w1", what: "ls", callId: "toolu_other"}, T0 + 150);
  post(b, "w1", "toolu_other", T0 + 151);
  assert.deepEqual(b.calls.map(c => c.callId), [bg], "a background Bash's tick may still come");
  // a foreground Bash moved to the background after its timeout: the task event marks its note
  const fg = pre(b, "w1", 2, T0 + 160);
  agentsAuto(b, {event: "task", session: S, agentId: "w1", taskId: "bgtask1", type: "shell", label: "tests", callBg: fg}, T0 + 170);
  agentsAuto(b, {event: "activity", agentId: "w1", what: "ls", callId: "toolu_after"}, T0 + 180);
  assert.equal(cli(b, 2, T0 + 190).id, "w1");
});

test("end to end, the real hook and CLI: a worker's reviewer never ticks another worker's row", async t => {
  const sb = sandbox(), port = await testPort(), base = `http://127.0.0.1:${port}`;
  const dir = tempDir(t, "self-nested-"), state = path.join(dir, "state"), jobs = path.join(dir, "jobs");
  const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs, "--state-dir", state], {stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, () => stopProc(child));
  await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve(); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
  const env = hookEnv(sb, {BRIDGE_URL: base}), cwd = sb.root + "/demo-app";
  const tick = n => `node ${CLI} --agent-step --self ${n}`;
  const TICK = "\nTick each step the moment you finish it: `" + tick("<n>") + "`\n";
  const hook = ev => run({session_id: S, transcript_path: path.join(sb.root, "t", S + ".jsonl"), cwd, permission_mode: "auto", ...ev}, env);
  const spawnAgent = async (id, description, prompt, parent) => {
    await hook({hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "toolu_" + id, ...(parent ? {agent_id: parent} : {}), tool_input: {description, subagent_type: "general-purpose", prompt}});
    await hook({hook_event_name: "SubagentStart", agent_id: id, agent_type: "general-purpose"});
  };
  await spawnAgent("w1", "Build composer lines", "Build it.\n1. Read the plan\n2. Build\n3. Ship" + TICK);
  await spawnAgent("w2", "Fix time zone test", "Fix it.\n1. Find the cause\n2. Fix\n3. Ship" + TICK);
  await spawnAgent("r1", "UI review of composer lines", "Walk it.\n1. Make pictures\n2. Judge" + TICK, "w1");
  await spawnAgent("r2", "UI review of time zone", "Walk the screens and judge them. Tick with --agent-step if you can.", "w2");
  const cli = args => new Promise(done => {
    const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: sb.root, stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_CLI_RETRY_MS: "3000", CLAUDE_CODE_SESSION_ID: S, CLAUDE_CODE_AGENT_ID: "", CLAUDE_AGENT_ID: ""}});
    let out = ""; c.stdout.on("data", d => out += d); c.stderr.on("data", d => out += d); c.on("exit", code => done({code, out}));
  });
  let n = 0;
  // a Bash: PreToolUse, then (unless the chain stopped first) the CLI, then PostToolUse
  const bash = async (agent, step, {chainCut = false} = {}) => {
    const id = "toolu_bash" + (++n), command = (chainCut ? "false && " : "") + tick(step);
    await hook({hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: id, agent_id: agent, tool_input: {command, description: "Tick step " + step}});
    const r = chainCut ? null : await cli(["--agent-step", "--self", String(step)]);
    await hook({hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: id, agent_id: agent, tool_input: {command, description: "Tick step " + step}, tool_response: {stdout: r ? r.out : "", stderr: "", interrupted: false}});
    return r;
  };
  // the store itself: a row only its hook ticked is still young (not listed yet), and must be checked too
  const steps = async id => { const j = JSON.parse(readFileSync(path.join(state, "agents.json"), "utf8")); const a = [...j.agents, ...(j.young || [])].find(x => x.id === id); return a && a.steps ? a.steps.map(s => !!s.at) : null; };

  await bash("w2", 1, {chainCut: true});          // w2's tests failed: its hook ticked its row, its CLI never ran
  const r = await bash("r2", 1);                   // w2's reviewer, no steps: before, "step 1 is ticked on Fix time zone test"
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /has no steps/);
  assert.doesNotMatch(r.out, /composer|time zone|Fix time/i, "it never names another agent's row");
  const ok = await bash("r1", 1);                  // w1's reviewer: its own row
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /your row \(UI review of composer lines\): running, 1 of 2 steps done/);
  const w = await bash("w1", 1);
  assert.match(w.out, /your row \(Build composer lines\): running, 1 of 3 steps done/);
  assert.deepEqual([await steps("w1"), await steps("w2"), await steps("r1"), await steps("r2")], [[true, false, false], [true, false, false], [true, false], null]);
});
