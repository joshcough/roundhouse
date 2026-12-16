// tests/one-helper.test.mjs — one helper at a time per worker (to-do #997), on top of the "Workers may start helpers"
// token switch (story #194): a worker with a helper of its own still running is refused its next spawn, with what to do
// instead; the main session is never limited here. The gate is tools/token-gate.mjs; the real hook applies it against a
// throwaway bridge's agents.json.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {tokenGate, liveHelpers, claimHelper, withHelperLock, HELPER_CLAIM_MS} from "../tools/token-gate.mjs";
import {tokenSwitchValues} from "../bridge/token-switches.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {until} from "./helpers/addons-bridge.mjs";

const help = {description: "Find where exports are saved", subagent_type: "Explore", prompt: "x"};
const review = {description: "Code review of the export", model: "opus", prompt: "x"};

test("the gate: a worker with a live helper is refused any next spawn, reviewers too; the main session and other workers are not", t => {
  const on = tokenSwitchValues(tempDir(t, "rh-one-"));
  const live = [{id: "h1", label: "Find the save code"}];
  for (const input of [help, review]) {
    const g = tokenGate({switches: on, input, parent: "w1", live});
    assert.match(g.deny, /already have a helper running \("Find the save code"\)/, input.description);
    assert.match(g.deny, /one helper at a time/);
    assert.match(g.deny, /Wait for that helper to finish .* or do this step yourself/);
    assert.ok(tokenGate({switches: on, input, parent: "w1", live: []}).allow, "no live helper: let through");
    assert.ok(tokenGate({switches: on, input, parent: "", live}).allow, "the main session is not limited by this rule");
  }
  const off = {...on, extraHelpers: false};
  assert.match(tokenGate({switches: off, input: help, parent: "w1", live: []}).deny, /workers may not start helpers/, "switch off: no helpers, as before");
  assert.ok(tokenGate({switches: off, input: review, parent: "w1", live: []}).allow, "switch off: a reviewer still runs");
  assert.match(tokenGate({switches: off, input: review, parent: "w1", live}).deny, /one helper at a time/, "switch off: and one at a time");
});

test("liveHelpers: the bridge's unfinished rows under that worker, plus fresh claims the bridge has no row for", t => {
  const st = tempDir(t, "rh-one-");
  assert.deepEqual(liveHelpers(st, "w1"), [], "no agents.json: nothing");
  fs.writeFileSync(path.join(st, "agents.json"), JSON.stringify({agents: [
    {id: "h1", parent: "w1", state: "running", label: "Find it", toolUseId: "tu1"},
    {id: "h2", parent: "w1", state: "done", label: "Old one", toolUseId: "tu2"},
    {id: "h3", parent: "w2", state: "running", label: "Other worker's"},
    {id: "j1", parent: "w1", state: "running", label: "npm test", task: {type: "shell"}},
  ], young: [{id: "h4", parent: "w1", state: "waiting", label: "Waits on its job", toolUseId: "tu4"}]}));
  assert.deepEqual(liveHelpers(st, "w1").map(h => h.id), ["h1", "h4"], "finished rows, other workers' and background jobs do not count");
  assert.deepEqual(liveHelpers(st, "w1", {except: "tu1"}).map(h => h.id), ["h4"], "the spawn being asked about never counts itself");
  claimHelper(st, "w1", "tu1"); claimHelper(st, "w1", "tu9");
  assert.deepEqual(liveHelpers(st, "w1").map(h => h.id), ["h1", "h4", "tu9"], "a claim the bridge has a row for is that row");
  const old = (Date.now() - HELPER_CLAIM_MS - 1000) / 1000;
  fs.utimesSync(path.join(st, "helper-claims", "w1", "tu9"), old, old);
  assert.deepEqual(liveHelpers(st, "w1").map(h => h.id), ["h1", "h4"], "an old claim lapses (a refused or lost spawn)");
  assert.ok(!fs.existsSync(path.join(st, "helper-claims", "w1", "tu9")), "and is cleared");
  fs.writeFileSync(path.join(st, "agents.json"), "{broken");
  assert.deepEqual(liveHelpers(st, "w1").map(h => h.id), ["tu1"], "a broken agents.json: only the claims, never a throw");
  assert.deepEqual(liveHelpers(st, "../x"), [], "a bad worker id: nothing");
  assert.equal(withHelperLock(st, "w1", () => 7), 7);
  fs.mkdirSync(path.join(st, "helper-claims", "w1.lock"));
  const t0 = Date.now();
  assert.equal(withHelperLock(st, "w1", () => 8), 8, "a lock held too long: it runs anyway, never hangs");
  assert.ok(Date.now() - t0 < 4000);
});

// ---------------------------------------------------------------- the real hook against a throwaway bridge
const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
async function startBridge(t) {
  const jobs = tempDir(t, "rh-one-b-");
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--no-claude", "--jobs-dir", jobs], ready: /decisions:/, env: {BRIDGE_WHOIS: ""}});
  return {base: "http://127.0.0.1:" + port, state: path.join(jobs, "state")};
}
const denied = r => { const o = r.json && r.json.hookSpecificOutput; return o && o.permissionDecision === "deny" ? o.permissionDecisionReason : ""; };

test("the real hook: a worker's second spawn while its helper runs is refused; once it stops, the next goes; side-by-side spawns: one passes", async t => {
  const B = await startBridge(t), sb = sandbox(), env = hookEnv(sb, {BRIDGE_URL: B.base, NR_HOOK_STATE: B.state});
  const cwd = path.join(sb.root, "guitar-app"), s = "sess-1";
  const spawn = (agent, tu, input = help) => run({session_id: s, cwd, hook_event_name: "PreToolUse", tool_name: "Agent", ...(agent ? {agent_id: agent} : {}), tool_use_id: tu, tool_input: input}, env);
  const rows = () => { try { const j = JSON.parse(fs.readFileSync(path.join(B.state, "agents.json"), "utf8")); return [...j.agents, ...j.young]; } catch { return []; } };

  assert.equal(denied(await spawn("w1", "toolu_a")), "", "the first helper goes");
  assert.match(denied(await spawn("w1", "toolu_b")), /already have a helper running.*one helper at a time.*do this step yourself/s, "a second one at once is refused");
  // the helper starts: from now the bridge's row holds the place
  await run({session_id: s, cwd, hook_event_name: "SubagentStart", agent_id: "h1", agent_type: "Explore"}, env);
  await until(() => rows().some(a => a.id === "h1" && a.parent === "w1" && a.state === "running"));
  assert.match(denied(await spawn("w1", "toolu_c", review)), /already have a helper running \("Find where exports are saved"\)/, "a reviewer waits too");
  assert.equal(denied(await spawn("w2", "toolu_d")), "", "another worker has its own one");
  assert.equal(denied(await spawn("", "toolu_e")), "", "the main session is not limited by this rule");
  assert.ok(!rows().some(a => a.toolUseId === "toolu_b" || a.toolUseId === "toolu_c"), "a refused spawn leaves no row");
  // the helper ends
  await run({session_id: s, cwd, hook_event_name: "SubagentStop", agent_id: "h1", agent_type: "Explore"}, env);
  await until(() => rows().some(a => a.id === "h1" && a.state !== "running"));
  assert.equal(denied(await spawn("w1", "toolu_f")), "", "its helper finished: the next one goes");

  // two spawns in one message: their hooks run side by side, before either row exists
  const both = await Promise.all([spawn("w3", "toolu_g"), spawn("w3", "toolu_h"), spawn("w3", "toolu_i")]);
  assert.deepEqual(both.map(r => !!denied(r)).sort(), [false, true, true], "exactly one of them passes");
});
