// tests/relay-compat.test.mjs — the app over the relay across versions and restarts (to-do #333). On 2026-12-14 the iPad
// app built from f0545b47 said "Bridge not answering" after the bridge moved to e5b4e0b7: it asked for whole pictures
// (no ?thumb=1), the bridge answered each in up to 240 pieces the app could not read (it reads 96), and a few pictures
// filled the relay's 600 posts a minute on the phone's topic, so every other answer was refused (429) too. And a bridge
// restart ran the phone's calls of the last 30 s a second time (a chat message sent twice). Here the relay's own Worker
// code, a real bridge and a phone that plays each app release (tests/helpers/relay-world.mjs) hold all of it.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {mkdirSync, writeFileSync, readFileSync, existsSync} from "node:fs";
import path from "node:path";
import * as R from "../bridge/phonerelay.mjs";
import {relayServer, bridgeOn, plantPairing, phoneApp, until} from "./helpers/relay-world.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jpg = n => { const b = crypto.randomBytes(n); b[0] = 0xFF; b[1] = 0xD8; return b; }; // incompressible: ~200 pieces at 350 KB
async function world(t, {release = "current", timeoutMs = 6000, shots = 0} = {}) {
  const relay = await relayServer(t), dir = tempDir(t, "rh-compat-");
  const phone = phoneApp(relay.url, {release, timeoutMs});
  t.after(() => phone.stop());
  const b = bridgeOn(t, {dir, relayUrl: relay.url});
  // after the bridge is gone (hooks run in the order they were added): a live bridge still writing its state fails the rm
  stopFirst(t, () => b.stop());
  plantPairing(b.state, phone);
  const names = [];
  if (shots) mkdirSync(path.join(b.state, "shots"), {recursive: true});
  for (let i = 0; i < shots; i++) { const n = `2026-12-14T0${i}-00-00-000Z.jpg`; names.push(n); writeFileSync(path.join(b.state, "shots", n), jpg(350 * 1024)); }
  await b.start();
  await until(() => relay.listeners(phone.ch.toBridge) === 1, 15000, "the bridge's socket");
  return {relay, phone, b, names};
}
const rows = async b => JSON.parse((await b.get("/v1/terminal?since=0&app=chat")).text).msgs.map(m => m.text);

test("previous release (f0545b47) vs this bridge: big pictures are answered 'too large: update the app', and the board keeps answering", async t => {
  const {relay, phone, b, names} = await world(t, {release: "f0545b47", shots: 4});
  // what the iPad did: the chat's pictures, whole, and the board's reads at the same time
  const pics = names.map(n => phone.call("GET", "/v1/shots/" + n));
  for (let i = 0; i < 5; i++) {
    const a = await phone.call("GET", "/v1/status");
    assert.equal(a.status, 200, "status answered while pictures are asked for");
  }
  for (const a of await Promise.all(pics)) { assert.equal(a.status, 413); assert.match(a.json.error.message, /update the app/); }
  assert.ok(relay.posts.get(phone.ch.toPhone) < 40, relay.posts.get(phone.ch.toPhone) + " posts to the phone's topic: no picture went out in pieces it cannot read");
  // the relay's refusal as the log words it: a bare /429/ also matched the test relay's random port (…:34297) and a clock's .429Z
  assert.doesNotMatch(b.out(), /relay answered 429|slow down \(429\)/, "never refused by the relay");
  assert.match(b.out(), /the app on "iPad" speaks relay protocol 1 \(this bridge 2\).*update the app/, "the log names the old app");
  // its writes still work
  assert.equal((await phone.call("POST", "/v1/terminal", {text: "from the old app"})).status, 200);
  assert.ok((await rows(b)).includes("from the old app"));
});

test("this app: a picture's long answer is paced and never holds up the board's other answers", async t => {
  const {relay, phone, b, names} = await world(t, {shots: 3, timeoutMs: 20000});
  // ?thumb=1 of an incompressible "JPEG" sips cannot read: the picture itself, ~200 pieces each
  const pics = names.map(n => phone.call("GET", "/v1/shots/" + n).then(a => a.status, e => e.message));
  await sleep(200);
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now(), a = await phone.call("GET", "/v1/status");
    assert.equal(a.status, 200); assert.equal(a.proto, R.PROTOCOL, "every piece names the bridge's protocol");
    assert.ok(Date.now() - t0 < 3000, "answered in " + (Date.now() - t0) + " ms, not behind the pictures");
  }
  // they go one at a time, in the order their answers were ready: whichever is first comes whole
  const first = await Promise.any(pics.map(p => p.then(s => s === 200 ? s : Promise.reject(new Error(String(s))))));
  assert.equal(first, 200, "a picture, whole");
  assert.doesNotMatch(b.out(), /relay answered 429/, "never past the relay's per-topic cap");
  assert.ok(R.PACE_LONG_MAX < 600);
});

for (const release of ["current", "f0545b47"]) test(`bridge restart mid-session (${release} app): the next call is answered, and a call the last run answered never runs twice`, async t => {
  const {relay, phone, b} = await world(t, {release});
  assert.equal((await phone.call("GET", "/v1/status")).status, 200);
  assert.equal((await phone.call("POST", "/v1/terminal", {text: "sent once"})).status, 200);
  await b.stop();   // a kill, right after the answer (launchd's kickstart -k)
  await b.start();
  await until(() => relay.listeners(phone.ch.toBridge) === 1, 15000, "the new run's socket");
  const t0 = Date.now();
  assert.equal((await phone.call("GET", "/v1/status")).status, 200);
  assert.ok(Date.now() - t0 < 4000, "answered in " + (Date.now() - t0) + " ms");
  assert.equal((await phone.call("POST", "/v1/terminal", {text: "after the restart"})).status, 200);
  await sleep(500);
  assert.deepEqual((await rows(b)).filter(x => /sent once|after the restart/.test(x)), ["sent once", "after the restart"], "nothing ran twice");
  assert.doesNotMatch(b.out(), /replayed envelope/, "the relay's backlog is passed over quietly, not a wall of drops");
  assert.ok(existsSync(path.join(b.state, "phone-relay", R.RESUME_FILE)));
  const resume = JSON.parse(readFileSync(path.join(b.state, "phone-relay", R.RESUME_FILE), "utf8")).devices[phone.ch.pid];
  assert.ok(resume.cursor && resume.ids.length >= 3, "its place, kept per device");
});

test("two devices (iPad on f0545b47, iPhone on this app): each is answered on its own topic, in its own protocol, and a restart runs nothing twice for either", async t => {
  const relay = await relayServer(t), dir = tempDir(t, "rh-compat-");
  const ipad = phoneApp(relay.url, {release: "f0545b47", timeoutMs: 8000, name: "iPad"}), iphone = phoneApp(relay.url, {timeoutMs: 8000, name: "iPhone"});
  t.after(() => { ipad.stop(); iphone.stop(); });
  const b = bridgeOn(t, {dir, relayUrl: relay.url});
  // after the bridge is gone (hooks run in the order they were added): a live bridge still writing its state fails the rm
  stopFirst(t, () => b.stop());
  plantPairing(b.state, ipad, iphone);
  const shot = "2026-12-14T09-00-00-000Z.jpg";
  mkdirSync(path.join(b.state, "shots"), {recursive: true}); writeFileSync(path.join(b.state, "shots", shot), jpg(350 * 1024));
  await b.start();
  await until(() => relay.listeners(ipad.ch.toBridge) === 1 && relay.listeners(iphone.ch.toBridge) === 1, 15000, "a socket per device");
  const posts = () => [relay.posts.get(ipad.ch.toPhone) || 0, relay.posts.get(iphone.ch.toPhone) || 0];
  // the bridge's start-up `changed` ["*"] goes to every device 1 s after it starts: counted before, never inside, a call
  await until(() => posts().every(n => n >= 1), 15000, "the start-up changed to each device");
  const p0 = posts();
  assert.equal((await ipad.call("GET", "/v1/status")).status, 200);
  const p1 = posts();
  assert.equal(p1[1], p0[1], "the iPad's answer went to the iPad's topic only");
  assert.equal((await iphone.call("POST", "/v1/terminal", {text: "from the iPhone"})).status, 200);
  assert.equal(posts()[0], p1[0], "the iPhone's answer went to the iPhone's topic only");
  // the same picture: the old app gets "update the app", this app gets it whole (each in its own protocol)
  const [old, cur] = await Promise.all([ipad.call("GET", "/v1/shots/" + shot), iphone.call("GET", "/v1/shots/" + shot)]);
  assert.equal(old.status, 413); assert.match(old.json.error.message, /update the app/);
  assert.equal(cur.status, 200); assert.equal(cur.buf.length, 350 * 1024);
  assert.match(b.out(), /"iPad" speaks relay protocol 1/); assert.match(b.out(), /"iPhone" speaks relay protocol 2/);
  assert.equal((await ipad.call("POST", "/v1/terminal", {text: "from the iPad"})).status, 200);
  await b.stop();
  await b.start();
  await until(() => relay.listeners(ipad.ch.toBridge) === 1 && relay.listeners(iphone.ch.toBridge) === 1, 15000, "the new run's sockets");
  assert.equal((await ipad.call("GET", "/v1/status")).status, 200);
  assert.equal((await iphone.call("GET", "/v1/status")).status, 200);
  await sleep(500);
  assert.deepEqual((await rows(b)).filter(x => /^from the/.test(x)), ["from the iPhone", "from the iPad"], "nothing ran twice");
  const resume = JSON.parse(readFileSync(path.join(b.state, "phone-relay", R.RESUME_FILE), "utf8"));
  assert.deepEqual(Object.keys(resume.devices).sort(), [ipad.ch.pid, iphone.ch.pid].sort(), "a place per device");
  assert.doesNotMatch(b.out(), /replayed envelope/);
});

test("bridge restart while the phone's listener has gone deaf: this app opens it again after one timeout; f0545b47 stayed stuck", async t => {
  for (const release of ["current", "f0545b47"]) {
    const {relay, phone, b} = await world(t, {release, timeoutMs: 1500});
    assert.equal((await phone.call("GET", "/v1/status")).status, 200);
    await b.stop();
    relay.mute(phone.ch.toPhone);   // across the restart the phone's socket stopped hearing (no close reached it)
    await b.start();
    await until(() => relay.listeners(phone.ch.toBridge) === 1, 15000, "the new run's socket");
    await assert.rejects(phone.call("GET", "/v1/status"), /timed out/, release + ": the first call after is lost");
    await sleep(1200); // the reopened listener's back-off (1 s)
    const next = await phone.call("GET", "/v1/status").then(a => a.status, e => e.message);
    if (release === "current") assert.equal(next, 200, "reopened: answered");
    else assert.equal(next, "timed out", "the old app's listener stayed deaf (the iPad's 'Bridge not answering' until a relaunch)");
  }
});

test("update-app: a protocol the bridge no longer speaks is answered 426 update-app with words, never left unanswered", async t => {
  const c = R.rpcCheck({rid: R.b64u(crypto.randomBytes(16)), method: "GET", path: "/v1/status", app: "chat", pv: 1}, {min: 2});
  assert.equal(c.status, 426); assert.equal(c.code, "update-app"); assert.match(c.error, /^Update the app/);
  assert.equal(R.rpcProtocolOf({path: "/v1/status"}), 1, "no pv: the f0545b47 app");
  assert.equal(R.rpcProtocolOf({path: "/v1/shots/x.jpg?thumb=1"}), 2, "?thumb=1 with no pv: the builds of e5b4e0b7 to c1edf569");
  assert.equal(R.rpcProtocolOf({path: "/v1/status", pv: 7}), 7);
  assert.equal(R.rpcAnswerMax(1, "GET", "/v1/shots/x.jpg"), R.RPC_MAX_CHUNKS);
  assert.equal(R.rpcAnswerMax(2, "GET", "/v1/shots/x.jpg"), R.RPC_LONG_CHUNKS);
  assert.equal(R.rpcAnswerMax(2, "GET", "/v1/status"), R.RPC_MAX_CHUNKS);
  // through the bridge: a call below PROTOCOL_MIN (pv 0) gets the 426 on the phone's topic
  const {phone} = await world(t);
  const a = await phone.call("GET", "/v1/status"); // (a normal call first: the channel works)
  assert.equal(a.status, 200);
  const rid = R.b64u(crypto.randomBytes(16));
  await phone.post(phone.envelope("rpc", {rid, method: "GET", path: "/v1/status", app: "chat", pv: 0}));
  const reply = await until(() => phone.heard.find(m => m.type === "rpc-reply" && m.body.rid === rid), 8000, "the 426");
  assert.equal(reply.body.status, 426);
  assert.equal(JSON.parse(R.rpcJoinChecked([reply.body]).toString("utf8")).error.code, "update-app");
});

test("a phone's dropped or unreadable message is logged with its reason, at most once per 10 s per reason, with a count", async t => {
  const lines = [];
  let now = 0;
  const note = R.noteGate(l => lines.push(l), {now: () => now});
  for (let i = 0; i < 5; i++) note("drop:stale", "phone relay: message dropped: stale or future time");
  note("drop:bad", "phone relay: message dropped: bad id");
  now = 11000;
  note("drop:stale", "phone relay: message dropped: stale or future time");
  assert.deepEqual(lines, ["phone relay: message dropped: stale or future time", "phone relay: message dropped: bad id",
    "phone relay: message dropped: stale or future time (and 4 more like it in the last 11 s)"]);
  // through the bridge: a flood of messages it cannot read is one line, not one per message
  const {phone, b} = await world(t);
  for (let i = 0; i < 20; i++) await phone.post("rh1.not-a-message-" + i);
  await until(() => /dropped: does not decrypt/.test(b.out()), 8000, "the drop's line");
  await sleep(300);
  assert.equal(b.out().split("\n").filter(l => /dropped: does not decrypt/.test(l)).length, 1, b.out());
});
