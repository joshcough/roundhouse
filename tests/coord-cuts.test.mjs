// tests/coord-cuts.test.mjs — coordinator calls cut in code (to-do #1354): (1) a spawn whose brief opens "Goal: to-do #n"
// links the row by itself and the spawn's result says no --todo-start is needed; (2) a worker's done hand-back that the
// bridge would bounce (invalid block, no proof, UI review not signed off) goes back to the worker; (3) a red-check REPORT
// line carries the merge queue's log tail, so no gh look-up follows.
import test from "node:test";
import assert from "node:assert/strict";
import {briefTodos} from "../tools/brief-steps.mjs";
import {handbackFixes, handbackGateText, redTail, reportWakeText, HANDBACK_GATE_MAX} from "../bridge/reports.mjs";
import {formatRows} from "../tools/ear-core.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";

test("cut 1: briefTodos reads the coordinator's 'Goal: to-do #n' line only when asked (the main session's spawns)", () => {
  const brief = "Goal: to-do #1354. Recount after the audit.\nSteps: 1 a";
  assert.deepEqual(briefTodos(brief, {goal: true}), [1354]);
  assert.equal(briefTodos(brief), null, "a helper's brief quoting the goal links nothing");
  assert.deepEqual(briefTodos("Goal: to-do #12, #13 and the rest", {goal: true}), [12, 13]);
  assert.deepEqual(briefTodos("- Goal: todo #7: fix it", {goal: true}), [7]);
  assert.equal(briefTodos("Goal: make to-do #12 faster", {goal: true}), null, "prose after Goal: is not the row line");
  assert.equal(briefTodos("Goal: to-do #12x", {goal: true}), null);
  assert.deepEqual(briefTodos("Goal: ship it\nTo-do: #41", {goal: true}), [41], "the To-do: line still works");
});

async function fakeBridge(t, handbackAnswer = {}) {
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/handback-check") return sendJson(res, 200, handbackAnswer);
    sendJson(res, 200, {ok: true});
  });
  t.after(() => srv.close());
  return srv;
}
const base = (sb, over) => ({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/guitar-app", permission_mode: "auto", ...over});
const spawnPost = (sb, prompt, over = {}) => base(sb, {hook_event_name: "PostToolUse", tool_name: "Agent", tool_use_id: "toolu_01", tool_input: {description: "Fix the scroll bug", prompt}, tool_response: {agentId: "agent-w1", status: "async_launched"}, ...over});

test("cut 1: the spawn's result tells the coordinator its to-do is linked (no --todo-start call); the spawn event carries the row", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const r = await run(spawnPost(sb, "Goal: to-do #1354. Recount.\nSteps: 1 a"), env);
  const ctx = r.json && r.json.hookSpecificOutput && r.json.hookSpecificOutput.additionalContext;
  assert.match(ctx || "", /to-do #1354 is started for agent agent-w1 .*No --todo-start or --todo-closes-on call is needed/);
  for (const input of [spawnPost(sb, "Fix it, no row"), spawnPost(sb, "Goal: to-do #5.", {agent_id: "agent-w0"}), spawnPost(sb, "Goal: to-do #5.", {tool_response: {}})]) {
    const q = await run(input, env);
    assert.equal(q.out, "", "no row, a worker's own helper, or no agent id: no note");
  }
  await run(base(sb, {hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "toolu_02", tool_input: {description: "Fix the scroll bug", prompt: "Goal: to-do #77. Do it", subagent_type: "general-purpose"}}), env);
  await run(base(sb, {hook_event_name: "PreToolUse", agent_id: "agent-w0", tool_name: "Agent", tool_use_id: "toolu_03", tool_input: {description: "Review the scroll fix", prompt: "Goal: to-do #77. Review it", subagent_type: "general-purpose"}}), env);
  const spawns = srv.requests.filter(q => q.path === "/v1/agents/auto" && q.json && q.json.event === "spawn").map(q => q.json);
  assert.deepEqual(spawns.map(s => s.todos || null), [[77], null]);
});

const W = (over = {}) => ({id: "w1", label: "Job", brief: "Steps:\n1. build", ...over});
const done = (over = {}) => ({status: "done", proof: "suite 9 of 9 pass", summary: "x", change: "https://github.com/o/r/pull/3", ...over});

test("cut 2: handbackFixes names only what the worker can fix, for a top-level worker", () => {
  assert.deepEqual(handbackFixes(W(), done()), []);
  assert.deepEqual(handbackFixes(W({parent: "w0"}), null, "text only"), [], "a helper's report goes to its worker");
  assert.match(handbackFixes(W(), null, "the report has no JSON result block (text only)").join(), /no usable result block \(the report has no JSON/);
  assert.match(handbackFixes(W(), done({invalid: "change must be a change id, not a sentence"})).join(), /result block is invalid: change must be/);
  assert.match(handbackFixes(W(), done({proof: ""})).join(), /no proof/);
  assert.deepEqual(handbackFixes(W(), done({status: "blocked", proof: ""})), [], "a report that is not done wakes for its own reason");
  const ui = W({brief: "Steps\nUI review: a fresh reviewer walks it"});
  assert.match(handbackFixes(ui, done(), "", {entry: {url: "https://github.com/o/r/pull/3"}}).join(), /UI reviewer has not signed off on https:\/\/github\.com\/o\/r\/pull\/3.*--merge-signoff.*status blocked/);
  assert.deepEqual(handbackFixes(ui, done(), "", {entry: {signoff: {ok: true}}}), []);
  assert.match(handbackGateText(["a", "b"]), /^Not delivered yet: .* because a; and b\. Fix that, then call SubagentHandback again/);
  assert.equal(HANDBACK_GATE_MAX, 2);
});

test("cut 2: the hook refuses a worker's hand-back with the bridge's words, and lets it through when the bridge says nothing or is down", async t => {
  const sb = sandbox();
  const hb = base(sb, {hook_event_name: "PreToolUse", agent_id: "agent-w1", tool_name: "SubagentHandback", tool_input: {message: "done\n" + JSON.stringify(done({change: "the PR"}))}});
  const deny = await fakeBridge(t, {deny: "Not delivered yet: fix it"});
  const r = await run(hb, hookEnv(sb, {BRIDGE_URL: deny.url}));
  assert.deepEqual([r.json.hookSpecificOutput.permissionDecision, r.json.hookSpecificOutput.permissionDecisionReason], ["deny", "Not delivered yet: fix it"]);
  const asked = deny.requests.find(q => q.path === "/v1/handback-check").json;
  assert.equal(asked.agentId, "agent-w1");
  assert.match(asked.result.invalid, /change must be a change id/, "the hook sends the parsed block");
  const ok = await fakeBridge(t, {});
  assert.equal((await run(hb, hookEnv(sb, {BRIDGE_URL: ok.url}))).out, "");
  assert.equal((await run(hb, hookEnv(sb, {BRIDGE_URL: "http://127.0.0.1:9"}))).out, "", "a bridge that is down never blocks a hand-back");
  const main = await fakeBridge(t, {deny: "x"});
  assert.equal((await run({...hb, agent_id: undefined}, hookEnv(sb, {BRIDGE_URL: main.url}))).out, "", "only a worker's hand-back is checked");
});

test("cut 3: a red REPORT line carries the queue's log tail, indented under it", () => {
  const e = {state: "red", url: "https://github.com/o/r/pull/5", red: {sha: "h5", checks: ["test (1)"], tail: Array.from({length: 20}, (_, i) => "line " + i).join("\n")}};
  const tail = redTail(e);
  assert.match(tail, /^Log tail of the first failing run \(test \(1\)\), read once by the merge queue; no gh call needed:\nline 8\n/);
  assert.match(tail, /line 19$/);
  assert.equal(redTail({...e, state: "conflict"}), "");
  assert.equal(redTail({...e, red: {tail: " "}}), "");
  const [line] = formatRows([{id: 9, app: "chat", kind: "report", text: reportWakeText("w5", "Job", ["a check failed on x"], tail)}]);
  assert.match(line, /^REPORT #9 \[chat\] .*a check failed on x\. Read its report and decide\.\n  Log tail .*\n  line 8\n/);
  assert.equal(reportWakeText("w5", "Job", ["why"]), 'agent w5 "Job": why. Read its report and decide.', "no tail: the line is as before");
});
