// tests/agent-self.test.mjs — to-do #737 (was #439): `--agent-step --self <n>` and `--agent-steps --self ...` reach the
// CALLING agent's own row or are refused; they never guess. On 2026-12-15 a worker whose row had no steps ran
// `--agent-step --self 1` and it ticked step 1 of another worker that had ticked its own step 1 half a minute before
// (the bridge fell back to "the row the hook ticked last"). A worker's Bash has no agent id of its own; the hook that
// runs just before it has, so the hook notes the call and the CLI's request (which knows its session) is matched to it.
// Also here: a brief's steps (numbered list, steps inside one line, to-do bullets, a "To-dos:" line), and a start that
// could be either of two spawns takes neither one's steps until the spawn is named exactly.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdirSync, writeFileSync, realpathSync} from "node:fs";
import path from "node:path";
import {briefSteps, briefTodos} from "../tools/brief-steps.mjs";
import {agentsApply, agentsAuto, agentsSelf, agentsView, agentsLoad, agentsSave, AGENT_HOOK_TICK_MS, AGENT_CALL_STEPS_MS} from "../bridge/agents.mjs";
import {agentArgs} from "../bridge/server.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, stopProc, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const CLI = "/a/roundhouse/tools/bridge.mjs"; // only named in the commands the hook reads
const T0 = 1_700_000_000_000;
const S = "sess-1";
const row = (b, id) => [...b.agents, ...(b.young || [])].find(a => a.id === id);
const ticks = (b, id) => (row(b, id).steps || []).map(s => !!s.at);
// Two workers of one session, as on 2026-12-15: "speak" has three steps, "install" has none.
function two(installSteps) {
  const b = {last: 0, agents: []};
  agentsAuto(b, {event: "spawn", session: S, toolUseId: "tuS", description: "Speak", agentType: "general-purpose", prompt: "x", steps: ["one", "two", "three"]}, T0);
  agentsAuto(b, {event: "start", session: S, agentId: "speak", agentType: "general-purpose"}, T0 + 1);
  agentsAuto(b, {event: "spawn", session: S, toolUseId: "tuI", description: "Install", agentType: "general-purpose", prompt: "y", ...(installSteps ? {steps: installSteps} : {})}, T0 + 2);
  agentsAuto(b, {event: "start", session: S, agentId: "install", agentType: "general-purpose"}, T0 + 3);
  return b;
}
// the hook's event for a worker's `--agent-step --self n`, then the CLI's own request
const hookTick = (b, agentId, n, at, more = {}) => agentsAuto(b, {event: "activity", agentId, what: "Tick step " + n, session: S, step: {n, path: "/Users/x/dev", self: true, ...more}}, at);
const cliTick = (b, n, at, more = {}) => { const me = agentsSelf(b, {self: true, session: S, event: "step", n, ...more}, at); return me.id ? agentsApply(b, {id: me.id, event: "step", n, ...more}, at) : me; };

test("briefSteps: to-do bullets, one step per bullet; else a To-dos line, one step per to-do; a numbered list still wins", () => {
  assert.deepEqual(briefSteps("Do these:\n- #414 Fix the tick\n  wrapped words\n- **#415** Show the jobs\n\nAfter.\n"), ["#414 Fix the tick", "#415 Show the jobs"]);
  assert.deepEqual(briefSteps("To-dos: #375 and #439.\nSteps: fix it.\n"), ["To-do #375", "To-do #439"]);
  assert.deepEqual(briefSteps("To-do: #12\nGo.\n"), ["To-do #12"], "one to-do is one step");
  assert.deepEqual(briefSteps("To-dos: #375 and #439.\nSteps:\n1. Fix it\n2. Ship it\n"), ["Fix it", "Ship it"]);
  assert.deepEqual(briefSteps("To-dos: #1, #2\n- #5 only one bullet\n- a plain bullet\n"), ["To-do #1", "To-do #2"], "one to-do bullet is no list");
  assert.equal(briefSteps("- a plain bullet\n- another\n"), null, "plain bullets are not steps");
  assert.equal(briefSteps("To-do: see below\n"), null);
  assert.deepEqual(briefTodos("- To-dos: #3, #4 (and #9)\n"), [3, 4, 9]);
});

test("briefSteps: steps listed inside one line that says steps (the brief of 2026-12-15 ran with none)", () => {
  const brief = "Install both apps.\nTick steps: `node /a/tools/bridge.mjs --agent-step --self <n>` (if refused for no steps, add them first with `--agent-steps <your agent id> \"piano\" \"guitar\" \"confirm\"`): 1 piano on both, 2 guitar on both, 3 confirm with `xcrun devicectl device info apps` on both devices.\nNo dialogs.\n";
  assert.deepEqual(briefSteps(brief), ["piano on both", "guitar on both", "confirm with xcrun devicectl device info apps on both devices"]);
  assert.deepEqual(briefSteps("Steps: 1. Build it 2. Test it 3) Ship.\n"), ["Build it", "Test it", "Ship"]);
  assert.deepEqual(briefSteps("Steps (tick each): 1 build; 2 install on iPad; 3 install on iPhone. Then report.\nMore.\n1. A real list\n2. wins\n"), ["A real list", "wins"], "a numbered list still wins");
  assert.equal(briefSteps("Report: 1 every error (a step that would not work), 2 any missing step, 3 wordy text.\n"), null, "the word must come before the list");
  assert.equal(briefSteps("The step is: 1 thing only.\n"), null, "one item is no list");
  assert.equal(briefSteps("Do step 6 of the plan: PRs 1-5 first, 2 at a time.\n"), null);
});

test("two workers: --self from the one with no steps never ticks the other (to-do #737)", () => {
  const b = two();
  hookTick(b, "speak", 1, T0 + 10);                                         // speak's own tick: its hook, then its CLI
  assert.equal(cliTick(b, 1, T0 + 11).id, "speak");
  assert.deepEqual(ticks(b, "speak"), [true, false, false]);
  hookTick(b, "install", 1, T0 + 38_000);                                   // 38 s later install ticks its step 1: it has no steps
  assert.throws(() => cliTick(b, 1, T0 + 38_500), e => e.code === 409 && /row install has no steps/.test(e.message), "its own row answers, with the reason");
  assert.throws(() => cliTick(b, 2, T0 + 39_000), e => e.code === 409 && /cannot tell which agent is calling/.test(e.message) && /nothing was changed/.test(e.message), "a call no hook noted is refused");
  assert.throws(() => cliTick(b, 3, T0 + 39_500), e => e.code === 409);
  assert.deepEqual(ticks(b, "speak"), [true, false, false], "the other worker's steps were never touched");
  assert.equal(row(b, "install").steps, undefined);
});

test("two workers: each --self reaches its own row; a note is used once and lapses", () => {
  const b = two(["piano", "guitar", "confirm"]);
  hookTick(b, "install", 1, T0 + 10);
  assert.deepEqual([ticks(b, "install"), ticks(b, "speak")], [[true, false, false], [false, false, false]], "the hook ticks its own agent's row");
  assert.equal(cliTick(b, 1, T0 + 11).id, "install");
  assert.throws(() => cliTick(b, 1, T0 + 12), e => e.code === 409, "the note was used: a second request is no one's");
  hookTick(b, "speak", 2, T0 + 20);
  assert.equal(cliTick(b, 2, T0 + 21).id, "speak");
  assert.deepEqual([ticks(b, "install"), ticks(b, "speak")], [[true, false, false], [false, true, false]]);
  hookTick(b, "speak", 2, T0 + 30, {undo: true});
  assert.throws(() => cliTick(b, 2, T0 + 31), e => e.code === 409, "an undo's note is not a tick's");
  assert.equal(cliTick(b, 2, T0 + 32, {undo: true}).id, "speak");
  assert.deepEqual(ticks(b, "speak"), [false, false, false]);
  hookTick(b, "install", 3, T0 + 40);
  assert.throws(() => cliTick(b, 3, T0 + 40 + AGENT_HOOK_TICK_MS), e => e.code === 409, "an old note is no one's");
  assert.throws(() => agentsSelf(b, {self: true, session: "sess-2", event: "step", n: 3}, T0 + 41), e => e.code === 409, "another session's request");
  assert.throws(() => agentsSelf(b, {self: true, event: "step", n: 3}, T0 + 41), e => e.code === 409 && /only in a worker's own Bash/.test(e.message), "no session: not a worker's Bash");
  assert.throws(() => agentsApply(b, {self: true, session: S, event: "step", n: 3}, T0 + 41), /resolved first/, "the store never applies an unresolved --self");
});

test("two workers ticking the same step at the same moment: both land, each on its own row (to-do #869)", () => {
  const b = two(["piano", "guitar", "confirm"]);
  hookTick(b, "install", 1, T0 + 10); hookTick(b, "speak", 1, T0 + 11);   // both hooks ticked their own rows
  const r = cliTick(b, 1, T0 + 12);
  assert.match(r.note, /step 1 is ticked on your row/);
  assert.equal(r.id, undefined);
  assert.ok(cliTick(b, 1, T0 + 13).id, "the second request has one note left");
  assert.deepEqual([ticks(b, "install"), ticks(b, "speak")], [[true, false, false], [true, false, false]]);
  // three at once, one of them with no steps: no request is refused, each is answered once, and the answer names the row
  // that could not be ticked (before, all three were refused, again and again, until the notes lapsed)
  const c = two();
  agentsAuto(c, {event: "spawn", session: S, toolUseId: "tuT", description: "Third", agentType: "general-purpose", prompt: "z", steps: ["a", "b"]}, T0 + 4);
  agentsAuto(c, {event: "start", session: S, agentId: "third", agentType: "general-purpose", toolUseId: "tuT"}, T0 + 5);
  hookTick(c, "install", 1, T0 + 10); hookTick(c, "speak", 1, T0 + 11); hookTick(c, "third", 1, T0 + 11);
  const n1 = cliTick(c, 1, T0 + 12).note;
  assert.match(n1, /3 workers of this session made this call at the same moment/);
  assert.match(n1, /ticked on Speak, Third/);
  assert.match(n1, /not on Install \(it has no steps\)/);
  assert.match(cliTick(c, 1, T0 + 12).note, /step 1 is ticked on your row \(2 workers/);
  assert.ok(cliTick(c, 1, T0 + 13).id, "the last request has one note left");
  assert.throws(() => cliTick(c, 1, T0 + 14), e => e.code === 409 && /hook noted no such call/.test(e.message), "three notes, three answers");
  assert.deepEqual([ticks(c, "speak"), ticks(c, "third"), row(c, "install").steps], [[true, false, false], [true, false], undefined]);
});

test("a worker whose row was closed does not block the others, and can still tick its own row (to-do #869)", () => {
  // 2026-12-16: the coordinator closed a worker's row at an interim hand-back and the worker went on. Its next tick was
  // refused ("no live row"), and its note stayed for 11 minutes: every other worker's tick of that step number was
  // refused meanwhile ("2 workers of this session made this same call at the same moment").
  const b = two(["piano", "guitar", "confirm"]);
  agentsApply(b, {id: "install", event: "done", state: "done", report: "interim"}, T0 + 20);
  hookTick(b, "install", 1, T0 + 21); hookTick(b, "speak", 1, T0 + 22);
  assert.match(cliTick(b, 1, T0 + 23).note, /step 1 is ticked on your row/, "the other worker is not refused");
  assert.deepEqual([ticks(b, "install"), ticks(b, "speak")], [[true, false, false], [true, false, false]]);
  hookTick(b, "speak", 2, T0 + 30);
  assert.equal(cliTick(b, 2, T0 + 31).id, "speak");
  // alone: its own row takes the tick and stays closed; the answer says so
  hookTick(b, "install", 2, T0 + 40);
  const me = agentsSelf(b, {self: true, session: S, event: "step", n: 2}, T0 + 41);
  assert.equal(me.id, "install");
  assert.match(me.note, /this row is closed \(done\)/);
  agentsApply(b, {id: me.id, event: "step", n: 2}, T0 + 41);
  assert.deepEqual([ticks(b, "install"), row(b, "install").state, row(b, "install").stateBy], [[true, true, false], "done", "hand"]);
  // a repeated identical call from one agent is still one call
  hookTick(b, "speak", 3, T0 + 50); hookTick(b, "speak", 3, T0 + 51);
  assert.equal(cliTick(b, 3, T0 + 52).id, "speak");
  assert.throws(() => cliTick(b, 3, T0 + 53), e => e.code === 409);
});

test("--agent-steps --self gives the list to the caller's own row, or is refused", () => {
  const b = two();
  const steps = ["piano", "guitar", "confirm"];
  assert.throws(() => agentsSelf(b, {self: true, session: S, event: "steps", steps}, T0 + 10), e => e.code === 409, "no hook noted it");
  agentsAuto(b, {event: "activity", agentId: "install", what: "Set steps", session: S, stepsSelf: true}, T0 + 20);
  const me = agentsSelf(b, {self: true, session: S, event: "steps", steps}, T0 + 21);
  assert.equal(me.id, "install");
  agentsApply(b, {id: me.id, event: "steps", steps}, T0 + 21);
  assert.deepEqual(row(b, "install").steps.map(s => s.text), steps);
  assert.deepEqual(row(b, "speak").steps.map(s => s.text), ["one", "two", "three"], "the other row keeps its own");
  agentsAuto(b, {event: "activity", agentId: "install", what: "Set steps", session: S, stepsSelf: true}, T0 + 30);
  assert.throws(() => agentsSelf(b, {self: true, session: S, event: "steps", steps}, T0 + 30 + AGENT_CALL_STEPS_MS), e => e.code === 409, "a steps note lapses sooner");
  agentsAuto(b, {event: "activity", agentId: "install", what: "Set steps", session: S, stepsSelf: true}, T0 + 60_000);
  agentsAuto(b, {event: "activity", agentId: "speak", what: "Set steps", session: S, stepsSelf: true}, T0 + 60_001);
  assert.throws(() => agentsSelf(b, {self: true, session: S, event: "steps", steps: ["x", "y"]}, T0 + 60_002), e => e.code === 409 && /same call at the same moment/.test(e.message), "two at once: refused, never a guess");
});

test("an agent id from the environment wins; a closed row is still its own agent's; a path no row has finds only the agent whose hook noted the call", () => {
  const b = two(["piano", "guitar", "confirm"]);
  assert.deepEqual(agentsSelf(b, {self: true, agentId: "install", event: "step", n: 1}, T0 + 5), {id: "install"});
  assert.throws(() => agentsSelf(b, {self: true, agentId: "nobody", event: "step", n: 1}, T0 + 5), e => e.code === 404 && /no row for agent nobody/.test(e.message));
  // `--agent-step . 2` from a folder outside every worktree: the old code took the row the hook ticked last, any session's
  agentsAuto(b, {event: "activity", agentId: "speak", what: "Run", session: S, step: {n: 2, path: "/Users/x/dev"}}, T0 + 10);
  assert.throws(() => agentsApply(b, {worktree: "/Users/x/dev", event: "step", n: 2}, T0 + 11), e => e.code === 404, "no session: not matched");
  assert.throws(() => agentsApply(b, {worktree: "/Users/x/dev", session: "sess-2", event: "step", n: 2}, T0 + 11), e => e.code === 404, "another session");
  assert.equal(agentsApply(b, {worktree: "/Users/x/dev", session: S, event: "step", n: 2}, T0 + 12).id, "speak");
  assert.throws(() => agentsApply(b, {worktree: "/Users/x/dev", session: S, event: "step", n: 2}, T0 + 13), e => e.code === 404 && /--agent-step --self 2/.test(e.message), "used once");
  agentsApply(b, {id: "install", event: "done", state: "done", report: "ok"}, T0 + 20);
  hookTick(b, "install", 2, T0 + 21);
  assert.equal(row(b, "install").state, "done", "ended by hand: its hook does not reopen it");
  assert.equal(cliTick(b, 2, T0 + 22).id, "install", "its own tick still lands (to-do #869)");
  assert.equal(row(b, "install").state, "done", "and the row stays closed");
  assert.match(agentsSelf(b, {self: true, agentId: "install", event: "step", n: 3}, T0 + 23).note, /closed \(done\)/, "by the environment's id too");
});

test("spawn notes: a start that could be two spawns takes neither one's steps; the agent's own tool call names its spawn", () => {
  const b = {last: 0, agents: []};
  const spawnEv = (tu, label, steps, more = {}) => ({event: "spawn", session: S, toolUseId: tu, description: label, agentType: "general-purpose", prompt: "brief " + label, steps, ...more});
  agentsAuto(b, spawnEv("tu1", "one", ["a1", "a2"], {todos: [41], worktree: "/Users/x/wt/one"}), T0);
  agentsAuto(b, spawnEv("tu2", "two", ["b1", "b2", "b3"], {todos: [42], worktree: "/Users/x/wt/two"}), T0 + 1);
  agentsAuto(b, {event: "start", session: S, agentId: "w2", agentType: "general-purpose"}, T0 + 10); // the second spawn's agent starts first
  agentsAuto(b, {event: "start", session: S, agentId: "w1", agentType: "general-purpose"}, T0 + 11);
  for (const id of ["w1", "w2"]) {
    assert.equal(row(b, id).steps, undefined, id + ": no steps from a guess");
    assert.equal(row(b, id).todoIds, undefined, id + ": no to-dos from a guess");
    assert.equal(row(b, id).worktree, undefined, id + ": no place from a guess");
  }
  assert.throws(() => agentsApply(b, {id: "w2", event: "step", n: 1}, T0 + 12), e => e.code === 409 && /has no steps/.test(e.message));
  agentsAuto(b, {event: "activity", agentId: "w2", what: "Run", toolUseId: "tu2"}, T0 + 20); // the hook read agent-w2.meta.json
  agentsAuto(b, {event: "launched", toolUseId: "tu1", agentId: "w1", status: "async_launched"}, T0 + 21);
  assert.deepEqual([row(b, "w1").label, row(b, "w1").brief, row(b, "w1").steps.map(s => s.text), row(b, "w1").todoIds, row(b, "w1").worktree], ["one", "brief one", ["a1", "a2"], [41], "/Users/x/wt/one"]);
  assert.deepEqual([row(b, "w2").label, row(b, "w2").brief, row(b, "w2").steps.map(s => s.text), row(b, "w2").todoIds, row(b, "w2").worktree], ["two", "brief two", ["b1", "b2", "b3"], [42], "/Users/x/wt/two"]);
  assert.equal(agentsView(b, 0, T0 + 30).agents.concat(b.young).every(a => !("spawnGuess" in a) || a.spawnGuess == null), true);
  // a start with one note it could be takes it whole, as before
  agentsAuto(b, spawnEv("tu3", "three", ["c1", "c2"]), T0 + 40);
  agentsAuto(b, {event: "start", session: S, agentId: "w3", agentType: "general-purpose"}, T0 + 41);
  assert.deepEqual(row(b, "w3").steps.map(s => s.text), ["c1", "c2"]);
});

test("restart: the noted calls survive a save and load", t => {
  const dir = tempDir(t, "self-calls-"), file = path.join(dir, "agents.json");
  const b = two(["piano", "guitar", "confirm"]);
  hookTick(b, "install", 2, T0 + 10);
  agentsSave(file, b);
  const again = agentsLoad(file);
  assert.equal(cliTick(again, 2, T0 + 11).id, "install");
});

test("CLI: --self sends {self, session} and never the folder; a path still sends the folder", t => {
  const keep = {...process.env};
  t.after(() => { for (const k of ["CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_AGENT_ID", "CLAUDE_AGENT_ID"]) if (keep[k] == null) delete process.env[k]; else process.env[k] = keep[k]; });
  delete process.env.CLAUDE_CODE_AGENT_ID; delete process.env.CLAUDE_AGENT_ID;
  process.env.CLAUDE_CODE_SESSION_ID = S;
  assert.deepEqual(agentArgs(["--agent-step", "--self", "2"], "--agent-step"), {self: true, session: S, event: "step", n: 2});
  assert.deepEqual(agentArgs(["--agent-step", "2", "--undo", "--self"], "--agent-step"), {self: true, session: S, event: "step", n: 2, undo: true});
  assert.deepEqual(agentArgs(["--agent-steps", "--self", "piano", "guitar"], "--agent-steps"), {self: true, session: S, event: "steps", steps: ["piano", "guitar"]});
  assert.deepEqual(agentArgs(["--agent-step", ".", "2"], "--agent-step"), {worktree: realpathSync(process.cwd()), session: S, event: "step", n: 2});
  assert.deepEqual(agentArgs(["--agent-step", "w1", "2"], "--agent-step"), {id: "w1", event: "step", n: 2}, "an id is the id");
  assert.throws(() => agentArgs(["--agent-step", "--self", "wk", "2"], "--agent-step"), "--self with an id too is refused");
  process.env.CLAUDE_CODE_AGENT_ID = "envid1";
  assert.deepEqual(agentArgs(["--agent-step", "--self", "2"], "--agent-step"), {self: true, session: S, agentId: "envid1", event: "step", n: 2}, "an env id rides along");
  delete process.env.CLAUDE_CODE_SESSION_ID; delete process.env.CLAUDE_CODE_AGENT_ID;
  assert.deepEqual(agentArgs(["--agent-step", "--self", "2"], "--agent-step"), {self: true, event: "step", n: 2}, "no session: the bridge refuses it");
});

// The whole path, as it runs: two workers' real hooks (PreToolUse on their Bash) and the real CLI against a real bridge.
test("end to end: two running workers, the real hook and CLI; --self ticks only the caller's row, and a call with no hook is refused", async t => {
  const sb = sandbox(), port = await testPort(), base = `http://127.0.0.1:${port}`;
  const dir = tempDir(t, "self-e2e-"), state = path.join(dir, "state"), jobs = path.join(dir, "jobs");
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
  const spawnAgent = async (id, tu, description, prompt) => {
    await hook({hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tu, tool_input: {description, subagent_type: "general-purpose", prompt}});
    await hook({hook_event_name: "SubagentStart", agent_id: id, agent_type: "general-purpose"});
  };
  await spawnAgent("speak", "toolu_speak", "Speak on the phone", "Do it.\n1. Install the model\n2. Audit the buttons\n3. Make it the rule" + TICK);
  await spawnAgent("install", "toolu_install", "Install both apps", "Install both apps. No list here; tick with --agent-step if you can.");
  const cli = args => new Promise(done => {
    const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: sb.root, stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_CLI_RETRY_MS: "3000", CLAUDE_CODE_SESSION_ID: S, CLAUDE_CODE_AGENT_ID: "", CLAUDE_AGENT_ID: ""}});
    let out = ""; c.stdout.on("data", d => out += d); c.stderr.on("data", d => out += d); c.on("exit", code => done({code, out}));
  });
  // a worker's Bash: its PreToolUse hook, then the command itself
  const bash = async (agent, n) => { await hook({hook_event_name: "PreToolUse", tool_name: "Bash", agent_id: agent, tool_input: {command: tick(n) + " 2>&1 | tail -3", description: "Tick step " + n}}); return cli(["--agent-step", "--self", String(n)]); };
  const steps = async id => { const j = await (await fetch(base + "/v1/agents")).json(); const a = j.agents.find(x => x.id === id); return a && a.steps ? a.steps.map(s => s.done) : null; };

  const r1 = await bash("speak", 1);
  assert.equal(r1.code, 0, r1.out);
  assert.match(r1.out, /your row \(Speak on the phone\): running, 1 of 3 steps done/);
  const r2 = await bash("install", 1);                                  // the 2026-12-15 call: it printed "agent <speak>: running, 1 of 3 steps done"
  assert.equal(r2.code, 1, r2.out);
  assert.match(r2.out, /has no steps/);
  assert.doesNotMatch(r2.out, /speak|Speak/, "it never names the other worker's row");
  const r3 = await cli(["--agent-step", "--self", "2"]);               // no hook saw this one (the main session, or a lost hook)
  assert.equal(r3.code, 1, r3.out);
  assert.match(r3.out, /cannot tell which agent is calling/);
  assert.deepEqual(await steps("speak"), [true, false, false], "speak's steps 2 and 3 were never ticked by another worker");
  // the worker with no steps gives its own, then ticks them
  await hook({hook_event_name: "PreToolUse", tool_name: "Bash", agent_id: "install", tool_input: {command: `node ${CLI} --agent-steps --self "piano" "guitar" "confirm"`, description: "Set steps"}});
  const r4 = await cli(["--agent-steps", "--self", "piano", "guitar", "confirm"]);
  assert.equal(r4.code, 0, r4.out);
  assert.match(r4.out, /your row \(Install both apps\): running, 0 of 3 steps done/);
  const r5 = await bash("install", 2);
  assert.match(r5.out, /your row \(Install both apps\): running, 1 of 3 steps done/);
  assert.deepEqual([await steps("install"), await steps("speak")], [[false, true, false], [true, false, false]]);
  // to-do #869: both workers tick step 3 at the same moment (both hooks, then both commands): both land, none is refused
  const pre = agent => hook({hook_event_name: "PreToolUse", tool_name: "Bash", agent_id: agent, tool_input: {command: tick(3), description: "Tick step 3"}});
  await pre("speak"); await pre("install");
  const [r6, r7] = [await cli(["--agent-step", "--self", "3"]), await cli(["--agent-step", "--self", "3"])];
  assert.deepEqual([r6.code, r7.code], [0, 0], r6.out + r7.out);
  assert.match(r6.out, /step 3 is ticked on your row \(2 workers made this call at the same moment/);
  assert.deepEqual([await steps("install"), await steps("speak")], [[false, true, true], [true, false, true]]);
  // a row the coordinator closed while its worker goes on: the worker's tick still lands, and the row stays closed
  assert.equal((await cli(["--agent-done", "install", "--report", "interim"])).code, 0);
  const r8 = await bash("install", 1);
  assert.equal(r8.code, 0, r8.out);
  assert.match(r8.out, /your row \(Install both apps\): done, 3 of 3 steps done \(this row is closed \(done\): it keeps the change and stays closed\)/);
});

test("hook: a worker's tool call names the spawn that made it (agent-<id>.meta.json beside its transcript)", async t => {
  const sb = sandbox();
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  const env = hookEnv(sb, {BRIDGE_URL: srv.url}), main = path.join(sb.root, "proj", S + ".jsonl"), sub = path.join(sb.root, "proj", S, "subagents");
  mkdirSync(sub, {recursive: true});
  writeFileSync(path.join(sub, "agent-w1.meta.json"), JSON.stringify({agentType: "general-purpose", description: "x", toolUseId: "toolu_w1"}));
  writeFileSync(path.join(sub, "agent-w3.meta.json"), "not json");
  const act = async (agent, more = {}) => {
    const before = srv.requests.length;
    await run({session_id: S, transcript_path: main, cwd: sb.root + "/demo-app", permission_mode: "auto", agent_id: agent, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "node /x/tools/bridge.mjs --agent-steps --self \"a\" \"b\"", description: "x"}, ...more}, env);
    return srv.requests.slice(before).filter(r => r.path === "/v1/agents/auto").map(r => r.json).find(x => x.event === "activity") || {};
  };
  const e = await act("w1");
  assert.deepEqual([e.toolUseId, e.stepsSelf, e.session], ["toolu_w1", true, S]);
  assert.equal((await act("w2")).toolUseId, undefined, "no file: none");
  assert.equal((await act("w3")).toolUseId, undefined, "an unreadable file: none");
  assert.equal((await act("w9", {agent_transcript_path: path.join(sub, "agent-w1.jsonl")})).toolUseId, "toolu_w1", "the agent's own transcript path names it too");
});
