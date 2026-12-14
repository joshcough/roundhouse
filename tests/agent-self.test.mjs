// tests/agent-self.test.mjs — to-do #439: `--agent-step --self <n>` finds the calling agent's row by its Claude agent id
// first (tools/self-agent.mjs reads it from the session's subagent transcripts: the pending Bash call that runs this
// tick), its worktree second; and a brief's steps come from a numbered list, to-do bullets, or a "To-dos:" line.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync, realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {briefSteps, briefTodos} from "../tools/brief-steps.mjs";
import {selfAgentId, pendingBash} from "../tools/self-agent.mjs";
import {agentsApply, agentsAuto, agentsView} from "../bridge/agents.mjs";
import {agentArgs} from "../bridge/server.mjs";

const T0 = 1_700_000_000_000;
const SESSION = "11111111-2222-3333-4444-555555555555";
const use = (id, command) => JSON.stringify({type: "assistant", message: {content: [{type: "tool_use", id, name: "Bash", input: {command}}]}});
const result = id => JSON.stringify({type: "user", message: {content: [{type: "tool_result", tool_use_id: id, content: "ok"}]}});

function fakeConfig(t, agents) {
  const cfg = mkdtempSync(path.join(tmpdir(), "self-agent-"));
  t.after(() => rmSync(cfg, {recursive: true, force: true}));
  const sub = path.join(cfg, "projects", "-some-project", SESSION, "subagents");
  mkdirSync(sub, {recursive: true});
  for (const [id, lines, ageMs] of agents) {
    const f = path.join(sub, "agent-" + id + ".jsonl");
    writeFileSync(f, lines.join("\n") + "\n");
    if (ageMs) { const s = (Date.now() - ageMs) / 1000; utimesSync(f, s, s); }
  }
  return {CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_SESSION_ID: SESSION};
}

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

test("selfAgentId: the one agent whose pending Bash call is this tick; a finished call, an old file, another step or two agents give none", t => {
  const tick = "node /x/tools/bridge.mjs --agent-step --self 2";
  const env = fakeConfig(t, [
    ["aaa111", [use("t1", "ls"), result("t1"), use("t2", tick)]],                       // this one: pending
    ["bbb222", [use("t3", tick), result("t3")]],                                          // ticked 2 earlier: done
    ["ccc333", [use("t4", tick.replace(" 2", " 3"))]],                                    // another step
    ["ddd444", [use("t5", tick)], 60 * 60 * 1000],                                       // an hour old
  ]);
  assert.equal(selfAgentId(2, {env}), "aaa111");
  assert.equal(selfAgentId(3, {env}), "ccc333");
  assert.equal(selfAgentId(4, {env}), "");
  const doc = fakeConfig(t, [["ggg", [use("h", "cat > x <<'EOF'\n" + tick + "\nEOF")]]]);
  assert.equal(selfAgentId(2, {env: doc}), "", "a heredoc's text is data");
  assert.equal(selfAgentId(2, {env: {...env, CLAUDE_CODE_SESSION_ID: "99999999-0000"}}), "", "another session");
  assert.equal(selfAgentId(2, {env: {CLAUDE_CODE_AGENT_ID: "envid1"}}), "envid1", "an env id wins");
  assert.equal(selfAgentId(2, {env: {}}), "");
  const two = fakeConfig(t, [["eee", [use("a", tick)]], ["fff", [use("b", tick)]]]);
  assert.equal(selfAgentId(2, {env: two}), "", "two at once: the worktree decides");
  assert.deepEqual(pendingBash("{cut line\n" + use("x", "a") + "\n" + use("y", "b") + "\n" + result("x")), ["b"]);
});

test("CLI: --agent-step --self sends the agent id it found beside the folder", t => {
  const env = fakeConfig(t, [["aaa111", [use("t1", "bridge.mjs --agent-step --self 2")]]]);
  const keep = {...process.env};
  t.after(() => { for (const k of ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_SESSION_ID"]) if (keep[k] == null) delete process.env[k]; else process.env[k] = keep[k]; });
  Object.assign(process.env, env);
  assert.deepEqual(agentArgs(["--agent-step", "--self", "2"], "--agent-step"), {worktree: realpathSync(process.cwd()), agentId: "aaa111", event: "step", n: 2});
  assert.deepEqual(agentArgs(["--agent-step", "--self", "5"], "--agent-step"), {worktree: realpathSync(process.cwd()), event: "step", n: 5}, "none found: the folder alone");
  assert.deepEqual(agentArgs(["--agent-step", "w1", "2"], "--agent-step"), {id: "w1", event: "step", n: 2}, "an id never looks");
});

test("store: a step with the agent id ticks that agent's row though no row has the folder (a worker with no worktree; To-dos steps)", () => {
  const b = {last: 0, agents: []};
  const brief = "To-dos: #375 and #439.\nDo it.\n";
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tu1", description: "No worktree", agentType: "general-purpose", prompt: brief, steps: briefSteps(brief)}, T0);
  agentsAuto(b, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, T0 + 1);
  agentsApply(b, {worktree: "/Users/x/dev", agentId: "ag1", event: "step", n: 1}, T0 + 2);
  const v = agentsView(b, 0, T0 + 3).agents.find(a => a.id === "ag1");
  assert.deepEqual(v.steps, [{text: "To-do #375", done: true}, {text: "To-do #439", done: false}]);
  assert.throws(() => agentsApply(b, {worktree: "/Users/x/dev", event: "step", n: 2}), e => e.code === 404 && /no live agent row has the worktree/.test(e.message), "without the id: the old answer");
  assert.throws(() => agentsApply(b, {worktree: "/Users/x/dev", agentId: "nobody", event: "step", n: 2}), e => e.code === 404 && /no live row for agent nobody/.test(e.message));
  agentsApply(b, {id: "ag1", event: "done", state: "done", report: "ok"}, T0 + 4);
  assert.throws(() => agentsApply(b, {worktree: "/Users/x/dev", agentId: "ag1", event: "step", n: 2}, T0 + 5), e => e.code === 404, "a finished row is not ticked by its id");
});
