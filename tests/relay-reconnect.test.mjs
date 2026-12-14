// tests/relay-reconnect.test.mjs — to-do #402 (msg #574, 2026-12-14): "as soon as I left the hotel, I lost connection".
// He was out for about three hours; the app did not connect the whole time, even after he closed and reopened it on
// cellular. What the Mac's own records show (pmset -g log, the bridge's log, terminal.json's times, all +0800):
//   14:29  his last message from the iPhone through the relay
//   14:38  the Mac went to idle sleep (the bridge held no caffeinate: hook.json says profile "generic", so --awake was
//          off, and nothing about the relay ever kept it awake); a DarkWake for about a minute every 15 min after that
//   17:54  the Mac woke; 17:55 his message #574
// So the relay worked from cellular (his iPhone's posts were on the relay, read by the bridge in a DarkWake and dropped as
// "stale or future time": signed minutes before), and nothing could have answered from any network: the bridge was
// asleep. The other suspects, each held here with the relay's real Worker code and a real bridge process:
//   - "not JSON" on a device's topic, 3 every 45 s: Cloudflare's own "pong" to the bridge's "ping" (one per paired
//     device's socket), read as a relay message. Harmless, but it hid that nothing checked a pong ever came.
//   - a socket that dies without a word (the Mac's sleep, a network change) was never noticed by the bridge: it sent its
//     "ping" every 45 s and never missed the pong, so it neither polled nor reconnected, and every call went unanswered.
//   - the app's side (swift/, PhoneLink and SocketListener): the same, plus no words for which road failed. Its tests are
//     in swift/Tests (RelayHeartbeatTests, PhoneLinkRouteTests).
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, rmSync, mkdirSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import * as R from "../bridge/phonerelay.mjs";
import {relayServer, bridgeOn, plantPairing, phoneApp, until} from "./helpers/relay-world.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Each test has its own deadline: one that waits on something that never comes fails by name, its after hooks stop the
// phone, the bridge and the relay, and the file goes on (it once hung at 0% CPU until the run's hard limit).
const T = {timeout: 60000};
const FAKE_CAFF = new URL("./helpers/fake-caffeinate.mjs", import.meta.url).pathname;

async function world(t, {env = {}, timeoutMs = 2000, profile = null} = {}) {
  const relay = await relayServer(t), dir = mkdtempSync(path.join(tmpdir(), "rh-reconnect-"));
  const phone = phoneApp(relay.url, {timeoutMs, name: "iPhone"});
  t.after(() => phone.stop());
  const b = bridgeOn(t, {dir, relayUrl: relay.url, env: {BRIDGE_AWAKE: "", BRIDGE_AWAKE_BIN: FAKE_CAFF, BRIDGE_AWAKE_TICK_MS: "100", FAKE_CAFFEINATE_LOG: path.join(dir, "caff.log"), NR_TEST_PROFILE: JSON.stringify({awake: null}), ...env}});
  // after the bridge is gone (hooks run in the order they were added): a live bridge still writing its state fails the rm
  t.after(async () => { await b.stop(); rmSync(dir, {recursive: true, force: true, maxRetries: 10}); });
  plantPairing(b.state, phone);
  if (profile) writeFileSync(path.join(b.state, "hook.json"), JSON.stringify({profile, roots: ["/tmp"]}));
  await b.start();
  await until(() => relay.listeners(phone.ch.toBridge) === 1, 15000, "the bridge's socket");
  return {relay, phone, b};
}

// ---- cause 1, the real one: the Mac slept while he was out
test("a paired device on the relay keeps the Mac awake, also on a Mac whose profile is generic (to-do #402)", {...T, skip: process.platform !== "darwin" && "keeping awake is a Mac's (caffeinate)"}, async t => {
  const {b} = await world(t, {profile: "generic"});
  const awake = async () => JSON.parse((await b.get("/v1/status")).text).awake;
  const s = await until(async () => { const v = await awake(); return v && v.on ? v : null; }, 8000, "caffeinate held").catch(async () => awake());
  assert.equal(s.enabled, true, "the relay's board is on, so keeping the Mac awake is on: " + JSON.stringify(s));
  assert.equal(s.on, true, "held: the phone can reach a bridge that is awake");
  assert.ok(s.reasons >= 1, "the paired device is a reason");
});

test("the bridge says how old a dropped message was, so 'asleep' is plain in its log", () => {
  const key = Buffer.alloc(32, 7), env = {v: 1, type: "rpc", id: R.b64u(Buffer.alloc(16, 1)), t: Date.now() - 37 * 60e3, body: {}, bodyJson: "{}"};
  const sealed = R.seal(key, "to-bridge", env).body;
  const r = R.readFromPhone(key, null, sealed, () => false);
  assert.equal(r.error, "stale or future time");
  assert.ok(r.ageMs > 36 * 60e3 && r.ageMs < 38 * 60e3, "the age rides along: " + r.ageMs);
  assert.match(R.staleWords(r.ageMs), /sent 37 min ago/);
});

// ---- cause 2: the "not JSON" lines
test("Cloudflare's 'pong' to the bridge's 'ping' is a heartbeat, never 'could not be read: not JSON'", () => {
  let ws = null;
  class FakeWS { constructor() { ws = this; } send() {} close() {} }
  const unread = [], pongs = [];
  R.relayClient("https://relay.example", {WebSocketImpl: FakeWS}).socket("rh-" + "a".repeat(22), "all", {onMessage: () => {}, onUnreadable: w => unread.push(w), onPong: () => pongs.push(1)});
  ws.onopen();
  ws.onmessage({data: "pong"});
  ws.onmessage({data: "pong"});
  assert.deepEqual(unread, [], "a pong is not unreadable");
  assert.equal(pongs.length, 2);
  ws.onmessage({data: "{nope"});
  assert.deepEqual(unread, ["not JSON"], "real garbage still is");
});

// ---- cause 3: a socket that died without a word
test("the bridge's socket goes deaf (no close reaches it): it misses the pong, opens a new one, and the phone is answered", T, async t => {
  const {relay, phone, b} = await world(t, {env: {BRIDGE_PHONE_PING_MS: "300", BRIDGE_PHONE_PONG_MS: "300"}});
  assert.equal((await phone.call("GET", "/v1/status")).status, 200, "answered before");
  relay.mute(phone.ch.toBridge);   // the relay forgot the bridge's socket; the connection stays open and silent
  await until(() => relay.listeners(phone.ch.toBridge) === 1, 8000, "a new socket from the bridge");
  assert.equal((await phone.call("GET", "/v1/status")).status, 200, "answered after");
  assert.match(b.out(), /stopped answering/, "the bridge says why it reconnected");
  assert.doesNotMatch(b.out(), /not JSON/, "the pongs are heard as pongs");
});

test("the Mac sleeps (the bridge is stopped) while the relay loses its socket: on waking it reconnects and answers", T, async t => {
  const {relay, phone, b} = await world(t, {env: {BRIDGE_PHONE_PING_MS: "400", BRIDGE_PHONE_PONG_MS: "400"}});
  assert.equal((await phone.call("GET", "/v1/status")).status, 200);
  b.signal("SIGSTOP");                // asleep: no timer runs, nothing answers
  relay.mute(phone.ch.toBridge);
  await assert.rejects(phone.call("GET", "/v1/status"), /timed out/, "asleep: unanswered, from any network");
  b.signal("SIGCONT");                // awake again
  await until(() => relay.listeners(phone.ch.toBridge) === 1, 8000, "a new socket after waking");
  assert.equal((await phone.call("GET", "/v1/status")).status, 200, "answered after waking");
});

// ---- the phone: a listener that went deaf on a network change is noticed by its heartbeat, before any call times out
test("the phone's listener goes deaf (Wi-Fi to cellular): the heartbeat reopens it, and the next call is answered at once", T, async t => {
  const {relay, phone} = await world(t, {timeoutMs: 1500});
  phone.heartbeat(300, 300);   // PhoneLink's: a ping every pingEvery, a socket with no pong in pongWait is reopened
  assert.equal((await phone.call("GET", "/v1/status")).status, 200);
  relay.mute(phone.ch.toPhone);
  await until(() => relay.listeners(phone.ch.toPhone) === 1, 8000, "the phone's new listener");
  assert.equal((await phone.call("GET", "/v1/status")).status, 200, "no call lost to the dead socket");
  assert.equal(phone.timeouts, 0);
});
