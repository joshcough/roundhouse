// tests/agents-linger.test.mjs — to-do #990: finished agents stayed on Work > Now, labelled 'general-purpose', looking
// busy. The hook events of the real case (agent aff13976467bbfad1, "Fast path: try changes before the full suite",
// 2026-12-16 05:38-05:48) are replayed through the real hook into a throwaway bridge whose state has that agent's done
// row already archived, as the live bridge had it. What happened there: its own leftover background wait was stopped,
// which woke the agent twice (it only said "my report is already in"); each wake sent SubagentStart and SubagentStop.
// With its row archived, the bridge made a FRESH row from the start (no spawn note: that was two days old), labelled
// it with the agent type, and its last stop had no report on that fresh row, so it showed "Waiting on its report" on
// Now for up to a day.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, writeFileSync, mkdirSync} from "node:fs";
import path from "node:path";
import {agentsAuto, agentsApply, agentsReconcile, agentsReconcileNeeds, agentShow, AGENT_IDLE_DONE_MS, AGENT_REFUSED_GRACE_MS, WHY} from "../bridge/agents.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {startBridgeProc, RUN_BRIDGE} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const ID = "aff13976467bbfad1", SESSION = "1898f215-802d-44e7-9dcc-824e577ee8a8", LABEL = "Fast path: try changes before the full suite";
const T0 = Date.now() - 2 * 24 * 3600 * 1000; // it finished two days before it woke

// The archived state: the row went to agents-finished.jsonl, its id to ownerEnded (what archiveOld leaves).
function oldRow(over = {}) {
  return {id: ID, auto: true, label: LABEL, model: "opus-5-5", state: "done", startedAt: T0 - 3600 * 1000, brief: "To-do #545 ...", messages: [], agentType: "general-purpose",
    turns: 1, lastAt: T0, stateAt: T0, act: {text: "Finished: report delivered", at: T0}, session: SESSION, app: "chat", toolUseId: "toolu_01HWJRPChrG8AweyHDwFegKu",
    hb: "post", report: "Try step: live.sh --try ...", stateBy: "auto", endedAt: T0, finishedAt: T0, rev: 3, ...over};
}
async function bridgeWith(t, row) {
  const jobs = tempDir(t, "rh-linger-"), state = path.join(jobs, "state"), claude = tempDir(t, "rh-linger-claude-");
  mkdirSync(state, {recursive: true});
  writeFileSync(path.join(state, "agents.json"), JSON.stringify({last: 5, agents: [], young: [], spawns: [], made: [], archived: row ? 1 : 0, ...(row ? {ownerEnded: {[ID]: T0}} : {})}));
  if (row) writeFileSync(path.join(state, "agents-finished.jsonl"), JSON.stringify(row) + "\n");
  // the agent's Claude Code files: its transcript (naming its own background wait) and meta (written at its first launch)
  const sub = path.join(claude, "projects", "p", SESSION, "subagents");
  mkdirSync(sub, {recursive: true});
  const transcript = path.join(sub, "agent-" + ID + ".jsonl");
  writeFileSync(transcript, JSON.stringify({type: "user", isSidechain: true, agentId: ID, message: {role: "user", content: [{type: "tool_result", tool_use_id: "toolu_x", content: "Command running in background with ID: bdb42el30. Output is being written to: /tmp/tasks/bdb42el30.output."}]}}) + "\n");
  writeFileSync(transcript.replace(/\.jsonl$/, ".meta.json"), JSON.stringify({agentType: "general-purpose", description: LABEL, toolUseId: "toolu_01HWJRPChrG8AweyHDwFegKu", finished: true}));
  const {port} = await startBridgeProc(t, {script: RUN_BRIDGE, args: ["--no-claude", "--jobs-dir", jobs], env: {BRIDGE_CLAUDE_DIRS: claude, BRIDGE_WHOIS: ""}});
  return {base: "http://127.0.0.1:" + port, state, transcript};
}
const rowsOf = B => { const f = JSON.parse(readFileSync(path.join(B.state, "agents.json"), "utf8")); return [...f.agents, ...f.young].filter(a => a.id === ID); };
const hook = (B, sb, ev) => run({session_id: SESSION, cwd: sb.root + "/guitar-app", permission_mode: "auto", agent_id: ID, agent_type: "general-purpose", agent_transcript_path: B.transcript, ...ev}, hookEnv(sb, {BRIDGE_URL: B.base}));
const onNow = rows => rows.filter(a => agentShow(a).group !== "finished");

test("linger 1 (causes 1 and 3, the real case): an archived agent woken twice by its own background work gets no fresh 'general-purpose' row and nothing on Now", async t => {
  const B = await bridgeWith(t, oldRow({stateBy: "hand", okBy: "hand"})), sb = sandbox();
  await hook(B, sb, {hook_event_name: "SubagentStart"});
  await hook(B, sb, {hook_event_name: "SubagentStop", background_tasks: [{id: "bdb42el30", type: "shell", status: "running", description: "Wait for fast tier to end"}]});
  await hook(B, sb, {hook_event_name: "SubagentStart"});
  await hook(B, sb, {hook_event_name: "SubagentStop", background_tasks: [{id: "bdb42el30", type: "shell", status: "killed"}]});
  const rows = rowsOf(B);
  assert.deepEqual(onNow(rows).map(a => [a.label, agentShow(a).line]), [], "nothing left on Now");
  assert.deepEqual(rows.filter(a => a.label === "general-purpose").map(a => a.id), [], "no row labelled with the agent type");
});

test("linger 2 (cause 3, SendMessage): an archived agent the main session sends more work keeps its own row: label, report and a finished end", async t => {
  const B = await bridgeWith(t, oldRow()), sb = sandbox();
  await run({session_id: SESSION, cwd: sb.root + "/guitar-app", hook_event_name: "PostToolUse", tool_name: "SendMessage", tool_input: {to: ID, message: "one more thing"}, tool_response: {}}, hookEnv(sb, {BRIDGE_URL: B.base}));
  await hook(B, sb, {hook_event_name: "SubagentStart"});
  await hook(B, sb, {hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "git status", description: "Check the tree"}});
  let rows = rowsOf(B);
  assert.deepEqual(rows.map(a => [a.label, a.state, a.report]), [[LABEL, "running", "Try step: live.sh --try ..."]], "its own row, running again");
  await hook(B, sb, {hook_event_name: "SubagentStop", background_tasks: []});
  rows = rowsOf(B);
  assert.deepEqual(rows.map(a => [a.label, a.state, agentShow(a).group]), [[LABEL, "stopped", "finished"]], "stopped, reported earlier: off Now");
});

test("linger 3 (cause 1): a start with no spawn note (the bridge missed it) is labelled from the Agent description in the meta file, never the agent type", async t => {
  const B = await bridgeWith(t, null), sb = sandbox();
  await hook(B, sb, {hook_event_name: "SubagentStart"});
  assert.deepEqual(rowsOf(B).map(a => a.label), [LABEL]);
});

test("linger 3b (cause 1): a row already labelled with the type takes the description at the agent's next tool call", () => {
  const b = {last: 0, agents: [], young: [], spawns: [], made: []}, now = 1e9;
  agentsAuto(b, {event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, now);
  assert.equal(b.young[0].label, "general-purpose");
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Read x", description: LABEL}, now + 1000);
  assert.equal(b.young[0].label, LABEL);
  b.young[0].handLabel = true; b.young[0].label = "Mine";
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Read y", description: LABEL}, now + 2000);
  assert.equal(b.young[0].label, "Mine", "a label set by hand stays");
});

test("linger 4 (cause 2, not a cause on a live row): waiting on its own work, then resumed and reported = done; reported, then woken again = still done", () => {
  const b = {last: 0, agents: [], young: [], spawns: [], made: []}, now = 1e9;
  const auto = (ev, dt) => agentsAuto(b, ev, now + dt);
  auto({event: "spawn", session: "s1", toolUseId: "tu1", description: "Job", agentType: "general-purpose", prompt: "p"}, 0);
  auto({event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, 1);
  auto({event: "bg", agentId: "a1", taskId: "b1"}, 2);
  auto({event: "stop", agentId: "a1", inFlight: ["b1"]}, 3);
  assert.equal(b.young[0].state, "waiting");
  auto({event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, 4);
  auto({event: "handback", agentId: "a1", phase: "post", text: "done"}, 5);
  auto({event: "stop", agentId: "a1", inFlight: []}, 6);
  assert.deepEqual([b.young[0].state, agentShow(b.young[0], now + 7).group], ["done", "finished"]);
  auto({event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, 8);
  auto({event: "stop", agentId: "a1", inFlight: ["b1"]}, 9);
  auto({event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, 10);
  auto({event: "stop", agentId: "a1", inFlight: []}, 11);
  assert.deepEqual([b.young[0].state, agentShow(b.young[0], now + 12).group], ["done", "finished"]);
});

test("linger 5 (the backstop): a row that stopped without a report, whose task Claude Code says ended, idle past AGENT_IDLE_DONE_MS, is marked done with a reason", () => {
  const b = {last: 0, agents: [], young: [], spawns: [], made: []}, now = 1e9;
  agentsAuto(b, {event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, now);
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: []}, now + 1000);
  const a = b.young[0];
  b.agents.push(a); b.young = [];
  assert.equal(agentShow(a, now + 2000).line, "Waiting on its report", "the early stop: on Now");
  assert.deepEqual(agentsReconcileNeeds(b).agents.map(x => x.id), ["a1"], "the reconcile reads its transcript");
  const facts = {agentEnd: () => ({finished: true, error: "", mtime: now + 1000, metaAt: now + 1000})};
  agentsReconcile(b, facts, now + AGENT_IDLE_DONE_MS - 1000);
  agentsReconcile(b, facts, now + AGENT_IDLE_DONE_MS - 500);
  assert.equal(a.state, "stopped", "not yet idle long enough");
  agentsReconcile(b, facts, now + AGENT_IDLE_DONE_MS + 2000);
  agentsReconcile(b, facts, now + AGENT_IDLE_DONE_MS + 3000);
  assert.deepEqual([a.state, a.ended, a.noResult, agentShow(a, now + AGENT_IDLE_DONE_MS + 4000).group], ["done", WHY.idle, true, "finished"]);
  // its task not ended (no meta saying so): left alone
  agentsAuto(b, {event: "start", session: "s1", agentId: "a2", agentType: "general-purpose"}, now);
  agentsAuto(b, {event: "stop", agentId: "a2", inFlight: []}, now + 1000);
  const c = b.young[0]; b.agents.push(c); b.young = [];
  for (let i = 0; i < 3; i++) agentsReconcile(b, {agentEnd: () => ({finished: false, error: "", mtime: now + 1000, metaAt: 0})}, now + 2 * AGENT_IDLE_DONE_MS + i);
  assert.equal(c.state, "stopped");
});

test("linger 6 (msg #1081): a refusal (a Retry card that timed out) then more work leaves Needs a look; a sibling call sent with the refused one does not", () => {
  const b = {last: 0, agents: [], young: [], spawns: [], made: []}, now = 1e9;
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tu1", description: "Touch polish", agentType: "general-purpose", prompt: "p"}, now);
  agentsAuto(b, {event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, now + 1);
  const a = b.young[0];
  agentsAuto(b, {event: "refused", agentId: "a1", what: "Bash: git push", why: "timeout"}, now + 1000);
  assert.deepEqual([agentShow(a, now + 1100).group, agentShow(a, now + 1100).kind], ["look", "refused"]);
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Read x"}, now + 1500);
  assert.equal(agentShow(a, now + 1600).kind, "refused", "a sibling call inside the grace is not going on");
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Re-run reviewer's steps"}, now + 1000 + AGENT_REFUSED_GRACE_MS + 1);
  assert.deepEqual([a.refused, agentShow(a, now + 1000 + AGENT_REFUSED_GRACE_MS + 2).group], [undefined, "working"], "it went on: off Needs a look");
  // a step tick by hand counts too
  agentsAuto(b, {event: "refused", agentId: "a1", what: "Bash: git push", why: "timeout"}, now + 60000);
  agentsApply(b, {id: "a1", event: "steps", steps: ["one", "two"]}, now + 60000 + AGENT_REFUSED_GRACE_MS + 1);
  assert.equal(a.refused, undefined);
});
