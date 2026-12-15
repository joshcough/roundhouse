// tests/addons-bridge.test.mjs: add-ons on a real bridge (bridge/addons.mjs, docs/add-ons.md), with the fixture add-on
// tests/fixtures/addons/echo/: its route is mounted, GET /v1/addons lists it, GET /v1/jobs carries the states, a change
// is taken from the Mac's board and local programs only, off answers 503, and a broken add-on leaves the bridge up.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {addonsBridge, FIXTURES, BAD_FIXTURES} from "./helpers/addons-bridge.mjs";

test("the fixture add-on on a bridge: mounted, listed, in /v1/jobs; changed from the Mac's board or a local program only; off is 503", async t => {
  const b = await addonsBridge(t);
  assert.deepEqual((await b.req("GET", "/v1/echo/hello")).json, {echo: "hello", api: 1, id: "echo", sys: null});
  const jobs = (await b.req("GET", "/v1/jobs")).json;
  assert.deepEqual([jobs.transcribe, jobs.parts, jobs.addons.echo], [false, false, "not-installed"]);
  const plain = (await b.req("GET", "/v1/addons")).json;
  assert.equal(plain.editable, false);
  assert.deepEqual([plain.addons.find(a => a.id === "echo").state, "dir" in plain.addons.find(a => a.id === "echo")], ["not-installed", false]);
  const keyed = (await b.keyed("GET", "/v1/addons")).json;
  assert.equal(keyed.editable, true);
  assert.ok(keyed.addons.find(a => a.id === "echo").dir.endsWith("/echo"), "the Mac's own board sees the folder");
  assert.equal((await b.req("POST", "/v1/addons")).status, 405);
  // a change: not from a page, not from the app's board
  const page = await b.req("POST", "/v1/addons/echo", {"content-type": "application/json", origin: "http://evil.example", "sec-fetch-site": "cross-site"}, {on: false});
  assert.equal(page.status, 403);
  assert.ok([403, 404].includes((await b.app("POST", "/v1/addons/echo", {on: false})).status), "the app's board cannot change an add-on");
  assert.equal((await b.addon("echo")).on, true);
  const set = await b.keyed("POST", "/v1/addons/echo", {loud: true});
  assert.deepEqual([set.status, set.json.addon.settings[0].value], [200, true]);
  assert.equal((await b.req("GET", "/v1/echo/hello")).json.echo, "HELLO");
  assert.equal((await b.keyed("POST", "/v1/addons/echo", {keep: 3})).status, 400);
  assert.equal((await b.keyed("POST", "/v1/addons/nope", {on: true})).status, 404);
  const off = await b.local("POST", "/v1/addons/echo", {on: false});
  assert.deepEqual([off.status, off.json.addon.state], [200, "off"]);
  const gone = await b.req("GET", "/v1/echo/hello");
  assert.deepEqual([gone.status, gone.json.install, gone.json.error.message], [503, true, "Echo is not loaded on the Mac (Settings > Add-ons)"]);
  assert.equal((await b.req("GET", "/v1/jobs")).json.addons.echo, "off");
});

test("a broken add-on leaves the bridge up: state error with the reason, its route 503, the good one still answers; an env var locks a setting", async t => {
  const b = await addonsBridge(t, {dirs: [FIXTURES, BAD_FIXTURES], env: {BRIDGE_ECHO_LOUD: "1"}});
  const list = (await b.keyed("GET", "/v1/addons")).json.addons, by = Object.fromEntries(list.map(a => [a.id, a]));
  assert.deepEqual([by.thrower.state, by.broken.state, by["too-new"].state, by.echo.state], ["error", "error", "error", "not-installed"]);
  assert.match(by.thrower.error, /no good/);
  assert.equal((await b.req("GET", "/v1/thrower")).status, 503);
  assert.equal((await b.req("GET", "/v1/echo/a")).json.echo, "A");
  assert.equal(by.echo.settings[0].locked, true);
  const no = await b.keyed("POST", "/v1/addons/echo", {loud: false});
  assert.deepEqual([no.status, /BRIDGE_ECHO_LOUD/.test(no.json.error.message)], [409, true]);
});

test("Dictation is a built-in add-on: listed, its route mounted, off answers 503 like not installed, and its keep setting is live (BRIDGE_TRANSCRIBE_KEEP locks it)", async t => {
  const b = await addonsBridge(t, {dirs: []});
  const d = await b.addon("dictation", b.keyed);
  assert.deepEqual([d.name, d.source, d.state, d.routes, d.loaded], ["Dictation", "builtin", "not-installed", ["/v1/transcribe"], true]);
  assert.deepEqual(d.assets.map(a => a.id), ["engine", "model", "vad"]);
  assert.deepEqual(d.settings.map(s => [s.key, s.value, s.locked]), [["keep", 0, false]]);
  assert.ok(d.dataDir.endsWith("/state/transcribe"), d.dataDir);
  const H = {"x-nr-app": "chat", "content-type": "application/x-nr-dictation"};
  assert.equal((await b.req("POST", "/v1/transcribe", H)).status, 503);
  assert.equal((await b.keyed("POST", "/v1/addons/dictation", {keep: 50})).json.addon.settings[0].value, 50);
  assert.equal((await b.req("GET", "/v1/status?app=chat")).json.transcribe.keep, 50, "applied without a restart");
  assert.equal((await b.keyed("POST", "/v1/addons/dictation", {on: false})).json.addon.state, "off");
  const off = await b.req("POST", "/v1/transcribe", H);
  assert.deepEqual([off.status, off.json.install], [503, true]);
  const locked = await addonsBridge(t, {dirs: [], env: {BRIDGE_TRANSCRIBE_KEEP: "20"}});
  assert.deepEqual((await locked.addon("dictation")).settings.map(s => [s.value, s.locked]), [[20, true]]);
});

test("Write part is a built-in add-on: listed, its route mounted (installed: false without the model), off answers 503 with install: true", async t => {
  const b = await addonsBridge(t, {dirs: []});
  const w = await b.addon("write-part", b.keyed);
  assert.deepEqual([w.name, w.source, w.state, w.routes, w.download.bytes], ["Write part", "builtin", "not-installed", ["/v1/parts"], 3000000000]);
  assert.ok(w.dataDir.endsWith("/state/parts"), w.dataDir);
  const H = {"x-nr-app": "music"};
  const got = await b.req("GET", "/v1/parts", H);
  assert.deepEqual([got.status, got.json.installed], [200, false]);
  assert.equal((await b.keyed("POST", "/v1/addons/write-part", {on: false})).json.addon.state, "off");
  const off = await b.req("GET", "/v1/parts", H);
  assert.deepEqual([off.status, off.json.install], [503, true]);
  assert.equal((await b.req("GET", "/v1/jobs")).json.parts, false);
});

test("an add-on in <state>/local-addons/ is loaded with no setting at all (this Mac's own, outside the checkout); one in a folder others can write is refused", async t => {
  const {cpSync, mkdirSync, chmodSync} = await import("node:fs");
  const CHAT = new URL("./fixtures/addons-chat/doc-chat", import.meta.url).pathname;
  const plant = state => { for (const [name, mode] of [["doc-chat", 0o755], ["open-door", 0o777]]) { const d = path.join(state, "local-addons", name); mkdirSync(path.dirname(d), {recursive: true}); cpSync(CHAT, d, {recursive: true}); chmodSync(d, mode); } };
  const b = await addonsBridge(t, {dirs: [], before: [plant]});
  const list = (await b.keyed("GET", "/v1/addons")).json.addons, mine = list.find(a => a.id === "doc-chat"), open = list.find(a => a.id === "open-door");
  assert.deepEqual([mine.source, mine.state, mine.loaded, mine.routes, mine.dir], ["path", "ready", true, ["/v1/doc-chat"], path.join(b.state, "local-addons", "doc-chat")]);
  assert.deepEqual([open.state, open.loaded, open.error], ["error", false, "the folder is writable by other users"]);
  assert.equal((await b.local("POST", "/v1/doc-chat", {id: 1})).status, 404, "its route is mounted (no such row)");
});
