// tests/agent-stop.test.mjs — story #151: Stop on a running or paused agent row, through a throwaway bridge.
//   - the board's Stop (POST /v1/agents/<id>/wrong {stop: true}) on an agent row queues "stop <id>" for the main
//     session exactly as Pause and Resume do (an AGENT ACTION row; the row shows it was asked), only from his own tap
//     (the keyed board or a paired app: bridge/actor.mjs "agent-stop"), never from the CLI, a page without the key or a proxy
//   - the approver's device asks the same on the decision listener ({action: "stop"})
//   - the main session's --agent-done <id> --state stopped answers it and the row reads "Stopped as you asked"
// The rules themselves: tests/agents.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {testPort} from "./helpers/port.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const FAKE_WHOIS = new URL("./helpers/fake-whois.mjs", import.meta.url).pathname;
const LOGIN = "user@example.test", IPAD = "100.64.0.20", MAC = "100.64.0.10";
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t) {
  const dir = tempDir(t, "rh-agent-stop-");
  const dport = testPort();
  const env = {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_TESTS_PEER_HEADER: "x-test-peer", BRIDGE_DECIDE_ADDR: "127.0.0.1:" + dport, BRIDGE_APPROVER: LOGIN, BRIDGE_APPROVER_IPS: IPAD, BRIDGE_SELF_IPS: MAC, BRIDGE_WHOIS: FAKE_WHOIS, BRIDGE_WHOIS_MS: "60000", FAKE_WHOIS: JSON.stringify({[IPAD]: LOGIN})};
  const {port, out} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env, ready: /decisions: http/});
  const b = {port, out, origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.local = body => b.req("POST", "/v1/agents", {"content-type": "application/json"}, body); // the CLI's POST
  b.keyed = async (p, body) => { b.key = b.key || (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1]; return b.req("POST", p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", origin: b.origin, "content-type": "application/json"}, body); };
  b.decide = (id, action, peer = IPAD) => raw(dport, "POST", "/v1/agents/" + id + "/action", {"content-type": "application/json", "x-test-peer": peer}, {action});
  b.agent = async id => (await b.req("GET", "/v1/agents")).json.agents.find(a => a.id === id);
  b.rows = async () => (await b.req("GET", "/v1/terminal?since=0&app=chat")).json.msgs.filter(m => m.kind === "agent").map(m => m.text);
  return b;
}

test("bridge: Stop on an agent row asks the main session (an AGENT ACTION row), only from his own tap; the main session's stopped state answers it", async t => {
  const b = await bridge(t);
  assert.equal((await b.local({id: "w1", event: "start", label: "Scroll fix"})).status, 200);
  assert.ok((await b.agent("w1")).actions.includes("stop"), "the bridge serves Stop on a running agent");

  // refused: the CLI (Claude's side), a page with no board key, a proxied caller; nothing is queued
  assert.equal((await b.req("POST", "/v1/agents/w1/wrong", {"content-type": "application/json"}, {stop: true})).status, 403, "the CLI never stops on his behalf");
  assert.equal((await b.req("POST", "/v1/agents/w1/wrong", {"content-type": "application/json", origin: b.origin, "sec-fetch-site": "same-origin"}, {stop: true})).status, 403, "a page without the board's key");
  assert.equal((await b.req("POST", "/v1/agents/w1/wrong", {"content-type": "application/json", "x-forwarded-for": IPAD}, {stop: true})).status, 403, "a proxied caller");
  assert.deepEqual(await b.rows(), []);
  assert.equal((await b.agent("w1")).pending, undefined);

  // the keyed board: queued once, the row says so
  const ok = await b.keyed("/v1/agents/w1/wrong", {stop: true});
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([ok.json.queued, ok.json.agent.pending, ok.json.agent.state, ok.json.agent.request.line], [true, "stop", "running", "Stop requested · waiting for Claude"]);
  assert.deepEqual(await b.rows(), ["stop w1"], "one row for the main session's watcher, as pause and resume");
  assert.equal((await b.keyed("/v1/agents/w1/wrong", {stop: true})).json.queued, false, "a second tap queues nothing");
  assert.deepEqual(await b.rows(), ["stop w1"]);
  assert.equal((await b.agent("w1")).state, "running", "a request stops nothing by itself");

  // the main session stops it and marks the row
  assert.equal((await b.local({id: "w1", event: "done", state: "stopped"})).status, 200);
  const s = await b.agent("w1");
  assert.deepEqual([s.state, s.pending, s.request, s.show.group, s.show.line], ["stopped", undefined, undefined, "finished", "Stopped as you asked · {when}"]);
  assert.equal((await b.keyed("/v1/agents/w1/wrong", {stop: true})).status, 409, "a stopped row cannot be stopped again");

  // a paused agent, from the approver's device on the decision listener; the Mac itself is refused
  assert.equal((await b.local({id: "w2", event: "start"})).status, 200);
  assert.equal((await b.local({id: "w2", event: "upsert", state: "paused"})).status, 200);
  assert.equal((await b.decide("w2", "stop", MAC)).status, 403);
  const d = await b.decide("w2", "stop");
  assert.equal(d.status, 200, d.text);
  assert.deepEqual([d.json.queued, (await b.agent("w2")).pending], [true, "stop"]);
  assert.deepEqual(await b.rows(), ["stop w1", "stop w2"]);
  assert.match(b.out(), /agent action #\d+: stop w1/);
});

test("bridge: Resume on a paused agent row (to-do #925) goes the same guarded way as Stop: his tap only, one AGENT ACTION row; the main session's resumed state answers it", async t => {
  const b = await bridge(t);
  assert.equal((await b.local({id: "p1", event: "start", label: "Scroll fix"})).status, 200);
  assert.equal((await b.local({id: "p1", event: "upsert", state: "paused"})).status, 200);
  const before = await b.agent("p1");
  assert.ok(before.actions.includes("resume"), "the bridge serves Resume on a paused agent");
  assert.equal(before.show.line, "Paused until you resume it.");

  // refused: the CLI (Claude's side), a page with no board key, a proxied caller; nothing is queued
  assert.equal((await b.req("POST", "/v1/agents/p1/wrong", {"content-type": "application/json"}, {resume: true})).status, 403, "the CLI never resumes on his behalf");
  assert.equal((await b.req("POST", "/v1/agents/p1/wrong", {"content-type": "application/json", origin: b.origin, "sec-fetch-site": "same-origin"}, {resume: true})).status, 403, "a page without the board's key");
  assert.equal((await b.req("POST", "/v1/agents/p1/wrong", {"content-type": "application/json", "x-forwarded-for": IPAD}, {resume: true})).status, 403, "a proxied caller");
  assert.deepEqual(await b.rows(), []);
  assert.equal((await b.agent("p1")).pending, undefined);
  assert.equal((await b.agent("p1")).state, "paused", "a refused Resume never closes or changes the row");

  // the keyed board: queued once, the row says so
  const ok = await b.keyed("/v1/agents/p1/wrong", {resume: true});
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([ok.json.queued, ok.json.agent.pending, ok.json.agent.state, ok.json.agent.request.line], [true, "resume", "paused", "Resume requested · waiting for Claude"]);
  assert.deepEqual(await b.rows(), ["resume p1"], "one row for the main session's watcher, as pause and stop");
  assert.equal((await b.keyed("/v1/agents/p1/wrong", {resume: true})).json.queued, false, "a second tap queues nothing");
  assert.deepEqual(await b.rows(), ["resume p1"]);
  assert.match(b.out(), /agent action #\d+: resume p1/);
  assert.equal((await b.agent("p1")).show.line, "Paused", "no \"Tap Resume\" once he has tapped it");
  assert.equal((await b.keyed("/v1/agents/p1/wrong", {stop: true})).status, 409, "a Stop never silently replaces the open Resume");
  assert.equal((await b.agent("p1")).pending, "resume");
  assert.deepEqual(await b.rows(), ["resume p1"]);

  // the main session resumes it; a running agent cannot be resumed
  assert.equal((await b.local({id: "p1", event: "upsert", state: "running"})).status, 200);
  const r = await b.agent("p1");
  assert.deepEqual([r.state, r.pending, r.request, r.actions.includes("resume")], ["running", undefined, undefined, false]);
  assert.equal((await b.keyed("/v1/agents/p1/wrong", {resume: true})).status, 409, "a running row cannot be resumed");
  assert.deepEqual(await b.rows(), ["resume p1"]);
});
