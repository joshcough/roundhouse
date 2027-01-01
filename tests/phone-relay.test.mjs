// tests/phone-relay.test.mjs — phone approvals through a relay (bridge/phonerelay.mjs, docs/phone-approvals.md).
// The relay is a fake ntfy server on 127.0.0.1 that counts every request; the phone is played by this file with
// software P-256 keys (the app's are in the Secure Enclave). The pairing dialog is the fake runner: no real dialog.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import crypto from "node:crypto";
import zlib from "node:zlib";
import {spawn} from "node:child_process";
import {mkdirSync, writeFileSync, existsSync, readFileSync, statSync, readdirSync} from "node:fs";
import path from "node:path";
import * as R from "../bridge/phonerelay.mjs";
import {qrMatrix} from "../views/qr.mjs";
import {codeEntered, CODE_SCRIPT} from "../bridge/macconfirm.mjs";
import {BOARD_PHONE_ROUTES, APP_BOARD_ROUTES, appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp, stopProc} from "./helpers/bridge-proc.mjs";
import {wsAccept} from "./helpers/ws-server.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const FAKE = new URL("./helpers/fake-confirm.mjs", import.meta.url).pathname;
const VECTORS = new URL("./fixtures/phone-relay-vectors.json", import.meta.url).pathname;
const local = {"content-type": "application/json"};
const sha = b => crypto.createHash("sha256").update(b).digest();

// ---- a fake ntfy server: POST /<topic> stores the body; GET /<topic>/json?poll=1&since=<id|unix s> answers NDJSON.
// ws: also the Roundhouse relay's GET /<topic>/ws (a listener gets each post) and /<topic>/usage.
async function fakeRelay(t, {down = false, ws = false} = {}) {
  const topics = new Map(), hits = [], listeners = new Map(), socks = new Set();
  let seq = 0;
  const srv = http.createServer((req, res) => {
    hits.push(req.method + " " + req.url);
    if (relay.down) { res.writeHead(503); return res.end("down"); }
    const u = new URL(req.url, "http://x"), parts = u.pathname.split("/").filter(Boolean);
    if (req.method === "POST" && parts.length === 1) {
      let body = ""; req.on("data", d => { body += d; }); req.on("end", async () => {
        if (relay.slowPost) await sleep(relay.slowPost(parts[0]));
        const m = {id: "m" + String(++seq).padStart(6, "0"), time: Math.floor(Date.now() / 1000), event: "message", topic: parts[0], message: body, headers: req.headers};
        if (!topics.has(parts[0])) topics.set(parts[0], []);
        topics.get(parts[0]).push(m);
        for (const l of listeners.get(parts[0]) || []) { const {headers, ...line} = m; l.send(JSON.stringify(line)); }
        res.writeHead(200, {"content-type": "application/json"}); res.end(JSON.stringify({id: m.id}));
      });
      return;
    }
    if (req.method === "GET" && parts.length === 2 && parts[1] === "json") {
      const since = u.searchParams.get("since") || "all", list = topics.get(parts[0]) || [];
      const after = /^m\d+$/.test(since) ? list.filter(m => m.id > since) : since === "all" ? list : list.filter(m => m.time >= +since);
      res.writeHead(200, {"content-type": "application/x-ndjson"});
      return res.end(after.map(({headers, ...m}) => JSON.stringify(m)).join("\n") + (after.length ? "\n" : ""));
    }
    if (ws && req.method === "GET" && parts.length === 2 && parts[1] === "usage") {
      res.writeHead(200, {"content-type": "application/json"});
      return res.end(JSON.stringify({day: new Date().toISOString().slice(0, 10), requests: hits.filter(h => h.includes("/" + parts[0])).length}));
    }
    res.writeHead(404); res.end();
  });
  srv.on("upgrade", (req, socket) => {
    // a bridge killed mid-upgrade resets the socket: with no listener that ECONNRESET became an uncaught exception after
    // the test ended (CI: "OFF with an old pairing file ... generated asynchronous activity", to-do #500)
    hits.push("WS " + req.url); socks.add(socket); socket.on("error", () => {});
    const parts = new URL(req.url, "http://x").pathname.split("/").filter(Boolean);
    if (!ws || relay.down || parts.length !== 2 || parts[1] !== "ws") return void socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    // "ping" is answered "pong", as Cloudflare's auto-response does (the bridge's heartbeat, to-do #402)
    const l = wsAccept(req, socket, {onMessage: m => { if (m === "ping") return l.send("pong"); hits.push("WSMSG " + m.slice(0, 20)); }, onClose: () => listeners.get(parts[0]).delete(l)});
    if (!listeners.has(parts[0])) listeners.set(parts[0], new Set());
    listeners.get(parts[0]).add(l);
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => { for (const s of socks) s.destroy(); srv.close(); srv.closeAllConnections(); });
  const relay = {url: "http://127.0.0.1:" + srv.address().port, hits, topics, down, listeners,
    post: async (topic, body) => { const r = await fetch(relay.url + "/" + topic, {method: "POST", body}); assert.equal(r.status, 200); },
    messages: topic => (topics.get(topic) || []).map(m => m.message)};
  return relay;
}

// ---- the phone, in software (the app does the same with CryptoKit and the Secure Enclave)
function fakePhone(name = "Test iPhone") {
  const dev = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}), appr = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}), x = R.x25519Pair();
  const x963 = k => { const j = k.export({format: "jwk"}); return R.b64u(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")])); };
  const sign = (key, text) => R.b64u(crypto.sign("sha256", Buffer.from(text), {key, dsaEncoding: "ieee-p1363"}));
  const ph = {name, dev, appr, x, device: x963(dev.publicKey), approve: x963(appr.publicKey), xpub: R.b64u(x.pub)};
  ph.code = R.pairCode(ph.xpub, ph.device, ph.approve);
  // an envelope to the bridge, sealed under key, signed by the device key
  ph.envelope = (key, type, body, {t = Date.now(), id = R.b64u(crypto.randomBytes(16)), devKey = dev.privateKey} = {}) => {
    const env = {v: 1, type, id, t, body: {}, bodyJson: JSON.stringify(body)};
    env.sig = sign(devKey, R.envSigText("to-bridge", env));
    return R.seal(key, "to-bridge", env).body;
  };
  ph.pairMessage = (payload, opts = {}) => {
    const [, s, bpub] = payload.split(":"), secret = Buffer.from(s, "base64url"), pk = R.pairKeys(secret);
    const env0 = {id: R.b64u(crypto.randomBytes(16)), t: Date.now()}, b = {x: ph.xpub, device: ph.device, approve: ph.approve, name: opts.name || name, ...(opts.deviceKind ? {deviceKind: opts.deviceKind} : {})};
    b.asig = sign(opts.apprKey || appr.privateKey, R.pairSigText(env0, b));
    const env = {v: 1, type: "pair", ...env0, body: {}, bodyJson: JSON.stringify(b)};
    env.sig = sign(dev.privateKey, R.envSigText("to-bridge", env));
    ph.ch = R.channelKeys(R.x25519Shared(x.privateKey, bpub), secret);
    return {topic: pk.topic, body: R.seal(pk.key, "to-bridge", env).body, pk};
  };
  ph.answer = (prompt, decision, {t = Date.now(), n = R.b64u(crypto.randomBytes(16)), ph: hash = R.promptHash(prompt.plain), key = appr.privateKey, pid = ph.ch.pid} = {}) => {
    const b = {ask: prompt.env.body.ask, decision, ph: hash, t, n};
    b.asig = sign(key, R.answerSigText(pid, b));
    return b;
  };
  ph.sign = sign;
  return ph;
}

async function bridge(t, {env = {}, args = [], before = null} = {}) {
  const dir = tempDir(t, "nr-phonerelay-");
  if (before) before(path.join(dir, "jobs", "state"));
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none", ...args],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_PHONE_RELAY: "", BRIDGE_PHONE_RELAY_URL: "", BRIDGE_CF_ACCOUNT_ID: "", BRIDGE_CF_ANALYTICS_TOKEN: "", BRIDGE_CF_GRAPHQL_URL: "", BRIDGE_MAC_CONFIRM_RUNNER: FAKE, FAKE_CONFIRM_LOG: path.join(dir, "dialogs.jsonl"), BRIDGE_PHONE_POLL_MS: "100", BRIDGE_PHONE_TEST_PAYLOAD_FILE: path.join(dir, "payload.txt"), NR_TEST_PROFILE: "{}", ...env}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const b = {port, dir, state: path.join(dir, "jobs", "state"), out: () => out, origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
  b.keyed = async (method, p, body) => {
    if (!b.key) b.key = (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1];
    return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", ...(method === "POST" ? {origin: b.origin, "content-type": "application/json"} : {})}, body);
  };
  b.ask = (id, extra = {}) => b.req("POST", "/v1/asks", local, {id, kind: "permission", session: "s1", tool: "Bash", summary: "rm -rf build", hash: "h1", app: "chat", ...extra});
  b.card = async id => (await b.req("GET", "/v1/asks/" + id)).json;
  b.log = () => { try { return readFileSync(path.join(b.state, "asks.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  return b;
}
const until = async (f, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out"); await sleep(50); } };

// ================================================================ pure parts
test("setting: on only for an explicit 1/on/true/yes; the flag wins over the env", () => {
  for (const v of ["1", "on", "ON", "true", "yes"]) assert.equal(R.phoneRelaySetting("", v), true, v);
  for (const v of [undefined, "", "0", "off", "no", "onn", "enabled"]) assert.equal(R.phoneRelaySetting("", v), false, String(v));
  assert.equal(R.phoneRelaySetting("off", "on"), false);
  assert.equal(R.phoneRelaySetting("on", ""), true);
});

test("relay URL: https only (plain http to loopback for tests), default ntfy.sh, no query or credentials", () => {
  assert.deepEqual(R.relayUrl(""), {url: "https://ntfy.sh"});
  assert.deepEqual(R.relayUrl("https://ntfy.example.org/"), {url: "https://ntfy.example.org"});
  assert.deepEqual(R.relayUrl("http://127.0.0.1:9999"), {url: "http://127.0.0.1:9999"});
  for (const bad of ["http://ntfy.sh", "ftp://x", "https://u:p@x.org", "https://x.org/?a=1", "not a url"]) assert.ok(R.relayUrl(bad).error, bad);
});

test("channel crypto: seal/open round trip; wrong direction, key, version or a flipped bit is refused", () => {
  const key = crypto.randomBytes(32), env = R.newEnvelope("prompt", {a: 1});
  const {body, plain} = R.seal(key, "to-phone", env);
  assert.ok(body.startsWith("rh1."));
  assert.ok(!body.includes("prompt"), "no plaintext on the wire");
  assert.deepEqual(R.open(key, "to-phone", body).env, env);
  assert.deepEqual(R.open(key, "to-phone", body).plain, plain);
  assert.equal(R.open(key, "to-bridge", body), null, "reflected the other way");
  assert.equal(R.open(crypto.randomBytes(32), "to-phone", body), null);
  const raw = Buffer.from(body.slice(4), "base64url"); raw[20] ^= 1;
  assert.equal(R.open(key, "to-phone", "rh1." + R.b64u(raw)), null);
  assert.equal(R.open(key, "to-phone", "rh2." + body.slice(4)), null);
  assert.throws(() => R.seal(key, "to-phone", R.newEnvelope("x", {s: "y".repeat(4000)})), /too large/);
});

test("keys: the QR secret alone does not give the channel key; both ends of X25519 agree", () => {
  const S = crypto.randomBytes(32), a = R.x25519Pair(), b = R.x25519Pair();
  const s1 = R.x25519Shared(a.privateKey, R.b64u(b.pub)), s2 = R.x25519Shared(b.privateKey, R.b64u(a.pub));
  assert.deepEqual(s1, s2);
  const ck = R.channelKeys(s1, S), pk = R.pairKeys(S);
  assert.notDeepEqual(ck.key, pk.key);
  assert.match(ck.toPhone, /^rh-[\w-]{22}$/); assert.notEqual(ck.toPhone, ck.toBridge);
  assert.equal(R.x25519Shared(a.privateKey, R.b64u(Buffer.alloc(32))), null, "a small-order key");
  assert.equal(R.x25519Shared(a.privateKey, "short"), null);
});

test("readFromPhone: device signature, freshness, replay; a DER signature is refused", () => {
  const ph = fakePhone(), key = crypto.randomBytes(32), seen = R.seenSet(), pub = R.p256Key(ph.device);
  const good = ph.envelope(key, "answer", {x: 1});
  assert.deepEqual(R.readFromPhone(key, pub, good, seen).body, {x: 1});
  assert.match(R.readFromPhone(key, pub, good, seen).error, /replayed/);
  assert.match(R.readFromPhone(key, pub, ph.envelope(key, "answer", {}, {t: Date.now() - 3 * 60e3}), seen).error, /stale/);
  const other = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"});
  assert.match(R.readFromPhone(key, pub, ph.envelope(key, "answer", {}, {devKey: other.privateKey}), seen).error, /signature/);
  const der = R.b64u(crypto.sign("sha256", Buffer.from("x"), ph.dev.privateKey));
  assert.equal(R.verifySig(pub, "x", der), false);
  assert.equal(R.verifySig(pub, "x", ph.sign(ph.dev.privateKey, "x")), true);
});

test("cross-language vectors: the bridge opens what the vectors say, and verifies the CryptoKit signatures in them", () => {
  const v = JSON.parse(readFileSync(VECTORS, "utf8"));
  const S = Buffer.from(v.secret, "base64url");
  assert.equal(R.pairKeys(S).topic, v.pairTopic);
  const ck = R.channelKeys(Buffer.from(v.shared, "base64url"), S);
  assert.equal(R.b64u(ck.key), v.channelKey); assert.equal(ck.toPhone, v.toPhone); assert.equal(ck.toBridge, v.toBridge); assert.equal(ck.pid, v.pid);
  const o = R.open(ck.key, "to-phone", v.prompt.body);
  assert.equal(R.promptHash(o.plain), v.prompt.ph);
  assert.equal(R.pairCode(v.phone.x, v.phone.device, v.phone.approve), v.phone.code);
  // signed by CryptoKit (swift/Tests/BridgeChatTests/PhoneRelayTests.swift made these once)
  assert.equal(R.verifySig(R.p256Key(v.cryptokit.pub), v.cryptokit.text, v.cryptokit.sig), true);
  assert.equal(R.verifySig(R.p256Key(v.cryptokit.pub), v.cryptokit.text + "x", v.cryptokit.sig), false);
  const fromPhone = R.open(ck.key, "to-bridge", v.cryptokit.envelope);
  assert.ok(fromPhone, "a CryptoKit-sealed envelope opens");
  assert.equal(R.verifySig(R.p256Key(v.cryptokit.pub), R.envSigText("to-bridge", fromPhone.env), fromPhone.env.sig), true);
});

test("QR encoder: matches matrices checked once with CoreImage's QR detector (versions 1, 5, 8, 10)", () => {
  const cases = [["hello", 21], ["rhpair1:" + "A".repeat(43) + ":https://ntfy.sh", 37], ["rhpair1:" + "b".repeat(43) + ":https://relay.example.com/some/longer/path-for-testing-version-seven-plus", 49], ["x".repeat(200), 57]];
  const golden = JSON.parse(readFileSync(VECTORS, "utf8")).qr;
  for (const [text, size] of cases) {
    const m = qrMatrix(text);
    assert.equal(m.length, size); assert.ok(m.every(r => r.length === size && /^[01]+$/.test(r)));
    assert.equal(sha(m.join("\n")).toString("hex").slice(0, 16), golden[text.slice(0, 12) + ":" + text.length]);
  }
  assert.throws(() => qrMatrix("y".repeat(300)), /too long/);
});

test("pairing dialog: only Pair with typed text and no give-up counts", () => {
  assert.equal(codeEntered(0, "button returned:Pair, text returned:ab12-cd34, gave up:false\n"), "ab12-cd34");
  assert.equal(codeEntered(0, "button returned:Pair, text returned:x, gave up:true\n"), null);
  assert.equal(codeEntered(1, "execution error: User canceled. (-128)"), null);
  assert.equal(codeEntered(0, "button returned:Cancel, text returned:x, gave up:false"), null);
});

test("pairing dialog: comes to the front with the field focused (a launch agent's plain activate is refused), text only as argv", () => {
  const src = CODE_SCRIPT.join("\n");
  assert.equal(CODE_SCRIPT[0], 'use framework "AppKit"', "the AppKit bridge is declared first");
  assert.ok(CODE_SCRIPT.includes("use scripting additions"), "display dialog still needs the standard additions");
  const activate = CODE_SCRIPT.findIndex(l => /activateIgnoringOtherApps:true/.test(l)), dialog = CODE_SCRIPT.findIndex(l => /^display dialog/.test(l));
  assert.ok(CODE_SCRIPT.findIndex(l => /setActivationPolicy:1/.test(l)) >= 0 && activate >= 0 && activate < dialog, "accessory policy, then activate, then the dialog");
  assert.ok(!CODE_SCRIPT.includes("activate"), "the plain activate that macOS refuses is gone");
  assert.ok(/default answer ""/.test(src) && /default button "Pair"/.test(src) && /item 1 of argv/.test(src) && /item 2 of argv/.test(src));
});

test("board routes: the phone routes are the Mac's keyed board's only, never the app's board", () => {
  for (const r of BOARD_PHONE_ROUTES) {
    const [m, p] = r.split(" ");
    assert.ok(boardRouteOk(m, p)); assert.ok(!APP_BOARD_ROUTES.has(r)); assert.ok(!appBoardRouteOk(m, p));
  }
});

// ================================================================ the bridge, off
test("OFF (the default): no request to the relay, no key or file, 404 routes, no phone in the status, cards as before", async t => {
  const relay = await fakeRelay(t);
  for (const setting of [{}, {BRIDGE_PHONE_RELAY: "off"}, {BRIDGE_PHONE_RELAY: "enabled"}]) {
    const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY_URL: relay.url, ...setting}});
    assert.equal((await b.keyed("GET", "/v1/phone")).status, 404);
    assert.equal((await b.keyed("POST", "/v1/phone/pair", {})).json.error.code, "phone-off");
    const st = (await b.keyed("GET", "/v1/status")).json;
    assert.equal(st.phone, undefined); assert.equal(st.approvals, "off");
    const r = await b.ask("off-card-0001");
    assert.equal(r.json.decidable, false, "no decision path: the prompt stays at the Mac");
    await sleep(400);
    assert.equal(existsSync(path.join(b.state, "phone-relay")), false, "no pairing folder, no key");
    assert.doesNotMatch(b.out(), /phone relay/);
  }
  assert.deepEqual(relay.hits, [], "not one request reached the relay");
});

test("OFF with an old pairing file: it is not even read, and nothing goes out", async t => {
  const relay = await fakeRelay(t);
  const f = st => path.join(st, "phone-relay", "pairing.json"), ch = R.channelKeys(crypto.randomBytes(32), crypto.randomBytes(32)), ph = fakePhone();
  const plant = st => { mkdirSync(path.join(st, "phone-relay"), {recursive: true, mode: 0o700}); writeFileSync(f(st), JSON.stringify({v: 1, key: R.b64u(ch.key), toPhone: ch.toPhone, toBridge: ch.toBridge, pid: ch.pid, device: ph.device, approve: ph.approve, name: "old", code: ph.code, pairedAt: Date.now(), lastUsedAt: Date.now()}), {mode: 0o600}); };
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY_URL: relay.url}, before: plant});
  assert.equal((await b.ask("off-card-0002")).json.decidable, false);
  await sleep(300);
  assert.deepEqual(relay.hits, []);
  assert.doesNotMatch(b.out(), /paired with/);
  assert.ok(existsSync(f(b.state)), "left alone");
  // the same file with the setting on: read, and cards go to the phone
  const on = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_URL: relay.url}, before: plant});
  assert.match(on.out(), /phone relay: paired with "old"/);
  assert.equal((await on.ask("on-card-0002")).json.decidable, true);
  assert.equal(relay.messages(ch.toPhone).length, 1);
});

test("ON with a plain-http internet relay: the feature stays off", async t => {
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_URL: "http://relay.example.org"}});
  assert.match(b.out(), /phone relay: off: the relay URL must be https/);
  assert.equal((await b.keyed("GET", "/v1/phone")).status, 404);
});

// ================================================================ the bridge, on
async function pairedBridge(t, {phone = fakePhone(), typed, env = {}} = {}) {
  const relay = await fakeRelay(t);
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_URL: relay.url, FAKE_CONFIRM_OUT: `button returned:Pair, text returned:${typed == null ? phone.code.toLowerCase() : typed}, gave up:false`, ...env}});
  assert.match(b.out(), /phone relay: on, relay http:\/\/127\.0\.0\.1/);
  assert.equal((await b.req("POST", "/v1/phone/pair", local, {})).status, 403, "not from outside the keyed board");
  const p = await b.keyed("POST", "/v1/phone/pair", {});
  assert.equal(p.status, 200);
  assert.ok(p.json.expiresAt > Date.now() && !("rows" in p.json), "the board draws the QR from the text");
  assert.match(p.json.text, /^rhpair1:/, "the same code as text, for a browser board (to-do #351): the keyed board could read it from the picture anyway");
  return {relay, b, phone, rows: qrMatrix(p.json.text)};
}
// The pairing payload as the phone's camera reads it from the QR code: BRIDGE_PHONE_TEST_PAYLOAD_FILE (tests only) makes
// the bridge write it there too.
async function pairPayloadFrom(b) {
  return until(() => { try { return readFileSync(path.join(b.dir, "payload.txt"), "utf8"); } catch { return null; } });
}

test("ON: pairing needs the code typed at the Mac; then a card reaches the relay encrypted and the phone's Allow decides it", async t => {
  const phone = fakePhone();
  const {relay, b} = await pairedBridge(t, {phone, env: {}});
  const payload = await pairPayloadFrom(b);
  const pm = phone.pairMessage(payload, {deviceKind: "iPhone"});
  await relay.post(pm.topic, pm.body);
  await until(() => existsSync(path.join(b.state, "phone-relay", "pairing.json")));
  assert.equal(pairingFile(b).devices[0].deviceKind, "iPhone", "to-do #3047: the kind it said is kept with the pairing");
  assert.equal(statSync(path.join(b.state, "phone-relay", "pairing.json")).mode & 0o777, 0o600);
  const dialog = JSON.parse(readFileSync(path.join(b.dir, "dialogs.jsonl"), "utf8").trim().split("\n")[0]);
  assert.match(dialog.text, /Test iPhone/); assert.match(dialog.title, /pair a device/); assert.match(dialog.text, /A device named/);
  assert.doesNotMatch(dialog.text, new RegExp(phone.code), "the Mac never shows the code: he types the phone's");
  const paired = await until(() => relay.messages(pm.topic).map(m => R.open(pm.pk.key, "to-phone", m)).find(o => o && o.env.type === "paired"));
  assert.equal(paired.env.body.code, phone.code);
  const st = (await b.keyed("GET", "/v1/status")).json;
  assert.equal(st.phone.paired.code, phone.code); assert.equal(st.approvals, "on");

  // a card: decidable through the phone alone; the relay sees only ciphertext
  const r = await b.ask("phone-card-0001", {summary: "rm -rf build-secret-words"});
  assert.equal(r.json.decidable, true);
  const sent = relay.messages(phone.ch.toPhone);
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].includes("secret-words") && !sent[0].includes("rm -rf"));
  assert.equal(relay.topics.get(phone.ch.toPhone)[0].headers.firebase, "no");
  const prompt = R.open(phone.ch.key, "to-phone", sent[0]);
  assert.equal(prompt.env.body.ask, "phone-card-0001"); assert.equal(prompt.env.body.allowable, true);
  assert.ok(prompt.env.body.expiresAt <= Date.now() + R.PHONE_TTL_MS + 1000, "answerable a few minutes at most");

  // the bad answers first: each is dropped and the card stays open
  const bad = [
    ["wrong prompt hash", phone.answer(prompt, "allow", {ph: R.b64u(sha("other"))})],
    ["wrong approve key", phone.answer(prompt, "allow", {key: crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}).privateKey})],
    ["another pairing id", phone.answer(prompt, "allow", {pid: "x".repeat(22)})],
    ["too old", phone.answer(prompt, "allow", {t: Date.now() - 10 * 60e3})],
    ["not allow or deny", {...phone.answer(prompt, "allow"), decision: "yes"}],
  ];
  for (const [, body] of bad) await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "answer", body));
  // sealed with the pairing key instead of the channel key, and one signed by a stranger's device key
  await relay.post(phone.ch.toBridge, phone.envelope(pm.pk.key, "answer", phone.answer(prompt, "allow")));
  await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "answer", phone.answer(prompt, "allow"), {devKey: crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}).privateKey}));
  await until(() => b.log().filter(e => e.ev === "phone-dropped").length >= 5);
  await sleep(400);
  assert.equal((await b.card("phone-card-0001")).status, "open");

  // the good one
  const good = phone.answer(prompt, "allow");
  const envBody = phone.envelope(phone.ch.key, "answer", good);
  await relay.post(phone.ch.toBridge, envBody);
  const c = await until(async () => { const j = await b.card("phone-card-0001"); return j.status !== "open" && j; });
  assert.equal(c.decision, "allow");
  assert.ok(b.log().some(e => e.ev === "decision" && e.source === "phone"));
  const closed = await until(() => relay.messages(phone.ch.toPhone).map(m => R.open(phone.ch.key, "to-phone", m)).find(o => o.env.type === "closed"));
  assert.equal(closed.env.body.ask, "phone-card-0001");

  // a replayed answer to a fresh card with the same id cannot decide it (new envelope, new hash)
  const r2 = await b.ask("phone-card-0002");
  assert.equal(r2.json.decidable, true);
  await relay.post(phone.ch.toBridge, envBody);
  const p2 = R.open(phone.ch.key, "to-phone", relay.messages(phone.ch.toPhone).at(-1));
  await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "answer", {...good, ask: "phone-card-0002"}));
  await sleep(600);
  assert.equal((await b.card("phone-card-0002")).status, "open");
  await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "answer", phone.answer(p2, "deny")));
  assert.equal((await until(async () => { const j = await b.card("phone-card-0002"); return j.status !== "open" && j; })).decision, "deny");

  // the status says what the phone can do with each card (to-do #4150): whole, or cut, and until when
  const phoneOf = async id => (await b.keyed("GET", "/v1/status")).json.asks.find(a => a.id === id).phone;
  await b.ask("phone-card-0005");
  const whole = await phoneOf("phone-card-0005");
  assert.equal(whole.cut, false); assert.ok(whole.until > Date.now() && whole.until <= Date.now() + R.PHONE_TTL_MS + 1000);

  // a text of at most 1000 letters that still does not fit one relay message (a quote is two letters there): cut too
  await b.ask("phone-card-0006", {summary: '"'.repeat(900), reason: '"'.repeat(900)});
  assert.equal(R.open(phone.ch.key, "to-phone", relay.messages(phone.ch.toPhone).at(-1)).env.body.allowable, false);
  assert.equal((await phoneOf("phone-card-0006")).cut, true, "the status follows what was sent");

  // a cut text is shown but never allowable
  await b.ask("phone-card-0003", {summary: "z".repeat(11000)});
  assert.equal((await phoneOf("phone-card-0003")).cut, true);
  const p3 = R.open(phone.ch.key, "to-phone", relay.messages(phone.ch.toPhone).at(-1));
  assert.equal(p3.env.body.ask, "phone-card-0003"); assert.equal(p3.env.body.allowable, false);
  await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "answer", phone.answer(p3, "allow")));
  await until(() => b.log().some(e => e.ev === "phone-dropped" && /could not show/.test(e.why)));
  assert.equal((await b.card("phone-card-0003")).status, "open");

  // the relay goes down: a new card is not decidable, so the prompt stays at the Mac (never allowed)
  relay.down = true;
  assert.equal((await b.ask("phone-card-0004")).json.decidable, false);
  assert.equal((await b.card("phone-card-0004")) && (await b.req("GET", "/v1/asks/phone-card-0004")).status, 404);

  // forget: the file goes, cards are no longer decidable
  relay.down = false;
  await b.keyed("POST", "/v1/phone/forget", {});
  assert.equal(existsSync(path.join(b.state, "phone-relay", "pairing.json")), false);
  assert.equal((await b.ask("phone-card-0005")).json.decidable, false);
});

test("ON: a wrong typed code stores nothing; two phones answering one code cancel the pairing", async t => {
  const phone = fakePhone();
  const {relay, b} = await pairedBridge(t, {phone, typed: "0000-0000"});
  const pm = phone.pairMessage(await pairPayloadFrom(b));
  await relay.post(pm.topic, pm.body);
  await until(async () => (await b.keyed("GET", "/v1/phone")).json.pairing.state === "failed");
  assert.match((await b.keyed("GET", "/v1/phone")).json.pairing.why, /did not match/);
  assert.equal(existsSync(path.join(b.state, "phone-relay", "pairing.json")), false);

  const {relay: r2, b: b2} = await pairedBridge(t, {phone, env: {FAKE_CONFIRM_DELAY: "1500"}});
  const payload = await pairPayloadFrom(b2), m1 = phone.pairMessage(payload), m2 = fakePhone("Intruder").pairMessage(payload);
  await r2.post(m1.topic, m1.body);
  await sleep(300);
  await r2.post(m2.topic, m2.body);
  await until(async () => (await b2.keyed("GET", "/v1/phone")).json.pairing.state === "cancelled");
  await sleep(1800);
  assert.equal(existsSync(path.join(b2.state, "phone-relay", "pairing.json")), false, "the dialog's answer came too late to count");
});

// ================================================================ the app's board over the relay (rpc)
const rid = () => R.b64u(crypto.randomBytes(16));
test("rpc allowlist: exactly the app's board's routes; never a decision, pairing, forget, notices, a picture in one message or a folded path", () => {
  const ok = (method, p, extra = {}) => R.rpcCheck({rid: rid(), method, path: p, app: "chat", ...extra});
  for (const r of APP_BOARD_ROUTES) {
    const [m, p] = r.split(" ");
    const c = ok(m, p, m === "POST" ? {body: "{}"} : {});
    if (r === "POST /v1/shot") assert.match(c.error, /picture comes in pieces/); else if (r === "POST /v1/file") assert.match(c.error, /file comes in pieces/); else assert.equal(c.error, undefined, r);
  }
  for (const [m, p] of [["POST", "/v1/todos/12/action"], ["POST", "/v1/asks/abcdefgh12"], ["GET", "/v1/images/img_abc123"], ["POST", "/v1/agents/w-1:x/wrong"], ["GET", "/v1/board/thread?since=AbC_d-1"]])
    assert.equal(ok(m, p, m === "POST" ? {body: "{}"} : {}).error, undefined, p);
  const refused = [
    ...[...BOARD_PHONE_ROUTES].map(r => r.split(" ")),
    ["GET", "/v1/board/notices"], ["GET", "/v1/app-key"], ["GET", "/v1/asks"], ["POST", "/v1/asks"], ["GET", "/v1/asks/abcdefgh12"],
    ["POST", "/v1/terminal/"], ["PUT", "/v1/terminal"], ["DELETE", "/v1/todos"], ["GET", "/v1/status#x"], ["GET", "/v1/status?a=<b>"],
    ["POST", "/v1/agents/../wrong"], ["POST", "/v1/agents/./wrong"], ["GET", "/v1/images/img_abc123/../../status"], ["GET", "/v1/%73tatus"],
    ["GET", "//v1/status"], ["GET", "/v1/STATUS"], ["POST", "/v1/chat/completions/"], ["GET", "/v1/chat/completions"], ["GET", "/health"],
  ];
  for (const [m, p] of refused) assert.ok(ok(m, p, m === "POST" ? {body: "{}"} : {}).error, m + " " + p);
  assert.match(ok("POST", "/v1/asks/abcdefgh12", {body: JSON.stringify({decision: "allow"})}).error, /never decides/);
  assert.match(ok("POST", "/v1/asks/abcdefgh12", {body: "{\"answers\":[],\"decision\":\"deny\"}"}).error, /never decides/);
  assert.ok(ok("GET", "/v1/status", {body: "{}"}).error, "a read carries no body");
  assert.ok(ok("POST", "/v1/terminal", {body: "x".repeat(3000)}).error, "too long for one envelope");
  assert.ok(ok("POST", "/v1/terminal", {body: "[1]"}).error);
  for (const app of ["all", "front-desk", "", null, "a/b"]) assert.ok(ok("GET", "/v1/status", {app}).error, String(app));
  assert.equal(R.rpcCheck({rid: "short", method: "GET", path: "/v1/status", app: "chat"}).rid, undefined, "no rid: nobody to answer");
});

test("rpc chat turns (to-do #349): only POST /v1/chat/completions names a song and a job; its JSON may be up to 1 MB", () => {
  const ok = (method, p, extra = {}) => R.rpcCheck({rid: rid(), method, path: p, app: "music", ...extra});
  const c = ok("POST", "/v1/chat/completions", {body: "{}", song: "Song: Waltz.mid", job: "nr-1734-abc-r1"});
  assert.equal(c.error, undefined); assert.equal(c.song, "Song: Waltz.mid"); assert.equal(c.job, "nr-1734-abc-r1");
  assert.equal(ok("POST", "/v1/chat/completions", {body: "{}"}).song, undefined, "no song: the bridge's own default");
  for (const [m, p] of [["GET", "/v1/models"], ["GET", "/v1/inbox?since=3&app=music"], ["GET", "/v1/desk?since=0"], ["GET", "/v1/jobs/nr-1734-abc-r1"], ["GET", "/v1/jobs/job_1.2"]])
    assert.equal(ok(m, p).error, undefined, p);
  for (const [m, p] of [["GET", "/v1/jobs/"], ["GET", "/v1/jobs/.."], ["GET", "/v1/jobs/.x"], ["GET", "/v1/jobs/a b"], ["DELETE", "/v1/jobs/.."], ["DELETE", "/v1/jobs/x/y"], ["POST", "/v1/jobs/x"], ["GET", "/v1/jobs/" + "a".repeat(65)]])
    assert.ok(ok(m, p).error, m + " " + p);
  assert.match(ok("POST", "/v1/terminal", {body: "{}", song: "x"}).error, /only a chat turn/);
  assert.match(ok("GET", "/v1/models", {job: "x"}).error, /only a chat turn/);
  for (const song of ["", "a\nb", "x".repeat(161), 7, "a<b"]) assert.match(ok("POST", "/v1/chat/completions", {body: "{}", song}).error, /bad song/, JSON.stringify(song));
  for (const job of ["", ".x", "a/b", "x".repeat(65), 1]) assert.match(ok("POST", "/v1/chat/completions", {body: "{}", job}).error, /bad job/, JSON.stringify(job));
  const sha = "A".repeat(43), head = size => ok("POST", "/v1/chat/completions", {parts: R.rpcPartsFor(size), size, sha, type: "application/json", song: "s", job: "j"});
  assert.equal(head(300 * 1024).error, undefined, "a long conversation goes"); assert.equal(head(300 * 1024).job, "j");
  assert.equal(head(R.RPC_CHAT_MAX).error, undefined);
  assert.match(head(R.RPC_CHAT_MAX + 1).error, /too long/);
});

// ---- long requests: a head and pieces (a picture, a long message)
const png = n => { const b = crypto.randomBytes(n); b[0] = 0x89; b[1] = 0x50; b[2] = 0x4E; b[3] = 0x47; return b; };
test("long requests: the head's limits; only POST /v1/shot takes a picture, and only in pieces", () => {
  const head = (extra, p = "/v1/shot") => R.rpcCheck({rid: rid(), method: "POST", path: p, app: "chat", ...extra});
  const buf = png(5000), sp = R.rpcSplit("x", buf, "image/png");
  const c = head(sp.head);
  assert.equal(c.error, undefined); assert.deepEqual(c.long, {n: sp.head.parts, size: 5000, sha: sp.head.sha, type: "image/png"});
  assert.equal(head({...sp.head, type: "image/jpeg"}).error, undefined);
  assert.match(head({...sp.head, type: "image/gif"}).error, /picture/);
  assert.match(head({...sp.head, type: "application/json"}).error, /picture is image/);
  assert.match(head(sp.head, "/v1/terminal").error, /only POST \/v1\/shot/);
  assert.match(head({...sp.head, parts: sp.head.parts + 1}).error, /add up/);
  assert.match(head({...sp.head, sha: "short"}).error, /sha/);
  assert.match(head({...sp.head, body: "{}"}).error, /in the pieces/);
  assert.ok(R.rpcCheck({rid: rid(), method: "GET", path: "/v1/status", app: "chat", ...sp.head}).error, "a read never comes in pieces");
  const big = R.RPC_UPLOAD_MAX + 1;
  assert.match(head({parts: R.rpcPartsFor(big), size: big, sha: sp.head.sha, type: "image/png"}).error, /too big/);
  assert.equal(head({parts: R.rpcPartsFor(R.RPC_UPLOAD_MAX), size: R.RPC_UPLOAD_MAX, sha: sp.head.sha, type: "image/png"}).error, undefined, "1 MB goes");
  const longJson = 64 * 1024 + 1;
  assert.match(head({parts: R.rpcPartsFor(longJson), size: longJson, sha: sp.head.sha, type: "application/json"}, "/v1/terminal").error, /too long/);
  assert.equal(head({parts: R.rpcPartsFor(6000), size: 6000, sha: sp.head.sha, type: "application/json"}, "/v1/terminal").error, undefined);
  assert.equal(head({parts: R.rpcPartsFor(6000), size: 6000, sha: sp.head.sha, type: "application/json"}, "/v1/phone/forget").error, "the app's board may not do this");
});

test("long requests: pieces join back byte for byte in any order, each under the relay's 4 KB; a bad, foreign or missing piece never runs", () => {
  const key = crypto.randomBytes(32), buf = png(30000), r0 = rid(), sp = R.rpcSplit(r0, buf, "image/png");
  assert.ok(sp.pieces.length > 10);
  for (const p of sp.pieces) assert.ok(fakePhone().envelope(key, "rpc-part", p).length <= R.MAX_BODY, "one piece fits one relay message");
  const head = R.rpcCheck({rid: r0, method: "POST", path: "/v1/shot", app: "chat", ...sp.head});
  let t = 0;
  const A = R.rpcAssembler({now: () => t});
  assert.deepEqual(A.start(head), {ok: true});
  assert.match(A.start(head).error, /already open/);
  const order = [...sp.pieces].reverse();
  for (const p of order.slice(0, -1)) assert.equal(A.piece(p), null);
  assert.equal(A.piece(order[1]), null, "the same piece again changes nothing");
  const done = A.piece(order.at(-1));
  assert.deepEqual(done.call.bodyBuf, buf); assert.equal(done.call.type, "image/png"); assert.equal(done.call.path, "/v1/shot");
  assert.equal(A.open(), 0);
  assert.match(A.piece(sp.pieces[0]).error, /no open call/); assert.equal(A.piece(sp.pieces[0]).rid, undefined, "nobody to tell");
  // a changed byte: the sha does not match, the call is dropped and the phone told why
  const r1 = rid(), s1 = R.rpcSplit(r1, buf, "image/png");
  A.start(R.rpcCheck({rid: r1, method: "POST", path: "/v1/shot", app: "chat", ...s1.head}));
  const bad = s1.pieces.map(p => ({...p}));
  bad[2].data = (bad[2].data[0] === "A" ? "B" : "A") + bad[2].data.slice(1);
  let last; for (const p of bad) last = A.piece(p);
  assert.equal(last.rid, r1); assert.match(last.error, /do not match/);
  // a short piece in the middle, a piece out of range, a different piece in a filled place: dropped at once
  for (const mutate of [ps => { ps[1].data = ps[1].data.slice(1); }, ps => { ps[1].i = ps.length; }, ps => { ps.splice(2, 0, {...ps[1], data: ps[2].data}); }]) {
    const r = rid(), s = R.rpcSplit(r, buf, "image/png"), ps = s.pieces.map(p => ({...p}));
    A.start(R.rpcCheck({rid: r, method: "POST", path: "/v1/shot", app: "chat", ...s.head}));
    mutate(ps);
    const outs = ps.map(p => A.piece(p)).filter(Boolean);
    assert.equal(outs[0].rid, r); assert.ok(outs[0].error); assert.ok(!outs.some(o => o.call));
  }
  // a missing piece: never runs, and the call is let go after the wait
  const r2 = rid(), s2 = R.rpcSplit(r2, buf, "image/png");
  A.start(R.rpcCheck({rid: r2, method: "POST", path: "/v1/shot", app: "chat", ...s2.head}));
  for (const p of s2.pieces.slice(1)) assert.equal(A.piece(p), null);
  assert.equal(A.open(), 1);
  t += R.RPC_PART_MS + 1;
  assert.equal(A.open(), 0);
  assert.match(A.piece(s2.pieces[0]).error, /no open call/);
  // at most two at a time
  for (let i = 0; i < 2; i++) { const r = rid(); assert.deepEqual(A.start(R.rpcCheck({rid: r, method: "POST", path: "/v1/shot", app: "chat", ...R.rpcSplit(r, buf, "image/png").head})), {ok: true}); }
  const r3 = rid();
  const busy = A.start(R.rpcCheck({rid: r3, method: "POST", path: "/v1/shot", app: "chat", ...R.rpcSplit(r3, buf, "image/png").head}));
  assert.match(busy.error, /slow down/);
  assert.equal(busy.busy, true, "to-do #2270: busy, so the bridge answers 429 and the upload is tried again");
  // a long JSON body is checked as a short one is, once joined
  const B = R.rpcAssembler(), r4 = rid(), j = Buffer.from(JSON.stringify({answers: [], decision: "allow", pad: "x".repeat(5000)}));
  const s4 = R.rpcSplit(r4, j, "application/json");
  B.start(R.rpcCheck({rid: r4, method: "POST", path: "/v1/asks/abcdefgh12", app: "chat", ...s4.head}));
  let o4; for (const p of s4.pieces) o4 = B.piece(p);
  assert.match(o4.error, /never decides/);
});

test("rpc replies: chunked under the relay's 4 KB, joined back byte for byte; a matching etag answers 'same'", () => {
  const key = crypto.randomBytes(32), big = Buffer.from(JSON.stringify(Array.from({length: 4000}, (_, i) => ({i, r: crypto.randomBytes(6).toString("hex")}))));
  const parts = R.rpcReplies(rid(), 200, "application/json", big);
  assert.ok(parts.length > 3);
  for (const p of parts) assert.ok(R.seal(key, "to-phone", R.newEnvelope("rpc-reply", p)).body.length <= R.MAX_BODY);
  assert.deepEqual(R.rpcJoin(parts.reverse()), big);
  const same = R.rpcReplies("x", 200, "application/json", big, parts[0].etag);
  assert.equal(same.length, 1); assert.equal(same[0].same, true); assert.equal(same[0].data, undefined);
  assert.equal(R.rpcReplies("x", 200, "t", crypto.randomBytes(400 * 1024)), null, "too big for the relay");
});

// ---- long answers (to-do #321): a picture he sent, read back through the relay
const jpg = n => { const b = crypto.randomBytes(n); b[0] = 0xFF; b[1] = 0xD8; b[2] = 0xFF; return b; };
test("long answers: a 350 KB picture's answer is cut into at most 240 pieces under 4 KB each, carrying its size and sha; caps and bad pieces", () => {
  const key = crypto.randomBytes(32), pic = jpg(350 * 1024), r0 = rid();
  assert.equal(R.rpcReplies(r0, 200, "image/jpeg", pic), null, "a short answer's cap: too big");
  const parts = R.rpcReplies(r0, 200, "image/jpeg", pic, "", null, R.RPC_LONG_CHUNKS);
  assert.ok(parts.length > R.RPC_MAX_CHUNKS && parts.length <= R.RPC_LONG_CHUNKS, String(parts.length));
  for (const p of parts) {
    assert.ok(R.seal(key, "to-phone", R.newEnvelope("rpc-reply", p)).body.length <= R.MAX_BODY, "one piece fits one relay message");
    assert.equal(p.size, pic.length); assert.equal(p.sha, R.b64u(sha(pic)));
  }
  assert.deepEqual(R.rpcJoinChecked([...parts].reverse()), pic, "joined back byte for byte, in any order");
  assert.equal(R.rpcJoinChecked(parts.slice(1)), null, "a piece missing");
  assert.equal(R.rpcJoinChecked(parts.map((p, i) => i === 7 ? {...p, data: (p.data[0] === "A" ? "B" : "A") + p.data.slice(1)} : p)), null, "a piece changed");
  assert.equal(R.rpcJoinChecked(parts.map(p => ({...p, sha: R.b64u(sha(Buffer.from("other")))}))), null, "not the bytes the head names");
  assert.equal(R.rpcJoinChecked(parts.map(({size, sha: h, ...p}) => p)), null, "a long answer without its size and sha");
  assert.equal(R.rpcReplies(r0, 200, "image/jpeg", jpg(480 * 1024), "", null, R.RPC_LONG_CHUNKS), null, "past the long cap: too big even for a picture");
  assert.equal(R.rpcReplies(r0, 200, "image/jpeg", jpg(480 * 1024), "", null, 10000), null, "no caller goes past RPC_LONG_CHUNKS (the relay keeps 300 a topic)");
  assert.ok(R.RPC_LONG_CHUNKS < 300, "under the relay's KEEP_COUNT");
  const small = R.rpcReplies(r0, 200, "application/json", Buffer.from("{}"));
  assert.equal(small[0].size, undefined, "a short answer is as before (the vectors pin it)");
  for (const [m, p, ok] of [["GET", "/v1/shots/x.jpg", true], ["GET", "/v1/images/img_abcdef", true], ["GET", "/v1/status", false], ["POST", "/v1/shots/x.jpg", false], ["GET", "/v1/shot", false]])
    assert.equal(R.rpcLongAnswerOk(m, p), ok, m + " " + p);
});

// A PNG like a photo: a gradient with grain (big as a PNG, small as a JPEG): w x h, RGB.
function noisePng(w, h) {
  const chunk = (type, data) => { const len = Buffer.alloc(4), crc = Buffer.alloc(4), td = Buffer.concat([Buffer.from(type), data]); len.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const grain = crypto.randomBytes(w * h * 3), raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0, o = 0; y < h; y++) { raw[o++] = 0; for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++, o++) raw[o] = ((c === 0 ? x : c === 1 ? y : x + y) + (grain[o % grain.length] & 31)) & 255; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function plantPairing(phone) {
  const ch = R.channelKeys(crypto.randomBytes(32), crypto.randomBytes(32));
  phone.ch = ch;
  return st => { mkdirSync(path.join(st, "phone-relay"), {recursive: true, mode: 0o700}); writeFileSync(path.join(st, "phone-relay", "pairing.json"), JSON.stringify({v: 1, key: R.b64u(ch.key), toPhone: ch.toPhone, toBridge: ch.toBridge, pid: ch.pid, device: phone.device, approve: phone.approve, name: "rpc", code: phone.code, pairedAt: Date.now(), lastUsedAt: Date.now()}), {mode: 0o600}); };
}
async function rpcCall(relay, phone, body, {devKey} = {}) {
  const r = body.rid || rid();
  await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "rpc", {app: "chat", ...body, rid: r}, devKey ? {devKey} : {}));
  return r;
}
const rpcReply = (relay, phone, r) => {
  const parts = relay.messages(phone.ch.toPhone).map(m => R.open(phone.ch.key, "to-phone", m)).filter(o => o && o.env.type === "rpc-reply" && o.env.body.rid === r).map(o => o.env.body);
  if (!parts.length || parts.length < parts[0].n) return null;
  const p = parts[0];
  return {status: p.status, etag: p.etag, same: !!p.same, json: p.same ? null : JSON.parse(R.rpcJoin(parts).toString("utf8"))};
};

test("rpc OFF: --phone-relay-board on alone makes no request; with approvals on but board off, an rpc is dropped unanswered", async t => {
  const relay = await fakeRelay(t);
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100"}});
  await sleep(400);
  assert.deepEqual(relay.hits, [], "phone relay off: nothing, whatever the board setting");
  assert.doesNotMatch(b.out(), /phone relay/);
  const phone = fakePhone();
  const on = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_URL: relay.url}, before: plantPairing(phone)});
  assert.doesNotMatch(on.out(), /board rides it/);
  await rpcCall(relay, phone, {method: "GET", path: "/v1/status"});
  await on.ask("rpc-off-card-01"); // a card out on the phone: only now does the bridge read the phone's topic
  await until(() => /unknown type rpc/.test(on.out()));
  assert.equal(relay.messages(phone.ch.toPhone).map(m => R.open(phone.ch.key, "to-phone", m)).filter(o => o && o.env.type === "rpc-reply").length, 0);
  assert.equal((await on.req("GET", "/v1/status", {"x-nr-board": "app", "x-nr-app": "chat", "x-nr-rpc": "guess"})).status, 403, "no secret exists to match");
});

test("rpc ON: the paired phone reads and writes the app's board through the relay, as the app's board, and nothing more", async t => {
  const relay = await fakeRelay(t), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  assert.match(b.out(), /the app's board rides it too/);
  // a read: the app's board's status (no phone field: that is the keyed board's only)
  const r1 = await rpcCall(relay, phone, {method: "GET", path: "/v1/status"});
  const s1 = await until(() => rpcReply(relay, phone, r1));
  assert.equal(s1.status, 200); assert.equal(s1.json.appBoard, true); assert.equal(s1.json.phone, undefined);
  // the same read with its etag: a one-message "same"
  const r2 = await rpcCall(relay, phone, {method: "GET", path: "/v1/todos", etag: "x"});
  const t1 = await until(() => rpcReply(relay, phone, r2));
  const r3 = await rpcCall(relay, phone, {method: "GET", path: "/v1/todos", etag: t1.etag});
  const t2 = await until(() => rpcReply(relay, phone, r3));
  assert.equal(t2.same, true);
  // a write: a chat message lands in the board's thread
  const r4 = await rpcCall(relay, phone, {method: "POST", path: "/v1/terminal", body: JSON.stringify({text: "hello over the relay"})});
  const w = await until(() => rpcReply(relay, phone, r4));
  assert.equal(w.status, 200, JSON.stringify(w.json));
  assert.match(b.out(), /\(app board\).*hello over the relay/);
  // Clear, Restart and a group's Later reach their routes as his own tap (to-dos #1834, #1825): 409, no Claude in tmux here
  for (const p of ["/v1/session/clear", "/v1/session/restart"]) {
    const r = await rpcCall(relay, phone, {method: "POST", path: p, body: "{}"});
    const a = await until(() => rpcReply(relay, phone, r));
    assert.equal(a.status, 409, p + " " + JSON.stringify(a.json)); assert.match(a.json.error.message, /not running inside tmux/);
  }
  // to-dos #2489, #2494: pacing and the Plan's two order calls reach their routes as his own tap too. The orders name a
  // story and a to-do that are not there, so each route's own answer (not a 403) shows it passed the gate
  const say = async (p, body) => { const r = await rpcCall(relay, phone, {method: "POST", path: p, body: JSON.stringify(body)}); return until(() => rpcReply(relay, phone, r)); };
  const pace = await say("/v1/pacing", {mode: "manual"});
  assert.deepEqual([pace.status, pace.json.mode], [200, "manual"], JSON.stringify(pace.json));
  const story = await say("/v1/stories/order", {ref: "o/a#4", top: true});
  assert.equal(story.status, 404, JSON.stringify(story.json));
  const order = await say("/v1/todos/order", {ids: [999]});
  assert.deepEqual([order.status, order.json.changed], [200, []], JSON.stringify(order.json));
  const r6 = await rpcCall(relay, phone, {method: "POST", path: "/v1/todos/later", body: JSON.stringify({ids: [999], later: true})});
  assert.equal((await until(() => rpcReply(relay, phone, r6))).status, 200);
  // refused before anything runs: a decision, the phone routes, notices; each answered 403 with why
  for (const [m, p, body] of [["POST", "/v1/asks/abcdefgh12", JSON.stringify({decision: "allow"})], ["POST", "/v1/phone/forget", "{}"], ["GET", "/v1/board/notices", null], ["GET", "/v1/app-key", null]]) {
    const r = await rpcCall(relay, phone, {method: m, path: p, ...(body ? {body} : {})});
    const a = await until(() => rpcReply(relay, phone, r));
    assert.equal(a.status, 403, p); assert.equal(a.json.error.code, "app-board");
  }
  assert.ok(existsSync(path.join(b.state, "phone-relay", "pairing.json")), "forget never ran");
  // an rpc not signed by the paired device key: dropped, never answered
  const other = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"});
  const r5 = await rpcCall(relay, phone, {method: "GET", path: "/v1/status"}, {devKey: other.privateKey});
  await until(() => /device signature does not verify/.test(b.out()));
  await sleep(300);
  assert.equal(rpcReply(relay, phone, r5), null);
  // the secret header from outside the process: refused
  assert.equal((await b.req("GET", "/v1/status", {"x-nr-board": "app", "x-nr-app": "chat", "x-nr-rpc": "guess"})).status, 403);
});

test("lanUrls (to-do #1318): none on loopback; one listen address as is; on 0.0.0.0 the private IPv4s first, never link-local or internal", () => {
  const ifaces = {lo0: [{address: "127.0.0.1", family: "IPv4", internal: true}], en0: [{address: "fe80::1", family: "IPv6", internal: false}, {address: "192.168.1.20", family: "IPv4", internal: false}],
    utun4: [{address: "100.101.102.103", family: "IPv4", internal: false}], en5: [{address: "169.254.3.4", family: "IPv4", internal: false}, {address: "10.0.0.7", family: 4, internal: false}]};
  assert.deepEqual(R.lanUrls({host: "127.0.0.1", port: 8788, ifaces}), []);
  assert.deepEqual(R.lanUrls({host: "localhost", port: 8788, ifaces}), []);
  assert.deepEqual(R.lanUrls({host: "192.168.1.20", port: 8788, ifaces}), ["http://192.168.1.20:8788"]);
  assert.deepEqual(R.lanUrls({host: "0.0.0.0", port: 8788, ifaces}), ["http://192.168.1.20:8788", "http://10.0.0.7:8788", "http://100.101.102.103:8788"]);
  assert.deepEqual(R.lanUrls({host: "0.0.0.0", port: 0, ifaces}), [], "no port, no address");
});

test("lanUrls (to-do #1954): on :: (dual stack) the IPv6 addresses too, after every IPv4; never link-local, internal or mapped; never on 0.0.0.0", () => {
  const ifaces = {lo0: [{address: "::1", family: "IPv6", internal: true}, {address: "127.0.0.1", family: "IPv4", internal: true}],
    en0: [{address: "fe80::1c2b:3a4d", family: "IPv6", internal: false}, {address: "2001:DB8::20", family: "IPv6", internal: false}, {address: "192.168.7.31", family: "IPv4", internal: false}],
    en1: [{address: "fd12:3456::9", family: 6, internal: false}, {address: "::ffff:10.0.0.9", family: "IPv6", internal: false}, {address: "2001:db8::20", family: "IPv6", internal: false}]};
  assert.deepEqual(R.lanUrls({host: "::", port: 8788, ifaces}), ["http://192.168.7.31:8788", "http://[2001:db8::20]:8788", "http://[fd12:3456::9]:8788"]);
  assert.deepEqual(R.lanUrls({host: "0.0.0.0", port: 8788, ifaces}), ["http://192.168.7.31:8788"], "IPv4 only: an IPv6 address would not answer");
});

test("rpc ON (to-do #1318): the paired phone asks over the relay where the bridge listens and its token; a local or LAN caller is never told", async t => {
  const relay = await fakeRelay(t), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on",
    BRIDGE_TOKEN: "lan-tok-1", BRIDGE_TOKEN_SCOPE: "remote"}, before: plantPairing(phone)});
  const r1 = await rpcCall(relay, phone, {method: "GET", path: "/v1/status?app=chat&lan=1"});
  const s1 = await until(() => rpcReply(relay, phone, r1));
  assert.equal(s1.status, 200, JSON.stringify(s1.json));
  assert.equal(s1.json.lan.token, "lan-tok-1");
  assert.deepEqual(s1.json.lan.urls, [], "this test bridge listens on 127.0.0.1 only: no address another machine reaches");
  assert.match(s1.json.bridge, /^[\w-]{16,64}$/, "and which bridge this is (to-do #3434)");
  const again = await rpcCall(relay, phone, {method: "GET", path: "/v1/status?app=chat&lan=1"});
  assert.equal((await until(() => rpcReply(relay, phone, again))).json.bridge, s1.json.bridge, "always the same id");
  const r2 = await rpcCall(relay, phone, {method: "GET", path: "/v1/status?app=chat"});
  assert.equal((await until(() => rpcReply(relay, phone, r2))).json.lan, undefined, "only when asked");
  const plain = await b.req("GET", "/v1/status?app=chat&lan=1");
  assert.equal(plain.status, 200); assert.equal(plain.json.bridge, undefined); assert.equal(plain.json.lan, undefined, "a caller that is not the paired phone through the relay");
});

test("rpc ON (to-do #3653): the paired app gets its key for the direct road over its signed call, with no window on the Mac; the key ends when the phone is forgotten", async t => {
  const relay = await fakeRelay(t), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  const ask = async body => { const r = await rpcCall(relay, phone, {method: "POST", path: "/v1/app-key", body: JSON.stringify(body)}); return until(() => rpcReply(relay, phone, r)); };
  assert.equal((await ask({device: "bad device"})).status, 400);
  const got = await ask({device: "phone-1", name: "Phone"});
  assert.equal(got.status, 200, JSON.stringify(got.json));
  assert.ok(got.json.key.length >= 40); assert.match(got.json.bridge, /^[\w-]{16,64}$/);
  const file = path.join(b.state, "app-keys.json");
  assert.ok(!readFileSync(file, "utf8").includes(got.json.key), "only the hash on disk");
  const headers = {"x-nr-app": "chat", "x-nr-device": "phone-1", "x-nr-app-key": got.json.key}, paired = async h => (await b.req("GET", "/v1/app-key", h)).json.paired;
  assert.equal(await paired(headers), true, "good on the direct road");
  assert.equal(await paired({...headers, "x-nr-device": "phone-2"}), false);
  // no signed call, no key: the same request at the bridge's address
  const direct = await b.req("POST", "/v1/app-key", {"x-nr-board": "app", "x-nr-app": "chat", "x-nr-device": "phone-3", "content-type": "application/json"}, JSON.stringify({device: "phone-3"}));
  assert.equal(direct.status, 403); assert.equal(JSON.parse(readFileSync(file, "utf8")).devices["phone-3"], undefined);
  // a device id another paired phone holds is not taken over; one whose phone is gone is
  const box = JSON.parse(readFileSync(file, "utf8")); box.devices["phone-9"] = {hash: "0".repeat(64), app: "chat", name: "", at: 1, phone: box.devices["phone-1"].phone}; box.devices["phone-8"] = {...box.devices["phone-9"], phone: "gone"};
  writeFileSync(file, JSON.stringify(box));
  assert.equal((await ask({device: "phone-8"})).status, 200);
  // forgotten: the key it was given is over at once
  const page = await b.req("GET", "/board/"), key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const forget = await b.req("POST", "/v1/phone/forget", {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + b.port, "content-type": "application/json"}, "{}");
  assert.equal(forget.status, 200, forget.text);
  assert.equal(await paired(headers), false, "a forgotten phone's key is no key");
});

async function rpcLongCall(relay, phone, method, p, buf, type, {mutate} = {}) {
  const r = rid(), sp = R.rpcSplit(r, buf, type);
  await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "rpc", {app: "chat", rid: r, method, path: p, ...sp.head}));
  const pieces = mutate ? mutate(sp.pieces) : sp.pieces;
  for (const piece of pieces) await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "rpc-part", piece));
  return r;
}

test("rpc ON: a picture and a long message go through the relay in pieces, to the same upload route and into the chat", async t => {
  const relay = await fakeRelay(t), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  const pic = png(40000);
  const r1 = await rpcLongCall(relay, phone, "POST", "/v1/shot", pic, "image/png");
  const up = await until(() => rpcReply(relay, phone, r1));
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.match(up.json.path, /\/shots\/[^/]+\.png$/);
  assert.deepEqual(readFileSync(up.json.path), pic, "the file on the Mac is the picture, byte for byte");
  // the picture rides a chat message as any upload does; and a message too long for one envelope comes in pieces too
  const text = "a long one over the relay " + "word ".repeat(1200) + "\n(screenshot: " + up.json.path + ")"; // the board's way (ShotHelpers)
  const r2 = await rpcLongCall(relay, phone, "POST", "/v1/terminal", Buffer.from(JSON.stringify({text})), "application/json");
  const sent = await until(() => rpcReply(relay, phone, r2));
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  assert.equal(sent.json.text, text, "the chat row carries the whole message and the picture's path");
  assert.match(b.out(), /\(app board\).*a long one over the relay/);
  // the board's own checks still apply: not a PNG or JPEG → refused by the upload route itself
  const r3 = await rpcLongCall(relay, phone, "POST", "/v1/shot", crypto.randomBytes(3000), "image/png");
  const notPic = await until(() => rpcReply(relay, phone, r3));
  assert.equal(notPic.status, 400); assert.match(notPic.json.error.message, /not a PNG or JPEG/);
  // a piece changed on the way: the call is dropped and the phone told why; no file is written
  const before = readdirCount(path.join(b.state, "shots"));
  const r4 = await rpcLongCall(relay, phone, "POST", "/v1/shot", png(9000), "image/png", {mutate: ps => ps.map((p, i) => i === 1 ? {...p, data: (p.data[0] === "A" ? "B" : "A") + p.data.slice(1)} : p)});
  const bad = await until(() => rpcReply(relay, phone, r4));
  assert.equal(bad.status, 403); assert.match(bad.json.error.message, /do not match/);
  // a piece not signed by the paired device key: dropped like any envelope, so the call never runs
  const other = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}), r5 = rid(), s5 = R.rpcSplit(r5, png(9000), "image/png");
  await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "rpc", {app: "chat", rid: r5, method: "POST", path: "/v1/shot", ...s5.head}));
  for (const [i, piece] of s5.pieces.entries()) await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "rpc-part", piece, i === 0 ? {devKey: other.privateKey} : {}));
  await until(() => /a long request on its way.*9000 bytes/.test(b.out()));
  await sleep(600);
  assert.equal(rpcReply(relay, phone, r5), null, "a missing piece: the call never runs");
  assert.equal(readdirCount(path.join(b.state, "shots")), before);
});
const readdirCount = d => { try { return readdirSync(d).length; } catch { return 0; } };

test("rpc ON: the app's own native calls go through the relay too (to-do #305): push registration, the dictation probe and clip; never from the board's page", async t => {
  const relay = await fakeRelay(t), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  const r1 = await rpcCall(relay, phone, {method: "GET", path: "/v1/jobs"});
  const jobs = await until(() => rpcReply(relay, phone, r1));
  assert.equal(jobs.status, 200, JSON.stringify(jobs.json)); assert.equal(typeof jobs.json.transcribe, "boolean");
  const r2 = await rpcCall(relay, phone, {method: "POST", path: "/v1/apns/register", body: JSON.stringify({app: "chat", bundleId: "com.example.app", token: "ab".repeat(32), env: "development"})});
  const reg = await until(() => rpcReply(relay, phone, r2));
  assert.equal(reg.status, 200, JSON.stringify(reg.json)); assert.equal(typeof reg.json.push, "boolean");
  // to-do #337: a registration through the relay is that device's road: its cards' Allow / Deny open the app
  const devs = JSON.parse(readFileSync(path.join(process.env.BRIDGE_APNS_DIR || path.join(b.state, "apns"), "devices.json"), "utf8"));
  assert.deepEqual(devs.map(d => d.road), ["relay"]);
  // a dictation clip, in pieces, reaches the Whisper route itself (no engine on a test Mac: its own answer, never a relay refusal)
  const clip = Buffer.concat([Buffer.from(JSON.stringify({words: [], apple: "hi", app: "chat", seconds: 1}) + "\n"), crypto.randomBytes(6000)]);
  const r3 = await rpcLongCall(relay, phone, "POST", "/v1/transcribe", clip, "application/x-nr-dictation");
  const tr = await until(() => rpcReply(relay, phone, r3));
  assert.notEqual(tr.json && tr.json.error && tr.json.error.code, "app-board", JSON.stringify(tr.json));
  assert.ok([200, 400, 415, 503].includes(tr.status) && tr.status !== 415, tr.status + " " + JSON.stringify(tr.json));
  // the board's page never reaches them: the same header without the process's own secret is refused, as before
  for (const [m, p] of [["GET", "/v1/jobs"], ["POST", "/v1/apns/register"]]) assert.equal((await b.req(m, p, {"x-nr-board": "app", "x-nr-app": "chat"}, m === "POST" ? {app: "chat"} : undefined)).status, 403, p);
  // pairing an app key still never goes this way
  const r4 = await rpcCall(relay, phone, {method: "GET", path: "/v1/app-key"});
  assert.equal((await until(() => rpcReply(relay, phone, r4))).status, 403);
});

test("rpc ON: a chat turn through the relay (to-do #349): answered at once with its job, which the phone then reads to its end", async t => {
  const relay = await fakeRelay(t), phone = fakePhone();
  const up = await fakeChatUpstream(t);
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on", BRIDGE_UPSTREAMS: "fake=" + up.url}, before: plantPairing(phone)});
  const ask = async (body, extra) => { const r = await rpcCall(relay, phone, {app: "music", method: "POST", path: "/v1/chat/completions", body: JSON.stringify(body), ...extra}); return until(() => rpcReply(relay, phone, r)); };
  const m = await rpcCall(relay, phone, {app: "music", method: "GET", path: "/v1/models"}), models = await until(() => rpcReply(relay, phone, m));
  assert.equal(models.status, 200, JSON.stringify(models.json)); assert.ok(models.json.data.some(m => m.id === "fake-7b"));
  const started = await ask({model: "fake-7b", stream: true, messages: [{role: "user", content: "hi"}]}, {song: "Song: Test", job: "nr-relay-1"});
  assert.equal(started.status, 202, JSON.stringify(started.json)); assert.equal(started.json.job, "nr-relay-1");
  let job;
  await until(async () => { const r = await rpcCall(relay, phone, {app: "music", method: "GET", path: "/v1/jobs/nr-relay-1"}); job = await until(() => rpcReply(relay, phone, r)); return job.json && job.json.status === "done"; });
  assert.equal(job.json.text, "one two three");
  // the same id again: the finished job, never a second run
  const again = await ask({model: "fake-7b", stream: true, messages: [{role: "user", content: "hi"}]}, {job: "nr-relay-1"});
  assert.equal(again.status, 202); assert.equal(again.json.status, "done"); assert.equal(up.seen().length, 1);
  // the job's Stop goes through the relay too (to-do #369): DELETE, no body; a finished job just says ok
  const r = await rpcCall(relay, phone, {app: "music", method: "DELETE", path: "/v1/jobs/nr-relay-1"});
  const stopped = await until(() => rpcReply(relay, phone, r));
  assert.equal(stopped.status, 200, JSON.stringify(stopped.json)); assert.deepEqual(stopped.json, {ok: true});
  // a chat's usage line (to-do #369); Clear stays direct-only
  const u = await rpcCall(relay, phone, {app: "music", method: "GET", path: "/v1/sessions/" + encodeURIComponent("Song: Test")});
  const usage = await until(() => rpcReply(relay, phone, u));
  assert.equal(usage.status, 200, JSON.stringify(usage.json)); assert.equal(typeof usage.json.turns, "number");
  const clear = await rpcCall(relay, phone, {app: "music", method: "DELETE", path: "/v1/sessions/" + encodeURIComponent("Song: Test")});
  assert.equal((await until(() => rpcReply(relay, phone, clear))).status, 403);
  // the board's page never stops a job: the header without the process's secret is refused, as before
  assert.equal((await b.req("DELETE", "/v1/jobs/nr-relay-1", {"x-nr-board": "app", "x-nr-app": "music"})).status, 403);
  // the board's page never starts a chat turn: the header without the process's secret is refused, as before
  assert.equal((await b.req("POST", "/v1/chat/completions", {"x-nr-board": "app", "x-nr-app": "music", "content-type": "application/json"}, {model: "fake-7b", messages: []})).status, 403);
});
async function fakeChatUpstream(t) {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({data: [{id: "fake-7b"}]})); }
    let body = ""; for await (const d of req) body += d;
    seen.push({headers: req.headers, body});
    res.writeHead(200, {"content-type": "text/event-stream"});
    for (const w of ["one ", "two ", "three"]) { res.write("data: " + JSON.stringify({choices: [{delta: {content: w}}]}) + "\n\n"); await sleep(150); }
    res.write("data: " + JSON.stringify({choices: [{delta: {}, finish_reason: "stop"}]}) + "\n\ndata: [DONE]\n\n"); res.end();
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  return {url: "http://127.0.0.1:" + srv.address().port, seen: () => seen};
}

test("rpc vectors (tests/fixtures/phone-relay-rpc-vectors.json, read by the Swift tests too): node's pieces join back to the body", () => {
  const v = JSON.parse(readFileSync(new URL("./fixtures/phone-relay-rpc-vectors.json", import.meta.url), "utf8"));
  assert.equal(R.rpcJoin(v.parts).toString("utf8"), v.body);
  assert.ok(v.parts.length > 1, "more than one piece");
  assert.equal(R.rpcJoin(v.empty).length, 0);
  assert.deepEqual(R.rpcReplies("RID", 200, "application/json; charset=utf-8", Buffer.from(v.body)), v.parts, "the bridge still writes exactly these");
});

test("rpc: --phone-relay-board is ignored on ntfy.sh (its rate limit would starve the approvals); no pairing, no request", async t => {
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: "https://ntfy.sh"}});
  assert.match(b.out(), /--phone-relay-board ignored: ntfy\.sh/);
  assert.doesNotMatch(b.out(), /board rides it/);
  assert.equal((await b.req("GET", "/v1/status", {"x-nr-board": "app", "x-nr-app": "chat", "x-nr-rpc": "guess"})).status, 403);
});

test("live: on the Roundhouse relay the bridge holds a WebSocket instead of polling, pushes `changed` while the phone watches, and shows today's usage", async t => {
  const relay = await fakeRelay(t, {ws: true}), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_PHONE_PUSH_MS: "100", BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  await until(() => (relay.listeners.get(phone.ch.toBridge) || new Set()).size === 1);
  // the socket is open: no more polls of the phone's topic, however long it stays idle
  await sleep(300);
  const polls = () => relay.hits.filter(h => h.startsWith("GET /" + phone.ch.toBridge + "/json")).length;
  const p0 = polls();
  await sleep(600);
  assert.equal(polls(), p0, "idle: no polling while the socket is open");
  // an rpc arrives on the socket and is answered
  const r1 = await rpcCall(relay, phone, {method: "GET", path: "/v1/status"});
  assert.equal((await until(() => rpcReply(relay, phone, r1))).status, 200);
  // the phone watches: a change on the Mac is pushed as one `changed`, naming the path
  await relay.post(phone.ch.toBridge, phone.envelope(phone.ch.key, "watch", {app: "chat"}));
  await sleep(400);
  const changed = () => relay.messages(phone.ch.toPhone).map(m => R.open(phone.ch.key, "to-phone", m)).filter(o => o && o.env.type === "changed").map(o => o.env.body);
  assert.deepEqual(await until(() => changed()[0]), {paths: ["*"]}, "just started: the phone's copies are old");
  assert.equal(changed().length, 1, "nothing changed yet: nothing else pushed");
  assert.equal((await b.req("POST", "/v1/status", local, {text: "building the relay", app: "chat"})).status, 200);
  const c = await until(() => changed()[1]);
  assert.ok(c.paths.includes("/v1/status"), JSON.stringify(c));
  // today's usage, from the relay, in the keyed board's status
  const st = await until(async () => { const s = (await b.keyed("GET", "/v1/status")).json; return s && s.phone && s.phone.usage ? s : null; });
  assert.equal(st.phone.usage.limit, 100000);
  assert.ok(st.phone.usage.today > 0);
  assert.equal(st.phone.usage.level, "ok");
  assert.equal(st.phone.live, true);
});

// to-do #359: with a read-only Analytics token (<state>/cloudflare-analytics.json) the meter is Cloudflare's own count for
// the account, on the Mac's board (status) and the app's (bridge settings); Cloudflare is a fake GraphQL server here.
test("live: with a Cloudflare Analytics token the meter is Cloudflare's count, on the Mac's board and in the app's bridge settings", async t => {
  const relay = await fakeRelay(t, {ws: true}), phone = fakePhone(), asked = [];
  const cf = http.createServer((req, res) => {
    let body = ""; req.on("data", d => { body += d; }); req.on("end", () => {
      const q = JSON.parse(body).query, ds = q.includes("workersInvocationsAdaptive") ? "workersInvocationsAdaptive" : "durableObjectsInvocationsAdaptiveGroups";
      asked.push({auth: req.headers.authorization, ds});
      res.writeHead(200, {"content-type": "application/json"});
      res.end(JSON.stringify({data: {viewer: {accounts: [{[ds]: [{sum: {requests: ds === "workersInvocationsAdaptive" ? 24680 : 3100}}]}]}}}));
    });
  });
  await new Promise(r => cf.listen(0, "127.0.0.1", r));
  t.after(() => cf.close());
  const token = "AbCdEf0123456789_-AbCdEf0123456789xyzXYZ";
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_BOARD: "on", BRIDGE_CF_GRAPHQL_URL: "http://127.0.0.1:" + cf.address().port + "/graphql"},
    before: state => { plantPairing(phone)(state); writeFileSync(path.join(state, "cloudflare-analytics.json"), JSON.stringify({accountId: "0123456789abcdef0123456789abcdef", token}), {mode: 0o600}); }});
  const st = await until(async () => { const s = (await b.keyed("GET", "/v1/status")).json; return s && s.phone && s.phone.usage ? s : null; });
  assert.deepEqual(st.phone.usage, {today: 24680, limit: 100000, pct: 24.7, level: "ok", day: new Date().toISOString().slice(0, 10), source: "cloudflare", durableObjects: 3100});
  assert.ok(asked.every(a => a.auth === "Bearer " + token));
  assert.ok(!b.out().includes(token), "the token is never logged");
  assert.equal(relay.hits.filter(h => h.includes("/usage")).length, 0, "Cloudflare's count: the relay is not asked");
  const settings = (await b.keyed("GET", "/v1/bridge/settings")).json;
  assert.equal(settings.usage.today, 24680, "the app's board reads the meter from the bridge settings");
});

test("live: an older relay with no WebSocket (or ntfy.sh): the bridge keeps polling, and shows no usage", async t => {
  const relay = await fakeRelay(t), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  const r1 = await rpcCall(relay, phone, {method: "GET", path: "/v1/status"});
  assert.equal((await until(() => rpcReply(relay, phone, r1))).status, 200);
  assert.ok(relay.hits.some(h => h.startsWith("WS /" + phone.ch.toBridge)), "it tried the socket");
  const st = (await b.keyed("GET", "/v1/status")).json;
  assert.equal(st.phone.usage, undefined);
  assert.equal(st.phone.live, false);
});

test("live: a 352,823-byte screenshot (197 pieces) goes phone → relay → bridge → /v1/shot over the held-open socket in under 15 s", async t => {
  const relay = await fakeRelay(t, {ws: true}), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  await until(() => (relay.listeners.get(phone.ch.toBridge) || new Set()).size === 1);
  // the bridge's own end open too (the relay counts the socket before the bridge hears it opened; a tick between polls once)
  await until(async () => { const st = (await b.keyed("GET", "/v1/status")).json; return st && st.phone && st.phone.live; });
  const pic = png(352823), t0 = Date.now(), polled = relay.hits.filter(h => h.startsWith("GET /" + phone.ch.toBridge + "/json")).length;
  const r = await rpcLongCall(relay, phone, "POST", "/v1/shot", pic, "image/png");
  assert.equal(R.rpcSplit("x", pic, "image/png").pieces.length, 197);
  const up = await until(() => rpcReply(relay, phone, r), 15000);
  const ms = Date.now() - t0;
  t.diagnostic("352,823 bytes in 197 pieces: answered in " + ms + " ms");
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.deepEqual(readFileSync(up.json.path), pic);
  assert.ok(ms < 15000, ms + " ms");
  assert.equal(relay.hits.filter(h => h.startsWith("GET /" + phone.ch.toBridge + "/json")).length, polled, "nothing polled: every piece came over the socket");
});

test("polling (a relay with no socket): the same screenshot through the relay's real code (its 200-message polls) arrives in under 15 s", async t => {
  const {default: worker} = await import("../relay/src/worker.mjs"), {Topic} = await import("../relay/src/worker.mjs");
  const objects = new Map(), store = () => { const m = new Map(); return {get: async k => m.get(k), put: async (k, v) => { m.set(k, structuredClone(v)); }, deleteAll: async () => m.clear(), setAlarm: async () => {}, getAlarm: async () => null}; };
  const env = {TOPICS: {idFromName: n => n, get: id => { if (!objects.has(id)) objects.set(id, new Topic({storage: store(), getWebSockets: () => []})); return objects.get(id); }}};
  const hits = [];
  const srv = http.createServer(async (req, res) => {
    hits.push(req.method + " " + req.url);
    if (req.headers.upgrade) { res.writeHead(404); return res.end(); } // a relay deployed before the socket
    const chunks = []; for await (const c of req) chunks.push(c);
    const r = await worker.fetch(new Request("http://127.0.0.1" + req.url, {method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : Buffer.concat(chunks)}), env);
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const url = "http://127.0.0.1:" + srv.address().port, phone = fakePhone();
  const relay = {url, post: async (topic, body) => { const r = await fetch(url + "/" + topic, {method: "POST", body}); assert.equal(r.status, 200); },
    messages: topic => [] };
  const replies = [];
  relay.messages = () => replies;
  await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: url, BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  const pic = png(352823), t0 = Date.now();
  const r = await rpcLongCall(relay, phone, "POST", "/v1/shot", pic, "image/png");
  const read = async () => { const txt = await (await fetch(url + "/" + phone.ch.toPhone + "/json?poll=1&since=all")).text(); replies.splice(0, replies.length, ...txt.split("\n").filter(Boolean).map(l => JSON.parse(l).message)); return rpcReply(relay, phone, r); };
  const up = await until(read, 15000);
  const ms = Date.now() - t0;
  t.diagnostic("polling: answered in " + ms + " ms, " + hits.filter(h => h.startsWith("GET /" + phone.ch.toBridge + "/json")).length + " polls");
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.ok(ms < 15000, ms + " ms");
});

test("busy: with 8 board calls still answering on a slow relay, the screenshot's call waits its turn and every call is answered (none dropped)", async t => {
  const relay = await fakeRelay(t, {ws: true}), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  await until(() => (relay.listeners.get(phone.ch.toBridge) || new Set()).size === 1);
  relay.slowPost = topic => topic === phone.ch.toPhone ? 1500 : 0; // each answer takes 1.5 s to post: the bridge's 8 slots fill
  const t0 = Date.now(), reads = [];
  for (let i = 0; i < 12; i++) reads.push(await rpcCall(relay, phone, {method: "GET", path: "/v1/status"}));
  const pic = png(352823), r = await rpcLongCall(relay, phone, "POST", "/v1/shot", pic, "image/png");
  const up = await until(() => rpcReply(relay, phone, r), 15000);
  t.diagnostic("busy: the screenshot answered in " + (Date.now() - t0) + " ms");
  assert.equal(up.status, 200, JSON.stringify(up.json));
  for (const x of reads) assert.equal((await until(() => rpcReply(relay, phone, x), 15000)).status, 200, "a board call answered, not refused");
  assert.doesNotMatch(b.out(), /too many calls/);
});

test("picture answers: a 350 KB screenshot he sent goes bridge → relay → phone intact; ?thumb=1 answers a smaller JPEG where sips is (macOS)", async t => {
  const relay = await fakeRelay(t, {ws: true}), phone = fakePhone(), pic = jpg(350 * 1024), real = noisePng(400, 300);
  const name = "2026-12-13T23-39-24-945Z.jpg", pngName = "2026-12-13T23-39-25-000Z.png";
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_BOARD: "on", BRIDGE_THUMB_MIN: "1000", BRIDGE_PHONE_PACE_MAX: "5000"}, // three long answers within a minute where no sips shrinks one
    before: st => { plantPairing(phone)(st); mkdirSync(path.join(st, "shots"), {recursive: true}); writeFileSync(path.join(st, "shots", name), pic); writeFileSync(path.join(st, "shots", pngName), real); }});
  await until(() => (relay.listeners.get(phone.ch.toBridge) || new Set()).size === 1);
  const pieces = r => relay.messages(phone.ch.toPhone).map(m => R.open(phone.ch.key, "to-phone", m)).filter(o => o && o.env.type === "rpc-reply" && o.env.body.rid === r).map(o => o.env.body);
  const whole = r => { const ps = pieces(r); return ps.length && ps.length === ps[0].n ? ps : null; };
  // the full picture: more pieces than a short answer may have, joined and checked on the phone's side
  const r1 = await rpcCall(relay, phone, {method: "GET", path: "/v1/shots/" + name, pv: R.PROTOCOL});
  const ps = await until(() => whole(r1), 15000);
  assert.equal(ps[0].status, 200); assert.equal(ps[0].type, "image/jpeg");
  assert.ok(ps.length > R.RPC_MAX_CHUNKS, ps.length + " pieces");
  assert.deepEqual(R.rpcJoinChecked(ps), pic, "the picture, byte for byte");
  // a thumbnail: of a real picture, a smaller JPEG where sips exists; anywhere else (or of a file sips cannot read) the picture itself
  const r2 = await rpcCall(relay, phone, {method: "GET", path: "/v1/shots/" + pngName + "?thumb=1"});
  const tp = await until(() => whole(r2), 15000), thumb = R.rpcJoinChecked(tp);
  if (existsSync("/usr/bin/sips")) { assert.equal(tp[0].type, "image/jpeg"); assert.ok(thumb.length < real.length / 2, thumb.length + " bytes"); assert.deepEqual([...thumb.subarray(0, 2)], [0xFF, 0xD8]); }
  else assert.deepEqual(thumb, real);
  const r3 = await rpcCall(relay, phone, {method: "GET", path: "/v1/shots/" + name + "?thumb=1"});
  assert.deepEqual(R.rpcJoinChecked(await until(() => whole(r3), 15000)), pic, "not a picture sips reads: the picture itself");
  // the Mac's keyed board gets the same thumbnail
  if (existsSync("/usr/bin/sips")) assert.ok(statSync(path.join(b.state, "thumbs")).isDirectory());
  // a picture too big even for a long answer: 413, never a cut-off picture
  writeFileSync(path.join(b.state, "shots", "2026-12-13T23-39-26-000Z.jpg"), jpg(600 * 1024));
  // an app of protocol 1 (no pv, no ?thumb=1: the f0545b47 build) cannot read a long answer: 413, never 240 pieces
  const r0 = await rpcCall(relay, phone, {method: "GET", path: "/v1/shots/" + name});
  const old = await until(() => rpcReply(relay, phone, r0), 15000);
  assert.equal(old.status, 413); assert.match(old.json.error.message, /update the app/);
  assert.equal(pieces(r0).length, 1);
  const r4 = await rpcCall(relay, phone, {method: "GET", path: "/v1/shots/2026-12-13T23-39-26-000Z.jpg", pv: R.PROTOCOL});
  const big = await until(() => rpcReply(relay, phone, r4), 15000);
  assert.equal(big.status, 413); assert.equal(big.json.error.code, "relay-size");
});


// ================================================================ several devices (to-do #341)
// A pairing file as a bridge from before wrote it (one device), for phone.
function v1Pairing(phone, name) {
  phone.ch = R.channelKeys(crypto.randomBytes(32), crypto.randomBytes(32));
  return {v: 1, key: R.b64u(phone.ch.key), toPhone: phone.ch.toPhone, toBridge: phone.ch.toBridge, pid: phone.ch.pid, device: phone.device, approve: phone.approve, name, code: phone.code, pairedAt: Date.now(), lastUsedAt: Date.now()};
}
const plantFile = obj => st => { mkdirSync(path.join(st, "phone-relay"), {recursive: true, mode: 0o700}); writeFileSync(path.join(st, "phone-relay", "pairing.json"), JSON.stringify(obj), {mode: 0o600}); };
const pairingFile = b => JSON.parse(readFileSync(path.join(b.state, "phone-relay", "pairing.json"), "utf8"));
const lastOf = (relay, phone, type) => relay.messages(phone.ch.toPhone).map(m => R.open(phone.ch.key, "to-phone", m)).filter(o => o && o.env.type === type).at(-1);

test("devices: the single pairing file is kept as a list of one (no pairing again); a second device pairs alongside; each gets every card and the first answer wins; Forget removes one", async t => {
  const relay = await fakeRelay(t), ipad = fakePhone("iPad"), iphone = fakePhone("iPhone");
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_URL: relay.url, FAKE_CONFIRM_OUT: `button returned:Pair, text returned:${iphone.code}, gave up:false`}, before: plantFile(v1Pairing(ipad, "iPad"))});
  // migrated in place: the same keys, now in a list; the top level still names the iPad for a bridge from before
  assert.match(b.out(), /paired with "iPad"/); assert.match(b.out(), /keeps a list of devices/);
  let f = pairingFile(b);
  assert.equal(f.v, 2); assert.deepEqual(f.devices.map(d => d.pid), [ipad.ch.pid]); assert.equal(f.pid, ipad.ch.pid); assert.equal(f.key, R.b64u(ipad.ch.key));
  assert.equal(statSync(path.join(b.state, "phone-relay", "pairing.json")).mode & 0o777, 0o600);
  // the iPad still works as before: a card reaches it
  assert.equal((await b.ask("multi-card-0001")).json.decidable, true);
  const old = await until(() => lastOf(relay, ipad, "prompt"));
  await relay.post(ipad.ch.toBridge, ipad.envelope(ipad.ch.key, "answer", ipad.answer(old, "deny")));
  assert.equal((await until(async () => { const j = await b.card("multi-card-0001"); return j.status !== "open" && j; })).decision, "deny");

  // pair the iPhone: added, the iPad stays
  await b.keyed("POST", "/v1/phone/pair", {});
  const pm = iphone.pairMessage(await until(() => { try { const p = readFileSync(path.join(b.dir, "payload.txt"), "utf8"); return p; } catch { return null; } }));
  await relay.post(pm.topic, pm.body);
  const st = await until(async () => { const j = (await b.keyed("GET", "/v1/status")).json; return j.phone.devices.length === 2 && j.phone; });
  assert.deepEqual(st.devices.map(d => [d.id, d.name, d.code]), [[ipad.ch.pid, "iPad", ipad.code], [iphone.ch.pid, "iPhone", iphone.code]]);
  assert.ok(st.devices.every(d => d.lastSeenAt > 0 && d.pairedAt > 0));
  f = pairingFile(b);
  assert.deepEqual(f.devices.map(d => d.name), ["iPad", "iPhone"]); assert.equal(f.pid, ipad.ch.pid);

  // a card goes to both, each its own envelope (its own hash); the iPhone answers first and decides it
  assert.equal((await b.ask("multi-card-0002")).json.decidable, true);
  const pPad = await until(() => { const o = lastOf(relay, ipad, "prompt"); return o && o.env.body.ask === "multi-card-0002" && o; });
  const pPhone = await until(() => { const o = lastOf(relay, iphone, "prompt"); return o && o.env.body.ask === "multi-card-0002" && o; });
  assert.notEqual(R.promptHash(pPad.plain), R.promptHash(pPhone.plain));
  // one device's answer bound to the other's prompt: refused
  await relay.post(ipad.ch.toBridge, ipad.envelope(ipad.ch.key, "answer", ipad.answer(pPhone, "allow")));
  await until(() => b.log().some(e => e.ev === "phone-dropped" && e.device === "iPad" && /not the prompt/.test(e.why)));
  // the iPad's approve key signing for the iPhone's pairing id: refused
  await relay.post(iphone.ch.toBridge, iphone.envelope(iphone.ch.key, "answer", iphone.answer(pPhone, "allow", {key: ipad.appr.privateKey})));
  await until(() => b.log().some(e => e.ev === "phone-dropped" && e.device === "iPhone" && /approve signature/.test(e.why)));
  assert.equal((await b.card("multi-card-0002")).status, "open");
  await relay.post(iphone.ch.toBridge, iphone.envelope(iphone.ch.key, "answer", iphone.answer(pPhone, "allow")));
  assert.equal((await until(async () => { const j = await b.card("multi-card-0002"); return j.status !== "open" && j; })).decision, "allow");
  // both are told it closed, and who answered
  for (const ph of [ipad, iphone]) {
    const c = await until(() => { const o = lastOf(relay, ph, "closed"); return o && o.env.body.ask === "multi-card-0002" && o; });
    assert.equal(c.env.body.status, "allowed"); assert.equal(c.env.body.by, "iPhone");
  }
  assert.equal(b.log().filter(e => e.ev === "decision" && e.id === "multi-card-0002").length, 1);

  // Forget needs to know which, once two are paired; then forgetting the iPad keeps the iPhone
  assert.equal((await b.keyed("POST", "/v1/phone/forget", {})).json.error.code, "which-device");
  assert.equal((await b.keyed("POST", "/v1/phone/forget", {id: "x".repeat(22)})).status, 404);
  const fg = await b.keyed("POST", "/v1/phone/forget", {id: ipad.ch.pid});
  assert.equal(fg.status, 200); assert.deepEqual(fg.json.devices.map(d => d.name), ["iPhone"]);
  f = pairingFile(b);
  assert.deepEqual(f.devices.map(d => d.pid), [iphone.ch.pid]); assert.equal(f.pid, iphone.ch.pid, "the top level now mirrors the iPhone");
  const padCount = relay.messages(ipad.ch.toPhone).length;
  assert.equal((await b.ask("multi-card-0003")).json.decidable, true);
  const p3 = await until(() => { const o = lastOf(relay, iphone, "prompt"); return o && o.env.body.ask === "multi-card-0003" && o; });
  await sleep(300);
  assert.equal(relay.messages(ipad.ch.toPhone).length, padCount, "nothing more to the forgotten iPad");
  await relay.post(iphone.ch.toBridge, iphone.envelope(iphone.ch.key, "answer", iphone.answer(p3, "allow")));
  assert.equal((await until(async () => { const j = await b.card("multi-card-0003"); return j.status !== "open" && j; })).decision, "allow");
  // the last one, with no id (one device left): the file goes
  assert.equal((await b.keyed("POST", "/v1/phone/forget", {})).status, 200);
  assert.equal(existsSync(path.join(b.state, "phone-relay", "pairing.json")), false);
});

test("devices: a card goes out when one device's relay topic fails; a pairing that replaces its own old one leaves no twin", async t => {
  const relay = await fakeRelay(t), a = fakePhone("iPad"), c = fakePhone("iPhone"), c2 = fakePhone("iPhone");
  const da = v1Pairing(a, "iPad"), dc = v1Pairing(c, "iPhone");
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_URL: relay.url, FAKE_CONFIRM_OUT: `button returned:Pair, text returned:${c2.code}, gave up:false`}, before: plantFile({...da, v: 2, devices: [da, dc]})});
  assert.equal((await b.keyed("GET", "/v1/status")).json.phone.devices.length, 2);
  relay.slowPost = topic => topic === a.ch.toPhone ? 5000 : 0; // the iPad's topic times out (3 s): the iPhone still gets it
  const r = await b.ask("multi-card-0101");
  assert.equal(r.json.decidable, true);
  assert.equal(lastOf(relay, c, "prompt").env.body.ask, "multi-card-0101");
  relay.slowPost = null;
  // the iPhone pairs again (a new install): its new pairing names the old one, which goes
  await b.keyed("POST", "/v1/phone/pair", {});
  const payload = await until(() => { try { return readFileSync(path.join(b.dir, "payload.txt"), "utf8"); } catch { return null; } });
  const [, s] = payload.split(":"), pk = R.pairKeys(Buffer.from(s, "base64url"));
  const env0 = {id: R.b64u(crypto.randomBytes(16)), t: Date.now()}, body = {x: c2.xpub, device: c2.device, approve: c2.approve, name: "iPhone", replaces: c.ch.pid};
  body.asig = c2.sign(c2.appr.privateKey, R.pairSigText(env0, body));
  const env = {v: 1, type: "pair", ...env0, body: {}, bodyJson: JSON.stringify(body)};
  env.sig = c2.sign(c2.dev.privateKey, R.envSigText("to-bridge", env));
  await relay.post(pk.topic, R.seal(pk.key, "to-bridge", env).body);
  const st = await until(async () => { const j = (await b.keyed("GET", "/v1/status")).json.phone; return j.pairing && j.pairing.state === "paired" && j; });
  assert.deepEqual(st.devices.map(d => [d.name, d.code]), [["iPad", a.code], ["iPhone", c2.code]]);
  assert.match(b.out(), /"iPhone" paired again: its old pairing is gone/);
});

test("devices over the relay: each device's board calls are answered on its own topic; a chat message records its name; a device forgets another with Face ID", async t => {
  const relay = await fakeRelay(t), a = fakePhone("iPad"), c = fakePhone("iPhone");
  const da = v1Pairing(a, "iPad"), dc = v1Pairing(c, "iPhone");
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on"}, before: plantFile({...da, v: 2, devices: [da, dc]})});
  const ra = await rpcCall(relay, a, {method: "GET", path: "/v1/bridge/settings"}), rc = await rpcCall(relay, c, {method: "GET", path: "/v1/status"});
  const sa = await until(() => rpcReply(relay, a, ra)), sc = await until(() => rpcReply(relay, c, rc));
  assert.equal(sa.status, 200); assert.equal(sc.status, 200);
  assert.equal(rpcReply(relay, c, ra), null, "the iPad's answer never on the iPhone's topic");
  assert.equal(rpcReply(relay, a, rc), null);
  assert.deepEqual(sa.json.devices.map(d => [d.id, d.name]), [[a.ch.pid, "iPad"], [c.ch.pid, "iPhone"]], "the app's Settings lists the devices");
  // a chat message from the iPhone carries its name
  const rw = await rpcCall(relay, c, {method: "POST", path: "/v1/terminal", body: JSON.stringify({text: "hello from the iPhone"})});
  assert.equal((await until(() => rpcReply(relay, c, rw))).status, 200);
  const row = JSON.parse(readFileSync(path.join(b.state, "terminal.json"), "utf8")).msgs.find(m => m.text === "hello from the iPhone");
  assert.equal(row.via, "iPhone");
  assert.match(b.out(), /\(app board\) \(via iPhone\).*hello from the iPhone/);
  // to-do #3047: the kind it says with the call goes onto the row, in one message and in pieces; an unknown word is ignored
  const labelOf = text => JSON.parse(readFileSync(path.join(b.state, "terminal.json"), "utf8")).msgs.find(m => m.text === text).origin.label;
  for (const [text, deviceKind, want] of [["said iPad", "iPad", "iPad"], ["said Toaster", "Toaster", "iPhone"]]) {
    const k = await rpcCall(relay, c, {method: "POST", path: "/v1/terminal", body: JSON.stringify({text}), deviceKind});
    assert.equal((await until(() => rpcReply(relay, c, k))).status, 200);
    assert.equal(labelOf(text), want);
  }
  const longText = "in pieces ".repeat(500).trim(), lr = rid(), ls = R.rpcSplit(lr, Buffer.from(JSON.stringify({text: longText})), "application/json");
  await rpcCall(relay, c, {rid: lr, method: "POST", path: "/v1/terminal", deviceKind: "iPad", ...ls.head});
  for (const piece of ls.pieces) await relay.post(c.ch.toBridge, c.envelope(c.ch.key, "rpc-part", piece));
  assert.equal((await until(() => rpcReply(relay, c, lr))).status, 200);
  assert.equal(labelOf(longText), "iPad");
  // a card to both: the iPad answers first; the iPhone's valid answer comes too late and is only logged
  assert.equal((await b.ask("multi-card-0201")).json.decidable, true);
  const pa = await until(() => { const o = lastOf(relay, a, "prompt"); return o && o.env.body.ask === "multi-card-0201" && o; });
  const pc = await until(() => { const o = lastOf(relay, c, "prompt"); return o && o.env.body.ask === "multi-card-0201" && o; });
  await relay.post(a.ch.toBridge, a.envelope(a.ch.key, "answer", a.answer(pa, "deny")));
  assert.equal((await until(async () => { const j = await b.card("multi-card-0201"); return j.status !== "open" && j; })).decision, "deny");
  await relay.post(c.ch.toBridge, c.envelope(c.ch.key, "answer", c.answer(pc, "allow")));
  await until(() => b.log().some(e => e.ev === "late" && e.id === "multi-card-0201" && e.device === "iPhone"));
  assert.equal((await b.card("multi-card-0201")).decision, "deny");
  assert.equal(b.log().filter(e => e.ev === "decision" && e.id === "multi-card-0201").length, 1);
  assert.equal((await until(() => { const o = lastOf(relay, c, "closed"); return o && o.env.body.ask === "multi-card-0201" && o; })).env.body.by, "iPad");
  // a long request's head from the iPad and a piece from the iPhone: never joined
  const buf = Buffer.from(JSON.stringify({text: "x".repeat(6000)})), r = rid(), sp = R.rpcSplit(r, buf, "application/json");
  await relay.post(a.ch.toBridge, a.envelope(a.ch.key, "rpc", {app: "chat", rid: r, method: "POST", path: "/v1/terminal", ...sp.head}));
  for (const piece of sp.pieces) await relay.post(c.ch.toBridge, c.envelope(c.ch.key, "rpc-part", piece));
  await until(() => /rpc piece dropped: a piece for no open call/.test(b.out()));
  // the iPhone forgets the iPad: signed by its approve key (Face ID); signed by its device key alone, refused
  const admin = (ph, op, args, key = ph.appr.privateKey) => { const x = {rid: rid(), op, args: JSON.stringify(args), t: Date.now(), n: R.b64u(crypto.randomBytes(16))}; x.asig = ph.sign(key, R.adminSigText(ph.ch.pid, x)); return x; };
  const bad = admin(c, "forget", {id: a.ch.pid}, c.dev.privateKey);
  await relay.post(c.ch.toBridge, c.envelope(c.ch.key, "admin", bad));
  assert.equal((await until(() => rpcReply(relay, c, bad.rid))).status, 403);
  assert.equal(pairingFile(b).devices.length, 2);
  const ok = admin(c, "forget", {id: a.ch.pid});
  await relay.post(c.ch.toBridge, c.envelope(c.ch.key, "admin", ok));
  const fr = await until(() => rpcReply(relay, c, ok.rid));
  assert.equal(fr.status, 200); assert.equal(fr.json.forgotten, "iPad");
  await until(() => pairingFile(b).devices.length === 1);
  assert.equal(pairingFile(b).devices[0].pid, c.ch.pid);
  // the forgotten iPad's call: nobody reads its topic any more, never answered
  const gone = await rpcCall(relay, a, {method: "GET", path: "/v1/status"});
  await sleep(500);
  assert.equal(rpcReply(relay, a, gone), null);
});

// Story #277: any file from the iPhone or iPad, as application/octet-stream, in pieces, end-to-end encrypted like a picture
test("long requests (story #277): only POST /v1/file takes a file, only as application/octet-stream, in pieces, at most 1 MB", () => {
  const head = (extra, p = "/v1/file?name=a.pdf") => R.rpcCheck({rid: rid(), method: "POST", path: p, app: "chat", ...extra});
  const buf = crypto.randomBytes(5000), sp = R.rpcSplit("x", buf, R.RPC_FILE_TYPE);
  assert.equal(head(sp.head).error, undefined);
  assert.deepEqual(head(sp.head).long, {n: sp.head.parts, size: 5000, sha: sp.head.sha, type: "application/octet-stream"});
  assert.match(head({...sp.head, type: "image/png"}).error, /a file is application\/octet-stream/);
  assert.match(head(sp.head, "/v1/shot").error, /only POST \/v1\/file takes a file/);
  assert.match(head(sp.head, "/v1/terminal").error, /only POST \/v1\/file/);
  const big = R.RPC_UPLOAD_MAX + 1;
  assert.match(head({parts: R.rpcPartsFor(big), size: big, sha: sp.head.sha, type: R.RPC_FILE_TYPE}).error, /too big to send through the relay \(at most 1 MB\)/);
  assert.equal(head({parts: R.rpcPartsFor(R.RPC_UPLOAD_MAX), size: R.RPC_UPLOAD_MAX, sha: sp.head.sha, type: R.RPC_FILE_TYPE}).error, undefined, "1 MB goes");
  assert.match(R.rpcCheck({rid: rid(), method: "POST", path: "/v1/file?name=a.pdf", app: "chat", body: "{}"}).error, /a file comes in pieces/);
  assert.equal(R.rpcCheck({rid: rid(), method: "POST", path: "/v1/board/paths", app: "chat", body: "{}"}).error, "the app's board may not do this", "the Mac's path lookup is never on the relay");
});

test("rpc ON (story #277): a PDF goes through the relay in pieces to POST /v1/file, is kept byte for byte under files/ by the bridge's own name, and its line rides the message", async t => {
  const relay = await fakeRelay(t), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on"}, before: plantPairing(phone)});
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), crypto.randomBytes(30000)]);
  const r1 = await rpcLongCall(relay, phone, "POST", "/v1/file?name=Q3%20report%20%28final%29.pdf", pdf, R.RPC_FILE_TYPE);
  const up = await until(() => rpcReply(relay, phone, r1));
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.ok(up.json.path.startsWith(path.join(b.state, "files") + path.sep), up.json.path);
  assert.match(path.basename(up.json.path), /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-\d+)?\.pdf$/, "the bridge's own name, never his");
  assert.deepEqual(readFileSync(up.json.path), pdf, "byte for byte");
  assert.equal(up.json.name, "Q3 report (final).pdf");
  assert.equal(up.json.line, `(file: ${up.json.path}, Q3 report (final).pdf, 29 KB)`);
  const text = "read this\n" + up.json.line;
  const r2 = await rpcLongCall(relay, phone, "POST", "/v1/terminal", Buffer.from(JSON.stringify({text})), "application/json");
  const sent = await until(() => rpcReply(relay, phone, r2));
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  assert.equal(sent.json.text, text);
  // a second file in pieces with the wrong type never reaches the route
  const r3 = await rpcLongCall(relay, phone, "POST", "/v1/file?name=x.bin", crypto.randomBytes(3000), "image/png");
  const wrong = await until(() => rpcReply(relay, phone, r3));
  assert.equal(wrong.status, 403); assert.match(wrong.json.error.message, /a file is application\/octet-stream/);
});

// To-do #1999 (chat #1946, his iPhone over the relay): a question Claude asked (--ask: a note and its [question] row) is
// answered from the phone through the relay with one of its options, and one that expires settles: the row the app's
// board reads through the relay is closed, "timed out", with the default Claude went with.
test("rpc ON (#1999): an --ask question is answered over the relay with an option; an expired one reads back settled with its default", async t => {
  const relay = await fakeRelay(t), phone = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_BOARD: "on", BRIDGE_QUESTION_MIN_MS: "500"}, before: plantPairing(phone)});
  const ask = async (text, expires) => (await b.req("POST", "/v1/questions", local, {text, options: ["Blue", "Gold"], recommended: "Blue", default: "Blue", expires, from: "claude"})).json;
  const a = await ask("Which colour for the header?", "30m"), e = await ask("Ship the fix tonight?", "1s");
  assert.ok(a.todo && a.todo.id > 0 && e.todo && e.todo.id > 0, JSON.stringify([a, e]));
  const rpc = async body => { const r = await rpcCall(relay, phone, body); return until(() => rpcReply(relay, phone, r)); };
  // his tap on "Gold": the board's own send, a reply to the question's row carrying the option's words
  const w = await rpc({method: "POST", path: "/v1/terminal", body: JSON.stringify({text: "Gold", replyTo: {kind: "todo", id: a.todo.id}})});
  assert.equal(w.status, 200, JSON.stringify(w.json));
  await sleep(1200); // past the second question's expiry
  const rows = await until(async () => { const r = await rpc({method: "GET", path: "/v1/todos"}); const x = r.json && r.json.todos; return x && x.find(t => t.id === e.todo.id && t.done) ? x : null; });
  const answered = rows.find(t => t.id === a.todo.id), expired = rows.find(t => t.id === e.todo.id);
  assert.equal(answered.done, true); assert.equal(answered.outcome, "answered"); assert.match(answered.doneNote, /Gold/);
  assert.equal(expired.done, true); assert.equal(expired.outcome, "timed out"); assert.equal(expired.doneNote, "Claude went with: Blue");
  assert.equal(expired.note, e.note.id, "the row still names its note: the chat card finds it");
});
