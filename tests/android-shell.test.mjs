// tests/android-shell.test.mjs — Roundhouse on Android (story #250, docs/android.md). The app is the board in a
// Capacitor shell with no bridge of its own: android/web/shell.js sets globalThis.nrStandalone before the board loads,
// and the board's own Bridge/Link.js (played here on node's WebCrypto, no copy of it) keeps the profiles, scans or
// takes the pairing text, pairs as a browser device through the relay's real Worker code, uses the new profile at once,
// and reaches the bridge only through it.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync, writeFileSync} from "node:fs";
import path from "node:path";
import * as L from "../board/src/Bridge/Link.js";
import {withShell} from "../android/tools/www.mjs";
import {relayServer, bridgeOn, until} from "./helpers/relay-world.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const CODE_ENTRY = new URL("./helpers/fake-code-entry.mjs", import.meta.url).pathname;

// a page's window, as much of it as Link.js's shell reads
function fakeWin({standalone, href = "http://localhost/"} = {}) {
  const events = [], kept = new Map();
  const w = {
    crypto: globalThis.crypto, events, reloads: 0, replaced: [],
    CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o.detail; } },
    dispatchEvent: e => { events.push(e.detail); return true; },
    location: {href, hash: "", reload: () => { w.reloads++; }, replace: u => { w.replaced.push(u); }},
    ...(standalone ? {nrStandalone: standalone} : {}),
  };
  const storage = {getItem: k => kept.has(k) ? kept.get(k) : null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k)};
  return {w, storage, session: {getItem: () => null, setItem: () => {}, removeItem: () => {}}};
}
const shells = w => w.events.filter(e => e && e.kind === "shell");

test("android: with nothing paired the app opens on Settings, shows no This Mac, and its bridge stand-in answers 'not answering'", async () => {
  const {w, storage, session} = fakeWin({standalone: {name: "Android phone", scan: async () => ""}});
  const api = L.installShell({win: w, store: L.memoryStore(), storage, session});
  assert.equal(api.alone, true);
  assert.equal(w.location.hash, "#/settings");
  assert.deepEqual(w.replaced, [], "no ?link redirect in the app");
  await api.shell();
  const sh = shells(w).at(-1);
  assert.equal(sh.alone, true); assert.equal(sh.scan, true); assert.equal(sh.paste, true);
  assert.deepEqual(sh.profiles, []); assert.equal(sh.active, "");
  const a = await api.bridge.postMessage({v: 1, method: "GET", path: "/v1/status", want: "json", body: null, bodyType: null, bodyBase64: false});
  assert.equal(a.status, 0);
});

test("a bad pairing text or an empty scan is a failed shell (the sheet stays open and shows why), not a pairing", async () => {
  const {w, storage, session} = fakeWin({standalone: {name: "Android phone", scan: async () => ""}});
  const api = L.installShell({win: w, store: L.memoryStore(), storage, session});
  api.native.postMessage({v: 1, op: "profile", action: "addRelay", id: "", name: "", url: "", pairing: "not a pairing"});
  const bad = await until(() => shells(w).find(x => x.failed), 5000, "the failed shell");
  assert.match(bad.note, /not a pairing text/); assert.equal(bad.pairing, false); assert.equal(bad.code, "");
  api.native.postMessage({v: 1, op: "profile", action: "addRelay", id: "", name: "", url: "", pairing: ""});
  await until(() => shells(w).filter(x => x.failed).some(x => /Nothing scanned/.test(x.note)), 5000, "the empty scan to fail");
  await api.shell();
  assert.equal(shells(w).at(-1).failed, true);
});

test("a browser keeps its This Mac and its ?link redirect (nothing changed for it)", async () => {
  const {w, storage, session} = fakeWin({});
  const api = L.installShell({win: w, store: L.memoryStore(), storage, session});
  assert.equal(api.alone, false); assert.equal(api.bridge, null);
  await api.shell();
  const sh = shells(w).at(-1);
  assert.equal(sh.alone, undefined); assert.equal(sh.profiles[0].id, "this"); assert.equal(sh.active, "this");
});

test("android: Scan and pair reads the QR code, pairs through the relay with the code typed at the Mac, and the new profile is in use at once", async t => {
  const relay = await relayServer(t);
  const dir = tempDir(t, "rh-android-");
  const codeFile = path.join(dir, "code.txt"), dialogs = path.join(dir, "dialogs.jsonl");
  const b = bridgeOn(t, {dir, relayUrl: relay.url, env: {BRIDGE_MAC_CONFIRM_RUNNER: CODE_ENTRY, FAKE_CODE_FILE: codeFile, FAKE_CONFIRM_LOG: dialogs, BRIDGE_PHONE_POLL_MS: "100"}});
  stopFirst(t, () => b.stop());
  await b.start();
  const origin = "http://127.0.0.1:" + b.port;
  const key = (/name="board-key" content="([^"]*)"/.exec((await b.get("/board/")).text) || [])[1];
  const text = JSON.parse((await b.post("/v1/phone/pair", {}, {"x-board-key": key, "sec-fetch-site": "same-origin", origin})).text).text;

  const store = L.memoryStore();
  let scans = 0;
  const {w, storage, session} = fakeWin({standalone: {name: "Android phone", scan: async () => { scans++; return text; }}});
  const api = L.installShell({win: w, store, storage, session});
  // the board's Save with no pasted text: the shell scans
  api.native.postMessage({v: 1, op: "profile", action: "addRelay", id: "", name: "", url: "", pairing: ""});
  const code = await until(() => { const n = shells(w).map(s => s.note).find(x => /[0-9A-F]{4}-[0-9A-F]{4}/.test(x || "")); return n && /([0-9A-F]{4}-[0-9A-F]{4})/.exec(n)[1]; }, 15000, "the code to type");
  // while it waits: the shell says a pairing is waiting (Add profile is disabled by it) and gives the code to show large
  const waiting = shells(w).filter(x => x.pairing).at(-1);
  assert.equal(waiting.code, code); assert.equal(waiting.failed, false);
  writeFileSync(codeFile, code);
  await until(() => w.reloads > 0, 20000, "the page to reload on the new profile");
  assert.equal(scans, 1);
  const dialog = JSON.parse(readFileSync(dialogs, "utf8").trim().split("\n")[0]);
  assert.match(dialog.text, /The Android app named "Android phone"/);
  const active = JSON.parse(storage.getItem("roundhouse.link.active"));
  assert.equal(active.origin, relay.url);

  // the reloaded page: the live profile, its board calls signed and sealed through the relay
  const again = fakeWin({standalone: {name: "Android phone"}});
  again.storage.setItem("roundhouse.link.active", JSON.stringify(active));
  const api2 = L.installShell({win: again.w, store, storage: again.storage, session: again.session});
  await api2.shell();
  const sh = shells(again.w).at(-1);
  assert.equal(sh.active, active.id); assert.equal(sh.profiles.length, 1); assert.equal(sh.scan, false, "no camera, no scan");
  const call = (method, p, body = null) => api2.bridge.postMessage({v: 1, method, path: p, want: "json", body, bodyType: body ? "application/json" : null, bodyBase64: false});
  assert.equal((await call("GET", "/v1/status")).status, 200);
  assert.equal((await call("POST", "/v1/terminal", JSON.stringify({text: "hello from Android"}))).status, 200);
  const thread = JSON.parse((await call("GET", "/v1/board/thread")).body);
  const row = thread.rows.find(r => r.text === "hello from Android");
  assert.ok(row); assert.equal(row.origin, "Android");
  // what the app may not do, it may not do here either: the route check refuses it on the device
  assert.equal((await call("POST", "/v1/bridge/restart", "{}")).status, 403);
});

test("android/tools/www.mjs puts the app's script before the board's, once", () => {
  const page = '<head>\n<script type="module" src="notify.js"></script>\n<script type="module" src="board.js"></script>\n</head>';
  const out = withShell(page);
  assert.ok(out.indexOf('src="shell.js"') < out.indexOf('src="notify.js"'));
  assert.equal(withShell(out), out);
  assert.throws(() => withShell("<head></head>"), /no notify.js/);
  const board = readFileSync(new URL("../board/static/index.html", import.meta.url), "utf8");
  assert.match(withShell(board), /<script src="shell.js"><\/script>\n<script type="module" src="notify.js">/);
});

test("android/web/shell.js: names the device and offers the camera only when the Scanner plugin is there", () => {
  const src = readFileSync(new URL("../android/web/shell.js", import.meta.url), "utf8");
  const run = (plugins, width) => {
    const win = {Capacitor: {Plugins: plugins}, screen: {width, height: 2000}, document: {documentElement: {classList: {add: () => {}}}, hidden: false, addEventListener: () => {}}, setTimeout: () => 0, setInterval: () => 0, localStorage: {getItem: () => null, setItem: () => {}}, location: {}};
    win.window = win;
    vm.runInNewContext(src, win);
    return win.nrStandalone;
  };
  const phone = run({Scanner: {scan: async () => ({text: "x"})}}, 1080 / 2.625);
  assert.equal(phone.name, "Android phone"); assert.equal(typeof phone.scan, "function");
  const tablet = run({}, 1600 / 2);
  assert.equal(tablet.name, "Android tablet"); assert.equal(tablet.scan, undefined);
});

test("a relay socket that stopped answering its ping is found dead on the next call, even when the page's timers run late", () => {
  const socks = [];
  class FakeWS { constructor(url) { this.url = url; this.readyState = 1; this.sent = []; socks.push(this); } send(m) { this.sent.push(m); } close() { this.readyState = 3; if (this.onclose) this.onclose(); } }
  let clock = 1000000;
  const tr = L.transport("https://relay.example", {WebSocketImpl: FakeWS, clock: () => clock});
  let closed = 0;
  const l = tr.listen("rh-topic", "0", {onMessage: () => {}, onClose: () => { closed++; }});
  const ws = socks[0], t0 = clock, E = L.PING_EVERY_MS, D = L.PING_DEAD_MS;
  try {
    assert.equal(l.alive(t0), true);
    assert.equal(l.alive(t0 + E), true, "a ping is due: sent now");
    assert.deepEqual(ws.sent, ["ping"]);
    clock = t0 + E + 50; ws.onmessage({data: "pong"}); // the relay answered, after that ping
    assert.equal(l.alive(t0 + E + D + 1), true, "heard since the ping: alive");
    assert.equal(l.alive(t0 + 3 * E), true, "the next ping is due: sent");
    assert.equal(ws.sent.length, 2);
    assert.equal(l.alive(t0 + 3 * E + D - 1), true, "not yet past the wait for its pong");
    assert.equal(l.alive(t0 + 3 * E + D + 1), false, "no pong to that ping: dead");
  } finally {
    l.cancel();
  }
  assert.equal(ws.readyState, 3, "cancel closes the socket"); assert.equal(closed, 0, "and does not report it as lost");
});

// to-do #1389: Close on the sheet while a pairing waits stops that pairing (it does not wait out its 5 minutes), and a
// pairing started on a page whose CSP must change survives the reload to /board/?link=<origin> with its words.
test("cancelPair ends a waiting pairing at once and the shell says so (not as a failure)", async t => {
  const relay = await relayServer(t);
  const dir = tempDir(t, "rh-cancel-");
  const b = bridgeOn(t, {dir, relayUrl: relay.url, env: {BRIDGE_PHONE_POLL_MS: "100"}});
  stopFirst(t, () => b.stop());
  await b.start();
  const origin = "http://127.0.0.1:" + b.port;
  const key = (/name="board-key" content="([^"]*)"/.exec((await b.get("/board/")).text) || [])[1];
  const text = JSON.parse((await b.post("/v1/phone/pair", {}, {"x-board-key": key, "sec-fetch-site": "same-origin", origin})).text).text;
  const {w, storage, session} = fakeWin({standalone: {name: "Android phone", scan: async () => text}});
  const store = L.memoryStore();
  const api = L.installShell({win: w, store, storage, session});
  api.native.postMessage({v: 1, op: "profile", action: "addRelay", id: "", name: "", url: "", pairing: ""});
  await until(() => shells(w).find(x => x.pairing && x.code), 15000, "a waiting pairing");
  const t0 = Date.now();
  api.native.postMessage({v: 1, op: "profile", action: "cancelPair", id: "", name: "", url: "", pairing: ""});
  const done = await until(() => shells(w).filter(x => !x.pairing && /Pairing stopped/.test(x.note)).at(-1), 5000, "the pairing to stop");
  assert.ok(Date.now() - t0 < 4000, "within seconds, not 5 minutes");
  assert.equal(done.failed, false); assert.equal(done.code, "");
  assert.deepEqual(await store.all(), [], "nothing was kept");
  // a new pairing may start at once
  api.native.postMessage({v: 1, op: "profile", action: "addRelay", id: "", name: "", url: "", pairing: ""});
  await until(() => shells(w).filter(x => x.pairing && x.code).length > 1, 15000, "a second pairing");
  api.native.postMessage({v: 1, op: "profile", action: "cancelPair", id: "", name: "", url: "", pairing: ""});
  await until(() => shells(w).at(-1).pairing === false, 5000, "the second stop");
});

test("a page reload mid-pairing restores the name, address and pairing text, once, and pairing goes on", async t => {
  const relay = await relayServer(t);
  const dir = tempDir(t, "rh-reload-");
  const b = bridgeOn(t, {dir, relayUrl: relay.url, env: {BRIDGE_PHONE_POLL_MS: "100"}});
  stopFirst(t, () => b.stop());
  await b.start();
  const origin = "http://127.0.0.1:" + b.port;
  const key = (/name="board-key" content="([^"]*)"/.exec((await b.get("/board/")).text) || [])[1];
  const text = JSON.parse((await b.post("/v1/phone/pair", {}, {"x-board-key": key, "sec-fetch-site": "same-origin", origin})).text).text;
  const kept = new Map();
  const session = {getItem: k => kept.has(k) ? kept.get(k) : null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k)};
  // the first page (plain /board/): Pair reloads at /board/?link=<relay origin> and keeps the form's words in the tab
  const one = fakeWin({href: origin + "/board/"});
  const api1 = L.installShell({win: one.w, store: L.memoryStore(), storage: one.storage, session});
  api1.native.postMessage({v: 1, op: "profile", action: "addRelay", id: "", name: "Home", url: "http://example.test:9", pairing: text});
  await until(() => one.w.replaced.length, 5000, "the reload to the relay's page");
  assert.match(one.w.replaced[0], /^\/board\/\?link=/);
  // the reloaded page: same tab storage, ?link set
  const two = fakeWin({href: origin + one.w.replaced[0]});
  const store = L.memoryStore();
  const api2 = L.installShell({win: two.w, store, storage: two.storage, session});
  assert.equal(api2.redirecting, undefined, "no second redirect");
  await until(() => shells(two.w).find(x => x.pairing), 15000, "the pairing goes on after the reload");
  const sh = shells(two.w).find(x => x.pairing);
  assert.deepEqual(sh.resume, {name: "Home", url: "http://example.test:9", pairing: text}, "the form's words come back");
  assert.equal(JSON.parse(kept.get("roundhouse.link.pending")).waiting, true, "kept while it waits, marked as waiting");
  // stopping it there works too
  api2.native.postMessage({v: 1, op: "profile", action: "cancelPair", id: "", name: "", url: "", pairing: ""});
  await until(() => shells(two.w).at(-1).pairing === false && /Pairing stopped/.test(shells(two.w).at(-1).note), 5000, "the stop");
  await until(() => kept.size === 0, 5000, "the stop to clear the kept words");
  // a user's reload while it waits: the page cannot carry the pairing on, so the words come back and it says so
  await api2.shell();
  const four = fakeWin({href: origin + one.w.replaced[0]});
  kept.set("roundhouse.link.pending", JSON.stringify({at: Date.now(), origin: relay.url, kind: "relay", name: "Home", url: "", pairing: text, waiting: true}));
  const api4 = L.installShell({win: four.w, store, storage: four.storage, session});
  const stale = await until(() => shells(four.w).find(x => x.failed), 5000, "the stopped-by-reload line");
  assert.match(stale.note, /stopped when the page reloaded/); assert.equal(stale.pairing, false);
  assert.deepEqual(stale.resume, {name: "Home", url: "", pairing: text}); assert.equal(kept.size, 0);
  // a third load of the page does not bring them back
  const three = fakeWin({href: origin + one.w.replaced[0]});
  const api3 = L.installShell({win: three.w, store, storage: three.storage, session});
  assert.equal(api3.redirecting, true, "no pending words: the page goes back to its own bridge, with no form to restore");
  assert.equal(shells(three.w).find(x => x.resume), undefined);
});
