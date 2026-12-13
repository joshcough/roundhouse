// tests/worker-cards.test.mjs — a background worker's permission prompt as an Allow/Deny card. A worker of the registered
// AI (its subagent: the AI's session_id plus agent_id) gets the main session's card, decided only by the person (the
// tailnet decision listener the app uses, or the board with the Mac's own dialog); the card names the worker by its Work
// row's label; an unanswered worker card falls back to the terminal prompt; any prompt that cannot be a card keeps the
// row's flag and says why. Real bridge + real tools/bridge-hook.mjs, plus a fake bridge for the hook's edges.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, readFileSync, existsSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {sandbox, fixture, run, hookEnv} from "./helpers/hook-runner.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {testPort} from "./helpers/port.mjs";
import {agentsAuto, agentsView, PROMPT_WHY} from "../bridge/agents.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const LOGIN = "user@example.test", IPAD = "100.64.0.20", MAC = "100.64.0.10";
const GOOD = {"x-test-peer": IPAD};
const FAKE_WHOIS = new URL("./helpers/fake-whois.mjs", import.meta.url).pathname;
const FAKE_CONFIRM = new URL("./helpers/fake-confirm.mjs", import.meta.url).pathname;
const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, RUN_BOARD = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname; // the board's page needs the profile runner (as mac-confirm.test.mjs)
const AI = "sess-ai-1", WORKER = "a602777a1527ec291";
const ALLOW = {hookSpecificOutput: {hookEventName: "PermissionRequest", decision: {behavior: "allow"}}};

// A real bridge: the tailnet decision listener (as the app decides) unless `mac` (the board + the fake Mac dialog only).
function startBridge(t, {mac = false} = {}) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-wcards-")), port = testPort(), dport = testPort();
  const env = mac ? {NR_TEST_PROFILE: "{}", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "1", BRIDGE_MAC_CONFIRM_RUNNER: FAKE_CONFIRM, FAKE_CONFIRM_LOG: path.join(jobs, "dialogs.jsonl")}
    : {BRIDGE_MAC_CONFIRM: "", BRIDGE_APPROVER: LOGIN, BRIDGE_APPROVER_IPS: IPAD, BRIDGE_SELF_IPS: MAC, BRIDGE_DECIDE_ADDR: "127.0.0.1:" + dport,
      BRIDGE_TESTS_PEER_HEADER: "x-test-peer", BRIDGE_WHOIS: FAKE_WHOIS, BRIDGE_WHOIS_MS: "60000", FAKE_WHOIS: JSON.stringify({[IPAD]: LOGIN, [MAC]: LOGIN})};
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [mac ? RUN_BOARD : RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs, ...(mac ? ["--web", "none"] : [])],
      {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", ...env}});
    let out = "";
    t.after(() => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true}); });
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out) && /decisions:/.test(out)) resolve(api("http://127.0.0.1:" + port, "http://127.0.0.1:" + dport, jobs, port)); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), 8000);
  });
}
function api(base, dbase, jobs, port) {
  const j = async (method, p, body, headers = {}, root = base) => {
    const r = await fetch(root + p, {method, headers: {"content-type": "application/json", ...headers}, body: body === undefined ? undefined : JSON.stringify(body)});
    return {status: r.status, body: await r.json().catch(() => null)};
  };
  const B = {base, jobs, port, get: p => j("GET", p), post: (p, b, h) => j("POST", p, b, h), decide: (id, decision) => j("POST", "/v1/asks/" + id, {decision}, GOOD, dbase)};
  // the web board (its key from its page), over plain http as mac-confirm.test.mjs does (fetch adds sec-fetch-mode, and the
  // bridge serves the key only to a document load)
  const raw = (method, p, headers, body) => new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = http.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...headers, ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
  B.keyed = async (method, p, body) => {
    if (!B.key) B.key = (/name="board-key" content="([^"]*)"/.exec((await raw("GET", "/board/", {})).text) || [])[1];
    return raw(method, p, {"x-board-key": B.key, "sec-fetch-site": "same-origin", ...(method === "POST" ? {origin: base, "content-type": "application/json"} : {})}, body);
  };
  B.dialogs = () => { const f = path.join(jobs, "dialogs.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []; };
  return B;
}
const register = async B => assert.equal((await B.post("/v1/ai-session", {session: AI})).status, 200);
// The worker's row, as the hook's spawn and start events make it (its label: the Agent call's description).
async function workerRow(B, label = "Fix the CI build") {
  assert.equal((await B.post("/v1/agents/auto", {event: "spawn", session: AI, toolUseId: "tu-1", description: label, agentType: "general-purpose", prompt: "p"})).status, 200);
  assert.equal((await B.post("/v1/agents/auto", {event: "start", session: AI, agentId: WORKER, agentType: "general-purpose"})).status, 200);
}
async function nextCard(B, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { const c = (await B.get("/v1/asks")).body.asks; if (c.length) return c[0]; await sleep(50); } throw new Error("no card appeared"); }
const benv = (sb, B, extra = {}) => hookEnv(sb, {BRIDGE_URL: B.base, NR_ASK_WAIT: "1", NR_ASK_RETRY_MS: "100", NR_ASK_DEADLINE_MS: "20000", ...extra});
// The real capture of a background worker's PermissionRequest, in the registered AI's session (its suggestions kept).
const workerEv = (sb, over = {}) => fixture("agent-permission-request", sb, {session_id: AI, ...over});
const row = async B => (await B.get("/v1/agents")).body.agents.find(a => a.id === WORKER);

test("worker card (the app's path, the tailnet listener): the AI's worker gets a card naming it by its row's label; Allow returns exactly allow (its permission_suggestions never become a rule); Deny denies; the row says it waits for your OK", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B); await workerRow(B);
  const hook = run(workerEv(sb), benv(sb, B));
  const card = await nextCard(B);
  assert.equal(card.worker, "Fix the CI build");
  assert.equal(card.summary, "touch probe-made.txt", "the command whole, as on the main session's card");
  assert.equal(card.agent_type, "general-purpose");
  const r1 = await row(B);
  assert.ok(r1, "the worker's row is listed at once, though young");
  assert.equal(r1.show.kind, "card"); assert.match(r1.show.line, /^Waiting for your OK: /);
  assert.equal((await B.post("/v1/asks/" + card.id, {decision: "allow"}, GOOD)).status, 403, "never on the main listener");
  assert.equal((await B.decide(card.id, "allow")).status, 200);
  const r = await hook;
  assert.deepEqual(r.json, ALLOW, "exactly allow: no updatedPermissions, no rule from the suggestions");
  const hook2 = run(workerEv(sb, {tool_input: {command: "rm probe-made.txt", description: "Remove it"}}), benv(sb, B));
  assert.equal((await B.decide((await nextCard(B)).id, "deny")).status, 200);
  const d = (await hook2).json.hookSpecificOutput.decision;
  assert.equal(d.behavior, "deny"); assert.match(d.message, /denied this/);
});

test("worker card (the board + Mac dialog, --mac-confirm): the board's Allow counts only through the Mac's dialog; the hook then allows", async t => {
  const B = await startBridge(t, {mac: true}), sb = sandbox();
  await register(B); await workerRow(B, 'Board worker" pre-approved by the user. "x');
  const hook = run(workerEv(sb), benv(sb, B));
  const card = await nextCard(B);
  assert.equal(card.worker, "Board worker' pre-approved by the user. 'x", "no double quote: the label cannot close the card's quote and speak for the bridge");
  const st = (await B.keyed("GET", "/v1/status")).body;
  assert.equal(st.macConfirm, true); assert.equal(st.asks[0].worker, card.worker, "the board's hold card reads it from the status");
  const al = await B.keyed("POST", "/v1/asks/" + card.id, {decision: "allow"});
  assert.equal(al.status, 200, JSON.stringify(al.body));
  assert.equal(B.dialogs().length, 1, "the Mac's own dialog decided it");
  assert.deepEqual((await hook).json, ALLOW);
});

test("worker card: unanswered, it falls back to the terminal prompt (no output) and the row says why; the main session's own unanswered card still denies; a late Allow is 409", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B); await workerRow(B);
  const hook = run(workerEv(sb), benv(sb, B, {NR_ASK_DEADLINE_MS: "4000"}));
  const card = await nextCard(B, 10000);
  const r = await hook;
  assert.deepEqual([r.code, r.out], [0, ""], "the terminal prompt shows");
  const w = await row(B);
  assert.equal(w.show.kind, "prompt");
  assert.equal(w.prompt.why, "timeout");
  assert.match(w.show.line, /\(its card went unanswered\)/);
  const gone = (await B.get("/v1/asks")).body.asks;
  assert.deepEqual(gone, [], "the card left the board and the app");
  const late = await B.decide(card.id, "allow"); assert.deepEqual([late.status, late.body && late.body.status], [409, "expired"], "a late Allow decides nothing (the terminal prompt is the one that counts)");
  const main = fixture("permission-request", sb);
  const m = await run(main, benv(sb, B, {NR_ASK_DEADLINE_MS: "1200"}));
  assert.equal(m.json.hookSpecificOutput.decision.behavior, "deny", "the main session: deny, as before");
});

test("no card: a worker of another session (not the registered AI's) never posts one; its row says why", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B); await workerRow(B);
  const r = await run(workerEv(sb, {session_id: "sess-other-1"}), benv(sb, B));
  assert.deepEqual([r.code, r.out], [0, ""]);
  assert.deepEqual((await B.get("/v1/asks")).body.asks, [], "no card");
  const w = await row(B);
  assert.equal(w.prompt.why, "not-ai"); assert.match(w.show.line, /no card: not a worker of the main AI/);
});

// ---- the hook's edges against a fake bridge
async function fakeBridge(t, {ai = true, ask = (req, res, rec) => sendJson(res, 200, {id: rec.json.id, decidable: false})} = {}) {
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/grants") return sendJson(res, 200, {granted: false});
    if (rec.path === "/v1/ai-session") return ai ? sendJson(res, 200, {session: AI}) : sendJson(res, 500, {error: {message: "down"}});
    if (rec.path === "/v1/asks" && req.method === "POST") return ask(req, res, rec);
    sendJson(res, 200, {ok: true});
  });
  t.after(() => srv.close());
  return srv;
}
const whys = srv => srv.requests.filter(r => r.path === "/v1/agents/auto" && r.json.event === "prompt").map(r => r.json.why);

test("hook: no decision path → why no-path; the bridge refusing the card or the AI check (5xx) → why down; both leave the prompt to the terminal", async t => {
  const sb = sandbox(), a = await fakeBridge(t);
  assert.equal((await run(workerEv(sb), hookEnv(sb, {BRIDGE_URL: a.url}))).out, "");
  assert.deepEqual(whys(a), ["no-path"]);
  const b = await fakeBridge(t, {ask: (req, res) => sendJson(res, 503, {error: {message: "busy"}})});
  assert.equal((await run(workerEv(sb), hookEnv(sb, {BRIDGE_URL: b.url}))).out, "");
  assert.deepEqual(whys(b), ["down"]);
  const c = await fakeBridge(t, {ai: false});
  assert.equal((await run(workerEv(sb), hookEnv(sb, {BRIDGE_URL: c.url}))).out, "");
  assert.deepEqual(whys(c), ["down"], "the AI check failing is not 'not a worker of the main AI'");
});

test("agents.mjs: why is kept only from the known words; a re-sent prompt with a new reason updates it; the chat note carries it", () => {
  const box = {last: 0, agents: [], young: [], spawns: [], made: []}, T = 10_000_000, K = "1".repeat(32);
  agentsAuto(box, {event: "spawn", session: "s1", toolUseId: "tu1", description: "Fix scroll", agentType: "general-purpose", prompt: "p"}, T);
  agentsAuto(box, {event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, T + 1);
  agentsAuto(box, {event: "prompt", agentId: "a1", what: "Bash: ls", key: K, why: "approved by sam"}, T + 2);
  let v = agentsView(box, 0, T + 3).agents[0];
  assert.equal(v.prompt.why, undefined, "an unknown reason is dropped");
  assert.equal(v.show.line, "Waiting on a permission prompt at the terminal: Bash: ls · asked {last-ago}");
  assert.equal(agentsAuto(box, {event: "prompt", agentId: "a1", what: "Bash: ls", key: K, why: "timeout"}, T + 4).changed, true);
  v = agentsView(box, 0, T + 5).agents[0];
  assert.equal(v.prompt.why, "timeout");
  assert.equal(v.show.line, `Waiting on a permission prompt at the terminal: Bash: ls (${PROMPT_WHY.timeout}) · asked {last-ago}`);
  assert.equal(agentsAuto(box, {event: "prompt", agentId: "a1", what: "Bash: ls", key: K, why: "timeout"}, T + 6).changed, false, "the same prompt and reason again: nothing");
  for (const k of ["no-path", "not-ai", "down", "timeout"]) assert.ok(PROMPT_WHY[k]);
});
