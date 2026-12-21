// tests/board.test.mjs — the web board's server rules (bridge/board.mjs + the gate in bridge/server.mjs; plan
// docs/plans/2026-12-09-web-board-purescript.md with its review R1-R6). Headers are set by hand: exactly what a browser
// would send. A throwaway bridge per test (its own port and state dir); --no-claude unless a test needs the helper.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, readFileSync, writeFileSync, chmodSync, existsSync, statSync, utimesSync, readdirSync, symlinkSync, lstatSync, mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import zlibSync from "node:zlib";
import {keyEquals, boardKeyAt, rotateBoardKeySetting, boardRouteOk, boardMessage, boardThread, boardAppOf, rateGate, staticError, keyedHeaderError, isDocumentLoad, fillKey, isIpHost, boardLocalRedirect, tickText, TICK_TEXT_MAX, boardTodoAction, boardAnswer, boardReact, BOARD_REACTS_PER_MIN, INBOX_REACTS_PER_MIN, BOARD_CSP, buildReader, boardShotType, BOARD_SHOTS_PER_MIN} from "../bridge/board.mjs";
import {testPort} from "./helpers/port.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {waitFor} from "./helpers/watcher.mjs";
import {profileFree} from "./helpers/profile-free.mjs";
import {tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;

async function bridge(t, args, env, profile) {
  const dir = tempDir(t, "nr-board-");
  const {port, out} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), ...(args || ["--no-claude"])],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TESTS_PEER_HEADER: "x-test-peer", NR_TEST_PROFILE: JSON.stringify(profile || {}), ...(env || {})}});
  const b = {port, dir, out, host: "127.0.0.1:" + port, origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.page = async () => { const r = await b.req("GET", "/board/"); return (/name="board-key" content="([^"]*)"/.exec(r.text) || [])[1]; };
  b.keyed = async (method, p, body, extra) => b.req(method, p, {"x-board-key": b.key || (b.key = await b.page()), "sec-fetch-site": "same-origin", ...(method === "POST" ? {origin: b.origin, "content-type": "application/json"} : {}), ...(extra || {})}, body);
  b.rows = async app => JSON.parse((await b.req("GET", "/v1/terminal?since=0&app=" + (app || "chat") + "&by=hook")).text).msgs; // by=hook: reads the queue without stamping a watcher as live
  b.allRows = () => { try { return JSON.parse(readFileSync(path.join(dir, "jobs", "state", "terminal.json"), "utf8")).msgs; } catch { return []; } };
  return b;
}
// a raw request: any Host, any header, any body (a string is sent as is)
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const h = {host: "127.0.0.1:" + port, ...(headers || {})};
    // agent: false: a fresh connection each time. The global agent keeps sockets alive, and a test that blocks in spawnSync
    // past the bridge's keep-alive timeout would reuse a socket the bridge already closed (read ECONNRESET under load).
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, agent: false, headers: {...h, ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, headers: res.headers, text}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
const ac = h => Object.keys(h).filter(k => k.startsWith("access-control-")).sort();
const READS = ["/v1/agents", "/v1/todos", "/v1/todos/graph", "/v1/changes", "/v1/status", "/v1/board/thread"];

// ---------------------------------------------------------------- pure helpers
test("board.mjs: key compare (length first, never throws), the exact route table, the send's narrowing, the app id rule, the rate gate", () => {
  assert.equal(keyEquals("abc", "abc"), true); assert.equal(keyEquals("abd", "abc"), false);
  assert.equal(keyEquals("ab", "abc"), false, "unequal length: false, not a throw"); assert.equal(keyEquals("", ""), false, "no key: never a pass");
  assert.equal(keyEquals(undefined, "abc"), false);
  for (const r of ["GET /v1/agents", "GET /v1/todos", "GET /v1/todos/graph", "GET /v1/changes", "GET /v1/status", "GET /v1/board/thread", "POST /v1/terminal"]) assert.ok(boardRouteOk(...r.split(" ")), r);
  for (const r of ["POST /v1/terminal/done", "POST /v1/terminal/react", "POST /v1/terminal/read", "POST /v1/terminal/chat", "POST /v1/terminal/", "POST //v1/terminal", "GET /v1/agents/x", "POST /v1/agents/auto", "HEAD /v1/terminal", "PUT /v1/terminal", "GET /v1/terminal", "GET /v1/inbox", "post /v1/terminal", "GET /v1/TODOS"]) assert.ok(!boardRouteOk(...r.split(" ")), r);
  assert.deepEqual(boardMessage("text/plain", "{}").error[0], 415);
  assert.deepEqual(boardMessage("application/json", "nope").error[0], 400);
  assert.deepEqual(boardMessage("application/json", "[1]").error[0], 400);
  assert.deepEqual(boardMessage("application/json", JSON.stringify({text: "  "})).error[0], 400);
  assert.deepEqual(boardMessage("application/json", JSON.stringify({text: "x".repeat(20001)})).error[0], 400);
  assert.deepEqual(boardMessage("application/json; charset=utf-8", JSON.stringify({text: " hi ", app: "all", fwd: "front-desk", src: "x", shot: "/etc/passwd", device: "ipad", replyTo: {kind: "note", id: 3, snippet: "s"}})), {text: "hi", replyTo: {kind: "note", id: 3, snippet: "s"}});
  assert.deepEqual(boardAppOf(undefined), {app: "chat"}); assert.deepEqual(boardAppOf("guitar"), {app: "guitar"});
  for (const bad of ["all", "front-desk", "a b", "../x", "-x", "x".repeat(41)]) assert.ok(boardAppOf(bad).error, bad);
  const gate = rateGate(3, 1000);
  assert.deepEqual([gate(0), gate(1), gate(2), gate(3), gate(1000), gate(1001)], [true, true, true, false, true, true]);
  assert.equal(staticError({"sec-fetch-site": "same-origin"}), null); assert.equal(staticError({}), null); assert.equal(staticError({"sec-fetch-site": "none"}), null);
  // the page's own <script type="module"> sends its Origin: same origin passes, another port does not
  assert.equal(staticError({"sec-fetch-site": "same-origin", "sec-fetch-dest": "script", "sec-fetch-mode": "cors", origin: "http://127.0.0.1:5", host: "127.0.0.1:5"}), null);
  assert.ok(staticError({"sec-fetch-site": "same-origin", origin: "http://127.0.0.1:6", host: "127.0.0.1:5"}));
  for (const h of [{"sec-fetch-site": "same-site"}, {"sec-fetch-site": "cross-site"}, {origin: "http://127.0.0.1:1"}, {"sec-fetch-dest": "iframe"}, {"sec-fetch-dest": "object"}, {"sec-fetch-dest": "embed"}, {"sec-fetch-dest": "frame"}]) assert.ok(staticError(h), JSON.stringify(h));
  assert.equal(keyedHeaderError({"sec-fetch-site": "same-origin", host: "127.0.0.1:9"}), null);
  assert.equal(keyedHeaderError({"sec-fetch-site": "same-origin", host: "127.0.0.1:9", origin: "http://127.0.0.1:9"}), null);
  for (const h of [{host: "127.0.0.1:9"}, {"sec-fetch-site": "same-site", host: "127.0.0.1:9"}, {"sec-fetch-site": "same-origin", host: "127.0.0.1:9", origin: "http://127.0.0.1:8"}, {"sec-fetch-site": "same-origin", host: "127.0.0.1:9", origin: "null"}]) assert.ok(keyedHeaderError(h), JSON.stringify(h));
  assert.equal(isDocumentLoad({}), true); assert.equal(isDocumentLoad({"sec-fetch-dest": "document", "sec-fetch-mode": "navigate"}), true);
  assert.equal(isDocumentLoad({"sec-fetch-dest": "empty", "sec-fetch-mode": "cors"}), false); assert.equal(isDocumentLoad({"sec-fetch-dest": "script"}), false);
  assert.equal(fillKey('<meta name="board-key" content="">', "K"), '<meta name="board-key" content="K">');
});

test("boardThread: his acked rows and the notes for one app, by time then kind then id; hand-offs and other apps left out; before pages; limit caps; rev follows every change", () => {
  const term = {msgs: [
    {id: 1, t: 100, app: "chat", acked: true, text: "hi", receivedAt: 100, device: "board"},
    {id: 2, t: 150, app: "chat", fwd: "front-desk", text: "a hand-off"},
    {id: 3, t: 160, app: "guitar", acked: true, text: "other app"},
    {id: 4, t: 300, app: "chat", acked: true, text: "later", receivedAt: 300, replyTo: {kind: "note", id: 1, snippet: "x"}},
    {id: 5, t: 310, app: "chat", text: "not acked (an ask row)"},
  ]};
  const inbox = {notes: [{id: 1, t: 100, app: "chat", from: "terminal", text: "Got it (#1).", routine: true, auto: true}, {id: 2, t: 200, app: "chat", from: "terminal", text: "an answer"}, {id: 3, t: 210, app: "guitar", text: "x"}]};
  const r = boardThread(term, inbox, "chat");
  assert.deepEqual(r.rows.map(x => [x.kind, x.id]), [["msg", 1], ["note", 1], ["note", 2], ["msg", 4]]);
  assert.deepEqual(r.rows[0], {kind: "msg", id: 1, t: 100, text: "hi", device: "board", receivedAt: 100, deliveredAt: null, readAt: null});
  assert.equal(r.rows[1].routine, true); assert.equal(r.more, false);
  assert.deepEqual(boardThread(term, inbox, "chat", {before: 200}).rows.map(x => x.id), [1, 1]);
  const lim = boardThread(term, inbox, "chat", {limit: 2}); assert.deepEqual(lim.rows.map(x => x.id), [2, 4]); assert.equal(lim.more, true);
  assert.equal(boardThread(term, inbox, "chat", {limit: 5000}).rows.length, 4, "limit is capped at 200, never above");
  const rev = r.rev; assert.equal(boardThread(term, inbox, "chat").rev, rev, "same input, same rev");
  term.msgs[0].deliveredAt = 120; assert.notEqual(boardThread(term, inbox, "chat").rev, rev, "a tick on an old row changes rev");
  const rev2 = boardThread(term, inbox, "chat").rev; inbox.notes[1].reaction = "❤️"; assert.notEqual(boardThread(term, inbox, "chat").rev, rev2, "his tapback on a note changes rev");
  assert.deepEqual(boardThread({}, {}, "chat").rows, []);
});

test("boardThread: his ❓ on a Work row is drawn as his message quoting that row (to-do #958); a tapback on a note is not a message", () => {
  const term = {msgs: [
    {id: 7, t: 100, app: "chat", kind: "reaction", react: {agent: "bj1", work: "job", emoji: "❓"}, text: "Run the UI tests", receivedAt: 100},
    {id: 8, t: 110, app: "chat", kind: "reaction", react: {agent: "w1", work: "agent", emoji: "❓"}, text: "Piano store build", receivedAt: 110, readAt: 115},
    {id: 9, t: 120, app: "chat", kind: "reaction", react: {note: 3, emoji: "❤️"}, text: "a note"},
    {id: 10, t: 130, app: "guitar", kind: "reaction", react: {agent: "w2", work: "agent", emoji: "❓"}, text: "other app"},
  ]};
  const r = boardThread(term, {notes: []}, "chat");
  assert.deepEqual(r.rows, [
    {kind: "msg", id: 7, t: 100, text: "❓ What is going on with this job?", ask: "job", replyTo: {kind: "agent", id: 0, agent: "bj1", work: "job", snippet: "Run the UI tests", who: "Job"}, receivedAt: 100, deliveredAt: null, readAt: null},
    {kind: "msg", id: 8, t: 110, text: "❓ What is going on with this agent?", ask: "agent", replyTo: {kind: "agent", id: 0, agent: "w1", work: "agent", snippet: "Piano store build", who: "Agent"}, receivedAt: 110, deliveredAt: null, readAt: 115},
  ]);
});

// ---------------------------------------------------------------- the page and its files
test("board page under --web none: 200 HTML with the CSP and no-store, no CORS; the key only for a document load on this Mac; the key kept in the state dir (0600)", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  assert.match(b.out(), new RegExp(`board:       http://127\\.0\\.0\\.1:${b.port}/board/ \\(this Mac only; chat app chat; key new\\)`));
  const r = await b.req("GET", "/board/");
  assert.equal(r.status, 200); assert.match(r.headers["content-type"], /^text\/html/);
  assert.equal(r.headers["cache-control"], "no-store"); assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["cross-origin-resource-policy"], "same-origin"); assert.equal(r.headers["referrer-policy"], "no-referrer");
  assert.equal(r.headers["cross-origin-opener-policy"], "same-origin"); assert.equal(r.headers["x-frame-options"], "DENY");
  assert.match(r.headers["content-security-policy"], /default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'.*frame-ancestors 'none'/);
  assert.deepEqual(ac(r.headers), []);
  const key = await b.page();
  assert.match(key, /^[A-Za-z0-9_-]{43}$/); assert.equal(await b.page(), key, "the same key for the bridge's life");
  assert.equal((await b.req("GET", "/board/index.html", {"sec-fetch-site": "none", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate"})).text.includes(key), true, "a typed address gets it");
  assert.equal((await b.req("GET", "/board/", {"sec-fetch-site": "same-origin", "sec-fetch-dest": "empty", "sec-fetch-mode": "cors"})).text.includes(key), false, "a fetch of the HTML never carries the key (review S2)");
  const far = await b.req("GET", "/board/", {"x-test-peer": "100.64.0.9"});
  assert.equal(far.status, 200); assert.match(far.text, /name="board-key" content=""/, "another device: the page without a key");
  assert.equal((await b.req("GET", "/board/", {"x-forwarded-for": "100.64.0.9"})).text.includes(key), false, "the ts.net proxy: no key");
  assert.ok(!b.out().includes(key), "the key is never logged");
  const doc = JSON.parse((await b.req("GET", "/v1/doctor")).text);
  assert.equal(doc.board, true); assert.ok(!JSON.stringify(doc).includes(key), "never in /v1/doctor");
  const kf = path.join(b.dir, "jobs", "state", "board-key");
  assert.equal(readFileSync(kf, "utf8").trim(), key, "the key is kept in the state dir (review S1 as revised, msg 262)");
  assert.equal(statSync(kf).mode & 0o777, 0o600, "the key file is 0600");
  const b2 = await bridge(t, ["--no-claude", "--web", "none"]);
  assert.notEqual(await b2.page(), key, "another state dir, another key");
});

test("board key file (#141): kept across a restart (0600, reused), a drifted mode put back, rotated only on --rotate-board-key or BRIDGE_ROTATE_BOARD_KEY", async t => {
  const dir = tempDir(t, "nr-boardkey-");
  const kf = path.join(dir, "jobs", "state", "board-key");
  const start = async (args, env) => {
    const {port, out, kill, child} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none", ...(args || [])],
      env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", ...(env || {})}});
    const page = (await raw(port, "GET", "/board/")).text, key = (/name="board-key" content="([^"]*)"/.exec(page) || [])[1];
    const ok = (await raw(port, "GET", "/v1/todos", {"x-board-key": key, "sec-fetch-site": "same-origin"})).status;
    const gone = child.exitCode !== null || child.signalCode !== null ? null : new Promise(r => child.once("exit", r));
    child.ref(); kill(); await gone; // ref: the helper unrefs it, and an unref'd child's exit keeps nothing waiting
    return {key, out: out(), ok};
  };
  const a = await start();
  assert.match(a.key, /^[A-Za-z0-9_-]{43}$/); assert.equal(a.ok, 200);
  assert.match(a.out, /chat app chat; key new\)/);
  assert.equal(statSync(kf).mode & 0o777, 0o600);
  assert.equal(readFileSync(kf, "utf8").trim(), a.key);
  const b = await start();
  assert.equal(b.key, a.key, "a restart reuses the key: an open board just reconnects");
  assert.match(b.out, /key kept\)/); assert.ok(!b.out.includes(a.key), "the key is never logged");
  chmodSync(kf, 0o644);
  const c = await start();
  assert.equal(c.key, a.key); assert.equal(statSync(kf).mode & 0o777, 0o600, "a drifted mode is put back to 0600");
  const d = await start(["--rotate-board-key"]);
  assert.notEqual(d.key, a.key, "--rotate-board-key: a new key"); assert.match(d.out, /key rotated\)/);
  assert.equal(readFileSync(kf, "utf8").trim(), d.key); assert.equal(statSync(kf).mode & 0o777, 0o600);
  const e = await start([], {BRIDGE_ROTATE_BOARD_KEY: "1"});
  assert.notEqual(e.key, d.key, "BRIDGE_ROTATE_BOARD_KEY=1: a new key");
  const f = await start();
  assert.equal(f.key, e.key, "after a rotate the new key is the kept one");
  writeFileSync(kf, "garbage\n");
  const g = await start();
  assert.notEqual(g.key, e.key); assert.match(g.key, /^[A-Za-z0-9_-]{43}$/, "an unreadable file: a new key");
});

test("boardKeyAt: reuse, 0600, rotate, a symlink or a short key is replaced, an unwritable dir keeps the key in memory", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-boardkeyat-"));
  try {
    const kf = path.join(dir, "s", "board-key");
    const a = boardKeyAt(kf);
    assert.equal(a.how, "new"); assert.equal(statSync(kf).mode & 0o777, 0o600); assert.equal(a.note, "");
    assert.deepEqual(boardKeyAt(kf), {key: a.key, how: "kept", note: ""});
    const r = boardKeyAt(kf, {rotate: true});
    assert.equal(r.how, "rotated"); assert.notEqual(r.key, a.key); assert.equal(boardKeyAt(kf).key, r.key);
    assert.deepEqual(readdirSync(path.dirname(kf)), ["board-key"], "no temp file left behind");
    writeFileSync(kf, "short"); assert.equal(boardKeyAt(kf).how, "new");
    const other = path.join(dir, "other"); writeFileSync(other, r.key); rmSync(kf); symlinkSync(other, kf);
    const s = boardKeyAt(kf);
    assert.equal(s.how, "new", "a symlink is never followed"); assert.ok(!lstatSync(kf).isSymbolicLink()); assert.equal(readFileSync(other, "utf8"), r.key);
    const ro = path.join(dir, "ro"); mkdirSync(ro); chmodSync(ro, 0o500);
    const m = boardKeyAt(path.join(ro, "board-key"));
    chmodSync(ro, 0o700);
    assert.match(m.key, /^[A-Za-z0-9_-]{43}$/); assert.match(m.note, /could not keep the board key/); assert.ok(!m.note.includes(m.key));
    assert.equal(rotateBoardKeySetting(false, "1"), true); assert.equal(rotateBoardKeySetting(false, "yes"), true);
    assert.equal(rotateBoardKeySetting(false, ""), false); assert.equal(rotateBoardKeySetting(false, "0"), false); assert.equal(rotateBoardKeySetting(true, undefined), true);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test("board files: same-origin script/style 200; cross-site, same-site, Origin, a frame and a foreign Host 403; names off the list 404; /board is 301; a foreign link gets the small keyless page", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const js = await b.req("GET", "/board/board.js", {"sec-fetch-site": "same-origin", "sec-fetch-dest": "script"});
  assert.equal(js.status, 200); assert.match(js.headers["content-type"], /^text\/javascript/); assert.equal(js.headers["cache-control"], "no-store"); assert.equal(js.headers["content-security-policy"], undefined);
  assert.equal((await b.req("GET", "/board/board.css", {"sec-fetch-site": "same-origin", "sec-fetch-dest": "style"})).status, 200);
  for (const p of ["/board/icon.png", "/board/apple-touch-icon.png"]) { // the tab icon (the Roundhouse icon): unkeyed like the other board files, same rule 2
    const r = await b.req("GET", p, {"sec-fetch-site": "same-origin", "sec-fetch-dest": "image"});
    assert.equal(r.status, 200, p); assert.equal(r.headers["content-type"], "image/png", p); assert.equal(r.headers["cache-control"], "no-store"); assert.equal(r.headers["content-security-policy"], undefined);
    assert.equal((await b.req("GET", p, {"sec-fetch-site": "cross-site", "sec-fetch-dest": "image"})).status, 403, p + ": never to another site");
  }
  for (const h of [{"sec-fetch-site": "cross-site"}, {"sec-fetch-site": "same-site"}, {origin: "https://example.org"}, {origin: "http://127.0.0.1:1"}, {"sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin"}, {host: "evil.example:" + b.port}]) {
    const r = await b.req("GET", "/board/board.js", h); assert.equal(r.status, 403, JSON.stringify(h)); assert.deepEqual(ac(r.headers), []);
  }
  assert.equal((await b.req("GET", "/board/", {"sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin"})).status, 403);
  assert.equal((await b.req("GET", "/board/", {host: "evil.example:" + b.port})).status, 403, "DNS rebinding never gets the page");
  for (const p of ["/board/server.mjs", "/board/../server.mjs", "/board/%2e%2e/server.mjs", "/board/SOURCE", "/board/x/index.html"]) assert.ok([403, 404].includes((await b.req("GET", p)).status), p);
  assert.equal((await b.req("GET", "/board/../server.mjs")).text.includes("import"), false);
  const red = await b.req("GET", "/board"); assert.equal(red.status, 301); assert.equal(red.headers.location, "/board/");
  const nav = await b.req("GET", "/board/", {"sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document"});
  assert.equal(nav.status, 403); assert.match(nav.text, /href="\/board\/">Open the board/); assert.doesNotMatch(nav.text, /board-key/); assert.equal(nav.headers["x-frame-options"], "DENY");
});

// ---------------------------------------------------------------- the keyed request (rule 4)
test("keyed requests under --web none: the key + same-origin passes with no CORS header; every missing or wrong part is 403", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const key = await b.page(), so = {"sec-fetch-site": "same-origin"};
  const ok = await b.req("GET", "/v1/todos", {...so, "x-board-key": key});
  assert.equal(ok.status, 200, ok.text); assert.deepEqual(ac(ok.headers), []); assert.equal(ok.headers["cache-control"], "no-store"); assert.equal(ok.headers["cross-origin-resource-policy"], "same-origin");
  assert.equal((await b.req("GET", "/v1/todos", so)).status, 403, "without the key: today's lock, pinned");
  const wrong = await b.req("GET", "/v1/todos", {...so, "x-board-key": key.slice(0, -1) + (key.endsWith("A") ? "B" : "A")});
  assert.equal(wrong.status, 403); assert.equal(JSON.parse(wrong.text).error.code, "board-key");
  assert.equal((await b.req("GET", "/v1/todos", {...so, "x-board-key": "short"})).status, 403, "a short key: refused, no throw");
  assert.equal((await b.req("GET", "/v1/todos", {...so, "x-board-key": ""})).status, 403);
  assert.equal((await b.req("GET", "/v1/todos", {"x-board-key": key, "sec-fetch-site": "same-site"})).status, 403, "another port");
  assert.equal((await b.req("GET", "/v1/todos", {"x-board-key": key})).status, 403, "no Sec-Fetch-Site: not a page of ours");
  assert.equal((await b.req("GET", "/v1/todos", {"x-board-key": key, "sec-fetch-site": "cross-site", origin: "https://example.org"})).status, 403);
  assert.equal((await b.req("GET", "/v1/todos", {...so, "x-board-key": key, host: "evil.example:" + b.port})).status, 403, "foreign Host");
  assert.equal((await b.req("GET", "/v1/todos", {...so, "x-board-key": key, "x-test-peer": "100.64.0.9"})).status, 403, "non-loopback peer");
  assert.equal((await b.req("GET", "/v1/todos", {...so, "x-board-key": key, "x-forwarded-for": "100.64.0.9"})).status, 403, "the ts.net proxy");
  assert.equal((await b.req("OPTIONS", "/v1/todos", {...so, "x-board-key": key})).status, 403);
  assert.equal((await b.req("GET", "/v1/todos", {...so, "x-board-key": key, origin: "http://127.0.0.1:" + (b.port + 1)})).status, 403, "Origin of another port");
  assert.equal((await b.req("GET", "/v1/todos", {...so, "x-board-key": key, origin: b.origin})).status, 200, "its own Origin");
  for (const p of READS) { const r = await b.keyed("GET", p); assert.equal(r.status, 200, p + " " + r.text); }
});

test("the board list is exact: keyed writes and reads off the list are 403 and change nothing (no row, no live stamp)", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  await b.page();
  const live0 = JSON.parse((await b.req("GET", "/v1/status")).text).terminalLive, n0 = b.allRows().length;
  const tries = [["GET", "/v1/terminal?since=0&app=chat"], ["GET", "/v1/inbox?app=chat"], ["POST", "/v1/todos", {kind: "fix", title: "x"}], ["POST", "/v1/todos/1/action", {action: "delete"}],
    ["POST", "/v1/asks/x", {answers: {}}], ["POST", "/v1/inbox", {text: "x"}], ["DELETE", "/v1/sessions/x"], ["POST", "/v1/terminal/done", {id: 1}], ["POST", "/v1/terminal/react", {}],
    ["POST", "/v1/terminal/read", {}], ["POST", "/v1/terminal/chat", {text: "x"}], ["POST", "/v1/terminal/", {text: "x"}], ["POST", "//v1/terminal", {text: "x"}], ["GET", "/v1/agents/x"],
    ["POST", "/v1/agents/auto", {}], ["HEAD", "/v1/terminal"], ["PUT", "/v1/terminal", {text: "x"}], ["GET", "/v1/desk"], ["GET", "/v1/doctor"], ["GET", "/board/board.js"], ["GET", "/v1/images/x"]];
  for (const [m, p, body] of tries) { const r = await b.keyed(m, p, body); assert.equal(r.status, 403, m + " " + p + " " + r.text); }
  assert.equal(b.allRows().length, n0, "no row added");
  assert.equal(JSON.parse((await b.req("GET", "/v1/status")).text).terminalLive, live0, "no keyed request marked a watcher live");
});

// ---------------------------------------------------------------- sending (the one write)
for (const web of ["none", "open"]) test(`sending under --web ${web}: a keyed same-origin JSON POST adds one chat row with device board that the watcher gets; every refused send adds no row`, async t => {
  const b = await bridge(t, ["--no-claude", "--web", web]);
  const key = await b.page(), good = {"x-board-key": key, "sec-fetch-site": "same-origin", origin: b.origin, "content-type": "application/json"};
  const r = await b.req("POST", "/v1/terminal", good, {text: "hi from the board"});
  assert.equal(r.status, 200, r.text); assert.deepEqual(ac(r.headers), [], "no CORS header on a keyed answer, in either mode");
  const row = JSON.parse(r.text); assert.equal(row.app, "chat"); assert.equal(row.device, "board");
  assert.match(b.out(), new RegExp(`terminal #${row.id} \\[chat\\] \\(board\\)`));
  const w = JSON.parse((await b.req("GET", "/v1/terminal?since=0&app=chat")).text).msgs;
  assert.deepEqual(w.map(m => [m.id, m.text]), [[row.id, "hi from the board"]], "the AI's watcher poll returns it");
  const n = b.allRows().length;
  const bad = [
    [{...good, "x-board-key": undefined}, {text: "x"}, web === "none" ? 403 : 200], // without the key: under open today's open POST (pinned), under none the lock
    [{...good, "x-board-key": key + "x"}, {text: "x"}, 403], [{...good, "sec-fetch-site": "same-site"}, {text: "x"}, 403],
    [{...good, origin: "http://127.0.0.1:" + (b.port + 1)}, {text: "x"}, 403], [{...good, origin: "https://example.org"}, {text: "x"}, 403],
    [{...good, host: "evil.example:" + b.port, origin: "http://evil.example:" + b.port}, {text: "x"}, 403], [{...good, "x-test-peer": "100.64.0.9"}, {text: "x"}, 403],
    [{...good, "content-type": "text/plain"}, JSON.stringify({text: "x"}), 415], [good, {}, 400], [good, {text: "   "}, 400], [good, {text: "y".repeat(20001)}, 400],
    [good, JSON.stringify({text: "z".repeat(66 * 1024)}), 413], [good, "not json", 400],
  ];
  let opened = 0;
  for (const [h, body, code] of bad) {
    const hh = {...h}; for (const k of Object.keys(hh)) if (hh[k] === undefined) delete hh[k];
    const x = await b.req("POST", "/v1/terminal", hh, body); assert.equal(x.status, code, JSON.stringify(Object.keys(hh)) + " " + x.text);
    if (code === 200) opened++;
  }
  assert.equal(b.allRows().length, n + opened, "no refused send added a row");
});

test("sending cannot be widened: app, ?app=, x-nr-app, x-nr-device, fwd, src, label, shot, oneoff are ignored; the 31st send in a minute is 429", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const r = await b.keyed("POST", "/v1/terminal?app=guitar", {text: "one", app: "all", fwd: "front-desk", src: "guitar", label: "L", shot: "/etc/passwd", oneoff: true, device: "ipad"}, {"x-nr-app": "guitar", "x-nr-device": "nIPAD"});
  assert.equal(r.status, 200, r.text);
  const rows = b.allRows(); assert.equal(rows.length, 1, "one row, not one per Worker");
  assert.equal(rows[0].app, "chat"); assert.equal(rows[0].device, "board");
  for (const k of ["fwd", "src", "label", "oneoff"]) assert.equal(rows[0][k], undefined, k);
  assert.equal(rows[0].shot, null);
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "two", app: "front-desk"})).status, 200);
  assert.deepEqual(b.allRows().map(m => m.app), ["chat", "chat"]);
  for (let i = 2; i < 30; i++) assert.equal((await b.keyed("POST", "/v1/terminal", {text: "m" + i})).status, 200, "send " + (i + 1));
  const n = b.allRows().length; assert.equal(n, 30);
  const slow = await b.keyed("POST", "/v1/terminal", {text: "31st"}); assert.equal(slow.status, 429); assert.match(slow.text, /slow down/);
  assert.equal(b.allRows().length, n, "the 429 added no row");
});

test("profile.boardApp moves the board's conversation; all / front-desk / a bad id turns the board off with a banner line", async t => {
  const g = await bridge(t, ["--no-claude", "--web", "none"], {}, {boardApp: "guitar"});
  assert.equal((await g.keyed("POST", "/v1/terminal", {text: "to guitar"})).status, 200);
  assert.deepEqual(g.allRows().map(m => [m.app, m.device]), [["guitar", "board"]]);
  const th = JSON.parse((await g.keyed("GET", "/v1/board/thread")).text); assert.equal(th.app, "guitar"); assert.deepEqual(th.rows.filter(x => x.kind === "msg").map(x => x.text), ["to guitar"]);
  for (const bad of ["all", "front-desk", "no good"]) {
    const x = await bridge(t, ["--no-claude", "--web", "open"], {}, {boardApp: bad});
    assert.match(x.out(), /board:       off \(profile\.boardApp .* is not a plain app id/); assert.equal((await x.req("GET", "/board/")).status, 404, bad);
  }
});

test("R6a: a board message is answered like any Roundhouse message: routine ack while a watcher is live; with nobody listening the read-only helper answers", async t => {
  const dir = tempDir(t, "nr-board-claude-"), bin = path.join(dir, "fake-claude");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat > /dev/null\necho '{"type":"result","subtype":"success","result":"the quick answer","is_error":false,"total_cost_usd":0}'\n`); chmodSync(bin, 0o755);
  const b = await bridge(t, ["--web", "none"], {CLAUDE_BIN: bin});
  const off = JSON.parse((await b.keyed("POST", "/v1/terminal", {text: "anyone there?"})).text);
  assert.equal(off.live, false); assert.match(off.ack, /A quick read-only answer is coming\./);
  const quick = await waitFor(async () => JSON.parse((await b.keyed("GET", "/v1/board/thread")).text).rows.find(r => r.kind === "note" && /the quick answer/.test(r.text)));
  assert.ok(quick, "the helper's answer shows in the board's thread");
  await b.req("GET", "/v1/terminal?since=999&app=chat"); // a watcher for chat polls
  const on = JSON.parse((await b.keyed("POST", "/v1/terminal", {text: "and now?"})).text);
  assert.equal(on.live, true); assert.equal(on.ack, `Got it (#${on.id}).`);
  const note = JSON.parse((await b.keyed("GET", "/v1/board/thread")).text).rows.find(r => r.kind === "note" && r.text === on.ack);
  assert.equal(note.routine, true, "the live ack is a routine note (drawn as ticks)");
});

// ---------------------------------------------------------------- the token (review R1) and the off switch
test("--token: the key never replaces the token: keyed without a bearer is 401 for every listed route (the send adds no row); key + bearer 200; a wrong bearer 401", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none", "--token", "tok-9"]);
  const key = await b.page(); assert.match(key, /^[A-Za-z0-9_-]{43}$/, "the page is still served (it asks for the token)");
  for (const p of READS) { const r = await b.keyed("GET", p); assert.equal(r.status, 401, p); assert.equal(JSON.parse(r.text).error.code, "token"); }
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "x"})).status, 401); assert.equal(b.allRows().length, 0);
  for (const p of READS) assert.equal((await b.keyed("GET", p, null, {authorization: "Bearer tok-9"})).status, 200, p);
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "with the token"}, {authorization: "Bearer tok-9"})).status, 200); assert.equal(b.allRows().length, 1);
  assert.equal((await b.keyed("GET", "/v1/todos", null, {authorization: "Bearer nope"})).status, 401);
  const o = await bridge(t, ["--no-claude", "--web", "open", "--token", "tok-9"]);
  assert.equal((await o.req("GET", "/v1/todos", {"sec-fetch-site": "same-origin"})).status, 401, "open + token, no key: today's 401");
  assert.equal((await o.keyed("GET", "/v1/todos")).status, 401);
});

test("--board-page off (and an unknown value): no page, no keyed pass, a keyed request is a plain browser request; banner says off", async t => {
  const n = await bridge(t, ["--no-claude", "--web", "none", "--board-page", "off"]);
  assert.match(n.out(), /board:       off\n/);
  assert.equal((await n.req("GET", "/board/", {"sec-fetch-site": "none"})).status, 404);
  assert.equal((await n.req("GET", "/board/board.js", {"sec-fetch-site": "same-origin"})).status, 403, "the lock");
  assert.equal((await n.req("POST", "/v1/terminal", {"x-board-key": "anything", "sec-fetch-site": "same-origin", origin: n.origin, "content-type": "application/json"}, {text: "x"})).status, 403);
  assert.equal(n.allRows().length, 0); assert.equal(JSON.parse((await n.req("GET", "/v1/doctor")).text).board, false);
  const o = await bridge(t, ["--no-claude", "--web", "open"], {BRIDGE_BOARD: "banana"});
  assert.match(o.out(), /board:       off \(did not understand --board-page\/BRIDGE_BOARD banana\)/);
  assert.equal((await o.req("GET", "/board/")).status, 404);
  const p = await bridge(t, ["--no-claude", "--web", "open"], {}, {board: "off"});
  assert.equal((await p.req("GET", "/board/")).status, 404, "profile.board off");
});

// ---------------------------------------------------------------- the thread route (review R2)
test("GET /v1/board/thread: keyed only in both modes; time order; rev answers unchanged; ticks and reactions change rev; ten reads mark nothing", async t => {
  for (const web of ["none", "open"]) {
    const b = await bridge(t, ["--no-claude", "--web", web]);
    assert.equal((await b.req("GET", "/v1/board/thread")).status, 403, web + ": a program without the key");
    assert.equal((await b.req("GET", "/v1/board/thread", {origin: "https://example.org"})).status, 403, web + ": another page");
  }
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  await b.req("POST", "/v1/terminal", {"content-type": "application/json", "x-nr-device": "nIPAD"}, {app: "chat", text: "from the iPad"});
  await b.req("POST", "/v1/terminal", {"content-type": "application/json"}, {app: "guitar", text: "other app"});
  await b.req("POST", "/v1/terminal", {"content-type": "application/json"}, {app: "chat", text: "a hand-off", fwd: "front-desk"});
  await b.keyed("POST", "/v1/terminal", {text: "from the board"});
  await b.req("POST", "/v1/inbox", {"content-type": "application/json"}, {text: "an answer", app: "chat"});
  const t1 = JSON.parse((await b.keyed("GET", "/v1/board/thread")).text);
  assert.deepEqual(t1.rows.filter(r => r.kind === "msg").map(r => [r.text, r.device || null]), [["from the iPad", "nIPAD"], ["from the board", "board"]]);
  assert.ok(t1.rows.some(r => r.kind === "note" && r.text === "an answer")); assert.ok(!t1.rows.some(r => /other app|hand-off/.test(r.text)));
  for (let i = 1; i < t1.rows.length; i++) assert.ok(t1.rows[i - 1].t <= t1.rows[i].t, "time order");
  const statusBefore = JSON.parse((await b.req("GET", "/v1/status?app=chat")).text), rowsBefore = b.allRows();
  for (let i = 0; i < 10; i++) await b.keyed("GET", "/v1/board/thread?since=" + t1.rev);
  const statusAfter = JSON.parse((await b.req("GET", "/v1/status?app=chat")).text);
  for (const k of ["aiLive", "aiState", "terminalLive", "deskLive"]) assert.equal(statusAfter[k], statusBefore[k], k);
  assert.deepEqual(b.allRows(), rowsBefore, "no delivery or read mark");
  assert.equal(t1.build, readFileSync(new URL("../bridge/board/SOURCE", import.meta.url), "utf8").trim(), "#2019: the build served now");
  assert.deepEqual(JSON.parse((await b.keyed("GET", "/v1/board/thread?since=" + t1.rev)).text), {unchanged: true, rev: t1.rev, build: t1.build});
  await b.req("GET", "/v1/terminal?since=0&app=chat"); // the watcher prints the rows: delivered
  const t2 = JSON.parse((await b.keyed("GET", "/v1/board/thread?since=" + t1.rev)).text);
  assert.notEqual(t2.rev, t1.rev); assert.ok(t2.rows.filter(r => r.kind === "msg").every(r => r.deliveredAt), "the ticks moved");
  const mine = t2.rows.find(r => r.text === "from the board");
  await b.req("POST", "/v1/terminal/react", {"content-type": "application/json"}, {id: mine.id, emoji: "\u{1F44D}"});
  const t3 = JSON.parse((await b.keyed("GET", "/v1/board/thread?since=" + t2.rev)).text);
  assert.notEqual(t3.rev, t2.rev); assert.equal(t3.rows.find(r => r.id === mine.id && r.kind === "msg").reaction, "\u{1F44D}");
  const older = JSON.parse((await b.keyed("GET", "/v1/board/thread?before=" + (t3.rows[t3.rows.length - 1].t + 1) + "&limit=1")).text);
  assert.equal(older.rows.length, 1); assert.equal(older.more, true);
});

test("R3: the inbox ticks carry text, device and replyTo, so a client can draw a message another device or the board sent", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  await b.keyed("POST", "/v1/terminal", {text: "typed in the board", replyTo: {kind: "note", id: 1, snippet: "s"}});
  const ib = JSON.parse((await b.req("GET", "/v1/inbox?app=chat")).text);
  assert.deepEqual(ib.ticks.map(x => [x.text, x.device, x.replyTo && x.replyTo.id]), [["typed in the board", "board", 1]]);
});

test("a keyed board message with replyTo {kind: todo, id} (Reply on a to-do, #2013) is stored as a to-do quote, the title from the store; a row not in the store is refused (400 bad-reply, to-do #195), never sent plain", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const todo = JSON.parse((await b.req("POST", "/v1/todos", {"content-type": "application/json"}, {detail: "why + steps", title: "Sign in to Xcode", kind: "for-you"})).text).todo;
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "what is this?", replyTo: {kind: "todo", id: todo.id}})).status, 200);
  for (const replyTo of [{kind: "todo", id: 999, snippet: "gone row"}, {kind: "todo", id: "x"}]) {
    const r = await b.keyed("POST", "/v1/terminal", {text: "and this one?", replyTo});
    assert.equal(r.status, 400); assert.equal(JSON.parse(r.text).error.code, "bad-reply");
  }
  const rows = await b.rows();
  assert.deepEqual(rows.map(r => [r.text, r.replyTo || null]), [
    ["what is this?", {kind: "todo", id: todo.id, who: "To-do #" + todo.id, snippet: "Sign in to Xcode", facts: {kind: "for-you", priority: "normal", status: "open"}}], // the row's facts for the watcher (plan item 10)
  ]);
});

test("#2013: a board reply on a message or a note keeps {kind, id}, the quote from the stored text (never the client's), and the thread draws it", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const first = JSON.parse((await b.keyed("POST", "/v1/terminal", {text: "is it signed?"})).text);
  const note = JSON.parse((await b.req("POST", "/v1/inbox", {"content-type": "application/json"}, {text: "Yes, signed and installed.", app: "chat"})).text);
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "which build?", replyTo: {kind: "note", id: note.id, snippet: "made up"}})).status, 200);
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "never mind", replyTo: {kind: "msg", id: first.id}})).status, 200);
  const th = JSON.parse((await b.keyed("GET", "/v1/board/thread")).text);
  const q = th.rows.filter(x => x.kind === "msg" && x.replyTo).map(x => [x.text, x.replyTo]);
  assert.deepEqual(q, [["which build?", {kind: "note", id: note.id, who: "Claude", snippet: "Yes, signed and installed."}], ["never mind", {kind: "msg", id: first.id, who: "You", snippet: "is it signed?"}]]);
});

test("should-fix 3: ticks leave out the text of the caller's own rows (x-nr-device) and cap the rest at 4,000 characters with textCut", async t => {
  assert.deepEqual(tickText({text: "hi", device: "ipad1"}, "ipad1"), {}, "its own row: no words");
  assert.deepEqual(tickText({text: "hi", device: "board"}, "ipad1"), {text: "hi"});
  assert.deepEqual(tickText({text: "hi"}, "ipad1"), {text: "hi"}, "a row with no device keeps its words");
  assert.deepEqual(tickText({text: "hi", device: "ipad1"}, undefined), {text: "hi"}, "a caller with no device gets every row's words");
  assert.deepEqual(tickText({text: "x".repeat(TICK_TEXT_MAX + 1)}, ""), {text: "x".repeat(TICK_TEXT_MAX), textCut: true});
  assert.deepEqual(tickText({text: "x".repeat(TICK_TEXT_MAX)}, ""), {text: "x".repeat(TICK_TEXT_MAX)});
  const b = await bridge(t, ["--no-claude", "--web", "open"]);
  await b.req("POST", "/v1/terminal", {"x-nr-device": "ipad1", "content-type": "application/json"}, {text: "from the iPad", app: "chat"});
  await b.req("POST", "/v1/terminal", {"x-nr-device": "mac1", "content-type": "application/json"}, {text: "y".repeat(5000), app: "chat"});
  const ticks = async dev => JSON.parse((await b.req("GET", "/v1/inbox?app=chat", dev ? {"x-nr-device": dev} : {})).text).ticks;
  const ipad = await ticks("ipad1");
  assert.equal(ipad.length, 2); assert.equal(ipad[0].text, undefined, "its own row: ticks only"); assert.equal(ipad[0].device, "ipad1");
  assert.equal(ipad[1].text.length, 4000); assert.equal(ipad[1].textCut, true);
  const mac = await ticks("mac1");
  assert.equal(mac[0].text, "from the iPad"); assert.equal(mac[0].textCut, undefined); assert.equal(mac[1].text, undefined);
});

test("should-fix 1: the key and keyed requests need an IP-literal Host; a document load by localhost is 302 to 127.0.0.1; a fetch by localhost gets no key", async t => {
  assert.equal(isIpHost("127.0.0.1:8787"), true); assert.equal(isIpHost("[::1]:8787"), true); assert.equal(isIpHost("localhost:8787"), false); assert.equal(isIpHost("mac.example"), false);
  assert.equal(boardLocalRedirect({host: "localhost:8787"}, "/board/", "127.0.0.1"), "http://127.0.0.1:8787/board/");
  assert.equal(boardLocalRedirect({host: "LOCALHOST:8787", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate"}, "/board/index.html", "::1"), "http://[::1]:8787/board/index.html");
  assert.equal(boardLocalRedirect({host: "localhost:8787", "sec-fetch-dest": "empty", "sec-fetch-mode": "cors"}, "/board/", "127.0.0.1"), null, "a fetch is not redirected");
  assert.equal(boardLocalRedirect({host: "127.0.0.1:8787"}, "/board/", "127.0.0.1"), null);
  const b = await bridge(t, ["--no-claude", "--web", "none"], {BRIDGE_HOSTS: "mac.example"});
  const lh = "localhost:" + b.port;
  const red = await b.req("GET", "/board/", {host: lh, "sec-fetch-site": "none", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate"});
  assert.equal(red.status, 302); assert.equal(red.headers.location, `http://127.0.0.1:${b.port}/board/`); assert.doesNotMatch(red.text, /board-key/);
  const fetched = await b.req("GET", "/board/", {host: lh, "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty", "sec-fetch-mode": "cors"});
  assert.equal(fetched.status, 200); assert.match(fetched.text, /name="board-key" content=""/);
  assert.match((await b.req("GET", "/board/", {host: "mac.example:" + b.port})).text, /name="board-key" content=""/, "a BRIDGE_HOSTS name: the page without a key");
  assert.equal((await b.req("GET", "/board/board.js", {host: lh, "sec-fetch-site": "same-origin", "sec-fetch-dest": "script"})).status, 200, "script and style are not redirected");
  const key = await b.page();
  assert.match(key, /^[A-Za-z0-9_-]{43}$/, "127.0.0.1 still gets the key");
  const so = {"sec-fetch-site": "same-origin", "x-board-key": key};
  assert.equal((await b.req("GET", "/v1/todos", {...so, host: lh})).status, 403, "keyed by localhost: refused");
  assert.equal((await b.req("GET", "/v1/todos", {...so, host: "mac.example:" + b.port})).status, 403, "keyed by a BRIDGE_HOSTS name: refused");
  assert.equal((await b.req("GET", "/v1/todos", {...so, host: "[::1]:" + b.port})).status, 200, "an IPv6 literal passes");
  assert.equal((await b.req("GET", "/v1/todos", so)).status, 200);
});

test("should-fix 6: BRIDGE_TESTS_PEER_HEADER warns in the banner (with or without decisions) and shows in /v1/doctor", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  assert.match(b.out(), /WARNING: BRIDGE_TESTS_PEER_HEADER=x-test-peer/); assert.match(b.out(), /WARNING: {5}BRIDGE_TESTS_PEER_HEADER is set/);
  assert.equal(JSON.parse((await b.req("GET", "/v1/doctor")).text).testsPeerHeader, true);
  const c = await bridge(t, ["--no-claude", "--web", "none"], {BRIDGE_TESTS_PEER_HEADER: ""});
  assert.doesNotMatch(c.out(), /BRIDGE_TESTS_PEER_HEADER/); assert.equal(JSON.parse((await c.req("GET", "/v1/doctor")).text).testsPeerHeader, undefined);
});

// ---------------------------------------------------------------- home (open) unchanged
test("--web open (home): preflight and CORS unchanged without the key; /board/ served; keyed works without CORS; a far peer gets no key; GET /v1/todos bytes equal a board-off bridge's", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "open"]);
  const pre = await b.req("OPTIONS", "/v1/terminal", {origin: "https://other.example", "access-control-request-method": "POST"});
  assert.equal(pre.status, 204); assert.deepEqual(ac(pre.headers), ["access-control-allow-headers", "access-control-allow-methods", "access-control-allow-origin", "access-control-expose-headers"]);
  const cross = await b.req("GET", "/v1/todos", {origin: "https://other.example", "sec-fetch-site": "cross-site"});
  assert.equal(cross.status, 200); assert.equal(cross.headers["access-control-allow-origin"], "*");
  assert.equal((await b.req("GET", "/board/")).status, 200);
  const k = await b.keyed("GET", "/v1/todos"); assert.equal(k.status, 200); assert.deepEqual(ac(k.headers), []);
  assert.equal((await b.keyed("GET", "/v1/inbox")).status, 403, "unlisted");
  assert.match((await b.req("GET", "/board/", {"x-test-peer": "100.64.0.9"})).text, /name="board-key" content=""/);
  assert.equal((await b.req("GET", "/board/", {"sec-fetch-site": "cross-site", origin: "https://other.example"})).status, 403, "another page cannot read the board, even at home");
  const off = await bridge(t, ["--no-claude", "--web", "open", "--board-page", "off"]);
  const a1 = await b.req("GET", "/v1/todos"), a2 = await off.req("GET", "/v1/todos");
  assert.equal(a1.text, a2.text); assert.deepEqual(ac(a1.headers), ac(a2.headers));
});

// ---------------------------------------------------------------- the committed page
test("board.css, to-do #920: Settings' tabs never scroll sideways or fade out a cut tab; 5 and 6 tabs fall into even rows, sized in the tabs' em", () => {
  const css = readFileSync(new URL("../board/static/board.css", import.meta.url), "utf8");
  const rule = sel => (css.match(new RegExp(`(?:^|\\n)${sel.replace(/[.]/g, "\\.")} \\{([^}]*)\\}`)) || [])[1] || "";
  assert.match(rule(".settings-tabs"), /flex-wrap: wrap/);
  assert.doesNotMatch(rule(".settings-tabs"), /overflow|nowrap/);
  assert.ok(!css.includes(".settings-tabs::after"), "no fade over a cut tab");
  assert.match(rule(".settings-tabbar"), /container: settings-tabs \/ inline-size/);
  assert.match(rule(".settings-tabbar"), /font-size: \d+px/, "the container's own font, so the queries' em follow Text size");
  for (const n of [5, 6]) assert.match(css, new RegExp(`@container settings-tabs \\(max-width: [\\d.]+em\\) \\{ \\.settings-tabs\\.tabs-${n} \\{ display: grid`));
  assert.doesNotMatch(css, /@container settings-tabs \([^)]*px/, "widths in em, never px");
});

test("bridge/board/index.html: the empty key meta, the wizard icon, no inline script or style, only board.js, notify.js, board.css and the icons; no innerHTML", () => {
  const dir = new URL("../bridge/board/", import.meta.url).pathname;
  const html = readFileSync(path.join(dir, "index.html"), "utf8");
  assert.match(html, /<meta name="board-key" content="">/); assert.match(html, /<link rel="icon" type="image\/png" href="icon.png">/); assert.match(html, /<link rel="apple-touch-icon" href="apple-touch-icon.png">/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, "no inline script"); assert.doesNotMatch(html, /<style|\sstyle=/i, "no inline style");
  assert.deepEqual([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]).sort(), ["apple-touch-icon.png", "board.css", "board.js", "icon.png", "notify.js"]);
  for (const f of ["board.js", "notify.js"]) assert.doesNotMatch(readFileSync(path.join(dir, f), "utf8"), /innerHTML/, f);
});

// ---------------------------------------------------------------- batch 2: tick a to-do, answer a question card, pictures
function pngOf(w, h) {
  const crcT = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const rawPx = Buffer.alloc((w + 1) * h, 0x80); for (let y = 0; y < h; y++) rawPx[y * (w + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk("IHDR", ihdr), chunk("IDAT", zlibSync.deflateSync(rawPx)), chunk("IEND", Buffer.alloc(0))]);
}
const local = {"content-type": "application/json"}; // a program on this Mac: no browser headers
const QUESTIONS = [{question: "Which icon?", header: "Icon", options: [{label: "Moon", description: "the night one"}, {label: "Roll"}]}, {question: "Ship it?", options: [{label: "Yes"}, {label: "No"}]}];
async function seedBatch2(b) {
  const t1 = JSON.parse((await b.req("POST", "/v1/todos", local, {detail: "why + steps", title: "Tick me", kind: "for-you"})).text).todo;
  const t2 = JSON.parse((await b.req("POST", "/v1/todos", local, {detail: "why + steps", title: "Done already", kind: "for-you"})).text).todo;
  await b.req("POST", "/v1/todos/" + t2.id + "/action", local, {action: "done"});
  const q = await b.req("POST", "/v1/asks", local, {id: "question-0001", kind: "question", questions: QUESTIONS, app: "chat"});
  assert.equal(q.status, 200, q.text);
  return {t1: t1.id, t2: t2.id, q: "question-0001"};
}
const todoOf = async (b, id) => JSON.parse((await b.req("GET", "/v1/todos", local)).text).todos.find(x => x.id === id);
const cardOf = async (b, id) => { const s = JSON.parse((await b.req("GET", "/v1/status", local)).text); return [...s.asks, ...s.cards].find(c => c.id === id); };

test("batch 2 pure: the id routes match the whole path and nothing near it; the to-do body takes done / undo only; the answer body keeps answers + byIndex only; the CSP lets blob: pictures in", () => {
  for (const r of ["POST /v1/agents/bjob1/wrong", "POST /v1/agents/agent-a1.b:2/wrong", "POST /v1/agents/" + "a".repeat(64) + "/wrong"]) assert.ok(boardRouteOk(...r.split(" ")), r); // "This is wrong" (docs/plans/2026-12-11-work-reconcile.md)
  for (const r of ["GET /v1/agents/w1/wrong", "POST /v1/agents/w1/wrong/", "POST /v1/agents//wrong", "POST /v1/agents/w%2F1/wrong", "POST /v1/agents/a/b/wrong", "POST /v1/agents/" + "a".repeat(65) + "/wrong", "POST /v1/agents/w1/wrongs", "POST /v1/agents/w1/action", "DELETE /v1/agents/w1/wrong"]) assert.ok(!boardRouteOk(...r.split(" ")), r);
  assert.ok(!boardRouteOk("POST", "/v1/agents/w1/wrong\n"));
  for (const r of ["POST /v1/todos/1/action", "POST /v1/todos/123456789/action", "POST /v1/asks/question-0001", "POST /v1/asks/abc_DEF-12", "GET /v1/images/img_abc123", "GET /v1/images/img_" + "a".repeat(40)]) assert.ok(boardRouteOk(...r.split(" ")), r);
  for (const r of ["GET /v1/todos/1/action", "POST /v1/todos/0/action", "POST /v1/todos/01/action", "POST /v1/todos/1234567890/action", "POST /v1/todos/-1/action", "POST /v1/todos/x/action", "POST /v1/todos/1/action/", "POST /v1/todos/1/actions", "POST /v1/todos//action",
    "POST //v1/todos/1/action", "POST /v1/todos/1/../2/action", "POST /v1/todos/1%2F/action", "DELETE /v1/todos/1/action", "PUT /v1/todos/1/action", "POST /v1/todos/1", "POST /v1/todos",
    "POST /v1/asks/short", "POST /v1/asks/" + "a".repeat(65), "POST /v1/asks/question-0001/x", "POST /v1/asks/question%2F0001", "POST /v1/asks", "GET /v1/asks/question-0001", "DELETE /v1/asks/question-0001", "POST /v1/asks-gone",
    "GET /v1/images/x", "GET /v1/images/img_ABC123", "GET /v1/images/img_abc12", "GET /v1/images/img_abc123/x", "GET /v1/images/img_abc123.png", "POST /v1/images/img_abc123", "POST /v1/images", "GET /v1/images/..%2Finbox.json", "GET /v1/shots/a.png",
    "POST /v1/agents/w1/action", "POST /v1/changes/x/action", "POST /v1/terminal/react"]) assert.ok(!boardRouteOk(...r.split(" ")), r);
  assert.ok(!boardRouteOk("POST", "/v1/asks/question 0001")); assert.ok(!boardRouteOk("POST", "/v1/todos/1/action\n")); assert.ok(!boardRouteOk("GET", "/v1/images/img_abc123\n"), "$ never matches before a newline");
  assert.deepEqual(boardTodoAction("application/json", JSON.stringify({action: "done", order: 3, waitsOn: [1]})), {action: "done"});
  assert.deepEqual(boardTodoAction("application/json; charset=utf-8", JSON.stringify({action: "undo"})), {action: "undo"});
  assert.deepEqual(boardTodoAction("application/json", JSON.stringify({action: "seen"})), {action: "seen"}, "Catch up: the board marks a done row seen");
  assert.deepEqual(boardTodoAction("application/json", JSON.stringify({action: "dismiss", force: true})), {action: "dismiss"}, "to-do #255: the board dismisses a source's row (the bridge refuses it on any other)");
  assert.ok(boardRouteOk("POST", "/v1/todos/seen") && !boardRouteOk("GET", "/v1/todos/seen") && !boardRouteOk("POST", "/v1/todos/seen/1"), "Mark all seen: the exact path only");
  for (const a of ["delete", "block", "unblock", "order", "foryou", "decide", "closes", "", null, undefined, ["done"]]) assert.equal(boardTodoAction("application/json", JSON.stringify({action: a})).error[0], 403, String(a));
  assert.equal(boardTodoAction("text/plain", JSON.stringify({action: "done"})).error[0], 415);
  assert.equal(boardTodoAction("application/json", "nope").error[0], 400); assert.equal(boardTodoAction("application/json", "[]").error[0], 400);
  assert.deepEqual(boardAnswer("application/json", JSON.stringify({answers: {"Q?": "A"}, byIndex: ["A", null], app: "guitar", decision: "allow", device: "x"})), {answers: {"Q?": "A"}, byIndex: ["A", null]});
  assert.deepEqual(boardAnswer("application/json", JSON.stringify({decision: "allow"})), {}, "a decision is never passed on");
  assert.equal(boardAnswer("text/plain", "{}").error[0], 415); assert.equal(boardAnswer("application/json", "x").error[0], 400);
  assert.match(BOARD_CSP, /img-src 'self' data: blob:;/); assert.doesNotMatch(BOARD_CSP, /script-src[^;]*blob:/, "blob: is for pictures only, never scripts");
});

for (const web of ["none", "open"]) test(`batch 2 tick / un-tick under --web ${web}: keyed done and undo are 200 and move the row; delete, block, unblock, order are 403 and change nothing`, async t => {
  const b = await bridge(t, ["--no-claude", "--web", web]);
  const ids = await seedBatch2(b);
  const done = await b.keyed("POST", `/v1/todos/${ids.t1}/action`, {action: "done"});
  assert.equal(done.status, 200, done.text); assert.deepEqual(ac(done.headers), [], "no CORS header on a keyed answer"); assert.equal(done.headers["cache-control"], "no-store");
  assert.equal((await todoOf(b, ids.t1)).done, true);
  assert.match(b.out(), new RegExp(`to-do #${ids.t1}: done`));
  const undo = await b.keyed("POST", `/v1/todos/${ids.t2}/action`, {action: "undo"});
  assert.equal(undo.status, 200, undo.text); assert.equal((await todoOf(b, ids.t2)).done, false);
  const before = JSON.parse((await b.req("GET", "/v1/todos", local)).text);
  for (const body of [{action: "delete"}, {action: "block", waitsOn: [ids.t2]}, {action: "unblock"}, {action: "order", order: 1}, {action: "foryou"}, {action: "Done"}, {action: ["done"]}, {action2: "delete"}, {}]) {
    const r = await b.keyed("POST", `/v1/todos/${ids.t1}/action`, body); assert.equal(r.status, 403, JSON.stringify(body) + " " + r.text);
  }
  assert.equal((await b.keyed("POST", `/v1/todos/${ids.t1}/action`, JSON.stringify({action: "undo"}), {"content-type": "text/plain"})).status, 415);
  assert.equal((await b.keyed("POST", `/v1/todos/${ids.t1}/action`, "nope")).status, 400);
  const after = JSON.parse((await b.req("GET", "/v1/todos", local)).text);
  assert.deepEqual(after.todos, before.todos, "no refused action changed a row (none deleted, none blocked, none reordered)");
  assert.equal(after.last, before.last);
  assert.equal((await b.keyed("POST", "/v1/todos/999/action", {action: "done"})).status, 404, "an unknown row");
  // extra keys beside a good action are dropped (only `action` is read): t1 is ticked again, nothing is deleted or blocked
  const extra = await b.keyed("POST", `/v1/todos/${ids.t1}/action`, {action: "done", extra: 1, action2: "delete", blockedBy: [String(ids.t2)]});
  assert.equal(extra.status, 200, extra.text);
  const row = await todoOf(b, ids.t1);
  assert.ok(row, "not deleted"); assert.equal(row.done, true); assert.equal(row.blockedBy, undefined, "not blocked");
  assert.equal(JSON.parse((await b.req("GET", "/v1/todos", local)).text).todos.length, before.todos.length);
});

test("batch 2 question cards: a keyed answer in Roundhouse's shape (byIndex) answers once, its note in the card's app; a permission card, an unknown id, a decision body are 403/400 and decide nothing", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"], {BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort(), BRIDGE_APPROVER: "user@example.test", BRIDGE_APPROVER_IPS: "100.64.0.7", BRIDGE_WHOIS: ""});
  const ids = await seedBatch2(b);
  const perm = await b.req("POST", "/v1/asks", local, {id: "permission-01", kind: "permission", tool: "Bash", summary: "rm -rf build", app: "chat"});
  assert.equal(JSON.parse(perm.text).decidable, true, perm.text);
  const plan = await b.req("POST", "/v1/asks", local, {id: "plan-card-001", kind: "permission", tool: "ExitPlanMode", summary: "the plan", app: "chat"});
  assert.equal(plan.status, 200);
  const blocked = await b.req("POST", "/v1/asks", local, {id: "blocked-0001", kind: "blocked", tool: "Bash", summary: "x", hash: "h", input: {command: "x"}, app: "chat"});
  assert.equal(blocked.status, 200);
  for (const id of ["permission-01", "plan-card-001", "blocked-0001"]) for (const body of [{decision: "allow"}, {answers: {x: "y"}}, {byIndex: ["allow"]}]) {
    const r = await b.keyed("POST", "/v1/asks/" + id, body); assert.equal(r.status, 403, id + " " + JSON.stringify(body) + " " + r.text); assert.match(r.text, /only question cards/);
    assert.equal((await cardOf(b, id)).id, id, "the card is still open");
  }
  assert.equal((await b.keyed("POST", "/v1/asks/no-such-card-1", {byIndex: ["x"]})).status, 403, "an unknown id: 403, never the permission path");
  assert.equal((await b.keyed("POST", "/v1/asks/" + ids.q, JSON.stringify({byIndex: ["Moon", "Yes"]}), {"content-type": "text/plain"})).status, 415);
  assert.equal((await b.keyed("POST", "/v1/asks/" + ids.q, {decision: "allow"})).status, 400, "a decision is not an answer");
  assert.ok(await cardOf(b, ids.q), "still open after the refusals");
  const ans = await b.keyed("POST", "/v1/asks/" + ids.q, {answers: {"Which icon?": "Moon"}, byIndex: ["Moon", ["Yes"]], app: "guitar"});
  assert.equal(ans.status, 200, ans.text); assert.deepEqual(ac(ans.headers), []);
  assert.deepEqual(JSON.parse(ans.text).answers, {"Which icon?": "Moon", "Ship it?": "Yes"}, "byIndex answers every question");
  assert.equal(await cardOf(b, ids.q), undefined, "answered: no longer open");
  const notes = JSON.parse((await b.keyed("GET", "/v1/board/thread")).text).rows.filter(r => r.kind === "note" && /^Answered:/.test(r.text));
  assert.equal(notes.length, 1, "the Answered note is in the card's own app (chat), not the body's guitar");
  assert.equal((await b.keyed("POST", "/v1/asks/" + ids.q, {byIndex: ["Roll", "No"]})).status, 409, "first answer wins");
  for (const id of ["permission-01", "plan-card-001", "blocked-0001"]) assert.equal((await cardOf(b, id)).id, id, "no permission card was decided");
});

test("batch 2 should-fix 1: a card from another app answered on the board puts its Answered note in that card's app thread, not the board's", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const q = await b.req("POST", "/v1/asks", local, {id: "question-tuner", kind: "question", questions: QUESTIONS, app: "tuner"});
  assert.equal(q.status, 200, q.text);
  const ans = await b.keyed("POST", "/v1/asks/question-tuner", {byIndex: ["Moon", "Yes"], app: "chat"});
  assert.equal(ans.status, 200, ans.text);
  const inbox = JSON.parse(readFileSync(path.join(b.dir, "jobs", "state", "inbox.json"), "utf8")).notes.filter(n => /^Answered:/.test(n.text));
  assert.deepEqual(inbox.map(n => n.app), ["tuner"], "one note, in the card's app (the body's app is ignored)");
  assert.equal(inbox[0].auto, true); assert.equal(inbox[0].routine, true);
  const board = JSON.parse((await b.keyed("GET", "/v1/board/thread")).text).rows.filter(r => /^Answered:/.test(r.text));
  assert.equal(board.length, 0, "nothing in the board's own conversation (chat)");
  assert.match(readFileSync(path.join(b.dir, "jobs", "state", "asks.jsonl"), "utf8").split("\n").find(l => /"ev":"answer"/.test(l)) || "", /"app":"tuner"/);
});

test("batch 2 code review: the new writes are capped (the 61st tick and the 31st answer in a minute are 429 and change nothing); a refused write is not counted; other clients are not capped", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const ids = await seedBatch2(b);
  for (let i = 0; i < 5; i++) assert.equal((await b.keyed("POST", `/v1/todos/${ids.t1}/action`, {action: "delete"})).status, 403, "a refused action is not counted");
  for (let i = 0; i < 60; i++) { const r = await b.keyed("POST", `/v1/todos/${ids.t1}/action`, {action: i % 2 ? "undo" : "done"}); assert.equal(r.status, 200, i + " " + r.text); }
  assert.equal((await todoOf(b, ids.t1)).done, false, "60 ticks: back to not done");
  const slow = await b.keyed("POST", `/v1/todos/${ids.t1}/action`, {action: "done"});
  assert.equal(slow.status, 429, slow.text); assert.match(slow.text, /slow down/); assert.deepEqual(ac(slow.headers), []);
  assert.equal((await todoOf(b, ids.t1)).done, false, "the 429 ticked nothing");
  assert.match(b.out(), /board to-do refused \(429\)/);
  assert.equal((await b.req("POST", `/v1/todos/${ids.t1}/action`, local, {action: "done"})).status, 200, "a program on this Mac (--todo-done) is not the board: no cap");
  for (let i = 0; i < 5; i++) assert.equal((await b.keyed("POST", "/v1/asks/" + ids.q, JSON.stringify({byIndex: ["Moon", "Yes"]}), {"content-type": "text/plain"})).status, 415, "a refused answer is not counted");
  for (let i = 0; i < 30; i++) { const r = await b.keyed("POST", "/v1/asks/" + ids.q, {byIndex: []}); assert.equal(r.status, 400, i + " " + r.text); }
  const slowA = await b.keyed("POST", "/v1/asks/" + ids.q, {byIndex: ["Moon", "Yes"]});
  assert.equal(slowA.status, 429, slowA.text); assert.match(slowA.text, /slow down/);
  assert.ok(await cardOf(b, ids.q), "the 429 answered nothing: the card is still open");
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "still sends"})).status, 200, "the send has its own count");
});

test("batch 2 code review: a keyed path is matched after the URL is normalized, so no dot-segment, escape or absolute form reaches a permission card or another to-do action", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"], {BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort(), BRIDGE_APPROVER: "user@example.test", BRIDGE_APPROVER_IPS: "100.64.0.7", BRIDGE_WHOIS: ""});
  const ids = await seedBatch2(b);
  await b.req("POST", "/v1/asks", local, {id: "permission-01", kind: "permission", tool: "Bash", summary: "rm -rf build", app: "chat"});
  for (const p of ["/v1/asks/" + ids.q + "/../permission-01", "/v1/asks/%70ermission-01", "/v1/asks/permission-01%00", "/v1/asks/permission-01?kind=question", "/v1/asks/permission-01/", "/v1/asks/./permission-01", "http://127.0.0.1:" + b.port + "/v1/asks/permission-01", "//x/v1/asks/permission-01", "/v1/asks/" + ids.q + "%2F..%2Fpermission-01"])
    for (const body of [{decision: "allow"}, {byIndex: ["allow"], kind: "question"}]) {
      const r = await b.keyed("POST", p, body); assert.equal(r.status, 403, p + " " + r.text);
      assert.equal((await cardOf(b, "permission-01")).id, "permission-01", p + ": the permission card is still open");
    }
  for (const p of [`/v1/todos/${ids.t1}/action/../../${ids.t2}`, `/v1/todos/${ids.t1}%2Faction`, `/v1/todos/${ids.t1}/action;x`, `/v1/todos/${ids.t1}/action/.%2e/action2`, `/v1/todos/+${ids.t1}/action`, `/v1/todos/${ids.t1}e0/action`])
    assert.equal((await b.keyed("POST", p, {action: "done"})).status, 403, p);
  assert.equal((await todoOf(b, ids.t1)).done, false);
  assert.equal((await b.keyed("POST", `/v1/todos/${ids.t1}/action?action=delete&app=all`, {action: "done"})).status, 200, "the query is not read");
  assert.equal((await todoOf(b, ids.t1)).done, true, "still there, ticked");
  for (const p of ["/v1/images/img_abc123/../../terminal.json", "/v1/images/..%2F..%2Fterminal.json", "/v1/images/img_abc123%2F..%2F..%2Fterminal", "/v1/images/img_abc123.png", "/v1/images/img_abc123%00"])
    assert.equal((await b.keyed("GET", p)).status, 403, p);
});

test("batch 2 pictures: a keyed GET /v1/images/<id> serves the bytes with no-store and no CORS header; an unknown id 404; without the key the lock refuses", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const png = pngOf(24, 16);
  const up = JSON.parse((await b.req("POST", "/v1/images", {"content-type": "application/octet-stream"}, png)).text);
  assert.match(up.id, /^img_[a-z0-9]+$/);
  const r = await b.keyed("GET", "/v1/images/" + up.id);
  assert.equal(r.status, 200); assert.equal(r.headers["content-type"], "image/png"); assert.equal(r.headers["cache-control"], "no-store"); assert.equal(r.headers["x-content-type-options"], "nosniff"); assert.deepEqual(ac(r.headers), []);
  assert.equal((await b.keyed("GET", "/v1/images/img_nope0000")).status, 404);
  assert.equal((await b.req("GET", "/v1/images/" + up.id, {"sec-fetch-site": "same-origin", "sec-fetch-dest": "image"})).status, 403, "an <img> tag (no key) is still the lock's");
  assert.equal((await b.req("GET", "/v1/images/" + up.id)).status, 200, "a program on this Mac: as before");
});

test("batch 2 refusals from a foreign origin: every new write (tick, answer) and the picture read are 403 without the key, with a wrong key, from another port or site, a foreign Host or another device, and change nothing", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const ids = await seedBatch2(b), key = await b.page();
  const png = pngOf(8, 8), img = JSON.parse((await b.req("POST", "/v1/images", {"content-type": "application/octet-stream"}, png)).text).id;
  const good = {"x-board-key": key, "sec-fetch-site": "same-origin", origin: b.origin, "content-type": "application/json"};
  const variants = [
    ["no key (a page on another port)", {...good, "x-board-key": undefined, "sec-fetch-site": "same-site", origin: "http://127.0.0.1:" + (b.port + 1)}],
    ["no key, cross-site", {...good, "x-board-key": undefined, "sec-fetch-site": "cross-site", origin: "https://example.org"}],
    ["no key, same-origin (the lock, pinned)", {...good, "x-board-key": undefined}],
    ["wrong key", {...good, "x-board-key": key.slice(0, -1) + (key.endsWith("A") ? "B" : "A")}],
    ["right key, same-site", {...good, "sec-fetch-site": "same-site"}],
    ["right key, another port's Origin", {...good, origin: "http://127.0.0.1:" + (b.port + 1)}],
    ["right key, another site's Origin", {...good, "sec-fetch-site": "cross-site", origin: "https://example.org"}],
    ["right key, foreign Host", {...good, host: "evil.example:" + b.port, origin: "http://evil.example:" + b.port}],
    ["right key, another device", {...good, "x-test-peer": "100.64.0.9"}],
    ["right key, the ts.net proxy", {...good, "x-forwarded-for": "100.64.0.9"}],
  ];
  const writes = [["POST", `/v1/todos/${ids.t1}/action`, {action: "done"}], ["POST", `/v1/todos/${ids.t2}/action`, {action: "undo"}], ["POST", "/v1/asks/" + ids.q, {byIndex: ["Moon", "Yes"]}], ["GET", "/v1/images/" + img]];
  const todos0 = JSON.parse((await b.req("GET", "/v1/todos", local)).text).todos;
  for (const [why, h] of variants) for (const [m, p, body] of writes) {
    const hh = {...h}; for (const k of Object.keys(hh)) if (hh[k] === undefined) delete hh[k];
    if (m === "GET") { delete hh["content-type"]; if (hh.origin === b.origin) delete hh.origin; } // a same-origin GET sends no Origin
    const r = await b.req(m, p, hh, m === "GET" ? undefined : body);
    assert.equal(r.status, 403, why + ": " + m + " " + p + " " + r.text); assert.deepEqual(ac(r.headers), [], why);
    if (m === "GET") assert.ok(!r.text.startsWith("\x89PNG"), why + ": no picture bytes");
  }
  assert.equal((await b.req("OPTIONS", `/v1/todos/${ids.t1}/action`, {origin: "https://example.org", "access-control-request-method": "POST", "access-control-request-headers": "x-board-key,content-type"})).status, 403, "the preflight a foreign page needs for x-board-key");
  assert.deepEqual(JSON.parse((await b.req("GET", "/v1/todos", local)).text).todos, todos0, "no to-do moved");
  assert.ok(await cardOf(b, ids.q), "the question is still open");
});

test("batch 2 with --token: the new writes and the picture need the bearer too (401 without it, nothing changes); with it 200", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none", "--token", "tok-9"]);
  const auth = {authorization: "Bearer tok-9"};
  const t1 = JSON.parse((await b.req("POST", "/v1/todos", {...local, ...auth}, {detail: "why + steps", title: "T", kind: "for-you"})).text).todo.id;
  await b.req("POST", "/v1/asks", {...local, ...auth}, {id: "question-0002", kind: "question", questions: QUESTIONS});
  const img = JSON.parse((await b.req("POST", "/v1/images", {"content-type": "application/octet-stream", ...auth}, pngOf(8, 8))).text).id;
  assert.equal((await b.keyed("POST", `/v1/todos/${t1}/action`, {action: "done"})).status, 401);
  assert.equal((await b.keyed("POST", "/v1/asks/question-0002", {byIndex: ["Moon", "Yes"]})).status, 401);
  assert.equal((await b.keyed("GET", "/v1/images/" + img)).status, 401);
  const todo = JSON.parse((await b.req("GET", "/v1/todos", {...local, ...auth})).text).todos.find(x => x.id === t1); assert.equal(todo.done, false);
  assert.equal((await b.keyed("POST", `/v1/todos/${t1}/action`, {action: "done"}, auth)).status, 200);
  assert.equal((await b.keyed("POST", "/v1/asks/question-0002", {byIndex: ["Moon", "Yes"]}, auth)).status, 200);
  assert.equal((await b.keyed("GET", "/v1/images/" + img, null, auth)).status, 200);
});

test("board: the Changes filters are not the board's to change (#1998 QF8): a keyed POST /v1/changes/filters is 403 and changes nothing", async t => {
  const b = await bridge(t);
  const r = await b.keyed("POST", "/v1/changes/filters", {maxAgeDays: 1});
  assert.equal(r.status, 403);
  assert.ok(!existsSync(path.join(b.dir, "jobs", "state", "changes.json")), "nothing written");
});

// ---------------------------------------------------------------- his tapbacks from the board (#2002)
const HEART = "\u2764\uFE0F", UP = "\u{1F44D}";
const noteIn = async (b, app, text) => JSON.parse((await b.req("POST", "/v1/inbox", local, {text: text || "a note for " + app, app})).text);
const inboxNote = async (b, id) => JSON.parse((await b.req("GET", "/v1/inbox?since=0&app=chat", local)).text).notes.find(n => n.id === id);
const reactRows = b => b.allRows().filter(m => m.kind === "reaction");

test("#2002 pure: POST /v1/inbox/react is on the board list (exactly); the body keeps note + emoji only", () => {
  assert.ok(boardRouteOk("POST", "/v1/inbox/react"));
  for (const r of ["GET /v1/inbox/react", "POST /v1/inbox/react/", "POST /v1/inbox/reacts", "POST //v1/inbox/react", "POST /v1/inbox", "PUT /v1/inbox/react", "POST /v1/inbox/react/1", "post /v1/inbox/react"]) assert.ok(!boardRouteOk(...r.split(" ")), r);
  assert.deepEqual(boardReact("application/json", JSON.stringify({note: 7, emoji: HEART, app: "guitar", device: "x", from: "me"})), {note: 7, emoji: HEART});
  assert.deepEqual(boardReact("application/json; charset=utf-8", JSON.stringify({note: "12", emoji: ""})), {note: 12, emoji: ""}, "Roundhouse's string id and the removing \"\"");
  for (const bad of [{emoji: HEART}, {note: 0, emoji: HEART}, {note: -1, emoji: HEART}, {note: 1.5, emoji: HEART}, {note: "1e3", emoji: HEART}, {note: "01", emoji: HEART}, {note: [1], emoji: HEART}, {note: 1}, {note: 1, emoji: null}, {note: 1, emoji: [HEART]}])
    assert.equal(boardReact("application/json", JSON.stringify(bad)).error[0], 400, JSON.stringify(bad));
  assert.equal(boardReact("text/plain", "{}").error[0], 415); assert.equal(boardReact("application/json", "x").error[0], 400); assert.equal(boardReact("application/json", "[]").error[0], 400);
  assert.equal(BOARD_REACTS_PER_MIN, 20); assert.equal(INBOX_REACTS_PER_MIN, 20);
});

for (const web of ["none", "open"]) test(`#2002 board tapback under --web ${web}: a keyed react on a note in the board's thread is stored, queues one kind:reaction row (REACTION, never owed), toggles off with ""; another app's note is 403 and changes nothing`, async t => {
  const b = await bridge(t, ["--no-claude", "--web", web]);
  const mine = await noteIn(b, "chat", "Shall I make the Agents column wider?"), other = await noteIn(b, "guitar", "a guitar note");
  const r = await b.keyed("POST", "/v1/inbox/react", {note: mine.id, emoji: HEART, app: "guitar"});
  assert.equal(r.status, 200, r.text); assert.deepEqual(ac(r.headers), [], "no CORS header on a keyed answer");
  assert.equal(JSON.parse(r.text).reaction, HEART);
  const rows = reactRows(b); assert.equal(rows.length, 1);
  assert.equal(rows[0].app, "chat", "the reaction row is in the note's (the board's) app, never the body's"); assert.deepEqual(rows[0].react, {note: mine.id, emoji: HEART});
  assert.equal(rows[0].acked, undefined, "no ticks, no canned ack: never owed");
  const w = JSON.parse((await b.req("GET", "/v1/terminal?since=0&app=chat")).text).msgs;
  assert.ok(w.some(m => m.kind === "reaction" && m.react.note === mine.id), "the AI's watcher poll gets it (printed as REACTION)");
  const th = JSON.parse((await b.keyed("GET", "/v1/board/thread")).text);
  assert.equal(th.rows.find(x => x.kind === "note" && x.id === mine.id).reaction, HEART, "the thread shows it");
  assert.equal(JSON.parse((await b.keyed("POST", "/v1/inbox/react", {note: mine.id, emoji: HEART})).text).row, null, "the same again (a retry) queues nothing");
  const off = await b.keyed("POST", "/v1/inbox/react", {note: mine.id, emoji: ""}); assert.equal(off.status, 200, off.text); assert.equal(JSON.parse(off.text).reaction, null);
  assert.deepEqual(reactRows(b).map(m => m.react), [{note: mine.id, emoji: HEART}, {note: mine.id, emoji: HEART, off: true}]);
  const n0 = b.allRows().length;
  const x = await b.keyed("POST", "/v1/inbox/react", {note: other.id, emoji: UP}); assert.equal(x.status, 403, x.text); assert.match(x.text, /its own conversation/);
  const box = JSON.parse((await b.req("GET", "/v1/inbox?since=0&app=guitar", local)).text);
  assert.equal(box.notes.find(n => n.id === other.id).reaction, undefined, "another app's note: untouched"); assert.equal(b.allRows().length, n0, "no row");
  assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: mine.id, emoji: "\u{1F600}"})).status, 400, "only the five tapbacks");
  assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: 99999, emoji: HEART})).status, 404);
  assert.equal((await b.keyed("POST", "/v1/inbox/react", JSON.stringify({note: mine.id, emoji: UP}), {"content-type": "text/plain"})).status, 415);
  assert.equal((await b.keyed("POST", "/v1/inbox/react", JSON.stringify({note: mine.id, emoji: "x".repeat(5000)}))).status, 413);
  assert.equal(b.allRows().length, n0, "no refused tapback added a row");
});

test("#2002 profile.boardApp: the board reacts to its own app's notes, and a chat (Roundhouse) note is then 403", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"], {}, {boardApp: "guitar"});
  const g = await noteIn(b, "guitar"), c = await noteIn(b, "chat");
  assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: g.id, emoji: UP})).status, 200);
  assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: c.id, emoji: UP})).status, 403);
  assert.deepEqual(reactRows(b).map(m => [m.app, m.react.note]), [["guitar", g.id]]);
});

for (const web of ["none", "open"]) test(`#2002 board tapback refusals under --web ${web}: no key, a wrong key, another port or site, a foreign Host, another device (tailnet, with and without Origin), the ts.net proxy are 403 and change nothing`, async t => {
  const b = await bridge(t, ["--no-claude", "--web", web]);
  const note = await noteIn(b, "chat"), key = await b.page();
  const good = {"x-board-key": key, "sec-fetch-site": "same-origin", origin: b.origin, "content-type": "application/json"};
  const variants = [
    ["right key, same-site", {...good, "sec-fetch-site": "same-site"}],
    ["wrong key", {...good, "x-board-key": key.slice(0, -1) + (key.endsWith("A") ? "B" : "A")}],
    ["right key, no Sec-Fetch-Site", {...good, "sec-fetch-site": undefined}],
    ["right key, another port's Origin", {...good, origin: "http://127.0.0.1:" + (b.port + 1)}],
    ["right key, another site's Origin", {...good, "sec-fetch-site": "cross-site", origin: "https://example.org"}],
    ["right key, foreign Host", {...good, host: "evil.example:" + b.port, origin: "http://evil.example:" + b.port}],
    ["right key, localhost Host", {...good, host: "localhost:" + b.port, origin: "http://localhost:" + b.port}],
    ["right key, another device", {...good, "x-test-peer": "100.64.0.9"}],
    ["right key, the ts.net proxy", {...good, "x-forwarded-for": "100.64.0.9"}],
    ...(web === "none" ? [
      ["no key, same-origin (the lock, pinned)", {...good, "x-board-key": undefined}],
      ["no key, a page on another port", {...good, "x-board-key": undefined, "sec-fetch-site": "same-site", origin: "http://127.0.0.1:" + (b.port + 1)}],
      ["no key, cross-site", {...good, "x-board-key": undefined, "sec-fetch-site": "cross-site", origin: "https://example.org"}],
      ["no key, tailnet device with an Origin", {"content-type": "application/json", "x-test-peer": "100.64.0.9", origin: "https://other.example"}],
      ["no key, tailnet device with Sec-Fetch-Site", {"content-type": "application/json", "x-test-peer": "100.64.0.9", "sec-fetch-site": "cross-site"}],
    ] : []),
  ];
  for (const [why, h] of variants) {
    const hh = {...h}; for (const k of Object.keys(hh)) if (hh[k] === undefined) delete hh[k];
    const r = await b.req("POST", "/v1/inbox/react", hh, {note: note.id, emoji: HEART});
    assert.equal(r.status, 403, why + ": " + r.text); assert.deepEqual(ac(r.headers), [], why);
  }
  if (web === "none") assert.equal((await b.req("OPTIONS", "/v1/inbox/react", {origin: "https://example.org", "access-control-request-method": "POST", "access-control-request-headers": "x-board-key,content-type"})).status, 403, "the preflight a foreign page needs");
  assert.equal(reactRows(b).length, 0, "no reaction row"); assert.equal((await inboxNote(b, note.id)).reaction, undefined, "the note has no reaction");
  if (web === "open") { // home: Roundhouse's own unkeyed call is as before
    const r = await b.req("POST", "/v1/inbox/react", local, {note: note.id, emoji: HEART}); assert.equal(r.status, 200, "an unkeyed program call (Roundhouse) under --web open: unchanged");
  }
});

test("#2002 board tapbacks are capped: the 21st real one in a minute is 429 and changes nothing; a refused one or a repeat is not counted; Roundhouse (unkeyed) has its own count; sending has its own count", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const note = await noteIn(b, "chat"), other = await noteIn(b, "guitar");
  for (let i = 0; i < 5; i++) assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: other.id, emoji: UP})).status, 403, "a refused tapback is not counted");
  for (let i = 0; i < 20; i++) {
    const emoji = i % 2 ? "" : HEART;
    const r = await b.keyed("POST", "/v1/inbox/react", {note: note.id, emoji}); assert.equal(r.status, 200, i + " " + r.text);
    const again = await b.keyed("POST", "/v1/inbox/react", {note: note.id, emoji}); assert.equal(again.status, 200, "a repeat " + i); assert.equal(JSON.parse(again.text).row, null, "a repeat queues nothing and is not counted");
  }
  const n = reactRows(b).length; assert.equal(n, 20);
  const slow = await b.keyed("POST", "/v1/inbox/react", {note: note.id, emoji: UP});
  assert.equal(slow.status, 429, slow.text); assert.match(slow.text, /slow down/); assert.deepEqual(ac(slow.headers), []);
  assert.equal(reactRows(b).length, n, "the 429 queued nothing"); assert.equal((await inboxNote(b, note.id)).reaction, undefined);
  assert.match(b.out(), /board reaction refused \(429\)/);
  assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: note.id, emoji: ""})).status, 200, "past the cap, a repeat (nothing to change) is still 200");
  assert.equal((await b.req("POST", "/v1/inbox/react", local, {note: note.id, emoji: UP})).status, 200, "a program on this Mac (Roundhouse's call) is not the board's count");
  assert.equal((await b.keyed("POST", "/v1/terminal", {text: "still sends"})).status, 200);
});

test("#2002 unkeyed POST /v1/inbox/react (Roundhouse) keeps working for normal use and is capped at 20 real wakes a minute; repeats are free; any app's note as before", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const chat = await noteIn(b, "chat"), guitar = await noteIn(b, "guitar");
  const nr = (note, emoji) => b.req("POST", "/v1/inbox/react", local, {note: note.id, emoji});
  for (const [n, e] of [[chat, HEART], [chat, HEART], [chat, UP], [guitar, UP], [chat, ""]]) assert.equal((await nr(n, e)).status, 200, "Roundhouse's normal use: react, retry, change, another app's note, take it off");
  assert.equal(reactRows(b).length, 4, "the retry woke nothing");
  for (let i = 0; i < 16; i++) { const r = await nr(guitar, i % 2 ? UP : ""); assert.equal(r.status, 200, i + " " + r.text); assert.equal((await nr(guitar, i % 2 ? UP : "")).status, 200, "a repeat is free"); }
  assert.equal(reactRows(b).length, 20);
  const slow = await nr(chat, HEART); assert.equal(slow.status, 429, slow.text); assert.match(slow.text, /slow down/);
  assert.equal(reactRows(b).length, 20, "the 429 queued nothing"); assert.equal((await inboxNote(b, chat.id)).reaction, undefined);
  assert.match(b.out(), /reaction refused \(429\)/);
  assert.equal((await nr(guitar, UP)).status, 200, "a repeat past the cap is still 200");
  assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: chat.id, emoji: HEART})).status, 200, "the board has its own count");
});

test("#2002 board tapbacks with --token: 401 without the bearer (nothing changes); 200 with it", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none", "--token", "tok-9"]);
  const auth = {authorization: "Bearer tok-9"};
  const note = JSON.parse((await b.req("POST", "/v1/inbox", {...local, ...auth}, {text: "x", app: "chat"})).text);
  assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: note.id, emoji: HEART})).status, 401);
  assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: note.id, emoji: HEART}, {authorization: "Bearer nope"})).status, 401);
  assert.equal(reactRows(b).length, 0);
  assert.equal((await b.keyed("POST", "/v1/inbox/react", {note: note.id, emoji: HEART}, auth)).status, 200);
  assert.equal(reactRows(b).length, 1);
});

test("#2019 buildReader: the served build is read from SOURCE at serve time, again only when its stat changes, so a rebuild under a running bridge is seen; junk or no file is \"\"", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-board-build-")), f = path.join(dir, "SOURCE");
  try {
    let reads = 0;
    const counted = {statSync: p => statSync(p), readFileSync: (p, e) => { reads++; return readFileSync(p, e); }};
    const read = buildReader(f, counted);
    assert.equal(read(), "", "no SOURCE yet");
    writeFileSync(f, "93b7099eddb6c57d\n");
    assert.equal(read(), "93b7099eddb6c57d");
    const n = reads; for (let i = 0; i < 20; i++) read();
    assert.equal(reads, n, "cached by stat: twenty polls, no read");
    writeFileSync(f, "0123456789abcdef\n"); utimesSync(f, new Date(), new Date(Date.now() + 5000)); // a rebuild (same size)
    assert.equal(read(), "0123456789abcdef", "a rebuild without a restart");
    writeFileSync(f, "<script>alert(1)</script>\n"); utimesSync(f, new Date(), new Date(Date.now() + 10000));
    assert.equal(read(), "", "only a 16-hex stamp is ever served");
    rmSync(f);
    assert.equal(read(), "", "a board with no build");
  } finally { rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

// ---------------------------------------------------------------- his pictures (docs/plans/2026-12-11-board-send-pictures.md)
const SHOT = "2026-12-11T10-20-30-123Z";
test("pictures pure: POST /v1/shot and GET /v1/shots/<the bridge's own name> on the board list, nothing near them; image/png or image/jpeg only; the gate's look counts nothing", () => {
  for (const r of ["POST /v1/shot", `GET /v1/shots/${SHOT}.png`, `GET /v1/shots/${SHOT}.jpg`, `GET /v1/shots/${SHOT}-1.png`, `GET /v1/shots/${SHOT}-99.jpg`]) assert.ok(boardRouteOk(...r.split(" ")), r);
  for (const r of ["GET /v1/shot", "POST /v1/shots", "POST /v1/shot/", `POST /v1/shots/${SHOT}.png`, "GET /v1/shots/a.png", `GET /v1/shots/${SHOT}.jpeg`, `GET /v1/shots/${SHOT}-0.png`, `GET /v1/shots/${SHOT}-100.png`,
    `GET /v1/shots/${SHOT}.png/x`, `GET /v1/shots/%2e%2e%2F${SHOT}.png`, `GET /v1/shots/..%2F${SHOT}.png`, `GET /v1/shots/../${SHOT}.png`, `GET /v1/shots/${SHOT}.png?x=1`, `GET /v1/shots/${SHOT}.PNG`]) assert.ok(!boardRouteOk(...r.split(" ")), r);
  assert.equal(boardShotType("image/png"), null); assert.equal(boardShotType("IMAGE/JPEG "), null);
  for (const t of ["", "image/gif", "image/png; x=1", "application/octet-stream", "text/plain", "application/json", "image/svg+xml"]) assert.equal(boardShotType(t)[0], 415, t);
  const g = rateGate(2, 1000);
  assert.equal(g.full(0), false); g(0); g(1); assert.equal(g.full(2), true); assert.equal(g.full(1000), false, "a look prunes but never counts"); assert.equal(g(1000), true);
});

test("pictures: a keyed upload stores a PNG/JPEG Claude can read and answers its path; the board reads it back (no-store, nosniff, no CORS); the same millisecond twice keeps both", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const png = pngOf(24, 16), up = async (body, type) => b.keyed("POST", "/v1/shot", body, {"content-type": type || "image/png"});
  const r = await up(png);
  assert.equal(r.status, 200, r.text);
  const p = JSON.parse(r.text).path;
  assert.ok(p.startsWith(path.join(b.dir, "jobs", "state", "shots") + path.sep), p);
  assert.match(path.basename(p), /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-[1-9]\d?)?\.png$/);
  assert.ok(readFileSync(p).equals(png), "the bytes he sent, at the path");
  const g = await b.keyed("GET", "/v1/shots/" + path.basename(p));
  assert.equal(g.status, 200); assert.equal(g.headers["content-type"], "image/png"); assert.equal(g.headers["cache-control"], "no-store"); assert.equal(g.headers["x-content-type-options"], "nosniff"); assert.deepEqual(ac(g.headers), []);
  assert.equal((await b.keyed("GET", "/v1/shots/" + SHOT + ".png")).status, 404, "a name in the form that is not there");
  const jpg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1]);
  const many = await Promise.all([1, 2, 3, 4].map(() => up(jpg, "image/jpeg")));
  const paths = many.map(x => JSON.parse(x.text).path);
  assert.equal(new Set(paths).size, 4, "four at once: four files " + paths.join(" "));
  for (const q of paths) { assert.match(q, /\.jpg$/); assert.ok(readFileSync(q).equals(jpg)); assert.ok(boardRouteOk("GET", "/v1/shots/" + path.basename(q)), q); }
});

test("pictures refused: a wrong type 415, words or another format 400, past 10 MB 413, a foreign page or no key 403, with --token 401 without the bearer; nothing is stored", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none", "--token", "sekrit"]);
  const auth = {authorization: "Bearer sekrit"}, png = pngOf(8, 8);
  const shotsDir = path.join(b.dir, "jobs", "state", "shots"), count = () => { try { return readdirSync(shotsDir).length; } catch { return 0; } };
  assert.equal((await b.keyed("POST", "/v1/shot", png, {"content-type": "image/png"})).status, 401, "the key never replaces the token");
  assert.equal((await b.keyed("POST", "/v1/shot", png, {...auth, "content-type": "application/octet-stream"})).status, 415);
  assert.equal((await b.keyed("POST", "/v1/shot", png, {...auth, "content-type": "application/json"})).status, 415);
  assert.equal((await b.keyed("POST", "/v1/shot", "GIF89a......", {...auth, "content-type": "image/png"})).status, 400, "sniffed: not a PNG or JPEG");
  assert.equal((await b.keyed("POST", "/v1/shot", Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]), {...auth, "content-type": "image/png"})).status, 413);
  for (const h of [{"sec-fetch-site": "same-site"}, {origin: "http://127.0.0.1:1"}, {"x-board-key": "wrong"}]) assert.equal((await b.keyed("POST", "/v1/shot", png, {...auth, "content-type": "image/png", ...h})).status, 403, JSON.stringify(h));
  assert.equal((await b.req("POST", "/v1/shot", {...auth, "content-type": "image/png", origin: "http://evil.example", "sec-fetch-site": "cross-site"}, png)).status, 403, "a web page without the key: the lock");
  assert.equal(count(), 0, "nothing stored");
  assert.equal((await b.keyed("POST", "/v1/shot", png, {...auth, "content-type": "image/png"})).status, 200);
  assert.equal(count(), 1);
});

test(`pictures are capped: the ${BOARD_SHOTS_PER_MIN + 1}th keyed upload in a minute is 429 (refused ones not counted); the apps (unkeyed) are not capped`, async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const png = pngOf(8, 8);
  assert.equal((await b.keyed("POST", "/v1/shot", "nope", {"content-type": "image/png"})).status, 400, "refused: not counted");
  for (let i = 0; i < BOARD_SHOTS_PER_MIN; i++) assert.equal((await b.keyed("POST", "/v1/shot", png, {"content-type": "image/png"})).status, 200, "upload " + (i + 1));
  const r = await b.keyed("POST", "/v1/shot", png, {"content-type": "image/png"});
  assert.equal(r.status, 429); assert.match(r.text, /slow down/);
  assert.equal((await b.req("POST", "/v1/shot", {"content-type": "image/png"}, png)).status, 200, "an app's upload: no board cap");
});

const haveWatch = ["zsh", "python3"].every(x => spawnSync("sh", ["-c", "command -v " + x]).status === 0) && existsSync("/usr/bin/curl");
test("end to end: a picture pasted on the board and sent reaches the AI's watcher as a path to a readable PNG; the thread keeps the line for the bubble", {skip: !haveWatch && "needs zsh, python3 and curl"}, async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  const png = pngOf(40, 30);
  const up = JSON.parse((await b.keyed("POST", "/v1/shot", png, {"content-type": "image/png"})).text).path;
  const text = "what is wrong here?\n(screenshot: " + up + ")"; // ShotHelpers.outgoing, as the board sends it
  const s = await b.keyed("POST", "/v1/terminal", {text});
  assert.equal(s.status, 200, s.text);
  const home = tempDir(t, "nr-board-watch-");
  writeFileSync(path.join(home, "seen"), "0"); // the watcher's cursor: before the row
  const w = spawnSync("zsh", [new URL("../tools/term-watch.sh", import.meta.url).pathname, "--apps", "chat"], {env: {...profileFree(), HOME: home, BRIDGE_URL: "http://127.0.0.1:" + b.port, TERM_SEEN: path.join(home, "seen"), CLAUDE_CODE_SESSION_ID: "", TMUX_PANE: "", ITERM_SESSION_ID: "", TERM_SESSION_ID: "", BRIDGE_TOKEN: ""}, encoding: "utf8", timeout: 20000});
  const out = w.stdout + w.stderr;
  assert.match(out, /^TERMINAL MSG #\d+ \[chat(?: · [^\]]+)?\]: what is wrong here\?$/m, out);
  const m = /^  \(screenshot: (\/[^)]+)\)$/m.exec(out);
  assert.ok(m, "the picture's line, indented under the row: " + out);
  assert.equal(m[1], up);
  assert.ok(readFileSync(m[1]).equals(png), "the path the AI is given is the picture");
  const th = JSON.parse((await b.keyed("GET", "/v1/board/thread")).text);
  assert.ok(th.rows.some(r => r.kind === "msg" && r.text === text), "the board draws the line as a thumbnail");
});

// docs/plans/2026-12-11-question-expiry.md: an option clicked on a question row and confirmed with Submit is the board's
// own send replying to the row (his message), so it answers the row; the board can never "decide" a row for Claude.
test("question options from the board: Submit sends his reply to the row and answers it; the board cannot decide", async t => {
  const b = await bridge(t, ["--no-claude", "--web", "none"]);
  await b.req("POST", "/v1/inbox", local, {text: "QUESTION: Merge now? Options: now | wait (recommended) [default: wait]", app: "chat"});
  const row = JSON.parse((await b.req("GET", "/v1/todos", local)).text).todos.find(x => x.source === "question");
  assert.deepEqual([row.options, row.default, row.done], [["now", "wait"], "wait", false]);
  assert.equal((await b.keyed("POST", `/v1/todos/${row.id}/action`, {action: "decide", decided: "now"})).status, 403, "the board never makes a Claude-decided row");
  const sent = await b.keyed("POST", "/v1/terminal", {text: "now", replyTo: {kind: "todo", id: row.id}});
  assert.equal(sent.status, 200, sent.text);
  const after = await todoOf(b, row.id);
  assert.deepEqual([after.done, after.outcome, after.doneNote], [true, "answered", "Answered: now"], "his reply is kept on the row");
});
