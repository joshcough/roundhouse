// tests/app-roads.test.mjs — createRoads (board/src/Bridge/AppRelay.js), the one choice every web app makes between its
// bridge's address and the relay: "auto" uses the address while it answers, else the relay, and says which road is in
// use; "direct" and "relay" are always that road. Fake roads and a fake clock: no network.
import test from "node:test";
import assert from "node:assert/strict";
import * as A from "../board/src/Bridge/AppRelay.js";

const BASE = "http://mac.test:8787";
// direct: "up" answers, "down" throws TypeError, "hang" answers only to its signal's abort
function world({mode = "auto", direct = "up"} = {}) {
  const log = {direct: [], relay: [], roads: []}, w = {direct, mode};
  let t = 1000, timers = [];
  const clock = {now: () => t, setTimeout: (f, ms) => { const x = {at: t + ms, f}; timers.push(x); return x; }, clearTimeout: x => { timers = timers.filter(y => y !== x); }};
  const advance = ms => { t += ms; for (const x of timers.filter(y => y.at <= t)) { timers = timers.filter(y => y !== x); x.f(); } };
  const directFetch = async (url, init = {}) => {
    log.direct.push({url: String(url), method: init.method || "GET"});
    if (w.direct === "down") throw new TypeError("Load failed");
    if (w.direct === "hang") return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), {name: "AbortError"}))));
    return new Response(JSON.stringify({via: "direct"}), {status: 200});
  };
  let made = 0;
  const relay = async () => { made++; return async (url, init = {}) => { log.relay.push({url: String(url), method: init.method || "GET"}); return new Response(JSON.stringify({via: "relay"}), {status: 200}); }; };
  const roads = A.createRoads({direct: directFetch, relay, mode: () => w.mode, probeUrl: () => BASE + "/v1/status?app=x", clock, onRoad: r => log.roads.push(r)});
  const via = async (path, init) => JSON.parse(await (await roads.fetch(BASE + path, init)).text()).via;
  return {roads, log, w, advance, via, made: () => made};
}
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

test("auto: the address while it answers, and the road in use is reported once", async () => {
  const {roads, log, via, made} = world();
  assert.equal(await via("/v1/status"), "direct");
  assert.equal(await via("/v1/inbox"), "direct");
  assert.deepEqual(log.roads, ["direct"]);
  assert.equal(roads.state().road, "direct");
  assert.equal(made(), 0, "the relay is not even asked for while the address answers");
});

test("auto: the address down → a read goes through the relay at once, the next calls skip the address until the answer is stale", async () => {
  const {roads, log, w, advance, via} = world({direct: "down"});
  assert.equal(await via("/v1/status"), "relay");
  assert.equal(await via("/v1/inbox"), "relay");
  assert.equal(log.direct.length, 1, "the address is tried once, then remembered as down");
  assert.deepEqual(log.roads, ["relay"]);
  advance(A.ROAD_TTL_MS + 1); w.direct = "up";
  assert.equal(await via("/v1/status"), "direct", "a stale answer is found out again, and the address wins");
  assert.deepEqual(log.roads, ["relay", "direct"]);
  assert.equal(roads.state().up, true);
});

test("auto: an address that hangs is given up after probeMs, and the read comes from the relay", async () => {
  const {log, advance, via} = world({direct: "hang"});
  const p = via("/v1/status");
  await tick(); advance(A.ROAD_PROBE_MS);
  assert.equal(await p, "relay");
  assert.equal(log.direct.length, 1);
});

test("auto: a send with no fresh answer is probed first; a chat turn never goes to a dead address", async () => {
  const {log, via} = world({direct: "down"});
  assert.equal(await via("/v1/chat/completions", {method: "POST", headers: {"x-nr-job": "j1"}, body: "{}"}), "relay");
  assert.deepEqual(log.direct.map(d => d.url), [BASE + "/v1/status?app=x"], "one probe, no chat sent to the address");
});

test("auto: a send other than a chat turn that fails on the address is not sent again, but the next call takes the relay", async () => {
  const {roads, log, w, via} = world();
  roads.mark(true); w.direct = "down";
  await assert.rejects(via("/v1/terminal", {method: "POST", body: "{}"}), /Load failed/);
  assert.equal(log.relay.length, 0);
  assert.equal(await via("/v1/terminal", {method: "POST", body: "{}"}), "relay");
});

test("auto: a chat turn (it has its x-nr-job) that fails on the address goes again through the relay", async () => {
  const {roads, w, via} = world();
  roads.mark(true); w.direct = "down";
  assert.equal(await via("/v1/chat/completions", {method: "POST", headers: new Headers({"x-nr-job": "j2"}), body: "{}"}), "relay");
});

test("auto: the caller's own abort stays an abort, and says nothing about the address", async () => {
  const {roads, w, via} = world({direct: "hang"});
  roads.mark(true); w.direct = "hang";
  const ctl = new AbortController();
  const p = via("/v1/status", {signal: ctl.signal});
  await tick(); ctl.abort();
  await assert.rejects(p, e => e.name === "AbortError");
  assert.equal(roads.state().up, true);
});

test("direct and relay: always that road, whatever the address does; reset forgets the answer", async () => {
  const d = world({mode: "direct", direct: "down"});
  await assert.rejects(d.via("/v1/status"), /Load failed/);
  assert.equal(d.log.relay.length, 0);
  const r = world({mode: "relay"});
  assert.equal(await r.via("/v1/status"), "relay");
  assert.equal(r.log.direct.length, 0);
  assert.deepEqual(r.log.roads, ["relay"]);
  r.roads.mark(false); r.roads.reset();
  assert.equal(r.roads.state().at, 0);
  assert.equal(A.roadMode("never"), "auto", "an unknown setting is auto");
});
