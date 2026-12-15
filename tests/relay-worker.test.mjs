// tests/relay-worker.test.mjs — the Roundhouse relay (relay/, a Cloudflare Worker; docs/phone-approvals.md "Your own
// relay"). Its logic runs here in node: the Worker's fetch and its Durable Object with an in-memory storage, served on
// 127.0.0.1, and the bridge's own relay client (bridge/phonerelay.mjs) talking to it as it talks to ntfy.sh.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import {readFileSync} from "node:fs";
import * as C from "../relay/src/core.mjs";
import worker, {Topic, rt} from "../relay/src/worker.mjs";
import {relayClient, seal, open, newEnvelope} from "../bridge/phonerelay.mjs";
import {wsAccept} from "./helpers/ws-server.mjs";

const topic = () => "rh-" + crypto.randomBytes(16).toString("base64url");

// The Workers runtime, as far as the relay uses it: an env whose TOPICS namespace gives one Topic per name, each with an
// in-memory storage and the hibernatable WebSocket calls (acceptWebSocket, getWebSockets). A socket's server end
// buffers what the Topic sends until the test's http server has finished the upgrade (wsAccept), then writes it there.
function fakeSocket() {
  const s = {out: [], real: null, closed: false, send(t) { if (s.closed) throw new Error("closed"); s.real ? s.real.send(t) : s.out.push(t); }, close(code) { s.closed = true; if (s.real) s.real.close(code); }};
  return s;
}
rt.pair = () => [{client: true}, fakeSocket()];
rt.upgraded = client => ({status: 101, client});
function fakeEnv() {
  const objects = new Map(), alarms = [];
  const storage = () => { const m = new Map(); return {get: async k => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); }, deleteAll: async () => m.clear(), setAlarm: async t => { alarms.push(t); m.alarmAt = t; }, getAlarm: async () => m.alarmAt || null, m}; };
  const state = () => { const st = {storage: storage(), sockets: [], acceptWebSocket: ws => { st.sockets.push(ws); st.last = ws; }, getWebSockets: () => st.sockets.filter(w => !w.closed)}; return st; };
  return {alarms, objects, TOPICS: {idFromName: n => n, get: id => { if (!objects.has(id)) { const st = state(), o = new Topic(st); o.st = st; objects.set(id, o); } return objects.get(id); }}};
}
async function serve(t, env = fakeEnv()) {
  let requests = 0;
  const srv = http.createServer(async (req, res) => {
    requests++;
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const r = await worker.fetch(new Request("http://127.0.0.1" + req.url, {method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body}), env);
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
  });
  const socks = new Set();
  srv.on("upgrade", async (req, socket) => {
    requests++; socks.add(socket); socket.on("error", () => {}); // a peer that resets a refused socket is not an uncaught error
    const r = await worker.fetch(new Request("http://127.0.0.1" + req.url, {method: "GET", headers: req.headers}), env);
    if (r.status !== 101) { socket.end("HTTP/1.1 " + r.status + " No\r\n\r\n"); return; }
    const topicName = new URL(req.url, "http://x").pathname.split("/")[1], obj = env.objects.get(topicName), server = obj.st.last;
    server.real = wsAccept(req, socket, {onMessage: m => { if (m !== "ping") obj.webSocketMessage(server, m); }, onClose: () => { server.closed = true; }});
    for (const m of server.out.splice(0)) server.real.send(m);
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => { for (const s of socks) s.destroy(); srv.close(); });
  return {url: "http://127.0.0.1:" + srv.address().port, env, requests: () => requests};
}
const waitFor = async (f, ms = 3000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error("timed out"); await new Promise(r => setTimeout(r, 10)); } };

test("routes: only the channel's own topic names; poll=1 only; POST to a topic, GET its json", () => {
  const q = s => new URLSearchParams(s), tp = topic();
  assert.deepEqual(C.route("POST", "/" + tp, q("")), {kind: "post", topic: tp});
  assert.deepEqual(C.route("GET", "/" + tp + "/json", q("poll=1&since=12345")), {kind: "poll", topic: tp, since: "12345"});
  assert.equal(C.route("GET", "/" + tp + "/json", q("poll=1")).since, "all");
  assert.equal(C.route("GET", "/", q("")).kind, "home");
  assert.deepEqual(C.route("GET", "/" + tp + "/ws", q("since=abc123")), {kind: "ws", topic: tp, since: "abc123"});
  assert.deepEqual(C.route("GET", "/" + tp + "/usage", q("")), {kind: "usage", topic: tp});
  for (const [m, p, s] of [["POST", "/mytopic", ""], ["POST", "/rh-short", ""], ["GET", "/" + tp + "/json", ""], ["GET", "/" + tp + "/sse", "poll=1"],
    ["PUT", "/" + tp, ""], ["GET", "/" + tp, ""], ["POST", "/" + tp + "/x", ""], ["POST", "/" + tp + "/ws", ""], ["GET", "/" + tp + "/ws", "since=a%20b"], ["POST", "/" + tp + "/usage", ""], ["GET", "/" + tp + "/json", "poll=1&since=a%20b"], ["GET", "/" + tp + "/json", "poll=1&since=" + "a".repeat(40)]])
    assert.ok(C.route(m, p, q(s)).error, m + " " + p + "?" + s);
});

test("a topic: keeps order, answers after an id or a time, caps size, count, age and rate", async () => {
  let t = 1_700_000_000_000, n = 0;
  const box = {v: undefined}, top = C.createTopic("rh-x", {load: async () => box.v, save: async v => { box.v = v; }}, {now: () => t, id: () => "id" + String(++n).padStart(4, "0")});
  const a = await top.post("one"), b = await top.post("two");
  assert.equal(a.status, 200); assert.equal(a.json.event, "message"); assert.equal(a.json.topic, "rh-x");
  assert.deepEqual((await top.poll("all")).map(m => m.message), ["one", "two"]);
  assert.deepEqual((await top.poll(a.json.id)).map(m => m.message), ["two"]);
  assert.deepEqual(await top.poll(b.json.id), []);
  assert.deepEqual((await top.poll("unknownid")).map(m => m.message), ["one", "two"], "an id no longer kept: everything kept (ntfy's way)");
  assert.deepEqual((await top.poll(String(Math.floor(t / 1000) + 1))).length, 0);
  assert.equal((await top.post("x".repeat(4097))).status, 413);
  assert.equal((await top.post("é".repeat(2049))).status, 413, "bytes, not characters");
  for (let i = 0; i < C.KEEP_COUNT; i++) await top.post("m" + i);
  assert.equal((await top.poll("all")).length, C.POLL_MAX, "a poll answers at most POLL_MAX");
  assert.equal(box.v.length, C.KEEP_COUNT, "the oldest go first");
  for (let i = box.v.length; i < C.POSTS_PER_MIN + 5; i++) await top.post("r");
  assert.equal((await top.post("one too many")).status, 429);
  t += 61_000;
  assert.equal((await top.post("after a minute")).status, 200);
  t += C.KEEP_MS + 1000;
  assert.deepEqual(await top.poll("all"), [], "older than KEEP_MS: gone");
  assert.equal(await top.expired(), true);
});

test("ids: 12 letters and digits, random", () => {
  const ids = new Set(Array.from({length: 500}, () => C.newId()));
  assert.equal(ids.size, 500);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9]{12}$/);
});

test("the Worker end to end: the bridge's own relay client posts and polls through it, as with ntfy.sh", async t => {
  const {url, env} = await serve(t), relay = relayClient(url), tp = topic(), key = crypto.randomBytes(32);
  assert.equal((await fetch(url + "/")).status, 200);
  assert.equal((await fetch(url + "/not-ours", {method: "POST", body: "x"})).status, 404);
  const since = Math.floor(Date.now() / 1000) - 5;
  const m1 = seal(key, "to-phone", newEnvelope("prompt", {ask: "a1"})).body, m2 = seal(key, "to-phone", newEnvelope("closed", {ask: "a1"})).body;
  await relay.post(tp, m1); await relay.post(tp, m2);
  const got = await relay.poll(tp, since);
  assert.deepEqual(got.map(m => m.message), [m1, m2]);
  assert.equal(open(key, "to-phone", got[0].message).env.body.ask, "a1");
  assert.deepEqual((await relay.poll(tp, got[0].id)).map(m => m.message), [m2]);
  assert.deepEqual(await relay.poll(tp, got[1].id), []);
  assert.deepEqual(await relay.poll(topic(), since), [], "another topic: its own messages only");
  assert.equal((await fetch(url + "/" + tp, {method: "POST", body: "x".repeat(5000)})).status, 413);
  assert.equal(env.alarms.length, 1, "the first post sets the clean-up alarm; the next leaves it (it is hours away)");
  // the alarm clears a topic
  const obj = env.objects.get(tp);
  obj.topic = null; await obj.alarm();
  assert.deepEqual(await relay.poll(tp, "all"), []);
});

test("wrangler.toml: the Worker's entry and its Durable Object (SQLite, the free plan's kind) are wired", () => {
  const w = readFileSync(new URL("../relay/wrangler.toml", import.meta.url), "utf8");
  assert.match(w, /^main = "src\/worker\.mjs"$/m);
  assert.match(w, /name = "TOPICS"\s+class_name = "Topic"/);
  assert.match(w, /new_sqlite_classes = \["Topic"\]/);
});

test("a body over 4096 bytes is refused before it is read in full, with or without a Content-Length", async () => {
  const {cappedText} = await import("../relay/src/worker.mjs");
  let pulled = 0;
  const stream = new ReadableStream({pull(c) { pulled++; if (pulled > 100) return c.close(); c.enqueue(new Uint8Array(1000)); }});
  assert.equal(await cappedText(new Request("http://x/", {method: "POST", body: stream, duplex: "half"}), 4096), null);
  assert.ok(pulled < 10, "stopped early (" + pulled + " chunks)");
  assert.equal(await cappedText(new Request("http://x/", {method: "POST", body: "héllo"}), 4096), "héllo");
  assert.equal(await cappedText(new Request("http://x/", {method: "POST", body: "x", headers: {"content-length": "9999"}}), 4096), null);
});

test("usage: counted per UTC day in Cloudflare's units (HTTP and alarms 1, incoming WebSocket messages 1/20), each count written at once", async () => {
  let t = Date.parse("2026-12-14T23:59:00Z"), saves = 0;
  const box = {v: undefined}, u = C.createUsage({load: async () => box.v, save: async v => { saves++; box.v = v; }}, {now: () => t});
  for (let i = 0; i < 10; i++) await u.add("http");
  for (let i = 0; i < 21; i++) await u.add("ws");
  await u.add("alarms");
  assert.equal(saves, 32, "every count is in storage before the request ends");
  assert.deepEqual(await u.read(), {day: "2026-12-14", requests: 10 + 1 + 2, http: 10, ws: 21, alarms: 1});
  const woken = C.createUsage({load: async () => box.v, save: async v => { box.v = v; }}, {now: () => t});
  assert.equal((await woken.read()).requests, 13, "an evicted object, woken, has lost nothing");
  t += 61_000; // past 00:00 UTC: a new day starts at 0
  await u.add("http");
  assert.deepEqual(await u.read(), {day: "2026-12-15", requests: 1, http: 1, ws: 0, alarms: 0});
});

// to-do #359: Cloudflare evicts a hibernating topic about 10 s after its last request (memory gone, storage kept). The
// relay's count must still match the requests it served: a day's traffic replayed with eviction, through the Worker.
test("usage: a topic evicted between requests still counts every request it served; the alarm is written only every few hours", async () => {
  let T = Date.parse("2026-12-14T00:00:00Z");
  const realNow = Date.now; Date.now = () => T;
  try {
    const env = fakeEnv(), lastUse = new Map(), get = env.TOPICS.get;
    let alarmWrites = 0;
    env.TOPICS.get = id => {
      if (lastUse.has(id) && T - lastUse.get(id) > 10000) { const old = env.objects.get(id); const st = old.st; const o = new Topic(st); o.st = st; env.objects.set(id, o); } // evicted: a fresh object on the same storage
      lastUse.set(id, T);
      const o = get(id);
      if (!o.st.storage.counted) { o.st.storage.counted = true; const set = o.st.storage.setAlarm; o.st.storage.setAlarm = async x => { alarmWrites++; return set(x); }; }
      return o;
    };
    const a = topic(), b = topic();
    let served = 0;
    const req = async (method, path, body) => { const u = new URL("https://relay" + path), r = C.route(method, u.pathname, u.searchParams); if (!r.error && r.kind !== "home") served++; return worker.fetch(new Request("https://relay" + path, {method, body}), env); };
    for (let s = 0; s < 3 * 3600; s++, T += 1000) {
      if (s % 47 === 0 || s % 83 === 0) { await req("POST", "/" + a, "x"); await req("POST", "/" + b, "y"); }
      if (s % 600 === 0) await req("GET", "/" + a + "/json?poll=1");
    }
    const count = async tp => (await (await req("GET", "/" + tp + "/usage")).json()).requests;
    const total = (await count(a)) + (await count(b));
    assert.equal(total, served, "the relay's count is every request that reached a topic");
    assert.ok(alarmWrites <= 4, "the clearing alarm is set about once each, not on every post (" + alarmWrites + ")");
  } finally { Date.now = realNow; }
});

test("WebSocket: a listener gets the kept messages after since, then each post at once; idle it makes no request; the bridge's client reads it", async t => {
  const {url, env, requests} = await serve(t), relay = relayClient(url), tp = topic();
  assert.equal((await fetch(url + "/" + tp + "/ws")).status, 426, "a plain GET of /ws is not an upgrade");
  await relay.post(tp, "before");
  const got = [];
  let opened = false;
  const s = relay.socket(tp, "all", {onMessage: m => got.push(m), onOpen: () => { opened = true; }});
  t.after(() => s.close());
  await waitFor(() => opened && got.length === 1);
  assert.equal(got[0].message, "before", "the backlog after since");
  const n0 = requests();
  await new Promise(r => setTimeout(r, 300));
  assert.equal(requests(), n0, "an open, idle listener makes no request");
  await relay.post(tp, "after");
  await waitFor(() => got.length === 2);
  assert.equal(got[1].message, "after");
  const s2 = relay.socket(tp, got[0].id, {onMessage: () => {}});
  t.after(() => s2.close());
  const u = await relay.usage(tp);
  assert.equal(u.day, C.utcDay(Date.now()));
  assert.equal(u.http, 5, "2 posts, 2 upgrades, this read (the 426 never reached the topic)");
  assert.equal(u.requests, 5);
  assert.equal(await relay.usage(topic()).then(x => x.requests), 1, "another topic counts its own");
  assert.equal(env.objects.get(tp).st.sockets.length, 2);
});

test("WebSocket: at most MAX_SOCKETS listeners a topic (the oldest is closed); the alarm keeps a topic with a listener and today's count", async t => {
  const {url, env} = await serve(t), relay = relayClient(url), tp = topic(), socks = [];
  let closed = 0;
  for (let i = 0; i < C.MAX_SOCKETS + 1; i++) { socks.push(relay.socket(tp, "all", {onMessage: () => {}, onClose: () => { closed++; }})); await waitFor(() => env.objects.get(tp) && env.objects.get(tp).st.sockets.length === i + 1); }
  t.after(() => socks.forEach(s => s.close()));
  await waitFor(() => closed === 1);
  const obj = env.objects.get(tp);
  assert.equal(obj.st.getWebSockets().length, C.MAX_SOCKETS);
  await obj.alarm();
  assert.ok(obj.st.storage.m.size > 0 || obj.st.getWebSockets().length, "kept while listened to");
  for (const w of obj.st.sockets) w.closed = true;
  obj.topic = null;
  await obj.alarm();
  assert.equal(obj.st.storage.m.has("msgs"), false, "cleared");
  assert.equal(obj.st.storage.m.get("usage").day, C.utcDay(Date.now()), "today's count stays");
});
