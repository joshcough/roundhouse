// tests/agents.test.mjs — the Agents panel's store (#1503): bridge/agents.mjs's events and bounds, the CLI's
// --agent-* argument parsing, and GET|POST /v1/agents on a real bridge process (POST only from this Mac).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsApply, agentsView, agentsRequest, agentsLapse, clipBytes, AGENTS_MAX, AGENT_MSGS_MAX, AGENT_TEXT_MAX, AGENT_PENDING_MS, agentsSeen, agentsAuto, agentShow, AGENT_LOOK_MS, agentsSweep, AGENT_QUIET_MS, AGENT_ACTIVE_MS, AGENT_RANK_HOLD_MS, AGENT_IMAGES_MAX, agentsFind} from "../bridge/agents.mjs";
import {deflateSync} from "node:zlib";
import {execFileSync} from "node:child_process";
import {mkdirSync, realpathSync} from "node:fs";
import {agentArgs} from "../bridge/server.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const box = () => ({last: 0, agents: []});

test("agents: agentsFind (#1953) finds a row by its own id or its aka, listed or young, and moves nothing", () => {
  const b = box();
  agentsApply(b, {id: "build-1", event: "start", label: "Scroll fix"}, 1000);
  agentsApply(b, {id: "build-1", event: "link", aka: "a0b1c2"}, 1100);
  agentsAuto(b, {event: "start", session: "s", agentId: "young1", agentType: "general-purpose"}, 1200);
  const before = JSON.stringify(b);
  assert.equal(agentsFind(b, "build-1").label, "Scroll fix");
  assert.equal(agentsFind(b, "a0b1c2").id, "build-1", "the Claude agent id finds the hand-made row");
  assert.equal(agentsFind(b, "young1").id, "young1", "a young automatic row (not listed yet) is found");
  assert.ok(b.young.some(x => x.id === "young1"), "and stays young");
  assert.equal(agentsFind(b, "nope"), null);
  assert.equal(agentsFind(b, ""), null);
  assert.equal(agentsFind({agents: []}, "x"), null, "a box without young");
  assert.equal(JSON.stringify(b), before, "reads only");
});

test("agents: start, msg, status, done build one agent; every change bumps rev", () => {
  const b = box();
  agentsApply(b, {id: "a1", event: "start", label: "Fix scroll", model: "opus", app: "chat", brief: "Do the thing"}, 1000);
  agentsApply(b, {id: "a1", event: "msg", from: "main", text: "how is it going?"}, 2000);
  agentsApply(b, {id: "a1", event: "msg", from: "agent", text: "tests green"}, 3000);
  agentsApply(b, {id: "a1", event: "status", text: "pushing"}, 4000);
  const a = agentsApply(b, {id: "a1", event: "done", state: "done", report: "Pushed abc123"}, 5000);
  assert.deepEqual({id: a.id, label: a.label, model: a.model, app: a.app, state: a.state, startedAt: a.startedAt, endedAt: a.endedAt, brief: a.brief, status: a.status, report: a.report, rev: a.rev},
    {id: "a1", label: "Fix scroll", model: "opus", app: "chat", state: "done", startedAt: 1000, endedAt: 5000, brief: "Do the thing", status: "pushing", report: "Pushed abc123", rev: 5});
  assert.deepEqual(a.messages, [{at: 2000, from: "main", text: "how is it going?"}, {at: 3000, from: "agent", text: "tests green"}]);
  assert.equal(b.last, 5);
});

test("agents: a msg for an unknown id creates it; a re-used id's start begins over", () => {
  const b = box();
  const a = agentsApply(b, {id: "ghost", event: "status", text: "working"}, 10);
  assert.equal(a.label, "ghost"); assert.equal(a.state, "running"); assert.equal(a.status, "working");
  agentsApply(b, {id: "ghost", event: "msg", from: "agent", text: "hi"}, 11);
  agentsApply(b, {id: "ghost", event: "done", state: "failed", report: "x"}, 12);
  const again = agentsApply(b, {id: "ghost", event: "start", label: "Second run"}, 20);
  assert.equal(b.agents.length, 1);
  assert.deepEqual([again.label, again.state, again.messages.length, again.report, again.endedAt], ["Second run", "running", 0, undefined, undefined]);
});

test("agents: bad bodies are 400s", () => {
  const b = box();
  for (const body of [null, {}, {id: "  "}, {id: "x", event: "boom"}, {id: "x", event: "msg", from: "someone", text: "t"}, {id: "x", event: "msg", from: "main", text: " "},
    {id: "x", event: "done", state: "running"}, {id: "x", state: "exploded"}]) {
    assert.throws(() => agentsApply(b, body), e => e.code === 400, JSON.stringify(body));
  }
  assert.equal(b.agents.length, 0, "nothing stored");
});

test("agents: bounds — finished rows all kept (#1644), 50 live, 30 messages, brief and report 8 KB without splitting a character", () => {
  const b = box();
  agentsApply(b, {id: "old-running", event: "start"}, 1);
  for (let i = 0; i < 60; i++) { agentsApply(b, {id: "d" + i, event: "start"}, 100 + i); agentsApply(b, {id: "d" + i, event: "done"}, 200 + i); }
  assert.equal(b.agents.length, 61, "no finished row is dropped");
  assert.ok(b.agents.some(a => a.id === "old-running") && b.agents.some(a => a.id === "d0") && b.agents.some(a => a.id === "d59"));
  for (let i = 0; i < 55; i++) agentsApply(b, {id: "live" + i, event: "start"}, 1000 + i);
  assert.equal(b.agents.filter(a => a.state === "running").length, AGENTS_MAX, "live rows stay capped at 50 (the oldest starts go)");
  assert.ok(!b.agents.some(a => a.id === "old-running"));
  assert.equal(b.agents.filter(a => a.state === "done").length, 60, "finished rows untouched by the live cap");

  for (let i = 0; i < 45; i++) agentsApply(b, {id: "chatty", event: "msg", from: i % 2 ? "agent" : "main", text: "m" + i});
  const chatty = b.agents.find(a => a.id === "chatty");
  assert.equal(chatty.messages.length, AGENT_MSGS_MAX);
  assert.equal(chatty.messages[0].text, "m15", "the newest 30 are kept");

  const big = "é".repeat(10000);   // 2 bytes each
  const a = agentsApply(b, {id: "big", event: "start", brief: big});
  agentsApply(b, {id: "big", event: "done", report: "x".repeat(20000)});
  assert.ok(Buffer.byteLength(a.brief) <= AGENT_TEXT_MAX && a.brief.endsWith("…") && !a.brief.includes("�"));
  assert.ok(Buffer.byteLength(a.report) <= AGENT_TEXT_MAX);
  assert.equal(clipBytes("short", 10), "short");
  assert.equal(agentsApply(b, {id: "m", event: "msg", from: "main", text: "z".repeat(9000)}).messages[0].text.length, 4000);
});

test("agents: view — since filters by rev; running first, then the newest", () => {
  const b = box();
  agentsApply(b, {id: "a", event: "start"}, 1);
  agentsApply(b, {id: "b", event: "start"}, 2);
  agentsApply(b, {id: "a", event: "done"}, 3);
  agentsApply(b, {id: "c", event: "start"}, 4);
  assert.deepEqual(agentsView(b, 0).agents.map(a => a.id), ["c", "b", "a"]);
  assert.deepEqual(agentsView(b, 2).agents.map(a => a.id), ["c", "a"]);
  assert.deepEqual(agentsView(b, 4).agents, []);
  assert.equal(agentsView(b, "junk").agents.length, 3);
});

test("agents: pause/resume requests — only for an agent whose state fits; a repeat is not fresh; any state the main session sets clears it", () => {
  const b = box();
  agentsApply(b, {id: "w", event: "start"}, 1);
  agentsApply(b, {id: "f", event: "start"}, 2); agentsApply(b, {id: "f", event: "done"}, 3);
  for (const [id, act, code] of [["w", "halt", 400], ["w", "", 400], ["w", null, 400], ["nope", "pause", 404], ["", "pause", 404], ["w", "resume", 409], ["f", "pause", 409]])
    assert.throws(() => agentsRequest(b, id, act), e => e.code === code, `${id} ${act}`);
  const last = b.last;
  const r = agentsRequest(b, "w", "pause", 50);
  assert.deepEqual([r.fresh, r.agent.pending, r.agent.pendingAt, r.agent.state, r.agent.rev], [true, "pause", 50, "running", last + 1]);
  assert.equal(agentsRequest(b, "w", "pause", 60).fresh, false, "a second tap queues nothing");
  assert.equal(b.last, last + 1);
  const p = agentsApply(b, {id: "w", event: "upsert", state: "paused"}, 70);
  assert.deepEqual([p.state, p.pending, p.pendingAt, p.endedAt], ["paused", undefined, undefined, 70]);
  assert.equal(agentsView(b, 0).agents[0].id, "w", "a paused agent stays at the top with the running ones");
  assert.throws(() => agentsRequest(b, "w", "pause"), e => e.code === 409);
  assert.equal(agentsRequest(b, "w", "resume", 80).agent.pending, "resume");
  const back = agentsApply(b, {id: "w", event: "upsert", state: "running"}, 90);
  assert.deepEqual([back.state, back.pending, back.endedAt], ["running", undefined, undefined]);
  assert.throws(() => agentsApply(b, {id: "w", event: "done", state: "paused"}), e => e.code === 400);
});

test("agents: a stop request (#151) — a running, waiting or paused agent only (never a job, a queued or finished row); served as an action; the main session's stopped state answers it and the row says so", () => {
  const b = box();
  agentsApply(b, {id: "w", event: "start"}, 1);
  agentsApply(b, {id: "p", event: "start"}, 2); agentsApply(b, {id: "p", event: "upsert", state: "paused"}, 3);
  agentsApply(b, {id: "q", event: "upsert", state: "queued"}, 4);
  agentsApply(b, {id: "f", event: "start"}, 5); agentsApply(b, {id: "f", event: "done"}, 6);
  let t = 50; // the view's clock
  const row = id => agentsView(b, 0, t).agents.find(a => a.id === id);
  assert.ok(row("w").actions.includes("stop") && row("p").actions.includes("stop"), "running and paused rows offer Stop");
  assert.ok(!row("q").actions.includes("stop") && !row("f").actions.includes("stop"), "a queued or finished row does not");
  for (const id of ["q", "f"]) assert.throws(() => agentsRequest(b, id, "stop"), e => e.code === 409, id);
  const r = agentsRequest(b, "w", "stop", 100);
  assert.deepEqual([r.fresh, r.agent.pending, r.agent.state], [true, "stop", "running"]);
  assert.equal(agentsRequest(b, "w", "stop", 110).fresh, false, "a second tap queues nothing");
  t = 150;
  assert.deepEqual(row("w").request, {action: "stop", lapsed: false, line: "Stop requested \u00b7 waiting for Claude"}, "the row says it was asked");
  assert.equal(agentsRequest(b, "p", "stop", 120).fresh, true, "a paused agent can be stopped too");
  const s = agentsApply(b, {id: "w", event: "done", state: "stopped"}, 200);
  assert.deepEqual([s.state, s.pending, s.ended], ["stopped", undefined, "asked by you"]);
  t = 250;
  const v = row("w");
  assert.deepEqual([v.show.group, v.show.kind, v.show.line, v.request], ["finished", "stopped", "Stopped as you asked \u00b7 {when}", undefined]);
  assert.ok(!v.actions.includes("stop"));
  // a stopped row reopened by hand forgets why it stopped
  assert.equal(agentsApply(b, {id: "w", event: "upsert", state: "running"}, 300).ended, undefined);
  // a stop by hand that nobody asked for is a plain Stopped
  assert.equal(agentShow(agentsApply(b, {id: "f2", event: "start"}, 400) && agentsApply(b, {id: "f2", event: "done", state: "stopped"}, 410), 420).line, "Stopped \u00b7 {when}");
});

test("agents: a stop request nobody answers lapses like a pause request (#151) and the row says so until the next tap or state", () => {
  const b = box();
  agentsApply(b, {id: "w", event: "start"}, 1);
  agentsSweep(b, 1000 + AGENT_ACTIVE_MS); // Working's rank settles first, so the sweep below changes only the request
  agentsRequest(b, "w", "stop", 1000);
  let t = 1000;
  const row = () => agentsView(b, 0, t).agents.find(a => a.id === "w");
  assert.equal(agentsLapse(b, 1000 + AGENT_PENDING_MS - 1), false, "still live");
  const rev = b.last;
  assert.equal(agentsLapse(b, 1000 + AGENT_PENDING_MS), true);
  assert.equal(b.last, rev + 1, "a ?since= poll sees the lapse");
  t = 1000 + AGENT_PENDING_MS;
  const v = row();
  assert.deepEqual([v.pending, v.request], [undefined, {action: "stop", lapsed: true, line: "Stop request not answered in 10 min \u00b7 tap Stop to ask again"}]);
  assert.ok(v.actions.includes("stop"), "Stop is offered again");
  assert.equal(agentsRequest(b, "w", "stop", 1000 + AGENT_PENDING_MS + 5).fresh, true, "the next tap is fresh");
  t = 1000 + AGENT_PENDING_MS + 6;
  assert.deepEqual(row().request, {action: "stop", lapsed: false, line: "Stop requested \u00b7 waiting for Claude"});
  agentsLapse(b, 1000 + 3 * AGENT_PENDING_MS); t = 1000 + 3 * AGENT_PENDING_MS;
  assert.equal(row().request.lapsed, true);
  agentsApply(b, {id: "w", event: "upsert", state: "paused"}, 1000 + 3 * AGENT_PENDING_MS + 1);
  assert.equal(row().request, undefined, "any state the main session sets clears it");
  // a pause request lapses the same way and says so in its own words
  agentsApply(b, {id: "x", event: "start"}, 2);
  agentsRequest(b, "x", "pause", 3000);
  agentsLapse(b, 3000 + AGENT_PENDING_MS);
  assert.deepEqual(agentsView(b, 0, 3000 + AGENT_PENDING_MS).agents.find(a => a.id === "x").request, {action: "pause", lapsed: true, line: "Pause request not answered in 10 min \u00b7 tap Pause to ask again"});
});

test("agents: a pending request lapses after 10 minutes (review F3): the next tap is fresh again; agentsLapse clears it and bumps rev", () => {
  const b = box();
  agentsApply(b, {id: "w", event: "start"}, 1);
  agentsSweep(b, 1000 + AGENT_ACTIVE_MS); // Working's rank settles first (#1836): a row with no step for 3 minutes is tier 1
  assert.equal(AGENT_PENDING_MS, 10 * 60 * 1000);
  assert.equal(agentsRequest(b, "w", "pause", 1000).fresh, true);
  assert.equal(agentsLapse(b, 1000 + AGENT_PENDING_MS - 1), false, "still live");
  assert.equal(agentsRequest(b, "w", "pause", 1000 + AGENT_PENDING_MS - 1).fresh, false);
  const again = agentsRequest(b, "w", "pause", 1000 + AGENT_PENDING_MS);
  assert.deepEqual([again.fresh, again.agent.pendingAt], [true, 1000 + AGENT_PENDING_MS], "a lost row no longer disables the button");
  const rev = b.last;
  assert.equal(agentsLapse(b, 1000 + 2 * AGENT_PENDING_MS), true);
  const a = b.agents[0];
  assert.deepEqual([a.pending, a.pendingAt, a.rev], [undefined, undefined, rev + 1], "a ?since= poll sees the lapse");
  assert.deepEqual(agentsView(b, rev).agents.map(x => x.id), ["w"]);
  assert.equal(agentsLapse(b, 1000 + 3 * AGENT_PENDING_MS), false, "nothing more to clear");
});

test("CLI: --agent-* arguments make the POST body", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-agents-cli-"));
  try {
    writeFileSync(path.join(dir, "brief.md"), "the brief\nline 2");
    writeFileSync(path.join(dir, "report.md"), "the report");
    assert.deepEqual(agentArgs(["--agent-start", "b1", "--label", "Scroll fix", "--model", "sonnet", "--brief-file", path.join(dir, "brief.md")], "--agent-start"),
      {id: "b1", event: "start", label: "Scroll fix", model: "sonnet", brief: "the brief\nline 2"});
    assert.deepEqual(agentArgs(["node", "x.mjs", "--agent-start", "b1", "--brief", "inline", "--app", "chat"], "--agent-start"),
      {id: "b1", event: "start", label: "b1", model: "", app: "chat", brief: "inline"});
    assert.deepEqual(agentArgs(["--agent-msg", "b1", "--from", "main", "how far?"], "--agent-msg"), {id: "b1", event: "msg", from: "main", text: "how far?"});
    assert.deepEqual(agentArgs(["--agent-msg", "b1", "done soon", "--from", "agent"], "--agent-msg"), {id: "b1", event: "msg", from: "agent", text: "done soon"});
    assert.deepEqual(agentArgs(["--agent-status", "b1", "running tests"], "--agent-status"), {id: "b1", event: "status", text: "running tests"});
    assert.deepEqual(agentArgs(["--agent-done", "b1", "--state", "failed", "--report-file", path.join(dir, "report.md")], "--agent-done"), {id: "b1", event: "done", state: "failed", report: "the report"});
    assert.deepEqual(agentArgs(["--agent-done", "b1", "--report", "ok"], "--agent-done"), {id: "b1", event: "done", state: "done", report: "ok"});
    assert.deepEqual(agentArgs(["--agent-paused", "b1"], "--agent-paused"), {id: "b1", event: "upsert", state: "paused"});
    assert.deepEqual(agentArgs(["--agent-resumed", "b1"], "--agent-resumed"), {id: "b1", event: "upsert", state: "running"});
    assert.throws(() => agentArgs(["--agent-msg", "b1", "--from", "bob", "x"], "--agent-msg"));
    assert.throws(() => agentArgs(["--agent-msg", "b1", "--from", "main"], "--agent-msg"));
    assert.throws(() => agentArgs(["--agent-done", "--state", "done"], "--agent-done"));
    assert.throws(() => agentArgs(["--agent-done", "b1", "--state", "running"], "--agent-done"));
    assert.throws(() => agentArgs(["--agent-start", "b1", "--brief-file", path.join(dir, "missing.md")], "--agent-start"));
  } finally { rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

const LOGIN = "user@example.test", IPAD = "100.64.0.20", IPAD2 = "100.64.0.21", MAC = "100.64.0.10";
const FAKE_WHOIS = new URL("./helpers/fake-whois.mjs", import.meta.url).pathname;
function startBridge(t, env = {}) {
  const jobs = tempDir(t, "nr-agents-"), port = testPort(), dport = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs],
      {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_TESTS_PEER_HEADER: "x-test-peer", BRIDGE_APPROVER: LOGIN, BRIDGE_APPROVER_IPS: IPAD + "," + IPAD2, BRIDGE_SELF_IPS: MAC,
        BRIDGE_DECIDE_ADDR: "127.0.0.1:" + dport, BRIDGE_WHOIS: FAKE_WHOIS, BRIDGE_WHOIS_MS: "60000", FAKE_WHOIS: JSON.stringify({[IPAD]: LOGIN, [IPAD2]: "mallory@example.test", [MAC]: LOGIN}), ...env}});
    let out = "";
    stopFirst(t, child);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out) && /decisions:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port, dbase: "http://127.0.0.1:" + dport, jobs}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
const cli = (port, ...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { out += d; });
  c.on("exit", code => resolve({code, out}));
});

test("bridge: /v1/agents — the CLI reports from this Mac, GET ?since= reads; a tailnet POST is 403; too big is 413", async t => {
  const B = await startBridge(t);
  const post = (body, headers = {}) => fetch(B.base + "/v1/agents", {method: "POST", headers: {"content-type": "application/json", ...headers}, body: typeof body === "string" ? body : JSON.stringify(body)});
  const get = async q => (await fetch(B.base + "/v1/agents" + (q || ""))).json();

  assert.deepEqual(await get(), {last: 0, agents: [], finished: 0, counts: {finished: 0, finishedAll: 0, finishedToday: 0, now: {agents: 0, queued: 0, needsYou: 0, jobsOwn: 0, jobsUnder: 0, services: 0, servicesDown: 0}}});
  const brief = path.join(B.jobs, "brief.md"); writeFileSync(brief, "Fix the scroll.");
  assert.equal((await cli(B.port, "--agent-start", "w1", "--label", "Scroll fix", "--model", "sonnet", "--brief-file", brief)).code, 0);
  assert.equal((await cli(B.port, "--agent-msg", "w1", "--from", "main", "status?")).code, 0);
  assert.equal((await cli(B.port, "--agent-status", "w1", "running swift test")).code, 0);
  const all = await get("?since=0");
  assert.equal(all.last, 3);
  assert.deepEqual(all.agents.map(a => [a.id, a.label, a.model, a.state, a.brief, a.status, a.messages.length]), [["w1", "Scroll fix", "sonnet", "running", "Fix the scroll.", "running swift test", 1]]);
  assert.deepEqual(await get("?since=3"), {last: 3, agents: [], finished: 0, counts: {finished: 0, finishedAll: 0, finishedToday: 0, now: {agents: 1, queued: 0, needsYou: 0, jobsOwn: 0, jobsUnder: 0, services: 0, servicesDown: 0}}});
  const done = await cli(B.port, "--agent-done", "w1", "--state", "done", "--report", "Pushed.");
  assert.equal(done.code, 0, done.out);
  const after = await get("?since=3");
  assert.deepEqual(after.agents.map(a => [a.id, a.state, a.report, typeof a.endedAt]), [["w1", "done", "Pushed.", "number"]]);
  assert.equal(JSON.parse(readFileSync(path.join(B.jobs, "state", "agents.json"), "utf8")).agents.length, 1, "kept in agents.json");

  // the iPad through the ts.net proxy (127.0.0.1, but the proxy names the tailnet caller), or any other peer: refused
  assert.equal((await post({id: "x", event: "start"}, {"tailscale-user-login": "user@example.test"})).status, 403);
  assert.equal((await post({id: "x", event: "start"}, {"x-forwarded-for": "100.64.0.20"})).status, 403);
  assert.equal((await post({id: "x", event: "start"}, {"x-test-peer": "100.64.0.20"})).status, 403);
  assert.equal((await get()).agents.length, 1, "nothing stored from them");

  assert.equal((await post({id: "x", event: "start", brief: "y".repeat(70 * 1024)})).status, 413);
  assert.equal((await post("{not json")).status, 400);
  assert.equal((await post({id: "x", event: "msg", from: "nobody", text: "t"})).status, 400);
  const bad = await cli(B.port, "--agent-msg", "w1", "--from", "main");
  assert.equal(bad.code, 2, "the CLI refuses a message without text");
});

test("bridge: POST /v1/agents/<id>/action — only the approver's device on the decision listener; pause/resume only; known ids only; rate-limited; queues AGENT ACTION for the main session", async t => {
  const B = await startBridge(t, {BRIDGE_AGENT_ACT_MAX: "4"});
  const act = (id, body, headers = {}, root = B.dbase) => fetch(root + "/v1/agents/" + id + "/action", {method: "POST", headers: {"content-type": "application/json", ...headers}, body: typeof body === "string" ? body : JSON.stringify(body)})
    .then(async r => ({status: r.status, body: await r.json().catch(() => null)}));
  const rows = async () => (await (await fetch(B.base + "/v1/terminal?since=0&app=chat")).json()).msgs.filter(m => m.kind === "agent");
  const agent = async id => (await (await fetch(B.base + "/v1/agents")).json()).agents.find(a => a.id === id);
  assert.equal((await cli(B.port, "--agent-start", "piano-sync", "--label", "Piano sync")).code, 0);

  // refused: the 127.0.0.1 listener whatever the headers; on the decision listener the Mac itself, another device, a wrong whois
  for (const h of [{}, {"tailscale-user-login": LOGIN, "x-forwarded-for": IPAD}, {"x-test-peer": IPAD}]) {
    const r = await act("piano-sync", {action: "pause"}, h, B.base);
    assert.equal(r.status, 403, JSON.stringify(h)); assert.match(r.body.error.message, /decision listener/);
  }
  for (const [h, re] of [[{}, /Mac itself/], [{"x-test-peer": MAC}, /Mac itself/], [{"x-test-peer": "100.64.0.99"}, /approved device/], [{"x-test-peer": IPAD2}, /tailnet login/]]) {
    const r = await act("piano-sync", {action: "pause"}, h);
    assert.equal(r.status, 403, JSON.stringify(h)); assert.match(r.body.error.message, re);
  }
  assert.deepEqual(await rows(), [], "nothing queued by a refused request");
  assert.equal((await agent("piano-sync")).pending, undefined);

  const GOOD = {"x-test-peer": IPAD};
  assert.equal((await act("piano-sync", {action: "halt"}, GOOD)).status, 400, "only pause, resume or stop");
  assert.equal((await act("no-such", {action: "pause"}, GOOD)).status, 404);
  const ok = await act("piano-sync", {action: "pause"}, GOOD);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.agent.pending, ok.body.queued], ["pause", true]);
  const q = await rows();
  assert.deepEqual(q.map(m => [m.app, m.kind, m.text]), [["chat", "agent", "pause piano-sync"]], "one row for the main session's watcher");
  assert.equal((await agent("piano-sync")).pending, "pause", "the panel shows pause requested");
  assert.equal((await act("piano-sync", {action: "pause"}, GOOD)).body.queued, false, "a second tap queues nothing");
  assert.equal((await rows()).length, 1);
  assert.equal((await act("piano-sync", {action: "pause"}, GOOD)).status, 429, "the fifth request in a minute");

  // the main session decides, and its state clears the request
  assert.equal((await cli(B.port, "--agent-paused", "piano-sync")).code, 0);
  const p = await agent("piano-sync");
  assert.deepEqual([p.state, p.pending], ["paused", undefined]);
});

test("bridge: an agent action — resume of a paused agent queues the resume line; a running agent cannot be resumed (409)", async t => {
  const B = await startBridge(t);
  const act = (id, action) => fetch(B.dbase + "/v1/agents/" + id + "/action", {method: "POST", headers: {"content-type": "application/json", "x-test-peer": IPAD}, body: JSON.stringify({action})}).then(r => r.status);
  await cli(B.port, "--agent-start", "w1");
  assert.equal(await act("w1", "resume"), 409);
  await cli(B.port, "--agent-paused", "w1");
  assert.equal(await act("w1", "resume"), 200);
  const msgs = (await (await fetch(B.base + "/v1/terminal?since=0&app=chat")).json()).msgs.filter(m => m.kind === "agent");
  assert.deepEqual(msgs.map(m => m.text), ["resume w1"]);
  assert.equal((await fetch(B.dbase + "/v1/agents", {method: "GET"})).status, 404, "the decision listener serves nothing else");
});

test("bridge: an agent action row goes to the agent's own Worker app queue (review F4); no app or an unknown one goes to chat", async t => {
  const B = await startBridge(t);
  const act = id => fetch(B.dbase + "/v1/agents/" + id + "/action", {method: "POST", headers: {"content-type": "application/json", "x-test-peer": IPAD}, body: JSON.stringify({action: "pause"})}).then(r => r.status);
  await cli(B.port, "--agent-start", "g1", "--app", "guitar");
  await cli(B.port, "--agent-start", "x1", "--app", "front-desk");
  await cli(B.port, "--agent-start", "n1");
  for (const id of ["g1", "x1", "n1"]) assert.equal(await act(id), 200, id);
  const msgs = (await (await fetch(B.base + "/v1/terminal?since=0&app=chat,guitar")).json()).msgs.filter(m => m.kind === "agent");
  assert.deepEqual(msgs.map(m => [m.app, m.text]), [["guitar", "pause g1"], ["chat", "pause x1"], ["chat", "pause n1"]]);
});

test("bridge: the decision listener refuses browser requests (Origin, Sec-Fetch-Site) and anything not application/json (review F2); nothing is queued", async t => {
  const B = await startBridge(t);
  await cli(B.port, "--agent-start", "w1");
  const act = (headers, body = JSON.stringify({action: "pause"})) => fetch(B.dbase + "/v1/agents/w1/action", {method: "POST", headers: {"x-test-peer": IPAD, ...headers}, body})
    .then(async r => ({status: r.status, body: await r.json().catch(() => null)}));
  for (const [h, code, re] of [
    [{"content-type": "application/json", origin: "http://evil.example"}, 403, /web page/],
    [{"content-type": "application/json", origin: "null"}, 403, /web page/],
    [{"content-type": "application/json", "sec-fetch-site": "cross-site"}, 403, /web page/],
    [{"content-type": "application/json", "sec-fetch-site": "same-origin"}, 403, /web page/],
    [{"content-type": "text/plain"}, 415, /application\/json/],
    [{"content-type": "application/x-www-form-urlencoded"}, 415, /application\/json/],
    [{"content-type": "application/jsonx"}, 415, /application\/json/],
    [{}, 415, /application\/json/],
  ]) {
    const r = await act(h);
    assert.equal(r.status, code, JSON.stringify(h)); assert.match(r.body.error.message, re, JSON.stringify(h));
  }
  const rows = (await (await fetch(B.base + "/v1/terminal?since=0&app=chat")).json()).msgs.filter(m => m.kind === "agent");
  assert.deepEqual(rows, [], "nothing queued");
  assert.equal((await (await fetch(B.base + "/v1/agents")).json()).agents[0].pending, undefined, "nothing pending");
  const ok = await act({"content-type": "application/json; charset=utf-8", "sec-fetch-site": "none"});
  assert.equal(ok.status, 200, "what URLSession sends (JSON, no Origin) still works");
});

// ---- what a row shows (#1702): the hand signals
const showOf = (b, id, now) => agentsView(b, 0, now).agents.find(a => a.id === id).show;

test("states: --agent-queued makes a row that has not started; a start moves it on and keeps its label; pause/resume on it is 409", () => {
  const b = box();
  agentsApply(b, {id: "mk64", event: "upsert", state: "queued", label: "Mario Kart 64 capture", model: "opus"}, 1000);
  const q = agentsView(b, 0, 2000).agents[0];
  assert.deepEqual([q.state, q.endedAt, q.finishedAt, q.label], ["queued", undefined, undefined, "Mario Kart 64 capture"]);
  assert.deepEqual(q.show, {group: "idle", kind: "queued", tone: "grey", line: "Waiting its turn", step: true});
  for (const act of ["pause", "resume"]) assert.throws(() => agentsRequest(b, "mk64", act, 2000), e => e.code === 409, act);
  assert.throws(() => agentsApply(b, {id: "mk64", event: "done", state: "queued"}), /done takes/);
  agentsApply(b, {id: "mk64", event: "start", label: "mk64", model: ""}, 3000);   // the CLI's defaults: --agent-start mk64
  const r = agentsView(b, 0, 4000).agents[0];
  assert.deepEqual([r.state, r.label, r.model, r.startedAt, r.show.kind], ["running", "Mario Kart 64 capture", "opus", 3000, "working"]);
  agentsApply(b, {id: "wave", event: "upsert", state: "queued"}, 1);
  agentsApply(b, {id: "wave", event: "upsert", state: "running"}, 2);              // --agent-resumed
  assert.equal(showOf(b, "wave", 3).kind, "working");
  assert.deepEqual(agentsView(b, 0, 5000).agents.map(a => a.state), ["running", "running"], "a queued row counts as live, never finished");
});

test("states: --agent-ship pending, installed, none on a finished row; it stays finished; an unknown id is a 404 and makes no row", () => {
  const b = box();
  agentsApply(b, {id: "send", event: "start", label: "Send button grey"}, 1000);
  agentsApply(b, {id: "send", event: "done", report: "Pushed abc"}, 2000);
  assert.equal(showOf(b, "send", 3000).line, "Done · {when}");
  const rev = b.last;
  const a = agentsApply(b, {id: "send", event: "upsert", ship: "pending"}, 3000);
  assert.deepEqual([a.state, a.finishedAt, a.rev], ["done", 2000, rev + 1], "still finished, and a poll sees the change");
  assert.deepEqual(showOf(b, "send", 3000), {group: "finished", kind: "to-install", tone: "orange", line: "Done, not on your iPad yet · {when}", step: false});
  agentsApply(b, {id: "send", event: "upsert", ship: "installed", shipText: "iPad + iPhone"}, 4000);
  const s = agentsView(b, 0, 5000).agents[0];
  assert.deepEqual(s.ship, {state: "installed", text: "iPad + iPhone", at: 4000});
  assert.deepEqual([s.show.kind, s.show.tone, s.show.line], ["installed", "green", "Done and installed (iPad + iPhone) · {ship}"]);
  agentsApply(b, {id: "send", event: "upsert", ship: "none"}, 5000);
  assert.deepEqual([b.agents[0].ship, showOf(b, "send", 6000).kind], [undefined, "done"]);
  assert.throws(() => agentsApply(b, {id: "send", event: "upsert", ship: "shipped"}), /ship must be one of/);
  assert.throws(() => agentsApply(b, {id: "typo", event: "upsert", ship: "installed"}), e => e.code === 404);
  assert.equal(b.agents.length, 1);
});

test("states: Seen is taken only on a stopped-early or quiet row (#1784: under Working, grey); then a stopped-early row is under Finished; a failed one files itself", () => {
  const b = {last: 0, agents: [], young: [], spawns: [], made: []};
  agentsAuto(b, {event: "start", session: "s", agentId: "ag1", agentType: "general-purpose"}, 1000);
  agentsApply(b, {id: "ag1", event: "upsert", label: "Scroll fix"}, 1500);                 // listed
  assert.throws(() => agentsSeen(b, "ag1", 2000), e => e.code === 409, "a working row needs no look");
  assert.throws(() => agentsSeen(b, "nope", 2000), e => e.code === 404);
  agentsAuto(b, {event: "stop", agentId: "ag1", inFlight: []}, 3000);
  assert.deepEqual([showOf(b, "ag1", 4000).group, showOf(b, "ag1", 4000).kind], ["working", "stopped-early"]);
  const rev = b.last;
  agentsSeen(b, "ag1", 5000);
  assert.deepEqual([b.agents[0].seenAt, b.agents[0].rev], [5000, rev + 1]);
  assert.deepEqual([showOf(b, "ag1", 6000).group, showOf(b, "ag1", 6000).tone], ["finished", "grey"]);
  assert.throws(() => agentsSeen(b, "ag1", 7000), e => e.code === 409, "already seen");
  agentsAuto(b, {event: "start", session: "s", agentId: "ag1"}, 8000);
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "Read x"}, 8000);              // it resumes (its own tool call, to-do #187): the mark goes
  assert.deepEqual([b.agents[0].seenAt, showOf(b, "ag1", 9000).kind], [undefined, "working"]);
  agentsApply(b, {id: "bad", event: "done", state: "failed"}, 1000);
  assert.deepEqual([showOf(b, "bad", 2000).group, showOf(b, "bad", 2000).tone], ["finished", "red"], "a failed spawn is the main session's, not his (#1784)");
  assert.throws(() => agentsSeen(b, "bad", 2000), e => e.code === 409);
  assert.equal(agentShow({state: "paused"}, 1).kind, "paused");
});

test("CLI: --agent-queued and --agent-ship arguments", () => {
  assert.deepEqual(agentArgs(["--agent-queued", "mk64", "--label", "Mario Kart 64 capture", "--model", "opus"], "--agent-queued"), {id: "mk64", event: "upsert", state: "queued", label: "Mario Kart 64 capture", model: "opus"});
  assert.deepEqual(agentArgs(["--agent-queued", "mk64"], "--agent-queued"), {id: "mk64", event: "upsert", state: "queued"});
  assert.deepEqual(agentArgs(["--agent-ship", "b1", "pending"], "--agent-ship"), {id: "b1", event: "upsert", ship: "pending"});
  assert.deepEqual(agentArgs(["--agent-ship", "b1", "installed", "iPad + iPhone", "--port", "9"], "--agent-ship"), {id: "b1", event: "upsert", ship: "installed", shipText: "iPad + iPhone"});
  assert.deepEqual(agentArgs(["--agent-ship", "b1", "none"], "--agent-ship"), {id: "b1", event: "upsert", ship: "none"});
  assert.throws(() => agentArgs(["--agent-ship", "b1"], "--agent-ship"), /pending, installed or none/);
  assert.throws(() => agentArgs(["--agent-ship", "b1", "shipped"], "--agent-ship"));
});

// ---- over HTTP: the card join, Seen, the CLI, unsaved files
const postLocal = (B, p, body) => fetch(B.base + p, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)}).then(async r => ({status: r.status, body: await r.json().catch(() => null)}));
const rowOf = async (B, id) => (await (await fetch(B.base + "/v1/agents")).json()).agents.find(a => a.id === id);
// a generous cap: a wait ends as soon as the condition holds, so only a loaded runner ever uses it
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise(r => setTimeout(r, 50)); } };
// an automatic row, listed at once (a hand label lists a young row)
async function autoRow(B, id, extra = {}) {
  assert.equal((await postLocal(B, "/v1/agents/auto", {event: "start", session: "sess-1", agentId: id, agentType: "general-purpose", ...extra})).status, 200);
  assert.equal((await cli(B.port, "--agent-label", id, "Builder " + id)).code, 0);
}

test("bridge: a card with an agent_id shows on that agent's row (Waiting for your OK); a decision, asks-gone and expiry clear it", async t => {
  const B = await startBridge(t);
  await autoRow(B, "ag-card");
  const card = (id, over = {}) => ({id, kind: "permission", session: "sess-1", agent_id: "ag-card", tool: "Bash", summary: "git push", what: "Push the branch", detail: "", repo: "r", app: "chat", hash: "h".repeat(64), input: {command: "git push"}, ...over}); // input: a blocked card must carry it
  const every = await (await fetch(B.base + "/v1/agents")).json();
  assert.ok(every.agents.every(a => a.show && a.show.line), "every served row has a show");
  assert.equal((await rowOf(B, "ag-card")).show.kind, "working");

  assert.equal((await postLocal(B, "/v1/asks", card("ask-aaaaaaaa1"))).status, 200);
  let a = await rowOf(B, "ag-card");
  assert.deepEqual(a.ask, {id: "ask-aaaaaaaa1", kind: "permission", what: "Push the branch"});
  assert.deepEqual([a.show.group, a.show.kind, a.show.tone, a.show.line], ["look", "card", "orange", "Waiting for your OK in Chat: Push the branch"]);
  const rev = a.rev;
  const ok = await fetch(B.dbase + "/v1/asks/ask-aaaaaaaa1", {method: "POST", headers: {"content-type": "application/json", "x-test-peer": IPAD}, body: JSON.stringify({decision: "allow"})});
  assert.equal(ok.status, 200);
  a = await rowOf(B, "ag-card");
  assert.deepEqual([a.ask, a.show.kind, a.rev > rev], [undefined, "working", true], "decided: the row works again, and a ?since= poll sees it");

  await postLocal(B, "/v1/asks", card("ask-aaaaaaaa2", {kind: "blocked", what: "Push to main"}));
  assert.equal((await rowOf(B, "ag-card")).show.line, "Asked for your OK: Push to main");
  await postLocal(B, "/v1/asks", card("ask-aaaaaaaa3"));
  assert.equal((await rowOf(B, "ag-card")).show.line, "Waiting for your OK in Chat: Push the branch", "a card it waits on comes before one it does not");
  assert.deepEqual((await postLocal(B, "/v1/asks-gone", {session: "sess-1", agent_id: "ag-card"})).body.closed, ["ask-aaaaaaaa3"]);
  assert.equal((await rowOf(B, "ag-card")).ask.id, "ask-aaaaaaaa2", "the blocked card is still open");

  await autoRow(B, "ag-exp");
  const expiresAt = Date.now() + 3000;                                                     // 150 ms was over before a loaded runner had read the row
  await postLocal(B, "/v1/asks", card("ask-aaaaaaaa4", {agent_id: "ag-exp", expiresAt}));
  assert.equal((await rowOf(B, "ag-exp")).show.kind, "card");
  await new Promise(r => setTimeout(r, expiresAt + 250 - Date.now()));
  await fetch(B.base + "/v1/asks");                                                       // the sweep
  assert.deepEqual([(await rowOf(B, "ag-exp")).ask, (await rowOf(B, "ag-exp")).show.kind], [undefined, "working"], "expired");
  assert.equal((await postLocal(B, "/v1/asks", card("ask-aaaaaaaa5", {agent_id: "no-such-agent"}))).status, 200, "a card for an unknown agent is still a card");
});

test("bridge: Seen goes through the decision listener only, queues nothing, and moves a stopped-early row to Finished; --agent-queued and --agent-ship from the CLI", async t => {
  const B = await startBridge(t);
  const act = (id, action, headers = {}, root = B.dbase) => fetch(root + "/v1/agents/" + id + "/action", {method: "POST", headers: {"content-type": "application/json", ...headers}, body: JSON.stringify({action})}).then(async r => ({status: r.status, body: await r.json().catch(() => null)}));
  await autoRow(B, "ag-stop");
  assert.equal((await act("ag-stop", "seen", {"x-test-peer": IPAD})).status, 409, "a working row needs no look");
  await postLocal(B, "/v1/agents/auto", {event: "stop", agentId: "ag-stop", inFlight: []});
  assert.deepEqual([(await rowOf(B, "ag-stop")).show.group, (await rowOf(B, "ag-stop")).show.line], ["working", "Waiting on its report"]);
  assert.equal((await act("ag-stop", "seen", {}, B.base)).status, 403, "never on 127.0.0.1");
  assert.equal((await act("ag-stop", "seen", {"x-test-peer": IPAD2})).status, 403, "never another login");
  assert.equal((await rowOf(B, "ag-stop")).show.group, "working");
  const ok = await act("ag-stop", "seen", {"x-test-peer": IPAD});
  assert.deepEqual([ok.status, ok.body.queued, ok.body.agent.show.group, ok.body.agent.show.line], [200, false, "finished", "Stopped early · {when}"]);
  assert.equal((await rowOf(B, "ag-stop")).show.group, "finished");
  const rows = (await (await fetch(B.base + "/v1/terminal?since=0&app=chat")).json()).msgs.filter(m => m.kind === "agent");
  assert.deepEqual(rows, [], "the main session is not asked");

  const q = await cli(B.port, "--agent-queued", "wave-race", "--label", "Wave Race capture");
  assert.deepEqual([q.code, q.out.trim()], [0, "agent wave-race: queued"]);
  assert.deepEqual([(await rowOf(B, "wave-race")).show.line, (await rowOf(B, "wave-race")).label], ["Waiting its turn", "Wave Race capture"]);
  assert.equal((await act("wave-race", "pause", {"x-test-peer": IPAD})).status, 409);
  assert.equal((await cli(B.port, "--agent-ship", "ag-stop", "installed", "iPad")).code, 0);
  assert.equal((await rowOf(B, "ag-stop")).ship.text, "iPad");
  assert.equal((await cli(B.port, "--agent-ship", "nobody", "pending")).code, 1, "a typo makes no row");
  assert.equal(await rowOf(B, "nobody"), undefined);
  const paused = await act("wave-race", "pause", {"x-test-peer": IPAD});
  assert.equal(paused.status, 409);
});

test("bridge: unsaved files — git status at an agent's start and at its stop counts the files changed since; an edit elsewhere adds that checkout; a missing folder leaves the row alone", async t => {
  const root = realpathSync(tempDir(t, "nr-dirty-"));
  const git = (dir, ...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...a], {stdio: "pipe"});
  for (const name of ["chat-app", "other-repo"]) {
    const d = path.join(root, name); mkdirSync(path.join(d, "src"), {recursive: true});
    git(d, "init", "-q");
    for (const f of ["a.txt", "b.txt", "src/c.txt"]) writeFileSync(path.join(d, f), "one\n");
    git(d, "add", "."); git(d, "commit", "-q", "-m", "init");
  }
  const chat = path.join(root, "chat-app"), other = path.join(root, "other-repo");
  writeFileSync(path.join(chat, "a.txt"), "changed before the agent started\n");
  // git's 3 s cap is the bridge's guard against a hung checkout, not what this test proves (the counting): on a loaded
  // runner a plain git status can pass it, and a capped run reads as "not a checkout". So the cap here is generous.
  const B = await startBridge(t, {BRIDGE_ROUTE_ROOT: root, BRIDGE_DIRTY_GIT_MS: "60000"});
  const store = () => JSON.parse(readFileSync(path.join(B.jobs, "state", "agents.json"), "utf8"));
  const stored = id => { const j = store(); return [...j.agents, ...(j.young || [])].find(a => a.id === id); };

  await autoRow(B, "ag-dirty", {cwd: path.join(chat, "src")});
  assert.ok(await until(() => { const a = stored("ag-dirty"); return a && a.dirty && a.dirty[chat]; }), "the start recorded what was already changed");
  assert.deepEqual(stored("ag-dirty").dirty[chat], ["a.txt"]);
  assert.equal((await rowOf(B, "ag-dirty")).dirty, undefined, "never served");
  // its first edit in another checkout: that file counts as the agent's even though it is about to change
  await postLocal(B, "/v1/agents/auto", {event: "activity", agentId: "ag-dirty", what: "Edit other-repo/b.txt", file: path.join(other, "b.txt")});
  assert.ok(await until(() => stored("ag-dirty").dirty[other]));
  writeFileSync(path.join(chat, "b.txt"), "two\n"); writeFileSync(path.join(chat, "new.txt"), "new\n"); writeFileSync(path.join(other, "b.txt"), "two\n");
  await postLocal(B, "/v1/agents/auto", {event: "stop", agentId: "ag-dirty", inFlight: [], cwd: path.join(chat, "src")});
  const a = await until(async () => { const r = await rowOf(B, "ag-dirty"); return r.unsaved ? r : null; });
  assert.deepEqual(a.unsaved, {n: 3, repo: "chat-app, other-repo"});
  assert.equal(a.show.line, "Waiting on its report");

  await autoRow(B, "ag-gone", {cwd: path.join(root, "no-such-folder")});
  await autoRow(B, "ag-out", {cwd: tmpdir()});
  await postLocal(B, "/v1/agents/auto", {event: "stop", agentId: "ag-gone", inFlight: []});
  await postLocal(B, "/v1/agents/auto", {event: "stop", agentId: "ag-out", inFlight: []});
  await new Promise(r => setTimeout(r, 400));
  for (const id of ["ag-gone", "ag-out"]) { const r = await rowOf(B, id); assert.deepEqual([r.unsaved, r.show.line, stored(id).dirty], [undefined, "Waiting on its report", undefined], id); }
});

// ---- progress (#1786): a long batch job counts its items; the row shows a bar and the count, and the count is a sign of life

test("progress: a count makes a running row with the bar and the line; done past total is clamped; bad counts are 400s", () => {
  const b = box(), T = 1_800_000_000_000;
  agentsApply(b, {id: "n64", event: "progress", done: 37, total: 120, item: "Mario Kart 64 track 5", unit: "songs"}, T);
  const a = b.agents.find(x => x.id === "n64");
  assert.deepEqual([a.state, a.label, a.lastAt, a.progress], ["running", "n64", T, {done: 37, total: 120, item: "Mario Kart 64 track 5", unit: "songs", at: T}]);
  const s = showOf(b, "n64", T + 12_000);
  assert.deepEqual([s.group, s.kind, s.tone, s.line, s.bar], ["working", "working", "green", "37 of 120 songs · last: Mario Kart 64 track 5 · {last-ago}", {done: 37, total: 120}]);
  agentsApply(b, {id: "n64", event: "progress", done: 130, total: 120, item: "a · b"}, T + 1);
  assert.deepEqual(showOf(b, "n64", T + 2).bar, {done: 120, total: 120});
  assert.equal(showOf(b, "n64", T + 2).line, "130 of 120 · last: a - b · {last-ago}", "an item cannot split the sentence");
  agentsApply(b, {id: "open", event: "progress", done: 4}, T);
  assert.deepEqual([showOf(b, "open", T).line, showOf(b, "open", T).bar], ["4 done · {last-ago}", undefined], "total unknown: no bar");
  for (const bad of [{done: -1, total: 3}, {done: 1.5, total: 3}, {done: "x", total: 3}, {done: 1, total: -2}, {total: 3}]) assert.throws(() => agentsApply(b, {id: "n64", event: "progress", ...bad}), {code: 400}, JSON.stringify(bad));
  agentsApply(b, {id: "n64", event: "done", report: "120 songs"}, T + 5);
  assert.deepEqual([showOf(b, "n64", T + 6).group, showOf(b, "n64", T + 6).bar], ["finished", undefined], "a finished row draws no bar");
});

test("progress: fresh progress keeps a row from going quiet (never 'May be stuck'); 30 minutes without it, even a hand-made row is quiet; a count wakes it", () => {
  const b = box(), T = 1_800_000_000_000, MIN = 60_000;
  agentsAuto(b, {event: "start", agentId: "ag1", agentType: "general-purpose"}, T);
  agentsSweep(b, T + 61_000);
  // the agent itself is silent (a long script), but the script counts every 10 minutes
  for (let m = 10; m <= 90; m += 10) { agentsApply(b, {id: "ag1", event: "progress", done: m / 10, total: 12, item: "song " + m / 10}, T + m * MIN); agentsSweep(b, T + (m + 9) * MIN); }
  const a = b.agents.find(x => x.id === "ag1");
  assert.equal(a.quietAt, undefined, "never quiet while it counts");
  assert.equal(b.agents.filter(x => x.id === "ag1").length, 1, "the count went to the automatic row, not a new one");
  assert.equal(showOf(b, "ag1", T + 99 * MIN).group, "working");
  assert.match(showOf(b, "ag1", T + 99 * MIN).line, /^9 of 12 · last: song 9/);
  agentsSweep(b, T + 90 * MIN + AGENT_QUIET_MS + 1);
  assert.deepEqual([showOf(b, "ag1", T + 121 * MIN).kind, showOf(b, "ag1", T + 121 * MIN).group], ["quiet", "working"], "30 minutes of nothing: quiet, the main session's to chase (#1784)");
  agentsApply(b, {id: "ag1", event: "progress", done: 10, total: 12}, T + 122 * MIN);
  assert.deepEqual([a.quietAt, showOf(b, "ag1", T + 122 * MIN).group], [undefined, "working"], "a count wakes it");

  agentsApply(b, {id: "script", event: "progress", done: 1, total: 5}, T);
  agentsSweep(b, T + AGENT_QUIET_MS + 1);
  assert.equal(showOf(b, "script", T + AGENT_QUIET_MS + 2).kind, "quiet", "a dead batch job does not read Working forever");
  agentsApply(b, {id: "plain", event: "status", text: "x"}, T);
  agentsSweep(b, T + 2 * AGENT_QUIET_MS);
  assert.equal(showOf(b, "plain", T + 2 * AGENT_QUIET_MS).kind, "working", "a hand-made row without a count is left as it was");
});

test("CLI: --agent-progress arguments", () => {
  assert.deepEqual(agentArgs(["--agent-progress", "n64", "37", "120", "Mario Kart 64 track 5"], "--agent-progress"), {id: "n64", event: "progress", done: 37, total: 120, item: "Mario Kart 64 track 5"});
  assert.deepEqual(agentArgs(["--agent-progress", "n64", "3", "--unit", "songs", "9"], "--agent-progress"), {id: "n64", event: "progress", done: 3, total: 9, unit: "songs"});
  assert.deepEqual(agentArgs(["--agent-progress", "n64", "3"], "--agent-progress"), {id: "n64", event: "progress", done: 3, total: 0});
  assert.throws(() => agentArgs(["--agent-progress", "n64", "three", "9"], "--agent-progress"));
  assert.throws(() => agentArgs(["--agent-progress", "n64"], "--agent-progress"));
});

test("bridge: progress — the CLI and POST /v1/agents {event: progress} both count; GET serves progress and show.bar; a tailnet POST is 403", async t => {
  const B = await startBridge(t);
  const r = await cli(B.port, "--agent-progress", "n64", "1", "120", "Super Mario 64 track 1", "--unit", "songs");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /agent n64: running, 1 of 120/);
  const p = await postLocal(B, "/v1/agents", {id: "n64", event: "progress", done: 37, total: 120, item: "Mario Kart 64 track 5", unit: "songs"});
  assert.equal(p.status, 200);
  const a = await rowOf(B, "n64");
  assert.deepEqual([a.progress.done, a.progress.total, a.progress.item, a.show.bar, a.show.line], [37, 120, "Mario Kart 64 track 5", {done: 37, total: 120}, "37 of 120 songs · last: Mario Kart 64 track 5 · {last-ago}"]);
  assert.equal((await postLocal(B, "/v1/agents", {id: "n64", event: "progress", done: -3})).status, 400);
  const far = await fetch(B.base + "/v1/agents", {method: "POST", headers: {"content-type": "application/json", "x-test-peer": "100.64.0.20"}, body: JSON.stringify({id: "n64", event: "progress", done: 99, total: 120})});
  assert.equal(far.status, 403);
  assert.equal((await rowOf(B, "n64")).progress.done, 37);
});

test("rank (#1836): Working rows rank 0 working with a recent step, 1 waiting (or gone still), 2 grey; a new rank holds 20 s before it is served; other groups carry none", () => {
  const T = 1_800_000_000_000, b = {last: 0, agents: [
    {id: "act", label: "a", state: "running", startedAt: T - 10 * 60_000, lastAt: T - 30_000, rev: 1},
    {id: "wait", label: "w", state: "waiting", startedAt: T - 9 * 60_000, lastAt: T - 30_000, rev: 2},
    {id: "still", label: "s", state: "running", startedAt: T - 8 * 60_000, lastAt: T - AGENT_ACTIVE_MS - 1, rev: 3},
    {id: "quiet", label: "q", state: "running", startedAt: T - 60 * 60_000, lastAt: T - 40 * 60_000, quietAt: T - 5 * 60_000, auto: true, rev: 4},
    {id: "q2", label: "n", state: "queued", startedAt: T, rev: 5},
  ]};
  b.last = 5;
  agentsSweep(b, T);
  const ranks = now => Object.fromEntries(agentsView(b, 0, now).agents.map(a => [a.id, a.show.rank]));
  assert.deepEqual(ranks(T), {act: 0, wait: 1, still: 1, quiet: 2, q2: undefined});
  assert.equal(agentsView(b, 0, T).agents[0].rk, undefined, "the hold's working field stays on the Mac");

  // "act" stops stepping: its raw rank is 1 at T+3m, but it is served 0 until that has held 20 s
  const t1 = T - 30_000 + AGENT_ACTIVE_MS + 1;
  agentsSweep(b, t1);
  assert.equal(ranks(t1).act, 0, "not moved at once");
  const rev = b.last;
  agentsSweep(b, t1 + AGENT_RANK_HOLD_MS - 1);
  assert.equal(ranks(t1 + AGENT_RANK_HOLD_MS - 1).act, 0, "19.999 s: still held");
  assert.equal(b.last, rev, "no rev while held");
  agentsSweep(b, t1 + AGENT_RANK_HOLD_MS);
  assert.equal(ranks(t1 + AGENT_RANK_HOLD_MS).act, 1, "20 s: moved");
  assert.deepEqual(agentsView(b, rev, t1 + AGENT_RANK_HOLD_MS).agents.map(a => a.id), ["act"], "the move bumps rev, so a ?since poll sees it");

  // a flicker shorter than the hold never moves the row
  const t2 = t1 + 60_000, a = b.agents.find(x => x.id === "act");
  a.lastAt = t2; agentsSweep(b, t2);
  a.lastAt = t2 - AGENT_ACTIVE_MS - 1; agentsSweep(b, t2 + 10_000);
  agentsSweep(b, t2 + 40_000);
  assert.equal(ranks(t2 + 40_000).act, 1, "back to its served rank inside 20 s: no move");

  // leaving Working drops the rank; coming back takes the tier at once
  a.state = "done"; a.endedAt = t2 + 50_000; agentsSweep(b, t2 + 50_000);
  assert.equal(a.rk, undefined);
});

// Pictures on a row (#1653, to-do #20): --agent-image uploads to the notes' image store, then puts {id, w, h, at} on the row.
const pngOf = (w, h) => {
  const crcT = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h, 0x80); for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
};

test("images: a picture goes on an existing row; the newest 12 kept, a repeat moves to the end; unknown row 404, no row made", () => {
  const b = {last: 0, agents: []};
  agentsApply(b, {id: "w", event: "start", label: "Wave"}, 1000);
  agentsApply(b, {id: "w", event: "image", image: {id: "img_a", w: 640, h: 480}}, 2000);
  let a = agentsView(b).agents.find(x => x.id === "w");
  assert.deepEqual(a.images, [{id: "img_a", w: 640, h: 480, at: 2000}]);
  for (let i = 0; i < 14; i++) agentsApply(b, {id: "w", event: "image", image: {id: "img_" + i, w: 1, h: 1}}, 3000 + i);
  agentsApply(b, {id: "w", event: "image", image: {id: "img_5", w: 1, h: 1}}, 9000);
  a = b.agents.find(x => x.id === "w");
  assert.equal(a.images.length, AGENT_IMAGES_MAX);
  assert.deepEqual([a.images[0].id, a.images.at(-1).id, a.images.filter(x => x.id === "img_5").length], ["img_2", "img_5", 1]);
  assert.throws(() => agentsApply(b, {id: "typo", event: "image", image: {id: "img_a", w: 1, h: 1}}), e => e.code === 404);
  assert.equal(b.agents.some(x => x.id === "typo"), false);
  assert.throws(() => agentsApply(b, {id: "w", event: "image", image: {id: "../x"}}), /image needs/);
});

test("CLI: --agent-image arguments", () => {
  assert.deepEqual(agentArgs(["--agent-image", "w", "a.png", "b.jpg"], "--agent-image"), {id: "w", event: "image", paths: ["a.png", "b.jpg"]});
  assert.throws(() => agentArgs(["--agent-image", "w"], "--agent-image"), /needs a picture/);
});

test("bridge: --agent-image uploads to the image store and the row serves {id, w, h}; GET /v1/images/<id> serves it; an unknown image id is 400, an unknown row 404", async t => {
  const B = await startBridge(t);
  const dir = tempDir(t, "nr-agent-img-");
  const f = path.join(dir, "shot.png"); writeFileSync(f, pngOf(40, 20));
  assert.equal((await cli(B.port, "--agent-start", "w", "--label", "Wave", "--model", "opus", "--brief", "b")).code, 0);
  const r = await cli(B.port, "--agent-image", "w", f, f);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /agent w: picture img_\S+ \(1 on the row\)\nagent w: picture img_\S+ \(2 on the row\)/);
  const a = await rowOf(B, "w");
  assert.equal(a.images.length, 2);
  assert.deepEqual([a.images[0].w, a.images[0].h], [40, 20]);
  const g = await fetch(B.base + "/v1/images/" + encodeURIComponent(a.images[0].id));
  assert.equal(g.status, 200); assert.equal(g.headers.get("content-type"), "image/png");
  assert.equal((await postLocal(B, "/v1/agents", {id: "w", event: "image", image: "img_nope"})).status, 400);
  assert.equal((await postLocal(B, "/v1/agents", {id: "nope", event: "image", image: a.images[0].id})).status, 404);
  const bad = await cli(B.port, "--agent-image", "nope", f);
  assert.equal(bad.code, 1); assert.match(bad.out, /could not add the picture to agent nope/);
});
