// tests/watch-two-apps.test.mjs — two apps of one device on one pairing: each one's board watch lives (bridge/phonerelay.mjs
// watchBook). The relay is a fake on 127.0.0.1, the bridge a temporary one with its own state folder and port.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import {spawn} from "node:child_process";
import {mkdirSync, writeFileSync} from "node:fs";
import path from "node:path";
import * as R from "../bridge/phonerelay.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out"); await sleep(50); } };

test("a watch is one app's on one device: another app's starts beside it, an over one goes, a forgotten device's all stop", () => {
  const made = [], book = R.watchBook((pid, app) => {
    const w = {pid, app, on: false, stopped: false, watch() { w.on = true; }, wanted: () => w.on, stop() { w.on = false; w.stopped = true; }};
    made.push(w); return w;
  }, {maxApps: 3});
  const get = (pid, app) => made.findLast(w => w.pid === pid && w.app === app);
  book.watch("p1", "chat"); book.watch("p1", "music"); book.watch("p2", "chat"); book.watch("p1", "chat");
  assert.equal(made.length, 3, "a renewed watch is the same one");
  assert.deepEqual([book.apps("p1"), made.some(w => w.stopped)], [["music", "chat"], false]);
  get("p1", "music").on = false; // its 5 minutes are over
  book.watch("p1", "tuner");
  assert.deepEqual(book.apps("p1"), ["chat", "tuner"]);
  book.watch("p1", "a"); book.watch("p1", "b");
  assert.deepEqual(book.apps("p1"), ["tuner", "a", "b"], "at most maxApps: the one renewed longest ago goes");
  assert.equal(get("p1", "chat").stopped, true);
  book.forget("p1"); book.forget("nobody");
  assert.deepEqual([book.apps("p1"), book.apps("p2"), get("p1", "b").stopped, get("p2", "chat").stopped], [[], ["chat"], true, false]);
});

test("a watch asked for and still at its first look is not over", async () => {
  let go; const held = new Promise(r => { go = r; });
  const w = R.changeWatch({read: () => held, send: async () => {}, paths: ["/v1/status"], checkMs: 60000});
  assert.equal(w.wanted(), false);
  const first = w.watch();
  assert.deepEqual([w.wanted(), w.watching()], [true, false]);
  go(Buffer.from("x")); await first;
  assert.equal(w.watching(), true);
  w.stop(); assert.equal(w.wanted(), false);
});

test("two apps watching over one pairing are both told, and an app that names none is the plain chat", async t => {
  const topics = new Map();
  let seq = 0;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x"), topic = u.pathname.split("/")[1], list = topics.get(topic) || [];
    if (req.method === "POST") {
      let body = ""; req.on("data", d => { body += d; });
      return void req.on("end", () => { topics.set(topic, [...(topics.get(topic) || []), {id: "m" + String(++seq).padStart(6, "0"), time: Math.floor(Date.now() / 1000), event: "message", topic, message: body}]); res.end("{}"); });
    }
    const since = u.searchParams.get("since") || "";
    res.end(list.filter(m => since.startsWith("m") ? m.id > since : m.time >= +since).map(m => JSON.stringify(m) + "\n").join(""));
  });
  srv.on("upgrade", (req, s) => { s.on("error", () => {}); s.end("HTTP/1.1 404 Not Found\r\n\r\n"); });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => { srv.close(); srv.closeAllConnections(); });
  const relay = "http://127.0.0.1:" + srv.address().port;

  const keys = () => crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}), dev = keys(), appr = keys();
  const x963 = k => { const j = k.export({format: "jwk"}); return R.b64u(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")])); };
  const ch = R.channelKeys(crypto.randomBytes(32), crypto.randomBytes(32));
  const send = async (type, body) => {
    const env = {v: 1, type, id: R.b64u(crypto.randomBytes(16)), t: Date.now(), body: {}, bodyJson: JSON.stringify(body)};
    env.sig = R.b64u(crypto.sign("sha256", Buffer.from(R.envSigText("to-bridge", env)), {key: dev.privateKey, dsaEncoding: "ieee-p1363"}));
    await fetch(relay + "/" + ch.toBridge, {method: "POST", body: R.seal(ch.key, "to-bridge", env).body});
  };
  const changed = () => (topics.get(ch.toPhone) || []).map(m => R.open(ch.key, "to-phone", m.message)).filter(o => o && o.env.type === "changed").map(o => o.env.body.paths);

  const dir = tempDir(t, "nr-two-apps-"), state = path.join(dir, "jobs", "state"), port = testPort();
  mkdirSync(path.join(state, "phone-relay"), {recursive: true, mode: 0o700});
  writeFileSync(path.join(state, "phone-relay", "pairing.json"), JSON.stringify({v: 1, key: R.b64u(ch.key), toPhone: ch.toPhone, toBridge: ch.toBridge, pid: ch.pid, device: x963(dev.publicKey), approve: x963(appr.publicKey), name: "pad", code: "0000-0000", pairedAt: Date.now(), lastUsedAt: Date.now()}), {mode: 0o600});
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_CF_ACCOUNT_ID: "", BRIDGE_CF_ANALYTICS_TOKEN: "", BRIDGE_CF_GRAPHQL_URL: "", NR_TEST_PROFILE: "{}", BRIDGE_BOARD: "on",
      BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay, BRIDGE_PHONE_POLL_MS: "100", BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_PHONE_PUSH_MS: "100"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const says = async (app, text) => assert.equal((await fetch(`http://127.0.0.1:${port}/v1/status`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text, app})})).status, 200);

  await until(() => changed().length === 1); // ["*"]: just started
  await send("watch", {}); await send("watch", {app: "music"});
  await sleep(1000);
  assert.equal(changed().length, 1, "nothing changed yet");
  await says("chat", "for the first app");
  await until(() => changed().slice(1).some(p => p.includes("/v1/status")));
  await sleep(400);
  const n = changed().length;
  await says("music", "for the second app");
  await until(() => changed().slice(n).some(p => p.includes("/v1/status")));
  assert.doesNotMatch(out, /watch refused/);
});
