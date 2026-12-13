// tests/relay-worker.test.mjs — the Roundhouse relay (relay/, a Cloudflare Worker; docs/phone-approvals.md "Your own
// relay"). Its logic runs here in node: the Worker's fetch and its Durable Object with an in-memory storage, served on
// 127.0.0.1, and the bridge's own relay client (bridge/phonerelay.mjs) talking to it as it talks to ntfy.sh.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import {readFileSync} from "node:fs";
import * as C from "../relay/src/core.mjs";
import worker, {Topic} from "../relay/src/worker.mjs";
import {relayClient, seal, open, newEnvelope} from "../bridge/phonerelay.mjs";

const topic = () => "rh-" + crypto.randomBytes(16).toString("base64url");

// The Workers runtime, as far as the relay uses it: an env whose TOPICS namespace gives one Topic per name.
function fakeEnv() {
  const objects = new Map(), alarms = [];
  const storage = () => { const m = new Map(); return {get: async k => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); }, deleteAll: async () => m.clear(), setAlarm: async t => { alarms.push(t); }, m}; };
  return {alarms, objects, TOPICS: {idFromName: n => n, get: id => { if (!objects.has(id)) objects.set(id, new Topic({storage: storage()})); return objects.get(id); }}};
}
async function serve(t, env = fakeEnv()) {
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const r = await worker.fetch(new Request("http://127.0.0.1" + req.url, {method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body}), env);
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  return {url: "http://127.0.0.1:" + srv.address().port, env};
}

test("routes: only the channel's own topic names; poll=1 only; POST to a topic, GET its json", () => {
  const q = s => new URLSearchParams(s), tp = topic();
  assert.deepEqual(C.route("POST", "/" + tp, q("")), {kind: "post", topic: tp});
  assert.deepEqual(C.route("GET", "/" + tp + "/json", q("poll=1&since=12345")), {kind: "poll", topic: tp, since: "12345"});
  assert.equal(C.route("GET", "/" + tp + "/json", q("poll=1")).since, "all");
  assert.equal(C.route("GET", "/", q("")).kind, "home");
  for (const [m, p, s] of [["POST", "/mytopic", ""], ["POST", "/rh-short", ""], ["GET", "/" + tp + "/json", ""], ["GET", "/" + tp + "/sse", "poll=1"],
    ["PUT", "/" + tp, ""], ["GET", "/" + tp, ""], ["POST", "/" + tp + "/x", ""], ["GET", "/" + tp + "/json", "poll=1&since=a%20b"], ["GET", "/" + tp + "/json", "poll=1&since=" + "a".repeat(40)]])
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
  assert.ok(env.alarms.length >= 2, "each post moves the clean-up alarm");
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
