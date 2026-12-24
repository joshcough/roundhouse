// tests/board-app.test.mjs — the app's board: `x-nr-board: app` (docs/plans/2026-12-11-native-shell.md step 2, done-test
// 1; bridge/board.mjs APP_BOARD_*, appBoardGate in bridge/server.mjs). The bundled board inside the iPad app reaches the
// bridge through native code, which adds the header, x-nr-app, x-nr-device and the token. Headers are set by hand. A
// throwaway bridge per test; every port (the bridge's and the decision listener's) from testPort().
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawn} from "node:child_process";
import {mkdirSync, readFileSync, writeFileSync, existsSync} from "node:fs";
import path from "node:path";
import {APP_BOARD_HEADER, APP_BOARD_ROUTES, BOARD_ROUTES, BOARD_ID_ROUTES, appBoardRouteOk, appBoardHeaderError, appBoardAppOf, boardRouteOk} from "../bridge/board.mjs";
import {testPort} from "./helpers/port.mjs";
import {pairedApp} from "./helpers/app-key.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const FAKE_CONFIRM = new URL("./helpers/fake-confirm.mjs", import.meta.url).pathname;
const FAKE_WHOIS = new URL("./helpers/fake-whois.mjs", import.meta.url).pathname;
const PARITY = JSON.parse(readFileSync(new URL("./fixtures/parity/app-board-routes.json", import.meta.url), "utf8"));
const LOGIN = "user@example.test", IPAD = "100.64.0.20", MAC = "100.64.0.10";
const HEART = "❤️";

// A bridge on testPort() ports. opts: args, env, profile, agents (agents.json rows seeded before start), decide (a
// decision listener with the approver set up as in asks.test.mjs), macConfirm (--mac-confirm with the fake runner).
async function bridge(t, opts = {}) {
  const dir = tempDir(t, "nr-board-app-");
  if (opts.agents) { mkdirSync(path.join(dir, "jobs", "state"), {recursive: true}); writeFileSync(path.join(dir, "jobs", "state", "agents.json"), JSON.stringify({last: 10, agents: opts.agents})); }
  const port = testPort(), dport = opts.decide ? testPort() : 0;
  const env = {
    ...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TESTS_PEER_HEADER: "x-test-peer", NR_TEST_PROFILE: JSON.stringify(opts.profile || {}),
    BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_MAC_CONFIRM_RUNNER: FAKE_CONFIRM, FAKE_CONFIRM_LOG: path.join(dir, "dialogs.jsonl"), BRIDGE_HOSTS: "",
    ...(opts.decide ? {BRIDGE_DECIDE_ADDR: "127.0.0.1:" + dport, BRIDGE_APPROVER: LOGIN, BRIDGE_APPROVER_IPS: IPAD, BRIDGE_SELF_IPS: MAC, BRIDGE_WHOIS: FAKE_WHOIS, BRIDGE_WHOIS_MS: "60000", FAKE_WHOIS: JSON.stringify({[IPAD]: LOGIN})} : {}),
    ...(opts.env || {}),
  };
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", ...(opts.macConfirm ? ["--mac-confirm"] : []), ...(opts.args || [])], {env, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out, {ready: opts.decide ? /decisions: http/ : null});
  const b = {port, dport, dir, out: () => out, origin: "http://127.0.0.1:" + port, token: (opts.args || []).includes("--token") ? opts.args[opts.args.indexOf("--token") + 1] : ""};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.dreq = (method, p, headers, body) => raw(dport, method, p, headers, body);
  const bearer = () => b.token ? {authorization: "Bearer " + b.token} : {};
  b.local = extra => ({"content-type": "application/json", ...bearer(), ...(extra || {})}); // a program on this Mac
  b.appKey = pairedApp(path.join(dir, "jobs", "state"))["x-nr-app-key"]; // the app is paired (bridge/actor.mjs): its own taps count as his
  b.app = (extra, method) => drop({[APP_BOARD_HEADER]: "app", "x-nr-app": "chat", "x-nr-device": "ipad-1", "x-nr-app-key": b.appKey, ...bearer(), ...(method === "POST" ? {"content-type": "application/json"} : {}), ...(extra || {})});
  b.get = (p, extra) => b.req("GET", p, b.app(extra));
  b.post = (p, body, extra) => b.req("POST", p, b.app(extra, "POST"), body);
  b.keyed = async (method, p, body, extra) => { b.key = b.key || (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1]; return b.req(method, p, drop({"x-board-key": b.key, "sec-fetch-site": "same-origin", ...bearer(), ...(method === "POST" ? {origin: b.origin, "content-type": "application/json"} : {}), ...(extra || {})}), body); };
  b.rows = () => { try { return JSON.parse(readFileSync(path.join(dir, "jobs", "state", "terminal.json"), "utf8")).msgs; } catch { return []; } };
  b.todos = () => { try { return JSON.parse(readFileSync(path.join(dir, "jobs", "state", "todos.json"), "utf8")).todos; } catch { return []; } };
  b.agent = async id => (await b.req("GET", "/v1/agents", b.local())).json.agents.find(a => a.id === id);
  b.dialogs = () => { const f = path.join(dir, "dialogs.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []; };
  b.ask = (id, kind = "permission", extra = {}) => b.req("POST", "/v1/asks", b.local(), {id, kind, session: "s1", tool: "Bash", summary: "rm -rf build", hash: "h1", app: "chat", ...extra});
  b.card = async id => (await b.req("GET", "/v1/asks/" + id, b.local())).json;
  b.todo = async title => (await b.req("POST", "/v1/todos", b.local(), {title, detail: "why + steps", kind: "for-you"})).json.todo;
  b.note = async (app, text) => (await b.req("POST", "/v1/inbox", b.local(), {text: text || "a note for " + app, app})).json;
  return b;
}
const drop = h => { const o = {...h}; for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const h = {host: "127.0.0.1:" + port, ...(headers || {})};
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {...h, ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; });
      res.on("end", () => resolve({status: res.statusCode, headers: res.headers, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
const ac = h => Object.keys(h).filter(k => k.startsWith("access-control-")).sort();
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5b70000000049454e44ae426082", "hex");
const row = (id, over = {}) => { const old = Date.now() - 5 * 60 * 1000; return {id, auto: true, label: "Run " + id, model: "", state: "running", startedAt: old, lastAt: old, stateAt: old, brief: "b", messages: [], rev: 5, act: {text: "Running", at: old}, ...over}; };

// ---------------------------------------------------------------- pure
test("board.mjs: APP_BOARD_ROUTES is BOARD_ROUTES minus GET /v1/board/notices and the Plan's drag (POST /v1/todos/seen, POST /v1/todos/later, Clear and Restart in both); the id routes are the board's nine; the header rule; the app rule", () => {
  const MAC_BOARD_ONLY = ["GET /v1/board/notices", "POST /v1/stories/order", "POST /v1/todos/order"]; // story #399, to-do #2496: not through the app's relay yet (APP_BOARD_MAC_ONLY)
  const PAIRED_ADMIN = ["POST /v1/pacing"]; // to-do #2489: the keyed board's admin route the app's board passes too; the bridge takes it from a paired device only (actor rule "pacing")
  assert.deepEqual([...APP_BOARD_ROUTES].sort(), [...BOARD_ROUTES].filter(r => !MAC_BOARD_ONLY.includes(r)).concat(PAIRED_ADMIN).sort(), "pinned: a route added to the board is a choice made in APP_BOARD_ROUTES");
  assert.ok(APP_BOARD_ROUTES.has("POST /v1/todos/seen") && BOARD_ROUTES.has("POST /v1/todos/seen"));
  assert.ok(!APP_BOARD_ROUTES.has("GET /v1/board/notices") && !appBoardRouteOk("GET", "/v1/board/notices"));
  assert.equal(BOARD_ID_ROUTES.length, 9);
  for (const r of ["GET /v1/watchers/ci", "POST /v1/todos/7/action", "POST /v1/asks/question-0001", "GET /v1/images/img_abc123", "POST /v1/agents/w1/wrong", "POST /v1/agents/w1/react", "GET /v1/agents/w1/output", "GET /v1/shots/2026-12-11T10-20-30-123Z.png"]) assert.ok(appBoardRouteOk(...r.split(" ")) && boardRouteOk(...r.split(" ")), r);
  assert.equal(APP_BOARD_HEADER, "x-nr-board");
  assert.equal(appBoardHeaderError({"x-nr-board": "app"}), null);
  assert.equal(appBoardHeaderError({"x-nr-board": "app", "x-nr-app": "chat", authorization: "Bearer x", host: "h"}), null);
  for (const h of [{}, {"x-nr-board": ""}, {"x-nr-board": "App"}, {"x-nr-board": "app, app"}, {"x-nr-board": "board"}, {"x-nr-board": "app", "x-board-key": "k"}, {"x-nr-board": "app", "x-board-key": ""},
    {"x-nr-board": "app", origin: "null"}, {"x-nr-board": "app", origin: "http://127.0.0.1:9"}, {"x-nr-board": "app", "sec-fetch-site": "none"}, {"x-nr-board": "app", "sec-fetch-site": "same-origin"},
    {"x-nr-board": "app", "sec-fetch-mode": "cors"}, {"x-nr-board": "app", "sec-fetch-dest": "empty"}]) assert.ok(appBoardHeaderError(h), JSON.stringify(h));
  assert.deepEqual(appBoardAppOf("chat"), {app: "chat"}); assert.deepEqual(appBoardAppOf("guitar"), {app: "guitar"});
  for (const bad of [undefined, null, "", " ", "all", "front-desk", "a b", "../x", "x".repeat(41)]) assert.ok(appBoardAppOf(bad).error, String(bad));
});

test("parity table (tests/fixtures/parity/app-board-routes.json, shared with swift BoardRelayTests): every allowed row passes the bridge's list; every refused row the bridge would see as written is refused by it too", () => {
  assert.ok(PARITY.routes.length > 50);
  const seen = new Set();
  for (const [method, p, allowed] of PARITY.routes) {
    const key = method + " " + p; assert.ok(!seen.has(key), "no duplicate row: " + JSON.stringify(key)); seen.add(key);
    let u = null; try { u = new URL(p, "http://x"); } catch { /* not a path the bridge would parse */ }
    const asWritten = !!u && !/^[a-z]+:/i.test(p) && u.pathname + u.search + u.hash === p;
    if (allowed) {
      assert.ok(asWritten && !u.hash, "an allowed row is a plain path the bridge sees unchanged: " + JSON.stringify(p));
      assert.ok(appBoardRouteOk(method, u.pathname), "allowed: " + key);
    } else if (asWritten && !u.search && !u.hash) assert.ok(!appBoardRouteOk(method, u.pathname), "refused by the bridge too: " + JSON.stringify(key));
  }
  for (const r of APP_BOARD_ROUTES) assert.ok(PARITY.routes.some(([m, p, ok]) => ok && m + " " + p === r), "every listed route has a row: " + r);
  assert.ok(PARITY.routes.some(([m, p, ok]) => !ok && m === "GET" && p === "/v1/board/notices"));
});

// ---------------------------------------------------------------- the token, and a browser
test("--token: the thread with the header, x-nr-app chat and the bearer is 200 with chat's rows; no bearer or a wrong one is 401; under both web modes", async t => {
  for (const web of ["none", "open"]) {
    const b = await bridge(t, {args: ["--web", web, "--token", "tok-" + web]});
    const s = await b.post("/v1/terminal", {text: "from the iPad"});
    assert.equal(s.status, 200, s.text);
    await b.note("chat", "a note in chat"); await b.note("guitar", "a note elsewhere");
    const r = await b.get("/v1/board/thread");
    assert.equal(r.status, 200, r.text); assert.equal(r.json.app, "chat");
    assert.ok(r.json.rows.some(x => x.kind === "msg" && x.text === "from the iPad"));
    assert.ok(r.json.rows.some(x => x.kind === "note" && x.text === "a note in chat"));
    assert.ok(!r.json.rows.some(x => x.text === "a note elsewhere"), "only x-nr-app's thread");
    assert.equal(r.headers["cache-control"], "no-store"); assert.deepEqual(ac(r.headers), [], "no CORS header on the app's board's answers");
    for (const auth of [undefined, "Bearer nope", "tok-" + web]) {
      const x = await b.get("/v1/board/thread", {authorization: auth});
      assert.equal(x.status, 401, web + " " + auth); assert.equal(x.json.error.code, "token");
    }
    const n = b.rows().length;
    assert.equal((await b.post("/v1/terminal", {text: "no bearer"}, {authorization: undefined})).status, 401);
    assert.equal(b.rows().length, n, "a refused send adds no row");
    assert.match(b.out(), /app board request refused \(401\)/);
  }
});

test("a tokenless bridge: the thread with the header is 200, under both web modes", async t => {
  for (const web of ["none", "open"]) {
    const b = await bridge(t, {args: ["--web", web]});
    const r = await b.get("/v1/board/thread");
    assert.equal(r.status, 200, web + " " + r.text); assert.equal(r.json.app, "chat"); assert.ok(Array.isArray(r.json.rows));
    const g = await b.get("/v1/board/thread?app=guitar", {"x-nr-app": "guitar"});
    assert.equal(g.json.app, "guitar", "the thread is x-nr-app's");
  }
});

test("a browser without a key is still refused: no header, x-nr-app alone, the header with Origin or any Sec-Fetch-*, with a key, or with another value; both web modes", async t => {
  for (const web of ["none", "open"]) {
    const b = await bridge(t, {args: ["--web", web]});
    const tries = [
      ["no header", {}],
      ["x-nr-app alone", {"x-nr-app": "chat"}],
      ["header + Origin", b.app({origin: b.origin})],
      ["header + Origin null", b.app({origin: "null"})],
      ["header + Sec-Fetch-Site same-origin", b.app({"sec-fetch-site": "same-origin"})],
      ["header + Sec-Fetch-Site none", b.app({"sec-fetch-site": "none"})],
      ["header + Sec-Fetch-Site cross-site", b.app({"sec-fetch-site": "cross-site"})],
      ["header + Sec-Fetch-Mode", b.app({"sec-fetch-mode": "cors"})],
      ["header + Sec-Fetch-Dest", b.app({"sec-fetch-dest": "empty"})],
      ["header + a valid key", b.app({"x-board-key": (b.key = (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1])})],
      ["header App", b.app({[APP_BOARD_HEADER]: "App"})],
      ["header empty", b.app({[APP_BOARD_HEADER]: ""})],
      ["header board", b.app({[APP_BOARD_HEADER]: "board"})],
      ["header twice", b.app({[APP_BOARD_HEADER]: ["app", "app"]})],
    ];
    assert.match(b.key, /^[A-Za-z0-9_-]{43}$/);
    for (const [why, h] of tries) {
      const r = await b.req("GET", "/v1/board/thread", h);
      assert.equal(r.status, 403, `${web}: ${why}: ${r.text}`);
    }
    // a write too: the send adds no row
    for (const [why, h] of [["x-nr-app alone", {"x-nr-app": "chat", "content-type": "application/json"}], ["Origin", b.app({origin: b.origin}, "POST")], ["Sec-Fetch-Site", b.app({"sec-fetch-site": "same-origin"}, "POST")]]) {
      const r = await b.req("POST", "/v1/agents/w1/wrong", h, {});
      assert.equal(r.status, 403, `${web}: /wrong ${why}: ${r.text}`);
    }
  }
});

// ---------------------------------------------------------------- never a decision
test("Allow through the app's transport is refused on a bridge with a decision listener: 403 on the main listener and on the decision listener from the approver's own peer; the card stays open", async t => {
  const b = await bridge(t, {decide: true, args: ["--web", "none"]});
  assert.equal((await b.ask("perm-app-0001")).json.decidable, true);
  for (const body of [{decision: "allow"}, {decision: "allow", answers: {}}, {answers: {x: "y"}}]) {
    const r = await b.post("/v1/asks/perm-app-0001", body);
    assert.equal(r.status, 403, JSON.stringify(body) + " " + r.text); assert.match(r.json.error.message, /question cards/);
  }
  for (const v of ["app", "anything", ""]) {
    const d = await b.dreq("POST", "/v1/asks/perm-app-0001", drop({"content-type": "application/json", "x-test-peer": IPAD, [APP_BOARD_HEADER]: v, "x-nr-app": "chat"}), {decision: "allow"});
    assert.equal(d.status, 403, JSON.stringify(v) + " " + d.text); assert.match(d.json.error.message, /never decisions/);
    const da = await b.dreq("POST", "/v1/agents/w1/action", drop({"content-type": "application/json", "x-test-peer": IPAD, [APP_BOARD_HEADER]: v}), {action: "pause"});
    assert.equal(da.status, 403);
  }
  assert.equal((await b.card("perm-app-0001")).status, "open");
  // the setup works: the approver's own decision, without the header, is taken
  const ok = await b.dreq("POST", "/v1/asks/perm-app-0001", {"content-type": "application/json", "x-test-peer": IPAD}, {decision: "deny"});
  assert.equal(ok.status, 200, ok.text);
});

test("--mac-confirm: Allow with the header is 403 and the dialog never runs; status with the header has no macConfirm (the keyed board's still does)", async t => {
  const b = await bridge(t, {macConfirm: true, args: ["--web", "none"]});
  assert.equal((await b.ask("perm-app-0002")).json.decidable, true);
  const r = await b.post("/v1/asks/perm-app-0002", {decision: "allow"});
  assert.equal(r.status, 403, r.text);
  assert.equal((await b.ask("perm-app-0003", "blocked", {reason: "too risky", input: {command: "rm -rf build"}})).status, 200);
  assert.equal((await b.post("/v1/asks/perm-app-0003", {decision: "allow"})).status, 403);
  await sleep(300);
  assert.deepEqual(b.dialogs(), [], "the fake confirm runner never ran");
  assert.equal((await b.card("perm-app-0002")).status, "open"); assert.equal((await b.card("perm-app-0003")).status, "open");
  const st = await b.get("/v1/status");
  assert.equal(st.status, 200); assert.equal(st.json.macConfirm, undefined); assert.equal(st.json.appBoard, true);
  assert.equal((await b.keyed("GET", "/v1/status")).json.macConfirm, true, "the Mac's keyed board keeps its Allow");
});

// ---------------------------------------------------------------- narrowing
test("narrowing: the send reads text and replyTo only (the row lands in x-nr-app's thread with the caller's device); to-dos done / undo / seen and Mark all seen, never delete; a reaction only in its own thread; pictures image/png or jpeg; a question card is answered", async t => {
  const b = await bridge(t, {args: ["--web", "none"]});
  const s = await b.post("/v1/terminal", {text: " hi from the iPad ", app: "all", fwd: "front-desk", src: "x", label: "y", shot: "/etc/passwd", device: "evil", oneoff: true});
  assert.equal(s.status, 200, s.text);
  const m = b.rows().find(x => x.id === s.json.id);
  assert.deepEqual([m.app, m.text, m.device, m.fwd, m.src, m.shot || undefined, m.acked], ["chat", "hi from the iPad", "ipad-1", undefined, undefined, undefined, true]);
  assert.match(b.out(), /terminal #\d+ \[chat\] \(app board\)/);
  const g = await b.post("/v1/terminal", {text: "to guitar"}, {"x-nr-app": "guitar"});
  assert.equal(b.rows().find(x => x.id === g.json.id).app, "guitar", "the app is x-nr-app's, never the body's");
  assert.equal((await b.post("/v1/terminal", {text: "x"}, {"content-type": "text/plain"})).status, 415);
  assert.equal((await b.post("/v1/terminal", {text: "  "})).status, 400);

  const td = await b.todo("Tick me");
  const del = await b.post(`/v1/todos/${td.id}/action`, {action: "delete"});
  assert.equal(del.status, 403, del.text);
  for (const a of ["block", "unblock", "order", "decide"]) assert.equal((await b.post(`/v1/todos/${td.id}/action`, {action: a})).status, 403, a);
  assert.ok(b.todos().some(x => x.id === td.id), "never deleted");
  assert.equal((await b.post(`/v1/todos/${td.id}/action`, {action: "done"})).status, 200);
  const unpaired = await b.post(`/v1/todos/${td.id}/action`, {action: "seen"}, {"x-nr-app-key": undefined});
  assert.deepEqual([unpaired.status, unpaired.json.error.code], [403, "person-proof"], "the app's board without the app's key is not his tap");
  for (const a of ["seen", "undo", "done"]) { const r = await b.post(`/v1/todos/${td.id}/action`, {action: a}); assert.equal(r.status, 200, a + " " + r.text); }
  const seen = await b.post("/v1/todos/seen", {ids: [td.id]});
  assert.equal(seen.status, 200, seen.text);

  const mine = await b.note("chat"), theirs = await b.note("guitar");
  const other = await b.post("/v1/inbox/react", {note: theirs.id, emoji: HEART});
  assert.equal(other.status, 403, other.text);
  const own = await b.post("/v1/inbox/react", {note: mine.id, emoji: HEART, app: "guitar"});
  assert.equal(own.status, 200, own.text);
  const asGuitar = await b.post("/v1/inbox/react", {note: theirs.id, emoji: HEART}, {"x-nr-app": "guitar"});
  assert.equal(asGuitar.status, 200, "x-nr-app guitar's own thread: " + asGuitar.text);

  assert.equal((await b.req("POST", "/v1/shot", b.app({"content-type": "text/plain"}), PNG)).status, 415);
  const shot = await b.req("POST", "/v1/shot", b.app({"content-type": "image/png"}), PNG);
  assert.equal(shot.status, 200, shot.text);
  const name = path.basename(shot.json.path);
  assert.equal((await b.get("/v1/shots/" + name)).status, 200);

  const QS = [{question: "Ship it?", options: [{label: "Yes"}, {label: "No"}]}];
  assert.equal((await b.req("POST", "/v1/asks", b.local(), {id: "question-app-01", kind: "question", questions: QS, app: "guitar"})).status, 200);
  const ans = await b.post("/v1/asks/question-app-01", {answers: {"Ship it?": "Yes"}, decision: "allow", app: "chat"});
  assert.equal(ans.status, 200, ans.text); assert.equal(ans.json.status, "answered");

  for (const p of ["/v1/agents", "/v1/todos", "/v1/todos/graph", "/v1/changes", "/v1/status"]) { const r = await b.get(p); assert.equal(r.status, 200, p + " " + r.text); }
  assert.doesNotMatch(b.out(), /app board request refused/, "every request above passed the gate (the refusals are the routes' own narrowing)");
});

test("POST /v1/agents/<id>/wrong with the header: 200, the row closed and one to-do filed; x-nr-app alone 403; on a tokened bridge no bearer 401 and an Origin 403, the row untouched both times (SEC-1)", async t => {
  const b = await bridge(t, {agents: [row("w1"), row("w2")], args: ["--web", "none"]});
  assert.equal((await b.req("POST", "/v1/agents/w1/wrong", {"content-type": "application/json", "x-nr-app": "chat"}, {})).status, 403, "an app without the header");
  const r = await b.post("/v1/agents/w1/wrong", {anything: "ignored"});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.agent.state, r.json.agent.ended], ["stopped", "closed by you"]);
  assert.equal(b.todos().length, 1); assert.equal(b.todos()[0].kind, "for-claude");
  assert.match(b.out(), /work row w1 reported wrong from the app's board/);

  const tk = await bridge(t, {agents: [row("w3")], args: ["--web", "open", "--token", "tok-w"]});
  const noBearer = await tk.post("/v1/agents/w3/wrong", {}, {authorization: undefined});
  assert.equal(noBearer.status, 401, noBearer.text);
  const withOrigin = await tk.post("/v1/agents/w3/wrong", {}, {origin: "https://example.org"});
  assert.equal(withOrigin.status, 403, withOrigin.text);
  const a = await tk.agent("w3");
  assert.equal(a.state, "running"); assert.equal(tk.todos().length, 0, "nothing filed");
  assert.equal((await tk.post("/v1/agents/w3/wrong", {})).status, 200, "with the bearer and no Origin: taken");
});

// ---------------------------------------------------------------- status, the Host rule, off-list routes, the app id, board off
test("status says appBoard: true at 127.0.0.1; under --web open a Host outside BRIDGE_HOSTS gets no appBoard and its header requests are 403 (S2-R3); a BRIDGE_HOSTS name gets it", async t => {
  const b = await bridge(t, {args: ["--web", "none"]});
  assert.equal((await b.req("GET", "/v1/status", b.local())).json.appBoard, true);
  assert.equal((await b.get("/v1/status")).json.appBoard, true);
  const o = await bridge(t, {args: ["--web", "open"], env: {BRIDGE_HOSTS: "mac.example"}});
  const far = {host: "far.example:" + o.port};
  const st = await o.req("GET", "/v1/status", far);
  assert.equal(st.status, 200, "an app by that name works natively today"); assert.notEqual(st.json.appBoard, true);
  assert.equal((await o.req("GET", "/v1/board/thread", o.app(far))).status, 403);
  assert.equal((await o.req("GET", "/v1/todos", o.app(far))).status, 403);
  const named = {host: "mac.example:" + o.port};
  assert.equal((await o.req("GET", "/v1/status", named)).json.appBoard, true);
  assert.equal((await o.req("GET", "/v1/board/thread", o.app(named))).status, 200);
});

test("off-list routes are 403 with the header (and do nothing); x-nr-app missing, all or front-desk is 403; board off is 403 board-off and status says no appBoard; both web modes", async t => {
  for (const web of ["none", "open"]) {
    const b = await bridge(t, {args: ["--web", web], agents: [row("w1")]});
    const off = [["GET", "/v1/inbox"], ["GET", "/v1/inbox?app=chat"], ["GET", "/v1/board/notices"], ["GET", "/v1/board/notices?since=0&wait=1"], ["POST", "/v1/agents/w1/action", {action: "pause"}],
      ["POST", "/v1/apns/register", {app: "chat", bundleId: "x", token: "ab", env: "dev"}], ["POST", "/v1/changes/filters", {hide: []}], ["POST", "/v1/todos", {title: "x", kind: "fix"}],
      ["GET", "/v1/terminal?since=0&app=chat"], ["POST", "/v1/status", {text: "x"}], ["GET", "/v1/models"], ["POST", "/v1/chat/completions", {}], ["GET", "/board/"], ["POST", "/v1/terminal/done", {}]];
    for (const [method, p, body] of off) {
      const r = await b.req(method, p, b.app(null, method), body);
      assert.equal(r.status, 403, `${web}: ${method} ${p}: ${r.text}`); assert.match(r.json.error.message, /may not do this/);
    }
    assert.equal(b.todos().length, 0);
    for (const app of [undefined, "", "all", "front-desk", "a b", "../x"]) {
      const r = await b.get("/v1/status", {"x-nr-app": app});
      assert.equal(r.status, 403, `${web}: x-nr-app ${JSON.stringify(app)}: ${r.text}`);
    }
    const o = await bridge(t, {args: ["--web", web], env: {BRIDGE_BOARD: "off"}});
    const r = await o.get("/v1/board/thread");
    assert.equal(r.status, 403); assert.equal(r.json.error.code, "board-off");
    assert.equal((await o.get("/v1/status")).status, 403);
    assert.equal((await o.req("GET", "/v1/status", o.local())).json.appBoard, false);
    assert.equal((await o.req("GET", "/v1/todos", o.local())).status, 200, "an ordinary app is untouched");
  }
});
