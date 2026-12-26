// tests/bridge-settings.test.mjs — the bridge's settings file and Restart bridge (bridge/settings.mjs, to-do #290,
// docs/phone-approvals.md "Bridge settings from the board or the app"). Pure parts first (where a value comes from, the
// file's rules, a change's rules, the phone's signed admin message), then throwaway bridges: the keyed board saves and
// restarts, a live setting applies at once, the paired phone may do the same only with its approve key (Face ID), never
// with an rpc, and a restart answers first and exits for the launch agent to start it again.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import crypto from "node:crypto";
import {spawn} from "node:child_process";
import {mkdirSync, writeFileSync, readFileSync, statSync, chmodSync} from "node:fs";
import path from "node:path";
import * as R from "../bridge/phonerelay.mjs";
import * as S from "../bridge/settings.mjs";
import {sourceText} from "../views/settings.mjs";
import {APP_BOARD_ROUTES, BOARD_ROUTES, BOARD_ADMIN_ROUTES, appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp, stopProc} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const FAKE = new URL("./helpers/fake-confirm.mjs", import.meta.url).pathname;
const until = async (f, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out"); await sleep(50); } };
const rid = () => R.b64u(crypto.randomBytes(16));

// ================================================================ pure
test("precedence: a flag, then the settings file, then the launch agent's env, then the default (off, ntfy.sh)", () => {
  const env = {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_URL: "https://env.example", BRIDGE_MAC_CONFIRM: "1"};
  const all = S.resolveSettings({flags: {}, file: {}, env: {}});
  assert.deepEqual(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, [v.value, v.source]])), {phoneRelay: [false, "default"], phoneRelayBoard: [false, "default"], phoneRelayUrl: ["", "default"], agentShowAfter: [10, "default"], macConfirm: [false, "default"], compactWhenDone: [false, "default"], pushWorkDone: [true, "default"], finishedInChat: [false, "default"]});
  const e = S.resolveSettings({flags: {}, file: {}, env});
  assert.deepEqual([e.phoneRelay.value, e.phoneRelay.source, e.phoneRelayUrl.value, e.macConfirm.value], [true, "env", "https://env.example", true]);
  const f = S.resolveSettings({flags: {}, file: {phoneRelay: false, phoneRelayUrl: "https://file.example"}, env});
  assert.deepEqual([f.phoneRelay.value, f.phoneRelay.source, f.phoneRelayUrl.value, f.macConfirm.source], [false, "file", "https://file.example", "env"]);
  const g = S.resolveSettings({flags: S.flagValues(["--phone-relay", "on", "--mac-confirm"]), file: {phoneRelay: false, macConfirm: false}, env});
  assert.deepEqual([g.phoneRelay.value, g.phoneRelay.source, g.macConfirm.value, g.macConfirm.source], [true, "flag", true, "flag"]);
  assert.deepEqual(S.flagValues(["--phone-relay", "off", "--phone-relay-url", "https://x.example"]), {phoneRelay: false, phoneRelayUrl: "https://x.example"});
  assert.deepEqual(S.flagValues(["--phone-relay", ""]), {}, "an empty flag value says nothing");
  for (const v of ["0", "off", "onn", " "]) assert.equal(S.resolveSettings({env: {BRIDGE_PHONE_RELAY: v}}).phoneRelay.value, false, v);
});

test("the file: missing is empty; only known keys of the right type; a bad URL, a writable-by-others file or bad JSON is ignored with a note", t => {
  const dir = tempDir(t, "nr-settings-pure-"), file = path.join(dir, "settings.json");
  assert.deepEqual(S.readSettingsFile(file), {values: {}, notes: []});
  writeFileSync(file, JSON.stringify({phoneRelay: true, macConfirm: "yes", phoneRelayUrl: "http://relay.example", other: 1}), {mode: 0o600});
  const r = S.readSettingsFile(file);
  assert.deepEqual(r.values, {phoneRelay: true});
  assert.equal(r.notes.length, 3, r.notes.join("\n"));
  chmodSync(file, 0o666);
  assert.deepEqual(S.readSettingsFile(file).values, {}, "a file others can write is not read");
  chmodSync(file, 0o600); writeFileSync(file, "{nope");
  assert.match(S.readSettingsFile(file).notes[0], /not JSON/);
  S.writeSettingsFile(file, {macConfirm: true});
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(S.readSettingsFile(file).values, {macConfirm: true});
});

test("a change: known keys, right types, https relay (normalized); null or an empty address takes the key out; a flag-pinned key is refused", () => {
  assert.deepEqual(S.settingsChange({}, {phoneRelay: true, phoneRelayUrl: " https://relay.example/ "}), {values: {phoneRelay: true, phoneRelayUrl: "https://relay.example"}, changed: ["phoneRelay", "phoneRelayUrl"]});
  assert.deepEqual(S.settingsChange({phoneRelay: true, phoneRelayUrl: "https://a.example"}, {phoneRelay: null, phoneRelayUrl: ""}), {values: {}, changed: ["phoneRelay", "phoneRelayUrl"]});
  assert.deepEqual(S.settingsChange({macConfirm: true}, {macConfirm: true}).changed, [], "the same value: nothing changes");
  for (const bad of [null, [], {}, {nope: true}, {phoneRelay: "on"}, {phoneRelayUrl: "http://relay.example"}, {phoneRelayUrl: "https://u:p@relay.example"}, {phoneRelayUrl: 5}])
    assert.equal(S.settingsChange({}, bad).status, 400, JSON.stringify(bad));
  const pinned = S.settingsChange({}, {phoneRelay: false}, {phoneRelay: true});
  assert.equal(pinned.status, 409); assert.match(pinned.error, /--phone-relay on the bridge's command line/);
});

test("the view: a saved relay setting is pending until a restart; the live one never is", () => {
  const v = S.settingsView(S.resolveSettings({file: {phoneRelay: true, macConfirm: true}}), {phoneRelay: false, phoneRelayBoard: false, phoneRelayUrl: "", macConfirm: true});
  const by = Object.fromEntries(v.map(x => [x.key, x]));
  assert.equal(by.phoneRelay.pending, true); assert.equal(by.phoneRelay.live, false);
  assert.equal(by.macConfirm.pending, false); assert.equal(by.macConfirm.live, true);
  assert.equal(by.phoneRelayUrl.shown, "https://ntfy.sh");
});

test("the words (#312): every setting has a plain label and one help line of what it does; where it came from in his words", () => {
  const v = S.settingsView(S.resolveSettings({flags: {macConfirm: true}, file: {phoneRelay: true}, env: {BRIDGE_PHONE_RELAY_BOARD: "on"}}), {});
  const by = Object.fromEntries(v.map(x => [x.key, x]));
  assert.equal(by.phoneRelay.label, "Approve Claude's requests from your iPhone or iPad");
  assert.equal(by.phoneRelayBoard.label, "Use chat, to-dos and notes away from home");
  assert.equal(by.phoneRelayUrl.label, "Relay address");
  assert.match(by.phoneRelayUrl.help, /enough for approving requests/);
  assert.equal(by.macConfirm.label, "Approve requests on the board");
  for (const x of v) {
    assert.ok(x.help && x.help.length < 160, x.key + ": one short help line");
    assert.doesNotMatch(x.label + " " + x.help, /settings file|launch agent|--|BRIDGE_|env/, x.key + ": says what it does, not where it is stored");
  }
  // thin bridge M13: served as `source` only; the board words it (views/settings.mjs), the app too (BridgeAdminView fromText)
  assert.deepEqual(v.map(x => x.source), ["file", "env", "default", "default", "flag", "default", "default", "default"]);
  assert.ok(v.every(x => !("from" in x)), "no `from`: the clients word the source");
  assert.deepEqual(v.map(x => sourceText(x.source)), ["saved from the board or the app", "from the launch agent's setup", "the default", "the default", "set by a flag when the bridge starts (change it there)", "the default", "the default", "the default"]);
  assert.deepEqual(["", "toString", "nope"].map(sourceText), ["the default", "the default", "the default"], "anything else: the default");
});

test("Show new agents and jobs after (to-do #517): seconds, default 10, 0 = at once; flag, file and env; whole seconds 0..600 only", () => {
  const d = S.resolveSettings({});
  assert.deepEqual([d.agentShowAfter.value, d.agentShowAfter.source], [10, "default"]);
  assert.deepEqual(S.flagValues(["--agent-show-after", "0"]), {agentShowAfter: 0});
  assert.deepEqual(S.flagValues(["--agent-show-after", "soon"]), {}, "not a number: the flag says nothing");
  assert.equal(S.resolveSettings({env: {BRIDGE_AGENT_SHOW_AFTER_S: "30"}}).agentShowAfter.value, 30);
  assert.equal(S.resolveSettings({env: {BRIDGE_AGENT_SHOW_AFTER_S: "-1"}}).agentShowAfter.source, "default");
  assert.equal(S.resolveSettings({file: {agentShowAfter: 0}, env: {BRIDGE_AGENT_SHOW_AFTER_S: "30"}}).agentShowAfter.value, 0, "0 from the file is a value, not nothing");
  assert.deepEqual(S.settingsChange({}, {agentShowAfter: 5}), {values: {agentShowAfter: 5}, changed: ["agentShowAfter"]});
  assert.deepEqual(S.settingsChange({agentShowAfter: 5}, {agentShowAfter: null}), {values: {}, changed: ["agentShowAfter"]});
  for (const bad of [-1, 601, 2.5, "10", true]) assert.equal(S.settingsChange({}, {agentShowAfter: bad}).status, 400, JSON.stringify(bad));
  const v = S.settingsView(S.resolveSettings({file: {agentShowAfter: 30}}), {agentShowAfter: 30}).find(x => x.key === "agentShowAfter");
  assert.deepEqual([v.type, v.value, v.live, v.pending, v.choices], ["seconds", 30, true, false, [0, 5, 10, 30, 60]]);
});

test("supervisor: launchd's job label, or BRIDGE_SUPERVISED; a Terminal window is not one", () => {
  assert.equal(S.supervisor({XPC_SERVICE_NAME: "com.example.bridge"}), "launchd");
  for (const x of ["", "0", "application.com.apple.Terminal.1234"]) assert.equal(S.supervisor({XPC_SERVICE_NAME: x}), "", x);
  assert.equal(S.supervisor({BRIDGE_SUPERVISED: "1"}), "supervised");
  assert.equal(S.supervisor({BRIDGE_SUPERVISED: "0", XPC_SERVICE_NAME: "com.example.bridge"}), "");
});

test("routes: saving and restarting are the keyed board's only; reading is on both lists; the rpc refuses both writes with why", () => {
  for (const r of BOARD_ADMIN_ROUTES) { if (r === "POST /v1/pacing") continue; /* to-do #2489: also a paired device's (actor rule "pacing"; tests/pacing.test.mjs) */ const [m, p] = r.split(" "); assert.ok(boardRouteOk(m, p), r); assert.ok(!appBoardRouteOk(m, p), r); assert.ok(!APP_BOARD_ROUTES.has(r)); }
  assert.ok(BOARD_ROUTES.has("GET /v1/bridge/settings") && APP_BOARD_ROUTES.has("GET /v1/bridge/settings"));
  for (const p of ["/v1/bridge/settings", "/v1/bridge/restart"]) assert.match(R.rpcCheck({rid: rid(), method: "POST", path: p, app: "chat", body: "{}"}).error, /need Face ID/, p);
  assert.ok(R.rpcCheck({rid: rid(), method: "GET", path: "/v1/bridge/restart", app: "chat"}).error);
  assert.equal(R.rpcCheck({rid: rid(), method: "GET", path: "/v1/bridge/settings", app: "chat"}).error, undefined);
});

// ---- the phone, in software (the app does the same with CryptoKit and the Secure Enclave)
function fakePhone() {
  const dev = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}), appr = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"});
  const x963 = k => { const j = k.export({format: "jwk"}); return R.b64u(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")])); };
  const sign = (key, text) => R.b64u(crypto.sign("sha256", Buffer.from(text), {key, dsaEncoding: "ieee-p1363"}));
  const ph = {dev, appr, device: x963(dev.publicKey), approve: x963(appr.publicKey), sign, ch: R.channelKeys(crypto.randomBytes(32), crypto.randomBytes(32))};
  ph.envelope = (type, body, {devKey = dev.privateKey} = {}) => {
    const env = {v: 1, type, id: R.b64u(crypto.randomBytes(16)), t: Date.now(), body: {}, bodyJson: JSON.stringify(body)};
    env.sig = sign(devKey, R.envSigText("to-bridge", env));
    return R.seal(ph.ch.key, "to-bridge", env).body;
  };
  // an admin body, signed by the approve key (Face ID on a real phone) unless key says otherwise
  ph.admin = (op, args, {key = appr.privateKey, t = Date.now(), n = R.b64u(crypto.randomBytes(16))} = {}) => {
    const b = {rid: rid(), op, args: JSON.stringify(args), t, n};
    b.asig = sign(key, R.adminSigText(ph.ch.pid, b));
    return b;
  };
  return ph;
}

test("adminCheck: only the approve key's signature over this rid, op, args, time and nonce; fresh; no replay", () => {
  const ph = fakePhone(), pub = R.p256Key(ph.approve), seen = R.seenSet();
  const opts = {pid: ph.ch.pid, verify: (text, sig) => R.verifySig(pub, text, sig), nonceSeen: n => seen("nonce:" + n)};
  const ok = ph.admin("settings", {phoneRelay: false});
  assert.deepEqual(R.adminCheck(ok, opts), {rid: ok.rid, op: "settings", args: {phoneRelay: false}});
  assert.match(R.adminCheck(ok, opts).error, /replayed/);
  assert.match(R.adminCheck(ph.admin("settings", {}, {key: ph.dev.privateKey}), opts).error, /Face ID/, "the device key alone is not enough");
  const tampered = ph.admin("settings", {macConfirm: false}); tampered.args = JSON.stringify({macConfirm: true});
  assert.match(R.adminCheck(tampered, opts).error, /Face ID/);
  const swapped = ph.admin("settings", {}); swapped.op = "restart";
  assert.match(R.adminCheck(swapped, opts).error, /Face ID/);
  assert.match(R.adminCheck(ph.admin("settings", {}, {t: Date.now() - 10 * 60e3}), opts).error, /stale/);
  assert.match(R.adminCheck({...ph.admin("settings", {}), op: "shell"}, opts).error, /no such/);
  assert.match(R.adminCheck({...ph.admin("settings", {}), args: "[1]"}, opts).error, /object/);
  assert.equal(R.adminCheck({rid: "x"}, opts).rid, undefined);
  assert.match(R.adminCheck({...ph.admin("restart", {}), asig: undefined}, opts).error, /Face ID/);
});

// ================================================================ bridges
async function fakeRelay(t) {
  const topics = new Map(); let seq = 0;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x"), parts = u.pathname.split("/").filter(Boolean);
    if (req.method === "POST" && parts.length === 1) {
      let body = ""; req.on("data", d => { body += d; }); req.on("end", () => {
        const m = {id: "m" + String(++seq).padStart(6, "0"), time: Math.floor(Date.now() / 1000), event: "message", topic: parts[0], message: body};
        if (!topics.has(parts[0])) topics.set(parts[0], []);
        topics.get(parts[0]).push(m); res.writeHead(200); res.end("{}");
      });
      return;
    }
    if (req.method === "GET" && parts.length === 2 && parts[1] === "json") {
      const since = u.searchParams.get("since") || "all", list = topics.get(parts[0]) || [];
      const after = /^m\d+$/.test(since) ? list.filter(m => m.id > since) : list.filter(m => m.time >= +since);
      res.writeHead(200); return res.end(after.map(m => JSON.stringify(m)).join("\n") + (after.length ? "\n" : ""));
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const relay = {url: "http://127.0.0.1:" + srv.address().port, topics,
    post: async (topic, body) => { assert.equal((await fetch(relay.url + "/" + topic, {method: "POST", body})).status, 200); },
    messages: topic => (topics.get(topic) || []).map(m => m.message)};
  return relay;
}
const plantPairing = ph => st => { mkdirSync(path.join(st, "phone-relay"), {recursive: true, mode: 0o700}); writeFileSync(path.join(st, "phone-relay", "pairing.json"), JSON.stringify({v: 1, key: R.b64u(ph.ch.key), toPhone: ph.ch.toPhone, toBridge: ph.ch.toBridge, pid: ph.ch.pid, device: ph.device, approve: ph.approve, name: "test", code: "AAAA-BBBB", pairedAt: Date.now(), lastUsedAt: Date.now()}), {mode: 0o600}); };
const plantSettings = values => st => { mkdirSync(st, {recursive: true}); writeFileSync(path.join(st, "settings.json"), JSON.stringify(values), {mode: 0o600}); };

async function bridge(t, {env = {}, args = [], before = []} = {}) {
  const dir = tempDir(t, "nr-bridge-settings-"), state = path.join(dir, "jobs", "state");
  for (const f of [].concat(before)) f(state);
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none", ...args],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_PHONE_RELAY: "", BRIDGE_PHONE_RELAY_BOARD: "", BRIDGE_PHONE_RELAY_URL: "", BRIDGE_SUPERVISED: "0", BRIDGE_MAC_CONFIRM_RUNNER: FAKE, BRIDGE_PHONE_POLL_MS: "100", BRIDGE_PHONE_IDLE_MS: "100", BRIDGE_PHONE_FAST_MS: "100", BRIDGE_RESTART_DELAY_MS: "150", NR_TEST_PROFILE: "{}", ...env}, stdio: ["ignore", "pipe", "pipe"]});
  const exited = new Promise(r => child.once("exit", code => r(code)));
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const b = {port, dir, state, exited, out: () => out, origin: "http://127.0.0.1:" + port};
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
  b.app = (method, p, body) => b.req(method, p, {"x-nr-board": "app", "x-nr-app": "chat", ...(body ? {"content-type": "application/json"} : {})}, body);
  b.setting = async key => (await b.keyed("GET", "/v1/bridge/settings")).json.settings.find(s => s.key === key);
  return b;
}

test("the file beats the launch agent's env: settings.json {phoneRelay: false} keeps a BRIDGE_PHONE_RELAY=on bridge's relay off", async t => {
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_URL: "http://127.0.0.1:9"}, before: plantSettings({phoneRelay: false})});
  assert.doesNotMatch(b.out(), /phone relay: on/);
  const s = await b.setting("phoneRelay");
  assert.equal(s.value, false); assert.equal(s.source, "file"); assert.equal(s.pending, false);
  assert.equal((await b.setting("phoneRelayUrl")).source, "env");
});

test("the keyed board: reads, saves (0600), a live setting applies at once, the rest wait for a restart; nobody else may save", async t => {
  const b = await bridge(t);
  const g = await b.keyed("GET", "/v1/bridge/settings");
  assert.equal(g.status, 200);
  assert.deepEqual(g.json.settings.map(s => s.key), ["phoneRelay", "phoneRelayBoard", "phoneRelayUrl", "agentShowAfter", "macConfirm", "pushWorkDone", "finishedInChat"]);
  assert.equal(g.json.restart.supervised, false); assert.equal(g.json.restartNeeded, false);
  assert.ok(g.json.readOnly.some(r => r.label === "Token" && r.value === "none"));
  assert.ok(!g.text.includes(b.key), "never the board key");
  // live: Mac-confirmed board approvals on, no restart
  assert.equal((await b.keyed("GET", "/v1/status")).json.macConfirm, undefined);
  const s1 = await b.keyed("POST", "/v1/bridge/settings", {macConfirm: true});
  assert.equal(s1.status, 200, s1.text); assert.deepEqual(s1.json.changed, ["macConfirm"]); assert.equal(s1.json.restartNeeded, false);
  assert.equal((await b.keyed("GET", "/v1/status")).json.macConfirm, true);
  assert.equal(statSync(path.join(b.state, "settings.json")).mode & 0o777, 0o600);
  // live: new agents shown at once (to-do #517)
  const s0 = await b.keyed("POST", "/v1/bridge/settings", {agentShowAfter: 0});
  assert.equal(s0.status, 200, s0.text); assert.equal(s0.json.restartNeeded, false);
  assert.deepEqual((({value, pending, choices}) => ({value, pending, choices}))(s0.json.settings.find(s => s.key === "agentShowAfter")), {value: 0, pending: false, choices: [0, 5, 10, 30, 60]});
  await until(() => /agents: new rows shown after 0 s \(settings\)/.test(b.out()));
  // after a restart: the relay
  const s2 = await b.keyed("POST", "/v1/bridge/settings", {phoneRelay: true, phoneRelayUrl: "https://relay.example"});
  assert.equal(s2.status, 200); assert.equal(s2.json.restartNeeded, true);
  assert.equal(s2.json.settings.find(s => s.key === "phoneRelay").pending, true);
  assert.deepEqual(JSON.parse(readFileSync(path.join(b.state, "settings.json"), "utf8")), {macConfirm: true, agentShowAfter: 0, phoneRelay: true, phoneRelayUrl: "https://relay.example"});
  assert.doesNotMatch(b.out(), /phone relay: on/, "nothing about the relay runs before the restart");
  await until(() => /settings: phoneRelay null -> true.*\(from the board\)/.test(b.out())); // the log line can land just after the answer
  // refused: a bad value, from outside the keyed board, from the app's board
  assert.equal((await b.keyed("POST", "/v1/bridge/settings", {phoneRelayUrl: "http://relay.example"})).status, 400);
  assert.equal((await b.req("POST", "/v1/bridge/settings", {"content-type": "application/json"}, {macConfirm: false})).status, 403);
  assert.equal((await b.app("POST", "/v1/bridge/settings", {macConfirm: false})).status, 403);
  assert.equal((await b.app("POST", "/v1/bridge/restart", {})).status, 403);
  assert.equal((await b.req("GET", "/v1/bridge/settings")).status, 403);
  assert.equal((await b.app("GET", "/v1/bridge/settings")).status, 200, "the app's board reads them");
  assert.equal((await b.keyed("GET", "/v1/status")).json.macConfirm, true, "unchanged by the refusals");
  // not run by a launch agent: Restart is refused, the bridge stays up
  const r = await b.keyed("POST", "/v1/bridge/restart", {});
  assert.equal(r.status, 409); assert.equal(r.json.error.code, "unsupervised");
  assert.equal((await b.req("GET", "/health")).status, 200);
});

test("a flag pins its setting: the board shows it pinned and may not change it", async t => {
  const b = await bridge(t, {args: ["--mac-confirm"], before: plantSettings({macConfirm: false})});
  const s = await b.setting("macConfirm");
  assert.equal(s.value, true); assert.equal(s.source, "flag"); assert.equal(s.pinned, true);
  const r = await b.keyed("POST", "/v1/bridge/settings", {macConfirm: false});
  assert.equal(r.status, 409); assert.match(r.json.error.message, /--mac-confirm/);
});

test("Restart bridge (supervised): the board gets its answer, then the bridge exits 75 for its launch agent", async t => {
  const b = await bridge(t, {env: {BRIDGE_SUPERVISED: "1"}});
  assert.equal((await b.keyed("GET", "/v1/bridge/settings")).json.restart.supervised, true);
  const r = await b.keyed("POST", "/v1/bridge/restart", {});
  assert.equal(r.status, 200); assert.equal(r.json.restarting, true);
  assert.equal(await b.exited, S.RESTART_EXIT);
  assert.match(b.out(), /bridge: restarting \(from the board\)/);
});

test("from the phone: an rpc may read but never save or restart; an admin message needs the approve key (Face ID); the answer comes before a relay change or a restart", async t => {
  const relay = await fakeRelay(t), ph = fakePhone();
  const b = await bridge(t, {env: {BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_SUPERVISED: "1"}, before: plantPairing(ph)});
  assert.match(b.out(), /the app's board rides it too/);
  const reply = r => {
    const parts = relay.messages(ph.ch.toPhone).map(m => R.open(ph.ch.key, "to-phone", m)).filter(o => o && o.env.type === "rpc-reply" && o.env.body.rid === r).map(o => o.env.body);
    if (!parts.length || parts.length < parts[0].n) return null;
    return {status: parts[0].status, json: JSON.parse(R.rpcJoin(parts).toString("utf8"))};
  };
  const rpc = async body => { const r = rid(); await relay.post(ph.ch.toBridge, ph.envelope("rpc", {app: "chat", ...body, rid: r})); return until(() => reply(r)); };
  const admin = async (b0, opts) => { await relay.post(ph.ch.toBridge, ph.envelope("admin", b0, opts)); return b0.rid; };
  // read through the rpc
  const g = await rpc({method: "GET", path: "/v1/bridge/settings"});
  assert.equal(g.status, 200); assert.equal(g.json.settings.find(s => s.key === "phoneRelay").value, true);
  // save or restart through the rpc (device key only): refused before anything runs
  for (const p of ["/v1/bridge/settings", "/v1/bridge/restart"]) {
    const a = await rpc({method: "POST", path: p, body: JSON.stringify({phoneRelay: false})});
    assert.equal(a.status, 403, p); assert.match(a.json.error.message, /Face ID/);
  }
  // admin signed by the device key instead of the approve key: refused, and nothing saved
  const bad = await admin(ph.admin("settings", {phoneRelay: false}, {key: ph.dev.privateKey}));
  const br = await until(() => reply(bad));
  assert.equal(br.status, 403); assert.equal(br.json.error.code, "admin");
  assert.throws(() => readFileSync(path.join(b.state, "settings.json")), "nothing saved");
  // the approve key: saved; the relay is still up (the change waits for a restart), so its answer arrives
  const ok = await admin(ph.admin("settings", {phoneRelay: false}));
  const or = await until(() => reply(ok));
  assert.equal(or.status, 200, JSON.stringify(or.json)); assert.deepEqual(or.json.changed, ["phoneRelay"]); assert.equal(or.json.restartNeeded, true);
  assert.deepEqual(JSON.parse(readFileSync(path.join(b.state, "settings.json"), "utf8")), {phoneRelay: false});
  await until(() => /\(from the phone\)/.test(b.out()));
  // the same signed message again (in a new envelope): a replay, refused
  const once = ph.admin("settings", {macConfirm: true});
  await admin(once); await until(() => reply(once.rid));
  await admin(once);
  await until(() => /admin refused: replayed/.test(b.out()));
  // restart: the phone gets its answer first, then the bridge exits for its launch agent
  const rs = await admin(ph.admin("restart", {}));
  const rr = await until(() => reply(rs));
  assert.equal(rr.status, 200); assert.equal(rr.json.restarting, true);
  assert.equal(await b.exited, S.RESTART_EXIT);
  assert.match(b.out(), /bridge: restarting \(from the phone\)/);
});

test("vectors for the app (tests/fixtures/bridge-admin-vectors.json, read by swift BridgeAdminTests): the signed text, and the settings answer is the board's fixture", () => {
  const v = JSON.parse(readFileSync(new URL("./fixtures/bridge-admin-vectors.json", import.meta.url), "utf8"));
  assert.equal(R.adminSigText(v.sig.pid, v.sig), v.sig.text);
  assert.deepEqual(v.settings, JSON.parse(readFileSync(new URL("../board/test/fixtures/bridgeSettings.json", import.meta.url), "utf8")), "one answer for the board and the app (copy it when board/tools/fixtures.mjs rewrites the board's)");
});
