// tests/relay-budget.test.mjs — what the app over the relay costs on Cloudflare's free plan (100,000 requests a day;
// docs/phone-approvals.md "What it costs"). The relay's real code (relay/src/worker.mjs, its Durable Object and its usage
// counter) runs here in node on a fake clock, and the bridge and the phone are played by their cadences: the old way
// (both poll; the board asks for 4 paths every 3 s) and the new one (held-open WebSockets; the bridge pushes `changed`;
// the phone asks only for what changed). Each scenario is one simulated hour; the counts are the relay's own.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import worker, {Topic, rt} from "../relay/src/worker.mjs";
import {FREE_DAILY, utcDay} from "../relay/src/core.mjs";
import {usageSummary, PUSH_MIN_MS, WATCH_MS, USAGE_EVERY_MS, SOCKET_PING_MS} from "../bridge/phonerelay.mjs";

const HOUR = 3600e3, topic = () => "rh-" + crypto.randomBytes(16).toString("base64url");

// The relay on a fake clock: Date.now is the simulation's time while a scenario runs.
function relayOn(clock) {
  const objects = new Map();
  rt.pair = () => { const server = {out: [], closed: false, send(t) { server.out.push(t); }, close() { server.closed = true; }}; return [{}, server]; };
  rt.upgraded = client => ({status: 101, client});
  const state = () => { const m = new Map(), st = {sockets: [], storage: {get: async k => m.get(k), put: async (k, v) => { m.set(k, v); }, deleteAll: async () => m.clear(), setAlarm: async () => {}, getAlarm: async () => null},
    acceptWebSocket: ws => { st.sockets.push(ws); st.last = ws; }, getWebSockets: () => st.sockets.filter(w => !w.closed)}; return st; };
  const env = {TOPICS: {idFromName: n => n, get: id => { if (!objects.has(id)) { const st = state(), o = new Topic(st); o.st = st; objects.set(id, o); } return objects.get(id); }}};
  const call = (method, path, body) => worker.fetch(new Request("https://relay.test" + path, {method, body, headers: path.endsWith("/ws") || path.includes("/ws?") ? {upgrade: "websocket"} : {}}), env);
  return {
    post: (tp, text) => call("POST", "/" + tp, text),
    poll: tp => call("GET", "/" + tp + "/json?poll=1&since=" + Math.floor(clock.t / 1000 - 30)),
    listen: async tp => { await call("GET", "/" + tp + "/ws?since=all"); return env.TOPICS.get(tp).st.last; },
    ping: tp => { /* "ping" is answered by Cloudflare's auto-response: the object is not woken, nothing is counted */ },
    usage: async tps => usageSummary(await Promise.all(tps.map(async tp => (await call("GET", "/" + tp + "/usage")).json()))),
  };
}
// Runs fn(sim) for one simulated hour: sim.every(ms, f, offset) and sim.at(t, f) queue steps; answers the relay's count.
async function hour(setup) {
  const clock = {t: Date.parse("2026-12-14T12:00:00Z")}, realNow = Date.now;
  Date.now = () => clock.t;
  try {
    const relay = relayOn(clock), toPhone = topic(), toBridge = topic(), q = [];
    const sim = {clock, relay, toPhone, toBridge, at: (t, f) => q.push({t, f}), every: (ms, f, off = 0) => { for (let t = clock.t + off; t < clock.t + HOUR; t += ms) q.push({t, f}); }};
    const start = clock.t;
    await setup(sim);
    while (q.length) {
      q.sort((a, b) => a.t - b.t);
      const e = q.shift();
      if (e.t >= start + HOUR) break;
      clock.t = e.t;
      await e.f();
    }
    clock.t = start + HOUR - 1;
    const u = await relay.usage([toPhone, toBridge]);
    return u.today - 2; // less the two reads just made
  } finally { Date.now = realNow; }
}

// The old way (before to-do #308): the bridge polls the phone's topic every 1 s while the phone is active (5 s idle);
// the board asks for agents, to-dos, status and the thread every 3 s (changes every 30 s), each a signed rpc POST that
// the bridge answers with one POST; the phone polls its topic every 0.6 s until the answers are in.
function oldWay(active) {
  return async sim => {
    const {relay, toPhone, toBridge} = sim;
    sim.every(active ? 1000 : 5000, () => relay.poll(toBridge));
    if (!active) return;
    let round = 0;
    sim.every(3000, async () => {
      const calls = 4 + (round++ % 10 === 0 ? 1 : 0), t0 = sim.clock.t;
      for (let i = 0; i < calls; i++) await relay.post(toBridge, "rpc");
      const seen = Math.ceil((t0 + 1) / 1000) * 1000; // the bridge's next poll
      sim.at(seen + 50, async () => { for (let i = 0; i < calls; i++) await relay.post(toPhone, "rpc-reply"); });
      for (let t = t0 + 600; t <= seen + 650; t += 600) sim.at(t, () => relay.poll(toPhone));
    });
  };
}
// The new way: both ends hold a WebSocket (a ping every 45 s, answered without waking the relay); the bridge reads the
// day's count every 10 min. While the phone's board is on screen it renews its watch every 4 min. Each change on the Mac
// (at most one `changed` every PUSH_MIN_MS) costs the push, and for each path that changed the board's ask with its old
// cursor and with its new one, each answered once.
function newWay({active, changeEveryMs = 0, pathsPerChange = 1.5}) {
  return async sim => {
    const {relay, toPhone, toBridge} = sim;
    await relay.listen(toBridge);
    sim.every(SOCKET_PING_MS, () => relay.ping(toBridge));
    sim.every(USAGE_EVERY_MS, () => relay.usage([toPhone, toBridge]));
    if (!active) return;
    await relay.listen(toPhone);
    sim.every(SOCKET_PING_MS, () => relay.ping(toPhone));
    sim.every(WATCH_MS - 60000, () => relay.post(toBridge, "watch"));
    if (!changeEveryMs) return;
    let carry = 0;
    sim.every(Math.max(changeEveryMs, PUSH_MIN_MS), async () => {
      await relay.post(toPhone, "changed");
      carry += pathsPerChange;
      const n = Math.floor(carry); carry -= n;
      for (let i = 0; i < n * 2; i++) { await relay.post(toBridge, "rpc"); await relay.post(toPhone, "rpc-reply"); }
    }, 1000);
  };
}

test("budget: the old way's cost and the new way's, an hour each, counted by the relay; 6 hours of active use fit the free day", async t => {
  const r = {
    oldIdle: await hour(oldWay(false)),
    oldActive: await hour(oldWay(true)),
    newIdle: await hour(newWay({active: false})),
    newWatching: await hour(newWay({active: true})),
    newActive: await hour(newWay({active: true, changeEveryMs: 20000})),
    newBusy: await hour(newWay({active: true, changeEveryMs: PUSH_MIN_MS, pathsPerChange: 2})),
  };
  t.diagnostic("requests per hour: " + JSON.stringify(r));
  t.diagnostic("hours of active use per free day: old " + (FREE_DAILY / r.oldActive).toFixed(1) + ", new " + (FREE_DAILY / r.newActive).toFixed(1) + " (busy " + (FREE_DAILY / r.newBusy).toFixed(1) + ")");
  assert.ok(r.oldActive > 14000 && r.oldActive < 20000, "the old way: about 15,000 an hour, as measured in PR #5 (" + r.oldActive + ")");
  assert.equal(r.oldIdle, 720, "the old way idle: the bridge's poll every 5 s");
  assert.ok(r.newIdle <= 20, "the new way idle: almost nothing (" + r.newIdle + ")");
  assert.ok(r.newWatching <= 40, "the board on screen, nothing changing (" + r.newWatching + ")");
  assert.ok(r.newActive * 6 + r.newIdle * 18 < FREE_DAILY / 2, "6 hours active use and 18 idle use under half the free day (" + r.newActive + "/h)");
  assert.ok(r.newBusy * 6 + r.newIdle * 18 < FREE_DAILY, "even with a change every 5 s (the most it pushes) for 6 hours (" + r.newBusy + "/h)");
});

test("budget: usageSummary adds the channel's topics for today and warns at 80%, alarms at 95%", () => {
  const day = utcDay(Date.now());
  assert.deepEqual(usageSummary([{day, requests: 30000}, {day, requests: 10000}]), {today: 40000, limit: FREE_DAILY, pct: 40, level: "ok", day, source: "relay"});
  assert.equal(usageSummary([{day, requests: 79999}, null]).level, "ok");
  assert.equal(usageSummary([{day, requests: 80000}]).level, "warn");
  assert.equal(usageSummary([{day, requests: 95000}]).level, "error");
  assert.equal(usageSummary([{day: "2026-12-13", requests: 90000}, {day: "2026-12-14", requests: 5}]).today, 5, "yesterday's count is not today's");
  assert.equal(usageSummary([null, null]), null, "an older relay or ntfy.sh: no count");
  assert.equal(usageSummary([{day, requests: 123}]).pct, 0.1);
});
