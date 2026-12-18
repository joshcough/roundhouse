// tests/helpers/relay-world.mjs — the whole relay path in one process tree, for tests of what crosses versions and
// restarts (tests/relay-compat.test.mjs, to-do #333): the relay's real Worker code (relay/src) served on 127.0.0.1 with
// an in-memory Durable Object runtime, a real bridge process (bridge/server.mjs) that can be stopped and started again
// on the same state folder, and a phone played in software with the app's PhoneLink rules (swift/Sources/BridgeChat/
// PhoneLink.swift): a held-open listener on its topic, board calls as signed rpc envelopes, answers joined from pieces,
// a deadline per call. `release` picks which app it plays: "f0545b47" (the iPad build of 2026-12-14, protocol 1: no
// handshake, at most 96 pieces an answer, no ?thumb=1) or "current" (what swift/ does now).
import http from "node:http";
import * as httpx from "./http-request.mjs";
import crypto from "node:crypto";
import {spawn} from "node:child_process";
import {mkdirSync, writeFileSync} from "node:fs";
import path from "node:path";
import * as R from "../../bridge/phonerelay.mjs";
import worker, {Topic, rt} from "../../relay/src/worker.mjs";
import {wsAccept} from "./ws-server.mjs";
import {testPort} from "./port.mjs";
import {bridgeUp} from "./bridge-proc.mjs";
import {stopFirst} from "./temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
export const until = async (f, ms = 8000, what = "condition") => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting for " + what); await sleep(25); } };

// ---- the relay: relay/src/worker.mjs and its Topic, as Cloudflare runs them (one object per topic, hibernatable sockets)
function fakeSocket() {
  const s = {out: [], real: null, closed: false, send(t) { if (s.closed) throw new Error("closed"); s.real ? s.real.send(t) : s.out.push(t); }, close(code) { s.closed = true; if (s.real) s.real.close(code); }};
  return s;
}
export async function relayServer(t) {
  rt.pair = () => [{client: true}, fakeSocket()];
  rt.upgraded = client => ({status: 101, client});
  const objects = new Map();
  const storage = () => { const m = new Map(); return {get: async k => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); }, deleteAll: async () => m.clear(), setAlarm: async () => {}, getAlarm: async () => null, m}; };
  const state = () => { const st = {storage: storage(), sockets: [], acceptWebSocket: ws => { st.sockets.push(ws); st.last = ws; }, getWebSockets: () => st.sockets.filter(w => !w.closed)}; return st; };
  const env = {TOPICS: {idFromName: n => n, get: id => { if (!objects.has(id)) { const st = state(), o = new Topic(st); o.st = st; objects.set(id, o); } return objects.get(id); }}};
  const hits = [], socks = new Set();
  const relay = {posts: new Map(), refuse: null};
  const srv = http.createServer(async (req, res) => {
    hits.push(req.method + " " + req.url);
    const chunks = []; for await (const c of req) chunks.push(c);
    const topic = new URL(req.url, "http://x").pathname.split("/")[1];
    if (req.method === "POST") relay.posts.set(topic, (relay.posts.get(topic) || 0) + 1);
    if (relay.refuse && relay.refuse(req.method, topic)) { res.writeHead(429, {"content-type": "application/json"}); return res.end("{\"error\":\"slow down\"}"); }
    const r = await worker.fetch(new Request("http://127.0.0.1" + req.url, {method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks)}), env);
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
  });
  srv.on("upgrade", async (req, socket) => {
    // a bridge killed mid-upgrade resets the socket: with no listener that ECONNRESET is an uncaught exception
    hits.push("WS " + req.url); socks.add(socket); socket.on("error", () => {});
    const r = await worker.fetch(new Request("http://127.0.0.1" + req.url, {method: "GET", headers: req.headers}), env);
    if (r.status !== 101) { socket.end("HTTP/1.1 " + r.status + " No\r\n\r\n"); return; }
    const name = new URL(req.url, "http://x").pathname.split("/")[1], obj = env.TOPICS.get(name), server = obj.st.last;
    // "ping" is answered "pong" by Cloudflare itself (setWebSocketAutoResponse), without waking the topic; a muted socket
    // (the relay lost it) answers nothing
    server.real = wsAccept(req, socket, {onMessage: m => { if (m === "ping") { if (!server.closed) server.real.send("pong"); return; } obj.webSocketMessage(server, m); }, onClose: () => { server.closed = true; }});
    for (const m of server.out.splice(0)) server.real.send(m);
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => { for (const s of socks) s.destroy(); srv.close(); srv.closeAllConnections(); });
  Object.assign(relay, {url: "http://127.0.0.1:" + srv.address().port, hits, env, listeners: name => objects.has(name) ? objects.get(name).st.getWebSockets().length : 0,
    // the topic's listeners go deaf: the relay forgets them, but their connections stay open (no close reaches them),
    // as a socket the relay or the network lost without a word
    mute: name => { for (const w of objects.has(name) ? objects.get(name).st.getWebSockets() : []) w.closed = true; }});
  return relay;
}

// ---- a bridge on a state folder that outlives it: start(), stop() (SIGKILL, as launchd's kickstart -k), start() again
// Never a hang (a relay test file once sat at 0% CPU until the hard limit): each bridge is killed at the test's end even
// when it never came up, in its own process group (its children go with it); every request to it has a deadline.
const REQ_MS = 15000;
const bridges = new Set();
const killGroup = c => { try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone */ } try { c.kill("SIGKILL"); } catch { /* gone */ } };
process.on("exit", () => { for (const c of bridges) killGroup(c); });
const RUN = new URL("./run-bridge-profile.mjs", import.meta.url).pathname;
export function bridgeOn(t, {dir, relayUrl, env = {}}) {
  let child = null, out = "", port = 0;
  const b = {dir, state: path.join(dir, "jobs", "state"), out: () => out};
  b.start = async () => {
    port = port || testPort();
    child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"],
      {detached: true, env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on",
        BRIDGE_PHONE_RELAY_URL: relayUrl, BRIDGE_BOARD: "on", NR_TEST_PROFILE: "{}", ...env}, stdio: ["ignore", "pipe", "pipe"]});
    const mine = child, from = out.length;
    bridges.add(mine); mine.once("exit", () => bridges.delete(mine));
    stopFirst(t, mine); // gone before the test's temp folders are (helpers/temp.mjs)
    child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
    await bridgeUp(child, () => out.slice(from));
    b.port = port;
    return b;
  };
  b.signal = sig => { if (child) child.kill(sig); };   // SIGSTOP / SIGCONT: the Mac asleep and awake again
  b.stop = async () => { if (!child) return; const c = child; child = null; if (c.exitCode !== null || c.signalCode !== null) return; const gone = new Promise(r => c.once("exit", r)); killGroup(c); await gone; };
  b.get = (p, headers = {}) => new Promise((resolve, reject) => {
    httpx.get({host: "127.0.0.1", port, path: p, timeout: REQ_MS, headers: {host: "127.0.0.1:" + port, ...headers}}, res => { let s = ""; res.on("data", d => { s += d; }); res.on("end", () => resolve({status: res.statusCode, text: s})); })
      .on("timeout", function () { this.destroy(new Error(`GET ${p}: no answer from the bridge in ${REQ_MS} ms`)); }).on("error", reject);
  });
  b.post = (p, body, headers = {}) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method: "POST", path: p, timeout: REQ_MS, headers: {host: "127.0.0.1:" + port, "content-type": "application/json", "content-length": Buffer.byteLength(data), ...headers}}, res => { let s = ""; res.on("data", d => { s += d; }); res.on("end", () => resolve({status: res.statusCode, text: s})); });
    r.on("timeout", () => r.destroy(new Error(`POST ${p}: no answer from the bridge in ${REQ_MS} ms`))); r.on("error", reject); r.end(data);
  });
  return b;
}

// ---- the phone (software keys; the app's are in the Secure Enclave), paired by planting the bridge's pairing file
// One phone: the single-device file of before (the bridge reads it as a list of one); several: {v: 2, devices}.
export function plantPairing(state, ...phones) {
  mkdirSync(path.join(state, "phone-relay"), {recursive: true, mode: 0o700});
  const all = phones.map((phone, i) => ({v: 1, key: R.b64u(phone.ch.key), toPhone: phone.ch.toPhone, toBridge: phone.ch.toBridge, pid: phone.ch.pid,
    device: phone.device, approve: phone.approve, name: phone.name || (i ? "iPhone" : "iPad"), code: phone.code, pairedAt: Date.now(), lastUsedAt: Date.now()}));
  writeFileSync(path.join(state, "phone-relay", "pairing.json"), JSON.stringify(all.length === 1 ? all[0] : {...all[0], v: 2, devices: all}), {mode: 0o600});
}

// The app's PhoneLink, by release. Both: a listener on the phone's topic opened with since = cursor (or 10 minutes back),
// reopened after 1, 2, 4 ... s when it closes; a call posts one rpc and waits for every piece of its answer until its
// deadline (25 s; the tests shorten it). "f0545b47" reads an answer of at most 96 pieces (PhoneRelay.read returned nil
// for more) and sends no protocol field; "current" sends PhoneRelay.protocolVersion and reads up to 240 pieces.
export const RELEASES = {
  f0545b47: {pv: null, maxParts: 96, thumbs: false},
  current: {pv: R.PROTOCOL, maxParts: R.RPC_LONG_CHUNKS, thumbs: true},
};
export function phoneApp(relayUrl, {release = "current", timeoutMs = 25000, reconnectOnTimeout = release !== "f0545b47", name} = {}) {
  const rel = RELEASES[release];
  const dev = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}), appr = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}), x = R.x25519Pair();
  const x963 = k => { const j = k.export({format: "jwk"}); return R.b64u(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")])); };
  const sign = (key, text) => R.b64u(crypto.sign("sha256", Buffer.from(text), {key, dsaEncoding: "ieee-p1363"}));
  const ph = {release, name, device: x963(dev.publicKey), approve: x963(appr.publicKey), ch: R.channelKeys(crypto.randomBytes(32), crypto.randomBytes(32)), heard: [], live: false, timeouts: 0};
  ph.code = R.pairCode(R.b64u(x.pub), ph.device, ph.approve);
  const envelope = (type, body) => {
    const env = {v: 1, type, id: R.b64u(crypto.randomBytes(16)), t: Date.now(), body: {}, bodyJson: JSON.stringify(body)};
    env.sig = sign(dev.privateKey, R.envSigText("to-bridge", env));
    return R.seal(ph.ch.key, "to-bridge", env).body;
  };
  ph.envelope = envelope;
  const waiting = new Map(), early = new Map();
  let ws = null, cursor = null, fails = 0, retryAt = 0, stopped = false;
  const read = body => { // PhoneRelay.read for this release
    const o = R.open(ph.ch.key, "to-phone", body);
    if (!o || o.env.type !== "rpc-reply") return o ? {type: o.env.type, body: o.env.body} : null;
    const b = o.env.body;
    if (!Number.isInteger(b.n) || b.n < 1 || b.n > rel.maxParts) return null;
    if (b.n > 96 && (!Number.isInteger(b.size) || typeof b.sha !== "string")) return null;
    return {type: "rpc-reply", body: b};
  };
  const part = p => {
    const w = waiting.get(p.rid);
    if (!w) { if (!early.has(p.rid)) early.set(p.rid, []); early.get(p.rid).push(p); return; }
    w.parts.set(p.i, p);
    if (w.parts.size < p.n) return;
    waiting.delete(p.rid); clearTimeout(w.timer);
    if (p.same) return w.resolve({status: p.status, same: true});
    const buf = R.rpcJoinChecked([...w.parts.values()]);
    if (!buf) return w.reject(new Error("bad reply"));
    w.resolve({status: p.status, type: p.type, buf, proto: p.pv, json: /json/.test(p.type) ? JSON.parse(buf.toString("utf8") || "null") : null});
  };
  const handle = (id, message) => {
    cursor = id;
    const m = read(message);
    if (!m) return;
    ph.heard.push(m);
    if (m.type === "rpc-reply") part(m.body);
  };
  ph.listen = () => {
    if (stopped || ws || Date.now() < retryAt) return;
    const since = cursor || String(Math.floor(Date.now() / 1000) - 600);
    const s = new WebSocket(relayUrl.replace(/^http/, "ws") + "/" + ph.ch.toPhone + "/ws?since=" + encodeURIComponent(since));
    ws = s; ph.live = true; hb.pingAt = hb.heard = Date.now();
    s.onmessage = e => { if (ws !== s) return; fails = 0; hb.heard = Date.now(); if (e.data === "pong") return; let m; try { m = JSON.parse(e.data); } catch { return; } if (m.event === "message") handle(m.id, m.message); };
    const lost = () => { if (ws !== s) return; ws = null; ph.live = false; fails++; retryAt = Date.now() + Math.min(60000, 1000 * 2 ** Math.min(6, fails - 1)); };
    s.onclose = lost; s.onerror = lost;
  };
  ph.dropListener = () => { if (ws) { const s = ws; ws = null; ph.live = false; try { s.close(); } catch { /* gone */ } } };
  // PhoneLink's heartbeat (RelayHeartbeat in swift/): off until heartbeat(pingMs, pongMs); then a "ping" every pingMs, and
  // a listener that heard nothing (no pong, no message) pongMs after a ping is closed and opened again at once
  const hb = {on: false, ping: 0, pong: 0, pingAt: 0, heard: 0};
  ph.heartbeat = (pingMs, pongMs) => Object.assign(hb, {on: true, ping: pingMs, pong: pongMs});
  const beat = () => {
    if (!hb.on || !ws || ws.readyState !== 1) return;
    const now = Date.now();
    if (hb.pingAt > hb.heard && now - hb.pingAt >= hb.pong) { ph.dropListener(); retryAt = 0; return ph.listen(); }
    if (now - hb.pingAt >= hb.ping) { hb.pingAt = now; try { ws.send("ping"); } catch { /* closing */ } }
  };
  const tick = setInterval(() => { beat(); ph.listen(); }, 100);
  ph.stop = () => { stopped = true; clearInterval(tick); ph.dropListener(); for (const w of waiting.values()) clearTimeout(w.timer); };
  ph.post = async body => { const r = await fetch(relayUrl + "/" + ph.ch.toBridge, {method: "POST", body, signal: AbortSignal.timeout(15000)}); if (!r.ok) throw new Error("relay answered " + r.status); };
  // One board call; rejects on the deadline (the board then says "not answering").
  ph.call = async (method, p, body = null) => {
    ph.listen();
    const rid = R.b64u(crypto.randomBytes(16));
    const b = {rid, method, path: rel.thumbs && method === "GET" && /^\/v1\/(shots|images)\//.test(p) && !p.includes("?") ? p + "?thumb=1" : p, app: "chat", ...(body == null ? {} : {body: JSON.stringify(body)})};
    if (rel.pv != null) b.pv = rel.pv;
    const answer = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(rid); ph.timeouts++;
        if (reconnectOnTimeout) ph.dropListener(); // the current app: a call unanswered on a listener that says it is open reopens it
        reject(new Error("timed out"));
      }, timeoutMs);
      waiting.set(rid, {parts: new Map(), resolve, reject, timer});
    });
    await ph.post(envelope("rpc", b));
    for (const p of early.get(rid) || []) part(p);
    early.delete(rid);
    return answer;
  };
  return ph;
}
