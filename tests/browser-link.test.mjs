// tests/browser-link.test.mjs — a browser board on another bridge (to-do #351; board/src/Bridge/Link.js,
// bridge/localrelay.mjs, docs/phone-approvals.md "A browser board"). The browser is played by the board's own Link.js on
// node's WebCrypto (no copy of it): held to the shared vectors the bridge and the Swift are held to, then paired with a
// real bridge process through the relay's real Worker code (tests/helpers/relay-world.mjs; no live relay) and by direct
// address through the bridge's own /relay. The pairing dialog is a fake runner that types the code the browser shows.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import zlib from "node:zlib";
import {readFileSync, writeFileSync, mkdirSync} from "node:fs";
import path from "node:path";
import * as R from "../bridge/phonerelay.mjs";
import {createLocalRelay} from "../bridge/localrelay.mjs";
import {linkOriginOf, boardCsp, BOARD_CSP} from "../bridge/board.mjs";
import * as L from "../board/src/Bridge/Link.js";
import {relayServer, bridgeOn, until} from "./helpers/relay-world.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const VECTORS = JSON.parse(readFileSync(new URL("./fixtures/phone-relay-vectors.json", import.meta.url), "utf8"));
const PARITY = JSON.parse(readFileSync(new URL("./fixtures/parity/app-board-routes.json", import.meta.url), "utf8"));
const CODE_ENTRY = new URL("./helpers/fake-code-entry.mjs", import.meta.url).pathname;
const buf = u8 => Buffer.from(u8.buffer, u8.byteOffset, u8.length);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ================================================================ the wire, byte for byte
test("parity: the browser derives the bridge's keys, topics, pid and code from the shared vectors, and opens its sealed prompt", async () => {
  const v = VECTORS, pk = await L.pairKeys(L.unb64u(v.secret)), ck = await L.channelKeys(L.unb64u(v.shared), L.unb64u(v.secret));
  assert.equal(pk.topic, v.pairTopic); assert.equal(L.b64u(pk.key), v.pairKey);
  assert.equal(L.b64u(ck.key), v.channelKey); assert.equal(ck.toPhone, v.toPhone); assert.equal(ck.toBridge, v.toBridge); assert.equal(ck.pid, v.pid);
  assert.equal(await L.pairCode(L.unb64u(v.phone.x), L.unb64u(v.phone.device), L.unb64u(v.phone.approve)), v.phone.code);
  const key = await L.aesKey(ck.key);
  assert.equal((await L.read(key, v.prompt.body)).type, "prompt", "the bridge's sealed envelope opens");
  assert.equal(await L.read(key, v.prompt.body.slice(0, -2) + "AA"), null, "a changed byte does not");
  assert.equal(await L.open(key, "to-bridge", v.prompt.body), null, "nor in the other direction");
});

test("parity: the bridge reads the browser's envelope and checks its device signature; the browser reads the bridge's answer pieces", async () => {
  const raw = crypto.randomBytes(32), key = await L.aesKey(raw), dev = await L.newSigner();
  const body = await L.envelope(key, "rpc", {rid: "r".repeat(22), method: "GET", path: "/v1/status", app: "chat", pv: 2}, dev.privateKey);
  const devicePub = R.p256Key(L.b64u(await L.publicX963(dev.publicKey)));
  const r = R.readFromPhone(raw, devicePub, body, R.seenSet());
  assert.equal(r.error, undefined); assert.equal(r.env.type, "rpc"); assert.equal(r.body.path, "/v1/status");
  const other = R.p256Key(L.b64u(await L.publicX963((await L.newSigner()).publicKey)));
  assert.match(R.readFromPhone(raw, other, body, R.seenSet()).error, /signature/);
  // the private key is not extractable: the browser keeps it only as a CryptoKey
  await assert.rejects(crypto.webcrypto.subtle.exportKey("pkcs8", dev.privateKey));
  // answers: short, empty, long (a picture's, with size and sha), and "same"
  for (const bytes of [Buffer.from(JSON.stringify({ok: true})), Buffer.alloc(0), crypto.randomBytes(300 * 1024)]) {
    const long = bytes.length > 200000, parts = R.rpcReplies("x".repeat(22), 200, "application/json", bytes, "", null, long ? R.RPC_LONG_CHUNKS : R.RPC_MAX_CHUNKS);
    const read = await Promise.all(parts.map(async p => (await L.read(key, R.seal(raw, "to-phone", R.newEnvelope("rpc-reply", p)).body)).part));
    assert.deepEqual(buf(await L.rpcJoin(read.reverse())), bytes);
    if (long) { read[0] = {...read[0], sha: "A".repeat(43)}; assert.equal(await L.rpcJoin(read.map(p => ({...p, sha: "A".repeat(43)}))), null, "a long answer must match its sha"); }
  }
  // a long request: the same head and pieces as the bridge's own split (and the Swift's)
  const big = crypto.randomBytes(9000), mine = await L.rpcSplit("q".repeat(22), big, "image/png"), theirs = R.rpcSplit("q".repeat(22), big, "image/png");
  assert.deepEqual(mine, theirs);
});

test("the route check: the browser refuses exactly what the app's BoardRelay refuses (tests/fixtures/parity/app-board-routes.json)", () => {
  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3]).toString("base64");
  const req = (method, p) => method !== "POST" ? {method, path: p} : p === "/v1/shot" ? {method, path: p, body: png, bodyType: "image/png", bodyBase64: true}
    : p.split("?")[0] === "/v1/file" ? {method, path: p, body: png, bodyType: "application/octet-stream", bodyBase64: true} // story #277
    : {method, path: p, body: p.startsWith("/v1/asks/") ? JSON.stringify({answers: {"Which?": "A"}}) : "{}", bodyType: "application/json"};
  assert.ok(PARITY.routes.length > 50);
  for (const [m, p, allowed] of PARITY.routes) assert.equal(L.refusal(req(m, p)) == null, allowed, m + " " + JSON.stringify(p));
  assert.match(L.refusal({method: "POST", path: "/v1/asks/question-0001", body: "{\"decision\":\"allow\"}", bodyType: "application/json"}), /never decides/);
  assert.match(L.refusal({method: "GET", path: "/v1/board/notices"}), /may not/);
  assert.match(L.refusal({method: "POST", path: "/v1/file", body: png, bodyType: "image/png", bodyBase64: true}), /application\/octet-stream/);
  assert.match(L.refusal({method: "POST", path: "/v1/file", body: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64"), bodyType: "application/octet-stream", bodyBase64: true}), /at most 10 MB/);
  assert.equal(L.relayPath("GET", "/v1/images/img_abc123", "bytes"), "/v1/images/img_abc123?thumb=1");
});

test("the pairing text and the direct address: only what could be one", () => {
  const text = "rhpair1:" + L.b64u(crypto.randomBytes(32)) + ":" + L.b64u(crypto.randomBytes(32)) + ":https://relay.example.workers.dev";
  assert.equal(L.parsePayload(text).relay, "https://relay.example.workers.dev");
  for (const bad of ["", "hello", "rhpair1:AAAA:BBBB:https://x", text.replace("https://", "http://"), text.replace("rhpair1", "rhpair2")]) assert.throws(() => L.parsePayload(bad), bad);
  assert.equal(L.addressOf("http://100.64.0.1:8788/"), "http://100.64.0.1:8788");
  for (const bad of ["ftp://x", "http://u:p@x", "x", "http://x?y"]) assert.equal(L.addressOf(bad), null, bad);
});

// ================================================================ the bridge's side
test("the bridge's own relay: only its allowed topics, a long poll that wakes on a post, CORS for any page, the relay's caps", async t => {
  const allowed = new Set(["rh-" + "a".repeat(22)]), lr = createLocalRelay({allowed: x => allowed.has(x)});
  const srv = http.createServer((req, res) => lr.handle(req, res, new URL(req.url, "http://x")));
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const base = "http://127.0.0.1:" + srv.address().port + "/relay/", topic = "rh-" + "a".repeat(22);
  const pre = await fetch(base + topic, {method: "OPTIONS"});
  assert.equal(pre.status, 204); assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  assert.equal((await fetch(base + "rh-" + "b".repeat(22), {method: "POST", body: "x"})).status, 404, "a topic it does not hold");
  assert.equal((await fetch(base + "nope/json?poll=1")).status, 404);
  const t0 = Date.now(), waiting = fetch(base + topic + "/json?poll=1&since=all&wait=5").then(r => r.text());
  await sleep(150);
  const posted = await fetch(base + topic, {method: "POST", body: "hello"});
  assert.equal(posted.status, 200); assert.equal(posted.headers.get("access-control-allow-origin"), "*");
  const got = (await waiting).trim().split("\n").map(l => JSON.parse(l));
  assert.equal(got[0].message, "hello"); assert.ok(Date.now() - t0 < 3000, "answered at the post, not at the wait's end");
  assert.equal((await fetch(base + topic, {method: "POST", body: "x".repeat(5000)})).status, 413);
  // the bridge's own side, in process: a subscription hears the post
  const heard = [];
  const sock = lr.client().socket(topic, "all", {onMessage: m => heard.push(m.message)});
  await until(() => heard.length === 1);
  await lr.post(topic, "again");
  assert.deepEqual(heard, ["hello", "again"]);
  sock.close();
  allowed.clear(); lr.sweep();
  assert.equal((await fetch(base + topic + "/json?poll=1")).status, 404, "a topic no longer allowed is gone with its messages");
  assert.deepEqual(lr.topics(), []);
});

test("CSP: ?link adds exactly that origin (and its WebSocket twin) to connect-src; anything else changes nothing", () => {
  assert.equal(linkOriginOf("https://relay.example.workers.dev"), "https://relay.example.workers.dev");
  assert.equal(linkOriginOf("http://127.0.0.1:8788/"), "http://127.0.0.1:8788");
  for (const bad of [null, "", "javascript:alert(1)", "https://x/y", "https://x?y", "https://u@x", "data:text/html,x", "https://x; script-src *", "HTTPS://X"]) assert.equal(linkOriginOf(bad), null, String(bad));
  assert.match(boardCsp("https://r.example"), /connect-src 'self' https:\/\/r\.example wss:\/\/r\.example;/);
  assert.equal(boardCsp("https://x/y"), BOARD_CSP);
});

test("a browser device: no prompt is sent to it, and no approve signature from it counts", async t => {
  const dir = tempDir(t, "nr-browserlink-"), state = path.join(dir, "phone-relay");
  mkdirSync(state, {recursive: true, mode: 0o700});
  const keys = () => crypto.generateKeyPairSync("ec", {namedCurve: "P-256"});
  const x963 = k => { const j = k.export({format: "jwk"}); return R.b64u(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")])); };
  const dev = (name, kind, appr) => { const ck = R.channelKeys(crypto.randomBytes(32), crypto.randomBytes(32)); return {key: R.b64u(ck.key), toPhone: ck.toPhone, toBridge: ck.toBridge, pid: ck.pid, device: x963(keys().publicKey), approve: x963(appr.publicKey), name, code: "AAAA-BBBB", pairedAt: Date.now(), lastUsedAt: Date.now(), ...(kind ? {kind} : {})}; };
  const ka = keys(), kb = keys(), phone = dev("iPhone", "", ka), browser = dev("Chrome", "browser", kb);
  writeFileSync(path.join(state, "pairing.json"), JSON.stringify({v: 2, devices: [browser]}), {mode: 0o600});
  const posted = [];
  const fetchImpl = async (u, o) => { posted.push(String(u)); return new Response("{}", {status: 200}); };
  let pr = R.createPhoneRelay({url: "https://relay.example", dir: state, fetchImpl, live: false});
  t.after(() => pr.stop());
  assert.equal(pr.paired(), true); assert.equal(pr.approvers(), false, "a browser alone can approve nothing");
  await assert.rejects(pr.broadcast("prompt", {ask: "a"}, {approvers: true}), /no paired device can approve/);
  assert.equal(posted.length, 0, "and nothing went to the relay");
  const sig = R.b64u(crypto.sign("sha256", Buffer.from("text"), {key: kb.privateKey, dsaEncoding: "ieee-p1363"}));
  assert.equal(pr.verifyApprove(browser.pid, "text", sig), false, "its own approve key's signature does not count");
  assert.equal(pr.devices()[0].kind, "browser");
  pr.stop();
  writeFileSync(path.join(state, "pairing.json"), JSON.stringify({v: 2, devices: [browser, phone]}), {mode: 0o600});
  pr = R.createPhoneRelay({url: "https://relay.example", dir: state, fetchImpl, live: false});
  const rs = await pr.broadcast("prompt", {ask: "a"}, {approvers: true});
  assert.deepEqual(rs.map(r => r.pid), [phone.pid], "a prompt goes to the phone only");
  const psig = R.b64u(crypto.sign("sha256", Buffer.from("text"), {key: ka.privateKey, dsaEncoding: "ieee-p1363"}));
  assert.equal(pr.verifyApprove(phone.pid, "text", psig), true, "the phone's does");
});

// ================================================================ a real bridge, paired the way he pairs
async function world(t, extraEnv = {}) {
  const relay = await relayServer(t);
  const dir = tempDir(t, "nr-browserlink-");
  const codeFile = path.join(dir, "code.txt"), dialogs = path.join(dir, "dialogs.jsonl");
  const b = bridgeOn(t, {dir, relayUrl: relay.url, env: {BRIDGE_MAC_CONFIRM_RUNNER: CODE_ENTRY, FAKE_CODE_FILE: codeFile, FAKE_CONFIRM_LOG: dialogs, BRIDGE_PHONE_POLL_MS: "100", ...extraEnv}});
  // the bridge is stopped (and gone) before its folder goes: its pollers write there (helpers/bridge-proc.mjs stopProc)
  stopFirst(t, () => b.stop());
  await b.start();
  const origin = "http://127.0.0.1:" + b.port;
  let key = null;
  b.keyed = async (method, p, body) => {
    if (!key) key = (/name="board-key" content="([^"]*)"/.exec((await b.get("/board/")).text) || [])[1];
    const h = {"x-board-key": key, "sec-fetch-site": "same-origin", ...(method === "POST" ? {origin} : {})};
    const r = method === "POST" ? await b.post(p, body, h) : await b.get(p, h);
    return {...r, json: JSON.parse(r.text)};
  };
  return {relay, b, dir, codeFile, dialogs, origin};
}
const pairText = async w => { const p = await w.b.keyed("POST", "/v1/phone/pair", {}); assert.equal(p.status, 200); assert.match(p.json.text, /^rhpair1:/); return p.json.text; };
const status = async link => { const a = await link.rpc("GET", "/v1/status", "chat"); assert.equal(a.status, 200); return JSON.parse(Buffer.from(a.body).toString("utf8")); };

test("through the relay (its real Worker code): a browser pairs with the code typed at the Mac, then reads and chats; it never gets a prompt", async t => {
  const w = await world(t);
  const text = await pairText(w);
  let shown = "";
  const p = await L.pair({text, name: "Test Chrome", onCode: code => { shown = code; writeFileSync(w.codeFile, code); }});
  assert.match(shown, /^[0-9A-F]{4}-[0-9A-F]{4}$/); assert.equal(p.code, shown); assert.equal(p.kind, "relay"); assert.equal(p.origin, w.relay.url);
  const dialog = JSON.parse(readFileSync(w.dialogs, "utf8").trim().split("\n")[0]);
  assert.match(dialog.text, /A browser named "Test Chrome"/); assert.match(dialog.text, /never approve/);
  await assert.rejects(crypto.webcrypto.subtle.exportKey("raw", p.key), "the channel key is not extractable");
  const dev = (await w.b.keyed("GET", "/v1/phone")).json.devices[0];
  assert.equal(dev.kind, "browser"); assert.equal(dev.name, "Test Chrome"); assert.equal(dev.via, undefined);

  const link = L.createLink(p);
  t.after(() => link.stop());
  assert.equal(typeof (await status(link)).aiState, "string");
  // a chat message, and one long enough to go in pieces (each its own signed envelope)
  for (const words of ["hello from the browser", "long ".repeat(1200)]) {
    const a = await link.rpc("POST", "/v1/terminal", "chat", JSON.stringify({text: words}));
    assert.equal(a.status, 200, Buffer.from(a.body).toString());
  }
  const thread = JSON.parse(Buffer.from((await link.rpc("GET", "/v1/board/thread", "chat")).body).toString());
  assert.ok(thread.rows.some(r => r.text === "hello from the browser"));
  // the app board's limits hold: a decision is refused by the bridge too
  const no = await link.rpc("POST", "/v1/bridge/restart", "chat", "{}");
  assert.equal(no.status, 403);
  // a permission card: the browser is no approver, so the card is not the devices' and nothing goes to its topic
  const before = w.relay.posts.get(p.toPhone) || 0;
  const card = JSON.parse((await w.b.post("/v1/asks", {id: "card-browser-1", kind: "permission", session: "s1", tool: "Bash", summary: "rm -rf build", hash: "h1", app: "chat"})).text);
  assert.equal(card.decidable, false);
  await sleep(300);
  const after = w.relay.posts.get(p.toPhone) || 0, key = p.key;
  const msgs = (await L.transport(w.relay.url).poll(p.toPhone, "all"));
  const types = await Promise.all(msgs.map(async m => (await L.read(key, m.message) || {}).type));
  assert.ok(!types.includes("prompt"), "no prompt went to the browser (" + (after - before) + " posts since)");
});

test("by direct address: the bridge's own /relay carries the pairing and the calls (even with the relay unreachable)", async t => {
  const w = await world(t);
  const text = await pairText(w);
  w.relay.refuse = () => true; // the relay is down: nothing of this goes through it
  const p = await L.pair({text, name: "Other port", via: {kind: "direct", address: w.origin}, onCode: code => writeFileSync(w.codeFile, code)});
  assert.equal(p.kind, "direct"); assert.equal(p.address, w.origin); assert.equal(p.origin, w.origin);
  const dev = (await w.b.keyed("GET", "/v1/phone")).json.devices[0];
  assert.equal(dev.kind, "browser"); assert.equal(dev.via, "local");
  const link = L.createLink(p);
  t.after(() => link.stop());
  assert.equal(typeof (await status(link)).aiState, "string");
  const a = await link.rpc("POST", "/v1/terminal", "chat", JSON.stringify({text: "hello by address"}));
  assert.equal(a.status, 200);
  // a watch: the bridge pushes `changed`, and the next read of the same path is answered from the browser's copy
  await status(link); await sleep(200);
  const sent = link.sent; await status(link);
  assert.ok(link.local >= 1 || link.sent === sent + 1);
  // the door is no wider: a topic it does not hold is 404, any page may ask (CORS) but reads only sealed text
  const r = await fetch(w.origin + "/relay/rh-" + "z".repeat(22) + "/json?poll=1");
  assert.equal(r.status, 404); assert.equal(r.headers.get("access-control-allow-origin"), "*");
  const raw = await (await fetch(w.origin + "/relay/" + p.toPhone + "/json?poll=1&since=all")).text();
  assert.ok(raw.includes("rh1.") && !raw.includes("hello by address"), "only sealed messages cross");
  assert.equal(w.relay.posts.get(p.toBridge) || 0, 0, "nothing went to the relay");
});

test("by direct address, the bridge must have the app over the relay on: without it there is no /relay", async t => {
  const w = await world(t, {BRIDGE_PHONE_RELAY_BOARD: ""});
  const r = await fetch(w.origin + "/relay/rh-" + "a".repeat(22) + "/json?poll=1");
  assert.equal(r.status, 404);
  assert.equal((await r.json()).error.code, "relay-off");
});

test("the board page carries ?link's origin in its CSP, and only that", async t => {
  const w = await world(t);
  const res = await new Promise((resolve, reject) => httpx.get({host: "127.0.0.1", port: w.b.port, path: "/board/?link=" + encodeURIComponent("http://127.0.0.1:9"), headers: {host: "127.0.0.1:" + w.b.port}}, resolve).on("error", reject));
  res.resume();
  assert.match(res.headers["content-security-policy"], /connect-src 'self' http:\/\/127\.0\.0\.1:9 ws:\/\/127\.0\.0\.1:9;/);
  const plain = await new Promise((resolve, reject) => httpx.get({host: "127.0.0.1", port: w.b.port, path: "/board/?link=" + encodeURIComponent("https://x/evil"), headers: {host: "127.0.0.1:" + w.b.port}}, resolve).on("error", reject));
  plain.resume();
  assert.equal(plain.headers["content-security-policy"], BOARD_CSP);
});

// keep zlib in the import list honest: the answers above were deflated by the bridge, inflated by the browser's
// DecompressionStream; this checks the two agree on an empty answer's own bytes too
test("raw DEFLATE: the browser inflates what node deflates, an empty answer included", async () => {
  for (const b of [Buffer.alloc(0), Buffer.from("x".repeat(10000))]) assert.deepEqual(buf(await L.inflateRaw(new Uint8Array(zlib.deflateRawSync(b)))), b);
});
