// tests/asks.test.mjs — the bridge's /v1/asks permission cards and /v1/grants (#644 Phase 3), against a real
// bridge process, plus the real bridge-hook.mjs talking to it end to end. Hook inputs are the synthetic
// fixtures (synthetic until Phase 0 capture). Long-polls use wait=1, never the full 25 s.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {sandbox, fixture, run, hookEnv, liveFree} from "./helpers/hook-runner.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {inputHash} from "../tools/call-hash.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const LOGIN = "user@example.test", IPAD = "100.64.0.20", IPAD2 = "100.64.0.21", MAC = "100.64.0.10";
const PEER = ip => ({"x-test-peer": ip}), GOOD = PEER(IPAD); // the test bridge reads the decision peer from this header (BRIDGE_TESTS_PEER_HEADER)
const FAKE_WHOIS = new URL("./helpers/fake-whois.mjs", import.meta.url).pathname;

function startBridge(t, env = {}) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-asks-")), port = testPort(), dport = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--no-claude", "--port", String(port), "--jobs-dir", jobs],
      {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_APPROVER: LOGIN, BRIDGE_APPROVER_IPS: IPAD + "," + IPAD2, BRIDGE_SELF_IPS: MAC,
        BRIDGE_DECIDE_ADDR: "127.0.0.1:" + dport, BRIDGE_TESTS_PEER_HEADER: "x-test-peer", BRIDGE_WHOIS: FAKE_WHOIS, BRIDGE_WHOIS_MS: "60000", FAKE_WHOIS: JSON.stringify({[IPAD]: LOGIN, [IPAD2]: "mallory@example.test", [MAC]: LOGIN}), ...env}});
    let out = ""; const done = () => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true, maxRetries: 10}); };
    t.after(done);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out) && /decisions:/.test(out)) resolve(api("http://127.0.0.1:" + port, "http://127.0.0.1:" + dport, jobs)); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
function api(base, dbase, jobs) {
  const j = async (method, p, body, headers = {}, root = base) => {
    const r = await fetch(root + p, {method, headers: {"content-type": "application/json", ...headers}, body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body))});
    return {status: r.status, body: await r.json().catch(() => null)};
  };
  return {base, dbase, jobs, get: (p, h) => j("GET", p, undefined, h), post: (p, b, h) => j("POST", p, b, h), decidePost: (p, b, h) => j("POST", p, b, h, dbase), decideGet: (p, h) => j("GET", p, undefined, h, dbase)};
}
// A blocked card carries the call's input; the bridge hashes it itself (call-hash.mjs), so the test's hash is that one.
const ask = (over = {}) => { const o = {id: "ask-" + Math.random().toString(36).slice(2, 12), kind: "permission", session: "sess-ai-1", tool: "Bash", summary: "gh pr merge 12", detail: "merge", repo: "guitar", agent_type: "builder", app: "guitar", hash: "h".repeat(64), ...over}; if (o.kind === "blocked") { o.input = over.input || {command: o.summary}; o.hash = inputHash(o.input); } return o; };
const decide = (B, id, decision, headers = GOOD, extra = {}) => B.decidePost("/v1/asks/" + id, {decision, ...extra}, headers);

test("asks: POST opens a card once (the same id again is not a second card); status lists it for every app; GET answers; unknown is 404", async t => {
  const B = await startBridge(t), a = ask();
  const r = await B.post("/v1/asks", a);
  assert.equal(r.status, 200); assert.deepEqual(r.body, {id: a.id, status: "open", decision: null, decidable: true}, "today's reply plus decidable (work-ready plan A1)");
  const again = await B.post("/v1/asks", a);
  assert.equal(again.status, 200); assert.equal(again.body.decidable, true);
  assert.equal((await B.get("/v1/status")).body.decisions, "tailnet");
  const cards = (await B.get("/v1/status?app=tuner")).body.asks;
  assert.equal(cards.length, 1, "one card, shown whichever app asks");
  assert.deepEqual(Object.keys(cards[0]).sort(), ["agent_type", "allow", "app", "blurb", "createdAt", "deny", "detail", "expiresAt", "head", "id", "kind", "reason", "reasonLabel", "repo", "summary", "tool", "what"]); // head, allow, deny, reasonLabel: the card's words, decided by the bridge (#71)
  assert.equal(cards[0].summary, "gh pr merge 12"); assert.equal(cards[0].detail, "merge"); assert.equal(cards[0].blurb, "merge", "the plain-words line leads the card");
  assert.deepEqual((await B.get("/v1/asks")).body.asks.map(c => c.id), [a.id]);
  assert.deepEqual((await B.get("/v1/asks/" + a.id)).body, {id: a.id, status: "open", decision: null});
  assert.equal((await B.get("/v1/asks/nope-nope-nope")).status, 404);
  for (const bad of [{...a, id: "x"}, {...a, kind: "other"}, "not json"]) assert.equal((await B.post("/v1/asks", bad)).status, 400);
});

test("asks: a decision is taken only on the decision listener, from an approved tailnet peer that is not the Mac and whose whois login is the approver -- else 403 and the card stays open", async t => {
  const B = await startBridge(t), a = ask();
  await B.post("/v1/asks", a);
  // the 127.0.0.1 listener (what the AI and the ts.net proxy reach): never, whatever the headers claim
  for (const h of [{}, {"tailscale-user-login": LOGIN, "x-forwarded-for": IPAD}, GOOD]) {
    const r = await B.post("/v1/asks/" + a.id, {decision: "allow"}, h);
    assert.equal(r.status, 403, JSON.stringify(h)); assert.match(r.body.error.message, /decision listener/);
  }
  // the decision listener: the socket's peer decides, not a header
  const refusals = [
    [{}, /Mac itself/], // a plain local curl: the peer is this machine
    [PEER(MAC), /Mac itself/],
    [PEER("127.0.0.1"), /Mac itself/],
    [PEER(`${MAC}:5555`), /Mac itself/],
    [{"tailscale-user-login": LOGIN, "x-forwarded-for": IPAD}, /Mac itself/], // forged serve headers mean nothing here either
    [PEER("100.64.0.99"), /approved device/], // another tailnet device
    [PEER(IPAD2), /tailnet login/], // an approved address whose whois answers someone else
  ];
  for (const [h, re] of refusals) { const r = await decide(B, a.id, "allow", h); assert.equal(r.status, 403, JSON.stringify(h)); assert.match(r.body.error.message, re, JSON.stringify(h)); }
  assert.equal((await B.get("/v1/asks/" + a.id)).body.status, "open");
  assert.equal((await B.get("/v1/grants?session=s&tool=Bash&hash=h")).body.granted, false);
  assert.equal((await B.decideGet("/v1/status")).status, 404, "the decision listener serves nothing but the decision");
  assert.equal((await B.decidePost("/v1/asks", ask())).status, 404);
  assert.equal((await B.decideGet("/v1/asks/" + a.id)).status, 404);
  // the iPad works, its address spelled either way
  const ok = await decide(B, a.id, "allow", PEER(`[${IPAD}]`));
  assert.equal(ok.status, 200); assert.deepEqual(ok.body, {id: a.id, status: "allowed", decision: "allow"});
});

test("asks: fail closed -- no approver, no decision listener, or a whois that is missing or fails all refuse; an empty BRIDGE_WHOIS skips the lookup", async t => {
  const noApprover = await startBridge(t, {BRIDGE_APPROVER: "", BRIDGE_APPROVER_IPS: ""}), a = ask();
  await noApprover.post("/v1/asks", a);
  assert.match((await decide(noApprover, a.id, "allow")).body.error.message, /not set up/);
  assert.equal((await noApprover.get("/v1/asks/" + a.id)).body.status, "open");
  const noListener = await startBridge(t, {BRIDGE_DECIDE_ADDR: ""});
  await noListener.post("/v1/asks", a);
  assert.equal((await noListener.post("/v1/asks/" + a.id, {decision: "allow"}, GOOD)).status, 403);
  await assert.rejects(decide(noListener, a.id, "allow"), "nothing listens on the decision port");
  const noWhois = await startBridge(t, {BRIDGE_WHOIS: "/nonexistent/tailscale"});
  await noWhois.post("/v1/asks", a);
  assert.match((await decide(noWhois, a.id, "allow")).body.error.message, /tailnet login/);
  const badWhois = await startBridge(t, {FAKE_WHOIS: "{}"});
  await badWhois.post("/v1/asks", a);
  assert.match((await decide(badWhois, a.id, "allow")).body.error.message, /tailnet login/);
  const skip = await startBridge(t, {BRIDGE_WHOIS: ""});
  await skip.post("/v1/asks", a);
  assert.equal((await decide(skip, a.id, "allow")).status, 200);
  assert.equal((await decide(skip, a.id, "allow", PEER(MAC))).status, 403, "the Mac is still refused without whois");
});

test("asks: first decision wins (a second is 409); anything but exactly 'allow' is a deny; bad JSON is 400 and leaves the card open", async t => {
  const B = await startBridge(t);
  const a = ask(), b = ask(), c = ask(), d = ask();
  for (const x of [a, b, c, d]) await B.post("/v1/asks", x);
  assert.equal((await decide(B, a.id, "allow")).body.decision, "allow");
  const again = await decide(B, a.id, "deny");
  assert.equal(again.status, 409); assert.equal((await B.get("/v1/asks/" + a.id)).body.decision, "allow", "the first answer stands");
  assert.equal((await decide(B, b.id, "deny")).body.status, "denied");
  for (const v of ["maybe", "ALLOW", true, null, 1]) { const x = ask(); await B.post("/v1/asks", x); const r = await decide(B, x.id, v); assert.deepEqual([r.status, r.body.decision, r.body.status], [200, "deny", "denied"], String(v)); }
  assert.equal((await B.decidePost("/v1/asks/" + c.id, "{not json", GOOD)).status, 400);
  assert.equal((await B.get("/v1/asks/" + c.id)).body.status, "open");
  assert.equal((await decide(B, "no-such-ask-id", "allow")).status, 404);
  assert.equal((await decide(B, d.id, "allow")).status, 200);
  await decide(B, c.id, "deny");
  assert.deepEqual((await B.get("/v1/status")).body.asks, [], "decided cards leave the status list");
});

// The parked polls ask for the longest wait (25 s), so "woken early" is told from "timed out" with 5 s to spare even on
// a loaded runner; the lower bound (it did wait about the second it was asked to) cannot be hurt by load.
const PARK_S = 25, WOKEN_MS = 20000;
test("asks: GET ?wait=1 returns 'open' after about a second; a parked poll wakes at once on a decision; an expiry wakes it as 'expired'", async t => {
  const B = await startBridge(t), a = ask();
  await B.post("/v1/asks", a);
  let t0 = Date.now();
  assert.equal((await B.get("/v1/asks/" + a.id + "?wait=1")).body.status, "open");
  assert.ok(Date.now() - t0 >= 900 && Date.now() - t0 < WOKEN_MS, "waited ~1 s, not the longest wait: " + (Date.now() - t0));
  const parked = B.get("/v1/asks/" + a.id + "?wait=" + PARK_S); t0 = Date.now();
  await sleep(300);
  await decide(B, a.id, "allow");
  const r = await parked;
  assert.equal(r.body.decision, "allow"); assert.ok(Date.now() - t0 < WOKEN_MS, "woken by the decision, not the 25 s wait: " + (Date.now() - t0));
  const e = ask({expiresAt: Date.now() + 400}); await B.post("/v1/asks", e);
  t0 = Date.now();
  const ex = await B.get("/v1/asks/" + e.id + "?wait=" + PARK_S);
  assert.deepEqual([ex.body.status, ex.body.decision], ["expired", null]); assert.ok(Date.now() - t0 < WOKEN_MS, "woken by the expiry: " + (Date.now() - t0));
});

test("asks: a late allow (after expiry) is 409 and creates no grant and no GRANT row", async t => {
  const B = await startBridge(t), a = ask({kind: "blocked", expiresAt: Date.now() + 300});
  await B.post("/v1/asks", a);
  await sleep(600);
  const r = await decide(B, a.id, "allow");
  assert.equal(r.status, 409); assert.equal(r.body.status, "expired");
  assert.equal((await B.get(`/v1/grants?session=${a.session}&tool=Bash&hash=${a.hash}`)).body.granted, false);
  assert.deepEqual((await B.get("/v1/terminal?app=guitar&since=0")).body.msgs, []);
  assert.deepEqual((await B.get("/v1/inbox?app=guitar")).body.notes.filter(n => /the user/.test(n.text)), []);
});

test("grants: allowing a blocked card makes a grant for that session+tool+input hash only, consumed once, gone after expiry; a permission card makes none", async t => {
  const B = await startBridge(t, {BRIDGE_GRANT_MS: "700"});
  const a = ask({kind: "blocked", summary: "rm -rf build/"});
  await B.post("/v1/asks", a);
  const q = (o = {}) => new URLSearchParams({session: a.session, tool: a.tool, hash: a.hash, ...o}).toString();
  assert.equal((await B.get("/v1/grants?" + q())).body.granted, false, "no grant before the user decides");
  await decide(B, a.id, "allow", GOOD, {app: "tuner"});
  for (const wrong of [{session: "other"}, {tool: "Write"}, {hash: "z".repeat(64)}, {hash: ""}]) assert.equal((await B.get("/v1/grants?" + q(wrong))).body.granted, false, JSON.stringify(wrong));
  assert.equal((await B.get("/v1/grants?" + q({peek: "1"}))).body.granted, true, "peek does not consume");
  assert.equal((await B.get("/v1/grants?" + q())).body.granted, true);
  assert.equal((await B.get("/v1/grants?" + q())).body.granted, false, "exactly once");
  // the grant row for the watcher, in the app he tapped in, plus the note there
  const rows = (await B.get("/v1/terminal?app=tuner&since=0")).body.msgs;
  assert.equal(rows.length, 1); assert.equal(rows[0].kind, "grant"); assert.equal(rows[0].ask, a.id, "the grant row names the ask it came from"); assert.match(rows[0].text, /The user allowed this on the iPad: rm -rf build\/\. Retry it exactly as before\./);
  assert.match((await B.get("/v1/inbox?app=tuner")).body.notes.pop().text, /^The user allowed: Bash rm -rf build\//);
  assert.equal((await B.get("/v1/terminal?app=guitar&since=0")).body.msgs.length, 0, "not queued for the card's own app when he tapped elsewhere");
  // expiry
  const b = ask({kind: "blocked", hash: "e".repeat(64)});
  await B.post("/v1/asks", b); await decide(B, b.id, "allow");
  await sleep(900);
  assert.equal((await B.get(`/v1/grants?session=${b.session}&tool=Bash&hash=${b.hash}`)).body.granted, false, "expired");
  // a plain permission card is answered through the waiting hook, never a grant
  const p = ask({hash: "p".repeat(64)});
  await B.post("/v1/asks", p); await decide(B, p.id, "allow");
  assert.equal((await B.get(`/v1/grants?session=${p.session}&tool=Bash&hash=${p.hash}`)).body.granted, false);
  // "Leave it" on a blocked card: no grant, a note
  const c = ask({kind: "blocked", summary: "gh pr merge 13"}); // another call: the same one allowed before would be refused again, never carded (to-do #704)
  await B.post("/v1/asks", c); await decide(B, c.id, "deny");
  assert.equal((await B.get(`/v1/grants?session=${c.session}&tool=Bash&hash=${c.hash}`)).body.granted, false);
  assert.match((await B.get("/v1/inbox?app=guitar")).body.notes.pop().text, /^The user left blocked: Bash/);
});

test("asks: decisions are logged to asks.jsonl and nothing about grants is written to a file", async t => {
  const B = await startBridge(t), a = ask({kind: "blocked"});
  await B.post("/v1/asks", a); await decide(B, a.id, "allow"); await decide(B, a.id, "allow", {});
  const dir = path.join(B.jobs, "state"), log = readFileSync(path.join(dir, "asks.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(log.map(l => l.ev), ["ask", "decision", "refused"]);
  const row = (await B.get("/v1/terminal?app=guitar&since=0")).body.msgs.find(m => m.kind === "grant");
  assert.deepEqual([log[1].id, log[1].row], [a.id, row.id], "the decision record names the GRANT row it wrote");
  assert.equal((await B.get("/v1/asks/" + a.id)).body.status, "allowed", "the main session can confirm a GRANT line");
  assert.equal(existsSync(path.join(dir, "grants.json")), false);
});

test("asks: the decision listener refuses a browser (Origin / Sec-Fetch-Site) and a body that is not application/json (review F2); the card stays open, no grant, no GRANT row", async t => {
  const B = await startBridge(t), a = ask({kind: "blocked"});
  await B.post("/v1/asks", a);
  const raw = (headers, body = JSON.stringify({decision: "allow"})) => fetch(B.dbase + "/v1/asks/" + a.id, {method: "POST", headers: {...GOOD, ...headers}, body})
    .then(async r => ({status: r.status, body: await r.json().catch(() => null)}));
  for (const [h, code] of [[{"content-type": "application/json", origin: "http://192.168.1.9:8000"}, 403], [{"content-type": "application/json", "sec-fetch-site": "cross-site"}, 403],
    [{"content-type": "text/plain;charset=UTF-8"}, 415], [{}, 415]]) assert.equal((await raw(h)).status, code, JSON.stringify(h));
  assert.equal((await B.get("/v1/asks/" + a.id)).body.status, "open");
  assert.equal((await B.get(`/v1/grants?session=${a.session}&tool=Bash&hash=${a.hash}`)).body.granted, false);
  assert.equal((await B.get("/v1/terminal?app=guitar&since=0")).body.msgs.length, 0);
  assert.equal((await raw({"content-type": "application/json"})).status, 200, "the apps' request still decides");
});

// ---------------------------------------------------------------- the real hook against the real bridge
async function register(B, id = "sess-ai-1") { assert.equal((await B.post("/v1/ai-session", {session: id})).status, 200); }
async function nextCard(B, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { const c = (await B.get("/v1/asks")).body.asks; if (c.length) return c[0]; await sleep(50); } throw new Error("no card appeared"); }
const benv = (sb, B, extra = {}) => hookEnv(sb, {BRIDGE_URL: B.base, NR_ASK_WAIT: "1", NR_ASK_RETRY_MS: "100", NR_ASK_DEADLINE_MS: "20000", ...extra});

test("end to end: PermissionRequest hook + bridge -- Allow prints allow JSON, Deny prints deny JSON, the Mac's own forwarded address cannot decide", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B);
  const hook = run(fixture("permission-request", sb), benv(sb, B));
  const card = await nextCard(B);
  assert.equal(card.summary, "gh pr merge 12"); assert.equal(card.kind, "permission");
  assert.equal((await decide(B, card.id, "allow", PEER(MAC))).status, 403);
  assert.equal((await B.post("/v1/asks/" + card.id, {decision: "allow"}, {"tailscale-user-login": LOGIN, "x-forwarded-for": IPAD})).status, 403, "the ts.net proxy path with genuine-looking headers");
  assert.equal((await decide(B, card.id, "allow", GOOD, {app: "guitar"})).status, 200);
  const r = await hook;
  assert.deepEqual(r.json, {hookSpecificOutput: {hookEventName: "PermissionRequest", decision: {behavior: "allow"}}});
  const hook2 = run(fixture("permission-request", sb), benv(sb, B));
  await decide(B, (await nextCard(B)).id, "deny");
  const d = (await hook2).json.hookSpecificOutput.decision;
  assert.equal(d.behavior, "deny"); assert.match(d.message, /The user denied/);
});

test("end to end: a card that nobody answers expires on the bridge and the hook denies; an unregistered session never makes a card", async t => {
  const B = await startBridge(t), sb = sandbox();
  assert.equal((await run(fixture("permission-request", sb), benv(sb, B))).out, "", "no AI registered: normal prompt");
  assert.deepEqual((await B.get("/v1/asks")).body.asks, []);
  await register(B);
  const d = (await run(fixture("permission-request", sb), benv(sb, B, {NR_ASK_DEADLINE_MS: "1500"}))).json.hookSpecificOutput.decision;
  assert.equal(d.behavior, "deny"); assert.match(d.message, /within 10 min/);
  await sleep(300);
  assert.deepEqual((await B.get("/v1/asks")).body.asks, [], "the expired card is gone from status");
});

test("end to end: auto-mode block -> blocked card -> Allow -> GRANT row for the watcher -> the retry passes PreToolUse exactly once, and only for the same input", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B);
  const denied = await run(fixture("permission-denied", sb), benv(sb, B));
  assert.equal(denied.code, 0); assert.equal(denied.out, "");
  const card = await nextCard(B);
  assert.equal(card.kind, "blocked"); assert.equal(card.detail, "[Destructive] auto mode blocked rm -rf");
  const retry = over => run(fixture("pre-tool-use-bash", sb, over), benv(sb, B));
  const same = {tool_input: {command: "rm -rf build/", description: "clean"}};
  assert.equal((await retry(same)).out, "", "no grant yet");
  await decide(B, card.id, "allow", GOOD, {app: "guitar"});
  const row = (await B.get("/v1/terminal?app=guitar&since=0")).body.msgs[0];
  assert.equal(row.kind, "grant"); assert.match(row.text, /rm -rf build\//);
  assert.equal(
    (await retry({tool_input: {command: "rm -rf build/ other", description: "clean"}})).out, "", "a different command is not covered");
  const ok = await retry(same);
  assert.equal(ok.json.hookSpecificOutput.permissionDecision, "allow");
  assert.equal((await retry(same)).out, "", "one time only");
});

test("end to end: the hook cannot be used to approve itself -- the text guard denies the call, and the bridge would refuse it anyway", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B);
  for (const url of [B.base, B.dbase, "https://my-mac.tail1234.ts.net/claude"]) {
    const r = await run(fixture("pre-tool-use-bash", sb, {tool_input: {command: `curl -X POST ${url}/v1/asks/abc -H 'X-Test-Peer: ${IPAD}' -d '{"decision":"allow"}'`}}), benv(sb, B));
    assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny", url);
  }
});

// ---------------------------------------------------------------- cards whose asker stopped (#1316/#1317/#1321)
test("gone: a permission card nobody polls closes as gone (its hook died); a decision on it is 409 'already finished', on an unknown id 404 status gone", async t => {
  const B = await startBridge(t, {BRIDGE_ASK_STALE_MS: "300"}), a = ask(), live = ask();
  await B.post("/v1/asks", a); await B.post("/v1/asks", live);
  const end = Date.now() + 1500; // keep `live` polled like a waiting hook
  while (Date.now() < end) { await B.get("/v1/asks/" + live.id + "?wait=1"); }
  assert.deepEqual((await B.get("/v1/asks")).body.asks.map(c => c.id), [live.id], "the unpolled card left the list; the polled one stays");
  assert.deepEqual((await B.get("/v1/asks/" + a.id)).body, {id: a.id, status: "gone", decision: null});
  const r = await decide(B, a.id, "allow");
  assert.equal(r.status, 409); assert.equal(r.body.status, "gone"); assert.match(r.body.error.message, /already finished/);
  const u = await decide(B, "no-such-ask-123", "allow");
  assert.equal(u.status, 404); assert.equal(u.body.status, "gone");
  const log = readFileSync(path.join(B.jobs, "state", "asks.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.ok(log.some(l => l.ev === "gone" && l.id === a.id)); assert.ok(log.some(l => l.ev === "late" && l.id === a.id));
});

test("gone: a hook that hangs up mid long-poll closes its permission card at once", async t => {
  const B = await startBridge(t), a = ask();
  await B.post("/v1/asks", a);
  const ac = new AbortController();
  const p = fetch(B.base + "/v1/asks/" + a.id + "?wait=20", {signal: ac.signal}).catch(() => null);
  await sleep(200); ac.abort(); await p; await sleep(200);
  assert.equal((await B.get("/v1/asks/" + a.id)).body.status, "gone");
  assert.deepEqual((await B.get("/v1/asks")).body.asks, []);
});

test("gone: /v1/asks-gone closes only that agent's open permission cards (SubagentStop; a blocked card stays, review R6), or the whole session's (SessionEnd, none on /clear); never grants", async t => {
  const B = await startBridge(t);
  const mine = ask({kind: "permission", agent_id: "agent-a"}), myBlocked = ask({kind: "blocked", agent_id: "agent-a"}), other = ask({kind: "blocked", agent_id: "agent-b"}), main = ask({kind: "blocked"}), elsewhere = ask({kind: "blocked", session: "sess-other"});
  for (const c of [mine, myBlocked, other, main, elsewhere]) await B.post("/v1/asks", c);
  assert.equal((await B.post("/v1/asks-gone", {})).status, 400);
  assert.deepEqual((await B.post("/v1/asks-gone", {session: "sess-ai-1", agent_id: "agent-a"})).body, {closed: [mine.id]}, "only its permission card");
  assert.deepEqual((await B.get("/v1/asks")).body.asks.map(c => c.id).sort(), [myBlocked.id, other.id, main.id, elsewhere.id].sort(), "its blocked card waits for the user's Allow");
  assert.deepEqual((await B.post("/v1/asks-gone", {session: "sess-ai-1", reason: "clear"})).body, {closed: []}, "SessionEnd from /clear closes nothing");
  assert.deepEqual((await B.post("/v1/asks-gone", {session: "sess-ai-1", reason: "logout"})).body.closed.sort(), [myBlocked.id, other.id, main.id].sort());
  assert.deepEqual((await B.get("/v1/asks")).body.asks.map(c => c.id), [elsewhere.id]);
  assert.equal((await B.get(`/v1/grants?session=sess-ai-1&tool=Bash&hash=${mine.hash}`)).body.granted, false);
  assert.equal((await B.decidePost("/v1/asks-gone", {session: "sess-other"})).status, 404, "not on the decision listener");
});

test("end to end: SubagentStop leaves a subagent's blocked card open (the user's Allow still grants, review R6); SessionEnd closes it, SessionEnd from /clear does not", async t => {
  const B = await startBridge(t), sb = sandbox();
  await register(B);
  await run(fixture("permission-denied", sb, {agent_id: "agent-x", agent_type: "general-purpose"}), benv(sb, B));
  const card = await nextCard(B);
  const stop = await run(fixture("permission-denied", sb, {hook_event_name: "SubagentStop", agent_id: "agent-x"}), benv(sb, B));
  assert.deepEqual([stop.code, stop.out], [0, ""]);
  assert.equal((await B.get("/v1/asks")).body.asks.length, 1, "its own agent stopping leaves a blocked card");
  await run(fixture("permission-denied", sb, {hook_event_name: "SessionEnd", reason: "clear"}), benv(sb, B));
  assert.equal((await B.get("/v1/asks")).body.asks.length, 1, "/clear closes nothing");
  await run(fixture("permission-denied", sb, {hook_event_name: "SessionEnd", reason: "prompt_input_exit"}), benv(sb, B));
  assert.deepEqual((await B.get("/v1/asks")).body.asks, []);
  assert.equal((await B.get("/v1/asks/" + card.id)).body.status, "gone");
});

test("asks: a blocked card keeps what (the tool's description) apart from reason, and the blurb is what", async t => {
  const B = await startBridge(t);
  await B.post("/v1/asks", ask({kind: "blocked", what: "Watch for the user's messages", detail: "Classifier unavailable", reason: "Classifier unavailable"}));
  const c = (await B.get("/v1/status")).body.asks[0];
  assert.equal(c.what, "Watch for the user's messages"); assert.equal(c.reason, "Classifier unavailable"); assert.equal(c.blurb, "Watch for the user's messages");
});

// ---------------------------------------------------------------- work-ready plan A1: no card nobody can press
test("asks: no decision path (loopback bridge, no BRIDGE_DECIDE_ADDR) -- POST answers decidable:false, stores no card, logs one undecidable line; status says decisions off; bad input is still 400", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: ""});
  for (const kind of ["permission", "blocked"]) {
    const a = ask({kind});
    const r = await B.post("/v1/asks", a);
    assert.equal(r.status, 200); assert.deepEqual(r.body, {id: a.id, decidable: false}, kind);
    assert.equal((await B.get("/v1/asks/" + a.id)).status, 404, kind + ": nothing stored");
  }
  assert.deepEqual((await B.get("/v1/asks")).body.asks, []);
  const st = (await B.get("/v1/status?app=chat")).body;
  assert.deepEqual(st.asks, []); assert.equal(st.decisions, "off"); assert.equal(st.decideUrl, undefined);
  const log = readFileSync(path.join(B.jobs, "state", "asks.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(log.map(l => [l.ev, l.kind, l.tool]), [["undecidable", "permission", "Bash"], ["undecidable", "blocked", "Bash"]], "one line each, and no ask line (no card, so no push)");
  for (const bad of [{...ask(), id: "x"}, {...ask(), kind: "other"}, "not json"]) assert.equal((await B.post("/v1/asks", bad)).status, 400);
});

// "At once" is read from the hook's trace (NR_HOOK_TRACE), not a stopwatch (a node start alone can pass 1 s on a loaded
// runner): the card was offered once, the bridge said nobody can decide it, and the hook never polled it and never slept.
test("end to end (A1): on a loopback bridge the PermissionRequest hook prints nothing and leaves at once (the Mac prompt: no poll, no sleep); PermissionDenied posts once and leaves; no card", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: ""}), sb = sandbox(), trace = path.join(sb.state, "trace.jsonl");
  await register(B);
  const t0 = Date.now();
  const r = await run(fixture("permission-request", sb), benv(sb, B, {NR_ASK_DEADLINE_MS: "600000", NR_ASK_WAIT: "25", NR_HOOK_TRACE: trace}));
  const took = Date.now() - t0;
  assert.equal(r.code, 0); assert.equal(r.out, "", "no decision printed: the normal Mac prompt");
  const steps = readFileSync(trace, "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(steps.filter(e => e.req === "POST /v1/asks").map(e => e.end), [200], "the card offered once");
  assert.deepEqual(steps.filter(e => "sleep" in e || /^GET \/v1\/asks\//.test(e.req)), [], "never polled the card, never slept: " + JSON.stringify(steps));
  assert.ok(took < 15000, "returned in " + took + " ms, not after a 25 s park"); // generous: only a hang fails it
  const d = await run(fixture("permission-denied", sb), benv(sb, B));
  assert.equal(d.code, 0); assert.equal(d.out, "");
  assert.deepEqual((await B.get("/v1/asks")).body.asks, []);
  const log = readFileSync(path.join(B.jobs, "state", "asks.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(log.map(l => [l.ev, l.kind]), [["undecidable", "permission"], ["undecidable", "blocked"]], "the hook posted each once");
});

// ---- question cards (work-ready plan A2): kind "question" in the store, answered on the main listener, carried in `cards`
const QS = [{question: "Which branch?", header: "Branch", multiSelect: false, options: [{label: "main", description: "the default"}, {label: "release/2.4", description: "the release line"}]}];
const qcard = (over = {}) => ({id: "q-" + Math.random().toString(36).slice(2, 12), kind: "question", session: "sess-ai-1", app: "chat", questions: QS, ...over});
const termRows = async B => (await B.get("/v1/terminal?since=0&app=chat")).body.msgs;

test("question cards: decidable on a loopback bridge too; carried in `cards`, never in `asks` (old builds would draw an Allow card); bad questions are 400", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: ""}), q = qcard();
  const r = await B.post("/v1/asks", q);
  assert.equal(r.status, 200); assert.deepEqual(r.body, {id: q.id, status: "open", decision: null, decidable: true});
  assert.equal((await B.post("/v1/asks", q)).body.status, "open", "the same id again is not a second card");
  const st = (await B.get("/v1/status?app=chat")).body;
  assert.deepEqual(st.asks, [], "a question never appears in asks");
  assert.equal(st.cards.length, 1);
  assert.equal(st.cards[0].kind, "question"); assert.deepEqual(st.cards[0].questions, QS); assert.equal(st.cards[0].blurb, "Which branch?");
  assert.ok(st.cards[0].expiresAt - Date.now() > 100 * 60000, "a question card lives 2 h by default (the hook waits 30 min)");
  assert.deepEqual((await B.get("/v1/asks")).body, {asks: [], cards: st.cards});
  for (const bad of [qcard({questions: []}), qcard({questions: [{question: "x", options: []}]}), qcard({questions: [{question: "", options: [{label: "a"}]}]}), qcard({questions: "x"})]) assert.equal((await B.post("/v1/asks", bad)).status, 400);
  const long = qcard({questions: Array.from({length: 6}, (_, i) => ({question: "Q" + i + "x".repeat(900), header: "h".repeat(90), options: Array.from({length: 9}, (_, k) => ({label: "L" + k + "y".repeat(300), description: "d".repeat(400)}))}))}); // under the 64 KB body cap, over every field cut
  await B.post("/v1/asks", long);
  const c = (await B.get("/v1/asks")).body.cards.find(x => x.id === long.id);
  assert.equal(c.questions.length, 4); assert.equal(c.questions[0].options.length, 6);
  assert.equal(c.questions[0].question.length, 500); assert.equal(c.questions[0].header.length, 40); assert.equal(c.questions[0].options[0].label.length, 120); assert.equal(c.questions[0].options[0].description.length, 300);
});

test("question cards: answered on the main listener with no approver (a question grants nothing); first answer wins; a decision body, an unknown question or bad JSON is refused and the card stays open", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: ""}), q = qcard();
  await B.post("/v1/asks", q);
  assert.equal((await B.post("/v1/asks/" + q.id, {decision: "allow"})).status, 400, "a question takes answers, not a decision");
  assert.equal((await B.post("/v1/asks/" + q.id, {answers: {"Some other question?": "main"}})).status, 400);
  assert.equal((await B.post("/v1/asks/" + q.id, {answers: {"Which branch?": "  "}})).status, 400);
  assert.equal((await B.post("/v1/asks/" + q.id, "not json")).status, 400);
  assert.equal((await B.get("/v1/asks")).body.cards.length, 1, "still open");
  const r = await B.post("/v1/asks/" + q.id, {answers: {"Which branch?": "release/2.4"}, app: "chat"});
  assert.equal(r.status, 200); assert.deepEqual(r.body, {id: q.id, status: "answered", decision: null, answers: {"Which branch?": "release/2.4"}});
  const late = await B.post("/v1/asks/" + q.id, {answers: {"Which branch?": "main"}});
  assert.equal(late.status, 409); assert.equal(late.body.status, "answered");
  assert.deepEqual((await B.get("/v1/asks/" + q.id)).body.answers, {"Which branch?": "release/2.4"}, "the first answer stands");
  assert.deepEqual((await B.get("/v1/status?app=chat")).body.cards, []);
  const multi = qcard({questions: [{question: "Which tests?", multiSelect: true, options: [{label: "unit"}, {label: "ui"}]}]});
  await B.post("/v1/asks", multi);
  assert.deepEqual((await B.post("/v1/asks/" + multi.id, {answers: {"Which tests?": ["unit", "ui"]}})).body.answers, {"Which tests?": "unit, ui"}, "a multi-select answer is the labels, comma-separated");
  const log = readFileSync(path.join(B.jobs, "state", "asks.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(l => l.id === q.id);
  assert.deepEqual(log.map(l => l.ev), ["ask", "answer", "late"]);
});

test("question cards: {answers} never decides a permission card, and the approver gate still guards permission cards on the main listener", async t => {
  const B = await startBridge(t), a = ask();
  await B.post("/v1/asks", a);
  const r = await B.post("/v1/asks/" + a.id, {answers: {x: "allow"}, decision: "allow"});
  assert.equal(r.status, 403); assert.match(r.body.error.message, /decision listener/);
  assert.equal((await B.get("/v1/asks/" + a.id)).body.status, "open");
});

test("question cards: a parked hook poll wakes with the answers (no ANSWER row); an answer after the hook left becomes one ANSWER row the watcher prints", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: "", BRIDGE_QUESTION_GRACE_MS: "400"}), q = qcard();
  await B.post("/v1/asks", q);
  const parked = B.get("/v1/asks/" + q.id + "?wait=" + PARK_S), t0 = Date.now();
  await sleep(300);
  await B.post("/v1/asks/" + q.id, {answers: {"Which branch?": "main"}});
  const r = await parked;
  assert.deepEqual([r.body.status, r.body.answers], ["answered", {"Which branch?": "main"}]); assert.ok(Date.now() - t0 < WOKEN_MS, "woken by the answer: " + (Date.now() - t0));
  await sleep(600);
  assert.deepEqual((await termRows(B)).filter(m => m.kind === "answer"), [], "the hook had it: no row");
  // the hook stopped waiting (no poll for longer than the grace): the answer becomes a row at once
  const late = qcard();
  await B.post("/v1/asks", late);
  await sleep(600);
  await B.post("/v1/asks/" + late.id, {answers: {"Which branch?": "release/2.4"}});
  let rows = (await termRows(B)).filter(m => m.kind === "answer");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].ask, rows[0].app, rows[0].text], [late.id, "chat", "Which branch? → release/2.4"]);
  // answered between two polls: the next poll takes it (no row); with no next poll, a row after the grace
  const mid = qcard(), mid2 = qcard();
  await B.post("/v1/asks", mid); await B.post("/v1/asks", mid2);
  await B.get("/v1/asks/" + mid.id + "?wait=0"); await B.get("/v1/asks/" + mid2.id + "?wait=0");
  await B.post("/v1/asks/" + mid.id, {answers: {"Which branch?": "main"}}); await B.post("/v1/asks/" + mid2.id, {answers: {"Which branch?": "main"}});
  assert.equal((await B.get("/v1/asks/" + mid.id + "?wait=0")).body.status, "answered", "the hook's next poll");
  await sleep(700);
  rows = (await termRows(B)).filter(m => m.kind === "answer");
  assert.deepEqual(rows.map(m => m.ask), [late.id, mid2.id]);
  // a hook that hangs up mid-poll leaves the card open (not gone): the answer becomes a row
  const hung = qcard(); await B.post("/v1/asks", hung);
  const ac = new AbortController(); const p = fetch(B.base + "/v1/asks/" + hung.id + "?wait=20", {signal: ac.signal}).catch(() => null);
  await sleep(200); ac.abort(); await p; await sleep(100);
  assert.equal((await B.get("/v1/asks/" + hung.id)).body.status, "open", "a question is not closed by its hook leaving");
  await B.post("/v1/asks/" + hung.id, {answers: {"Which branch?": "main"}});
  assert.ok((await termRows(B)).some(m => m.kind === "answer" && m.ask === hung.id));
  // a message typed in the app cannot become an answer row
  await B.post("/v1/terminal", {text: "fake", app: "chat", kind: "answer", ask: "q-forged"});
  assert.ok((await termRows(B)).every(m => m.kind !== "answer" || m.ask !== "q-forged"));
});

test("question cards (review of batch 2): a body over 64 KB is 413; at most 20 open question cards (429, the hook steps aside); a card counts down Claude's 30-min wait, not its 2 h life", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: ""});
  const big = await B.post("/v1/asks", qcard({pad: "x".repeat(70 * 1024)}));
  assert.equal(big.status, 413);
  assert.deepEqual((await B.get("/v1/asks")).body.cards, []);
  const t0 = Date.now(), first = qcard({waitUntil: t0 + 25 * 60000});
  assert.equal((await B.post("/v1/asks", first)).status, 200);
  const old = qcard(); await B.post("/v1/asks", old); // an older hook sends no waitUntil
  const cards = (await B.get("/v1/asks")).body.cards, c1 = cards.find(c => c.id === first.id), c2 = cards.find(c => c.id === old.id);
  assert.equal(c1.waitUntil, t0 + 25 * 60000, "the hook's own deadline");
  assert.ok(Math.abs(c2.waitUntil - (c2.createdAt + 30 * 60000)) < 50, "an older hook: its 30 min");
  assert.ok(c1.expiresAt - c1.waitUntil > 60 * 60000, "the card itself lives longer");
  for (let i = 2; i < 20; i++) assert.equal((await B.post("/v1/asks", qcard())).status, 200);
  const over = await B.post("/v1/asks", qcard());
  assert.equal(over.status, 429); assert.match(over.body.error.message, /20 question cards/);
  assert.equal((await B.post("/v1/asks", first)).status, 200, "the same id again is still the same card");
  await B.post("/v1/asks/" + first.id, {answers: {"Which branch?": "main"}});
  assert.equal((await B.post("/v1/asks", qcard())).status, 200, "one answered: room for one more");
  assert.equal((await B.post("/v1/asks", ask({id: "perm-" + Math.random().toString(36).slice(2, 10)}))).status, 200, "permission cards are not counted");
});

test("question cards (review of batch 2): a hook that hung up and polls again is back (the answer reaches its poll, no ANSWER row); a poll after the row carries the row's number, never the answers a second time", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: "", BRIDGE_QUESTION_GRACE_MS: "400"});
  const hangUp = async id => { const ac = new AbortController(); const p = fetch(B.base + "/v1/asks/" + id + "?wait=20", {signal: ac.signal}).catch(() => null); await sleep(200); ac.abort(); await p; await sleep(100); };
  const back = qcard(); await B.post("/v1/asks", back);
  await hangUp(back.id);
  await B.get("/v1/asks/" + back.id + "?wait=0"); // the hook's next poll
  await B.post("/v1/asks/" + back.id, {answers: {"Which branch?": "main"}});
  assert.deepEqual((await B.get("/v1/asks/" + back.id + "?wait=0")).body.answers, {"Which branch?": "main"}, "its next poll takes the answer");
  await sleep(700);
  assert.deepEqual((await termRows(B)).filter(m => m.kind === "answer" && m.ask === back.id), [], "delivered once, as the deny reason");
  const gone = qcard(); await B.post("/v1/asks", gone);
  await hangUp(gone.id);
  await B.post("/v1/asks/" + gone.id, {answers: {"Which branch?": "release/2.4"}});
  const rows = (await termRows(B)).filter(m => m.kind === "answer" && m.ask === gone.id);
  assert.equal(rows.length, 1, "the hook was away: one ANSWER row");
  const poll = (await B.get("/v1/asks/" + gone.id + "?wait=1")).body;
  assert.deepEqual([poll.status, poll.row, poll.answers], ["answered", rows[0].id, undefined], "the returning hook hears the row, not the answers");
  assert.deepEqual((await B.get("/v1/asks/" + gone.id)).body.answers, {"Which branch?": "release/2.4"}, "an app's plain GET still shows the answer");
});

test("question cards (review of batch 2): two questions with the same words are answered by index (byIndex), each kept; the older text-keyed body still works", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: ""});
  const twin = qcard({questions: [{question: "Which one?", options: [{label: "a"}, {label: "b"}]}, {question: "Which one?", multiSelect: true, options: [{label: "c"}, {label: "d"}]}]});
  await B.post("/v1/asks", twin);
  assert.equal((await B.post("/v1/asks/" + twin.id, {byIndex: [null, "  "]})).status, 400, "nothing answered");
  const r = await B.post("/v1/asks/" + twin.id, {answers: {"Which one?": "a"}, byIndex: ["a", ["c", "d"]], app: "chat"});
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.answers, {"Which one?": "a", "Which one? (2)": "c, d"});
});

// ---- the --wait hook entry (A2 path F), end to end against a real loopback bridge, under the generic profile in card mode
const runWait = (input, env) => new Promise(resolve => {
  const base = liveFree();
  const child = spawn(process.execPath, [new URL("../tools/bridge-hook.mjs", import.meta.url).pathname, "--wait"], {env: {...base, ...env}, stdio: ["pipe", "pipe", "pipe"]});
  let out = ""; child.stdout.on("data", d => { out += d; });
  child.on("close", code => resolve({code, out, json: out ? JSON.parse(out) : null}));
  child.stdin.end(JSON.stringify(input));
});
const cardProfile = (sb, over = {}) => { writeFileSync(path.join(sb.state, "hook.json"), JSON.stringify({profile: "generic", roots: [sb.root], askUserQuestion: "card", ...over})); return sb; };
const askEv = sb => fixture("pre-tool-use-bash", sb, {tool_name: "AskUserQuestion", tool_input: {questions: QS}});
const wenv = (sb, B, extra = {}) => ({NR_HOOK_STATE: sb.state, BRIDGE_URL: B ? B.base : "http://127.0.0.1:9", NR_HOOK_CLI: "/nonexistent", NR_ASK_WAIT: "1", NR_ASK_RETRY_MS: "100", ...extra});
async function cardFor(B) { for (let i = 0; i < 50; i++) { const c = (await B.get("/v1/asks")).body.cards; if (c.length) return c[0]; await sleep(100); } return null; }

test("end to end (A2): --wait posts a question card; the tapped answer comes back as the deny reason (path F); generic words only", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: ""}), sb = cardProfile(sandbox());
  await register(B);
  const hook = runWait(askEv(sb), wenv(sb, B));
  const c = await cardFor(B);
  assert.ok(c, "the card is up"); assert.deepEqual(c.questions, QS); assert.equal(c.kind, "question"); assert.equal(c.app, "chat");
  assert.deepEqual((await B.get("/v1/asks")).body.asks, [], "never in asks");
  await B.post("/v1/asks/" + c.id, {answers: {"Which branch?": "release/2.4"}});
  const r = await hook;
  assert.equal(r.code, 0);
  assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(r.json.hookSpecificOutput.permissionDecisionReason, "Answered in Roundhouse: Which branch? → release/2.4. Carry on with that answer; do not ask again.");
  assert.doesNotMatch(r.out, /the user|iPad/);
  await sleep(300);
  assert.deepEqual((await termRows(B)).filter(m => m.kind === "answer"), [], "the hook had it: no ANSWER row");
});

test("end to end (A2): no answer in time -> deny with the timeout text, the card stays up, and the late tap becomes an ANSWER row", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: "", BRIDGE_QUESTION_GRACE_MS: "300"}), sb = cardProfile(sandbox());
  await register(B);
  const r = await runWait(askEv(sb), wenv(sb, B, {NR_QUESTION_DEADLINE_MS: "1500"}));
  assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(r.json.hookSpecificOutput.permissionDecisionReason, "No answer in Roundhouse yet. Pick the safest default and say which, or wait: the answer will arrive as an ANSWER row.");
  const c = (await B.get("/v1/asks")).body.cards[0];
  assert.ok(c, "still answerable");
  await sleep(400);
  await B.post("/v1/asks/" + c.id, {answers: {"Which branch?": "main"}});
  await sleep(500);
  const rows = (await termRows(B)).filter(m => m.kind === "answer");
  assert.deepEqual(rows.map(m => [m.ask, m.text]), [[c.id, "Which branch? → main"]]);
});

test("end to end (A2): --wait stays silent (the terminal prompt shows) for a dead bridge, an old bridge, ear.off, another session, terminal or deny mode, the home profile, and any other tool; the * entry never waits on a question", async t => {
  const B = await startBridge(t, {BRIDGE_DECIDE_ADDR: ""});
  await register(B);
  // "at once" from the hook's trace (no card poll, no sleep), not a stopwatch; the generous cap only catches a hang
  const quick = async (sb, env, ev = askEv(sb)) => {
    const trace = path.join(sb.state, "trace.jsonl"); rmSync(trace, {force: true});
    const t0 = Date.now(), r = await runWait(ev, {...env, NR_HOOK_TRACE: trace});
    const steps = existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
    assert.deepEqual(steps.filter(e => "sleep" in e || /^GET \/v1\/asks\//.test(e.req)), [], "returned at once: " + JSON.stringify(steps));
    assert.ok(Date.now() - t0 < 15000, "returned at once: " + (Date.now() - t0) + " ms");
    return r;
  };
  const sb = cardProfile(sandbox());
  assert.equal((await quick(sb, wenv(sb, null))).out, "", "bridge down");
  const old = await (await import("./helpers/fake-server.mjs")).startServer((req, res, rec) => {
    const send = (code, o) => { res.writeHead(code, {"content-type": "application/json"}); res.end(JSON.stringify(o)); };
    if (rec.path === "/v1/ai-session") return send(200, {session: "sess-ai-1"});
    if (rec.path === "/v1/asks") return send(400, {error: {message: "kind must be permission or blocked"}});
    send(404, {});
  });
  t.after(() => old.close());
  assert.equal((await quick(sb, {...wenv(sb, null), BRIDGE_URL: old.url})).out, "", "an older bridge refuses kind question: silent");
  writeFileSync(path.join(sb.state, "ear.off"), "");
  assert.equal((await quick(sb, wenv(sb, B))).out, "", "ear.off: at the terminal");
  rmSync(path.join(sb.state, "ear.off"));
  assert.equal((await quick(sb, wenv(sb, B), {...askEv(sb), session_id: "someone-else"})).out, "", "not the registered AI");
  assert.equal((await quick(sb, wenv(sb, B), {...askEv(sb), tool_name: "Bash", tool_input: {command: "ls"}})).out, "", "another tool");
  for (const mode of ["terminal", "deny"]) { const s2 = cardProfile(sandbox(), {askUserQuestion: mode}); assert.equal((await quick(s2, wenv(s2, B))).out, "", mode); }
  const home = sandbox();
  assert.equal((await quick(home, {...wenv(home, B), NR_HOOK_ROOT: home.root})).out, "", "home profile (no hook.json): --wait does nothing");
  const star = await run(askEv(sb), wenv(sb, B));
  assert.equal(star.out, "", "the * PreToolUse entry leaves the question to the --wait entry");
  assert.deepEqual((await B.get("/v1/asks")).body.cards, [], "no card was posted by any of these");
});
