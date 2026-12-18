// tests/running-cap.test.mjs — the machine-wide cap on agents running at once (to-do #1476): workers and their helpers,
// foreground or background, counted from the bridge's rows shown as running plus the hook's own fresh spawn claims. Over
// the cap (hook.json `maxRunning`, 8 by default, 0 = off) a spawn is refused with how many run and what to do instead.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {tokenGate, runningAgents, claimSpawn, maxRunningOf, MAX_RUNNING_DEFAULT, HELPER_CLAIM_MS} from "../tools/token-gate.mjs";
import {tokenSwitchValues} from "../bridge/token-switches.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";

const help = {description: "Find where exports are saved", subagent_type: "Explore", prompt: "x"};
const many = n => Array.from({length: n}, (_, i) => ({id: "a" + i, label: ""}));

test("the gate: under the cap goes, at or over it is refused, for workers and the main session alike", t => {
  const on = tokenSwitchValues(tempDir(t, "rh-cap-"));
  assert.equal(MAX_RUNNING_DEFAULT, 8);
  for (const parent of ["", "w1"]) {
    assert.ok(tokenGate({switches: on, input: help, parent, running: many(7)}).allow, "7 running: under, let through");
    const at = tokenGate({switches: on, input: help, parent, running: many(8)});
    assert.match(at.deny, /8 agents are running on this machine and the limit is 8 at once/, "8 running: a 9th is refused");
    assert.match(at.deny, /Wait for one to finish.*or do this step yourself instead of starting a helper/);
    assert.match(tokenGate({switches: on, input: help, parent, running: many(12)}).deny, /12 agents are running/, "over: refused, the real count named");
  }
  assert.ok(tokenGate({switches: on, input: help, parent: "", running: many(12), maxRunning: 0}).allow, "maxRunning 0: no cap");
  assert.match(tokenGate({switches: on, input: help, parent: "", running: many(3), maxRunning: 3}).deny, /limit is 3/, "configurable");
  assert.ok(tokenGate({switches: on, input: help, parent: "", running: many(2), maxRunning: 3}).allow);
  for (const bad of [undefined, null, -1, 2.5, "4", true]) assert.equal(maxRunningOf(bad), 8, "not a whole number: the default, " + bad);
  assert.match(tokenGate({switches: on, input: help, parent: "w1", running: many(9), live: [{id: "h", label: "Mine"}]}).deny, /one helper at a time/, "the one-helper rule still speaks first");
});

test("runningAgents: rows shown as running or waiting, anyone's, plus fresh claims with no row yet", t => {
  const st = tempDir(t, "rh-cap-");
  assert.deepEqual(runningAgents(st), [], "no agents.json: nothing");
  fs.writeFileSync(path.join(st, "agents.json"), JSON.stringify({agents: [
    {id: "w1", state: "running"}, {id: "h1", parent: "w1", state: "running", toolUseId: "tu1"}, {id: "w2", state: "waiting"},
    {id: "p", state: "paused"}, {id: "q", state: "queued"}, {id: "d", state: "done"}, {id: "j", state: "running", task: {type: "shell"}},
  ], young: [{id: "fg", parent: "w2", state: "running", toolUseId: "tu5"}]}));
  assert.deepEqual(runningAgents(st).map(a => a.id), ["w1", "h1", "w2", "fg"], "paused, queued, finished and background jobs do not count; a young (foreground) helper does");
  assert.deepEqual(runningAgents(st, {except: "tu1"}).map(a => a.id), ["w1", "w2", "fg"], "the spawn being asked about never counts itself");
  claimSpawn(st, "tu1"); claimSpawn(st, "tu9");
  assert.deepEqual(runningAgents(st).map(a => a.id), ["w1", "h1", "w2", "fg", "tu9"], "a claim with a row is that row");
  const old = (Date.now() - HELPER_CLAIM_MS - 1000) / 1000;
  fs.utimesSync(path.join(st, "spawn-claims", "tu9"), old, old);
  assert.equal(runningAgents(st).length, 4, "an old claim lapses");
});

test("the real hook: hook.json maxRunning caps spawns; side-by-side spawns cannot all pass", async t => {
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.state, "hook.json"), JSON.stringify({maxRunning: 3}));
  fs.writeFileSync(path.join(sb.state, "agents.json"), JSON.stringify({agents: [{id: "w1", state: "running"}, {id: "w2", state: "running"}], young: []}));
  const env = hookEnv(sb, {BRIDGE_URL: srv.url}), cwd = path.join(sb.root, "guitar-app");
  const spawn = (agent, tu) => run({session_id: "sess-1", cwd, hook_event_name: "PreToolUse", tool_name: "Agent", ...(agent ? {agent_id: agent} : {}), tool_use_id: tu, tool_input: {...help, run_in_background: false}}, env);
  const denied = r => { const o = r.json && r.json.hookSpecificOutput; return o && o.permissionDecision === "deny" ? o.permissionDecisionReason : ""; };

  assert.equal(denied(await spawn("w1", "toolu_a")), "", "2 running, limit 3: a foreground helper goes");
  assert.match(denied(await spawn("w2", "toolu_b")), /3 agents are running on this machine and the limit is 3/, "its claim counts until its row exists");
  assert.match(denied(await spawn("", "toolu_c")), /limit is 3/, "the main session's spawn too");
  fs.rmSync(path.join(sb.state, "spawn-claims", "toolu_a"));
  fs.writeFileSync(path.join(sb.state, "agents.json"), JSON.stringify({agents: [{id: "w1", state: "running"}, {id: "w2", state: "done"}], young: []}));
  const both = await Promise.all([spawn("", "toolu_d"), spawn("", "toolu_e"), spawn("", "toolu_f")]);
  assert.deepEqual(both.map(r => !!denied(r)).sort(), [false, false, true], "1 running, limit 3: two of three side-by-side spawns pass");
});
