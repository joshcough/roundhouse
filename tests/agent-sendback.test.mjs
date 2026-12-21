// tests/agent-sendback.test.mjs — issue #434: the coordinator sends a finished worker back to work (SendMessage). The
// bridge (agentsSendBack, POST /v1/agents/send-back) refuses one with no numbered steps list; with one, the row runs again
// at once with the new steps unticked, a "sent back" note and its old steps kept. A message to a running worker is
// unaffected. The hook asks the bridge before the message goes and refuses with its words.
import test from "node:test";
import assert from "node:assert/strict";
import * as httpx from "./helpers/http-request.mjs";
import {briefSteps} from "../tools/brief-steps.mjs";
import {agentsApply, agentsAuto, agentsView, agentsSendBack, AGENT_PAST_RUNS} from "../bridge/agents.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {testPort} from "./helpers/port.mjs";

const T0 = 1_700_000_000_000;
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const served = (b, id, now) => agentsView(b, 0, now).agents.find(a => a.id === id);
const BRIEF = "Goal: fix it.\nSteps:\n1. Read the code.\n2. Fix it.\n3. GitHub's tests and merge.\n";
const BACK = "CI failed on the lint step: fix it.\nSteps:\n1. Fix the lint error.\n2. Push and record it in live.\n";

// a worker that ticked 2 of 3 steps and reported done
function worker(b, id = "ag1") {
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tu_" + id, description: "Fix the scroll bug", agentType: "general-purpose", prompt: BRIEF, steps: briefSteps(BRIEF)}, T0);
  agentsAuto(b, {event: "start", session: "s1", agentId: id, agentType: "general-purpose"}, T0 + 1);
  agentsApply(b, {id, event: "status", text: "x"}, T0 + 2); // a hand touch lists the young row
  agentsApply(b, {id, event: "step", n: 1}, T0 + 3);
  agentsApply(b, {id, event: "step", n: 2}, T0 + 4);
  agentsAuto(b, {event: "handback", agentId: id, phase: "post", text: "done", result: {status: "done", proof: "p"}}, T0 + 5);
}

test("a send-back with no steps list to a finished worker is refused and changes nothing", () => {
  const b = box();
  worker(b);
  const before = JSON.stringify(b);
  const r = agentsSendBack(b, {agentId: "ag1", text: "CI failed, please fix the lint error."}, T0 + 10);
  assert.equal(r.changed, false);
  assert.match(r.deny, /^Refused: "Fix the scroll bug" has finished.*numbered steps list.*"Steps:" then "1\. \.\.\."/);
  assert.equal(JSON.stringify(b), before);
});

test("a send-back with steps: running at once, the new steps unticked, the note, the old steps kept", () => {
  const b = box();
  worker(b);
  assert.equal(served(b, "ag1", T0 + 6).state, "done");
  const r = agentsSendBack(b, {agentId: "ag1", text: BACK}, T0 + 10);
  assert.equal(r.changed, true);
  assert.equal(r.deny, undefined);
  const v = served(b, "ag1", T0 + 11);
  assert.equal(v.state, "running");
  assert.equal(v.show.group, "working");
  assert.match(v.show.line, /^Step 1 of 2/);
  assert.deepEqual(v.steps, [{text: "Fix the lint error.", done: false}, {text: "Push and record it in live.", done: false}]);
  assert.deepEqual(v.sentBack, {at: T0 + 10, why: "CI failed on the lint step: fix it."});
  assert.equal(v.pastRuns.length, 1);
  assert.deepEqual(v.pastRuns[0].steps.map(s => s.done), [true, true, false]);
  assert.equal(v.finishedAt, undefined);
  // the message event that follows (PostToolUse) and the worker's first tick keep the list and the tick
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "Edit x"}, T0 + 12);
  agentsApply(b, {id: "ag1", event: "step", n: 1}, T0 + 13);
  agentsAuto(b, {event: "message", agentId: "ag1", from: "main", text: BACK}, T0 + 14);
  assert.deepEqual(served(b, "ag1", T0 + 15).steps.map(s => s.done), [true, false]);
  assert.match(served(b, "ag1", T0 + 15).show.line, /^Step 2 of 2/);
});

test("all ticked after a send-back with an old CI mark: never 'waiting on GitHub's tests' from the first run", () => {
  const b = box();
  worker(b);
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "push", ci: true}, T0 + 6); // revives, sets ciAt
  agentsAuto(b, {event: "handback", agentId: "ag1", phase: "post", text: "done", result: {status: "done", proof: "p"}}, T0 + 7);
  agentsSendBack(b, {agentId: "ag1", text: BACK}, T0 + 10);
  agentsApply(b, {id: "ag1", event: "step", n: 1}, T0 + 11);
  agentsApply(b, {id: "ag1", event: "step", n: 2}, T0 + 12);
  assert.match(served(b, "ag1", T0 + 13).show.line, /finishing up/);
});

test("a message to a running worker, or to no row, is unaffected", () => {
  const b = box();
  worker(b);
  agentsSendBack(b, {agentId: "ag1", text: BACK}, T0 + 10);
  const before = JSON.stringify(b);
  assert.deepEqual(agentsSendBack(b, {agentId: "ag1", text: "How is it going?"}, T0 + 20), {changed: false});
  assert.deepEqual(agentsSendBack(b, {agentId: "ag1", text: "Steps:\n1. a\n2. b"}, T0 + 20), {changed: false});
  assert.deepEqual(agentsSendBack(b, {agentId: "nobody", text: "hi"}, T0 + 20), {changed: false});
  assert.deepEqual(agentsSendBack(b, {agentId: "../x", text: "hi"}, T0 + 20), {changed: false});
  assert.equal(JSON.stringify(b), before);
});

test("a row ended by hand is sent back too; past runs are capped", () => {
  const b = box();
  worker(b);
  agentsApply(b, {id: "ag1", event: "done", state: "failed", report: "bad"}, T0 + 6);
  for (let i = 0; i < AGENT_PAST_RUNS + 2; i++) {
    assert.equal(agentsSendBack(b, {agentId: "ag1", text: `Round ${i}\n1. a${i}\n2. b${i}`}, T0 + 10 + i * 10).changed, true);
    assert.equal(served(b, "ag1", T0 + 11 + i * 10).state, "running");
    agentsApply(b, {id: "ag1", event: "done", state: "done"}, T0 + 15 + i * 10);
  }
  const v = served(b, "ag1", T0 + 200);
  assert.equal(v.pastRuns.length, AGENT_PAST_RUNS);
  assert.equal(v.sentBack.why, `Round ${AGENT_PAST_RUNS + 1}`);
});

// ---------------------------------------------------------------- the hook
async function fakeBridge(t, answer) {
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/agents/send-back") return sendJson(res, 200, answer);
    sendJson(res, 200, {ok: true});
  });
  t.after(() => srv.close());
  return srv;
}
const base = (sb, over) => ({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/guitar-app", permission_mode: "auto", ...over});

test("hook: the main session's SendMessage is refused with the bridge's words; let through when the bridge says nothing or is down; a worker's never asked", async t => {
  const sb = sandbox();
  const msg = base(sb, {hook_event_name: "PreToolUse", tool_name: "SendMessage", tool_input: {to: "ag1", message: "fix the lint"}});
  const deny = await fakeBridge(t, {deny: "Refused: put steps in it"});
  const r = await run(msg, hookEnv(sb, {BRIDGE_URL: deny.url}));
  assert.deepEqual([r.json.hookSpecificOutput.permissionDecision, r.json.hookSpecificOutput.permissionDecisionReason], ["deny", "Refused: put steps in it"]);
  assert.deepEqual(deny.requests.find(q => q.path === "/v1/agents/send-back").json, {agentId: "ag1", text: "fix the lint"});
  const ok = await fakeBridge(t, {ok: true});
  assert.equal((await run(msg, hookEnv(sb, {BRIDGE_URL: ok.url}))).out, "");
  assert.equal((await run(msg, hookEnv(sb, {BRIDGE_URL: "http://127.0.0.1:9"}))).out, "", "a bridge that is down never blocks a message");
  const mine = await fakeBridge(t, {deny: "x"});
  assert.equal((await run({...msg, agent_id: "ag0"}, hookEnv(sb, {BRIDGE_URL: mine.url}))).out, "", "a worker's message to its helper is not a send-back");
  assert.equal(mine.requests.filter(q => q.path === "/v1/agents/send-back").length, 0);
});

// ---------------------------------------------------------------- a real bridge
const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const post = (port, p, body) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body);
  const req = httpx.request({host: "127.0.0.1", port, path: p, method: "POST", headers: {"content-type": "application/json", "content-length": Buffer.byteLength(data)}}, res => {
    let s = ""; res.on("data", d => { s += d; }); res.on("end", () => { let j = null; try { j = JSON.parse(s); } catch {} resolve({status: res.statusCode, json: j}); });
  });
  req.on("error", reject); req.end(data);
});
const get = (port, p) => new Promise((resolve, reject) => {
  httpx.request({host: "127.0.0.1", port, path: p, method: "GET"}, res => { let s = ""; res.on("data", d => { s += d; }); res.on("end", () => resolve(JSON.parse(s))); }).on("error", reject).end();
});

test("bridge: POST /v1/agents/send-back refuses without steps, sets the row running with them, leaves a running row alone", async t => {
  const jobs = tempDir(t, "rh-sb-");
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--no-claude", "--jobs-dir", jobs], ready: /decisions:/, env: {BRIDGE_TESTS_PEER_HEADER: "x-test-peer", BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort(), BRIDGE_WHOIS: ""}});
  const ev = async body => assert.equal((await post(port, "/v1/agents/auto", body)).status, 200);
  await ev({event: "spawn", session: "s1", toolUseId: "tu1", description: "Fix the scroll bug", agentType: "general-purpose", prompt: BRIEF, steps: briefSteps(BRIEF)});
  await ev({event: "launched", agentId: "ag1", toolUseId: "tu1", status: "async_launched"});
  await ev({event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"});
  assert.equal((await post(port, "/v1/agents", {id: "ag1", event: "status", text: "x"})).status, 200); // a hand touch lists the young row
  assert.deepEqual((await post(port, "/v1/agents/send-back", {agentId: "ag1", text: "how is it going?"})).json, {}, "running: unaffected");
  await ev({event: "handback", agentId: "ag1", phase: "post", text: "done", result: {status: "done", proof: "p"}});
  assert.match((await post(port, "/v1/agents/send-back", {agentId: "ag1", text: "fix the lint"})).json.deny, /^Refused: "Fix the scroll bug" has finished/);
  assert.equal((await post(port, "/v1/agents/send-back", {agentId: "ag1", text: BACK})).json.ok, true);
  const a = (await get(port, "/v1/agents")).agents.find(x => x.id === "ag1");
  assert.equal(a.state, "running");
  assert.deepEqual(a.steps.map(s => s.text), ["Fix the lint error.", "Push and record it in live."]);
  assert.equal(a.sentBack.why, "CI failed on the lint step: fix it.");
  assert.equal((await post(port, "/v1/agents/send-back", {})).status, 400);
});

test("board.css: the in-progress ring turns, and stands still with reduced motion", async () => {
  const css = (await import("node:fs")).readFileSync(new URL("../board/static/board.css", import.meta.url), "utf8");
  assert.match(css, /li\.now \.tick::before \{[^}]*animation: step-spin/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.details ol\.agent-steps li\.now \.tick::before \{ animation: none; \} \}/);
});
