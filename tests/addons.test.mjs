// tests/addons.test.mjs: add-ons, the pure parts (bridge/addons.mjs, docs/add-ons.md): the manifest check, the
// config file and a change to it, where a setting's value comes from, the folder check, and the loader with the
// fixture add-ons (no bridge): states, the view, a bad add-on contained, a later folder replacing an earlier one.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, writeFileSync, mkdirSync, statSync, chmodSync, cpSync} from "node:fs";
import path from "node:path";
import * as A from "../bridge/addons.mjs";
import {tempDir} from "./helpers/temp.mjs";

const FIXTURES = new URL("./fixtures/addons", import.meta.url).pathname, BAD = new URL("./fixtures/addons-bad", import.meta.url).pathname;
const ok = {id: "write-part", name: "Write part", about: "x", version: "1.0.0", api: 1, routes: ["/v1/parts"], dataDir: "parts", install: ["install.sh", "--json"]};
const err = m => A.addonManifestCheck(m).error || "";

test("the manifest check: a good one comes back with its defaults; each bad field is one sentence", () => {
  const m = A.addonManifestCheck({...ok, extra: 1, settings: [{key: "keep", label: "Clips kept", type: "choice", choices: [0, 50], env: "BRIDGE_TRANSCRIBE_KEEP"}, {key: "loud", label: "Loud", type: "bool"}]}).manifest;
  assert.deepEqual(m, {id: "write-part", name: "Write part", about: "x", version: "1.0.0", api: 1, routes: ["/v1/parts"], dataDir: "parts", install: ["install.sh", "--json"],
    settings: [{key: "keep", label: "Clips kept", help: "", type: "choice", choices: [0, 50], default: 0, env: "BRIDGE_TRANSCRIBE_KEEP"}, {key: "loud", label: "Loud", help: "", type: "bool", default: false}]});
  assert.equal(A.addonManifestCheck({id: "echo", name: "Echo", version: "1", api: 1}).manifest.dataDir, "addons/echo", "its own folder unless it names one");
  assert.match(err({...ok, id: "Write Part"}), /id must be/);
  assert.match(err({...ok, id: "x"}), /id must be/);
  assert.match(err({...ok, name: ""}), /name/);
  assert.match(err({...ok, api: 2}), /needs a newer Roundhouse/);
  assert.match(err({...ok, api: "1"}), /api/);
  assert.match(err({...ok, routes: ["/v1/todos"]}), /one of the bridge's own routes/);
  assert.match(err({...ok, routes: ["/v1/addons"]}), /own routes/);
  assert.match(err({...ok, routes: ["/v2/x"]}), /a route is/);
  assert.match(err({...ok, routes: ["/v1/parts/more"]}), /a route is/);
  assert.match(A.addonManifestCheck(ok, {taken: {"/v1/parts": "other"}}).error, /already belongs to the add-on other/);
  assert.ok(A.addonManifestCheck(ok, {taken: {"/v1/parts": "write-part"}}).manifest, "its own route is not a clash");
  assert.match(err({...ok, dataDir: "../x"}), /dataDir/);
  assert.match(err({...ok, dataDir: "/tmp/x"}), /dataDir/);
  assert.match(err({...ok, install: ["../install.sh"]}), /install: the script is a file/);
  assert.match(err({...ok, install: ["sub/install.sh"]}), /install: the script/);
  assert.match(err({...ok, uninstall: "rm -rf x"}), /uninstall: a list/);
  assert.match(err({...ok, settings: [{key: "on", label: "x", type: "bool"}]}), /key/);
  assert.match(err({...ok, settings: [{key: "a", label: "x", type: "text"}]}), /type is one of/);
  assert.match(err({...ok, settings: [{key: "a", label: "x", type: "choice"}]}), /needs its choices/);
  assert.match(err({...ok, settings: [{key: "a", label: "x", type: "bool", env: "HOME"}]}), /BRIDGE_\*/);
  assert.match(err({...ok, settings: [{key: "a", label: "x", type: "bool", default: 3}]}), /default/);
  assert.match(err({...ok, download: {bytes: "big"}}), /download/);
  assert.match(err([]), /not a JSON object/);
});

test("no core route is free for an add-on: every /v1/<name> the server answers is in CORE_ROUTES", () => {
  const src = readFileSync(new URL("../bridge/server.mjs", import.meta.url), "utf8");
  const used = new Set([...src.matchAll(/["`]\/v1\/([a-z][a-z0-9-]*)/g)].map(m => m[1]));
  const addonRoutes = ["parts", "transcribe", "echo"]; // add-ons' own (built in or the tests' fixture)
  const missing = [...used].filter(n => !A.CORE_ROUTES.includes(n) && !addonRoutes.includes(n));
  assert.deepEqual(missing, [], "add these to CORE_ROUTES in bridge/addons.mjs");
});

test("the config file: missing is empty; a change is checked against the manifest and saved 0600; an env var locks its setting", t => {
  const dir = tempDir(t, "rh-addons-cfg-");
  const m = A.addonManifestCheck(JSON.parse(readFileSync(path.join(FIXTURES, "echo", "addon.json"), "utf8"))).manifest;
  assert.deepEqual(A.addonsConfigLoad(dir), {addons: {}});
  assert.deepEqual(A.addonSettings(m, undefined, {}), {loud: {value: false, locked: false}, keep: {value: 0, locked: false}});
  A.addonsConfigPatch(dir, m, {on: false, loud: true, keep: 50}, {});
  assert.equal(statSync(path.join(dir, "addons.json")).mode & 0o777, 0o600);
  assert.deepEqual(A.addonsConfigLoad(dir), {addons: {echo: {on: false, settings: {loud: true, keep: 50}}}});
  A.addonsConfigPatch(dir, m, {keep: null}, {});
  assert.deepEqual(A.addonsConfigLoad(dir).addons.echo.settings, {loud: true});
  assert.throws(() => A.addonsConfigPatch(dir, m, {keep: 7}, {}), e => e.code === 400 && /not one of 0, 50/.test(e.message));
  assert.throws(() => A.addonsConfigPatch(dir, m, {nope: 1}, {}), e => e.code === 400 && /no setting/.test(e.message));
  assert.throws(() => A.addonsConfigPatch(dir, m, {on: "yes"}, {}), e => e.code === 400);
  assert.throws(() => A.addonsConfigPatch(dir, m, {}, {}), e => e.code === 400);
  assert.throws(() => A.addonsConfigPatch(dir, m, {loud: false}, {BRIDGE_ECHO_LOUD: "1"}), e => e.code === 409 && /BRIDGE_ECHO_LOUD/.test(e.message));
  assert.deepEqual(A.addonSettings(m, {settings: {loud: false}}, {BRIDGE_ECHO_LOUD: "on"}).loud, {value: true, locked: true}, "the env var wins and locks");
  assert.deepEqual(A.addonSettings(m, {settings: {keep: 9}}, {}).keep, {value: 0, locked: false}, "a saved value the manifest no longer allows is the default");
  writeFileSync(path.join(dir, "addons.json"), "{nope");
  assert.deepEqual(A.addonsConfigLoad(dir), {addons: {}});
});

test("a folder the bridge may load code from: absolute, a real folder, ours, not writable by others", t => {
  const dir = tempDir(t, "rh-addons-path-");
  assert.equal(A.addonPathError(dir), "");
  assert.match(A.addonPathError("relative/x"), /absolute/);
  assert.match(A.addonPathError(path.join(dir, "gone")), /no such folder/);
  assert.match(A.addonPathError(dir, 123456), /another user/);
  chmodSync(dir, 0o777);
  assert.match(A.addonPathError(dir), /writable by other users/);
  chmodSync(dir, 0o700);
});

test("the heavy slot: one holder at a time; a release frees it once", () => {
  const h = A.heavySlot();
  assert.equal(h.busy(), null);
  const rel = h.claim("installing Echo");
  assert.equal(h.busy(), "installing Echo");
  assert.equal(h.claim("another"), null);
  rel(); rel();
  assert.equal(h.busy(), null);
  assert.ok(h.claim("another"));
});

const mk = (t, dirs, extra = {}) => { const stateDir = tempDir(t, "rh-addons-load-"); const logs = []; return {stateDir, logs, addons: A.createAddons({dirs, stateDir, log: m => logs.push(m), env: {}, base: {sysOf: id => "sys for " + id}, ...extra})}; };
const call = async (addons, pathname) => { let got = null; const res = {headersSent: false}; const req = {resume() {}}; const answered = await addons.handle(req, res, new URL("http://x" + pathname), {json: (r, code, body) => { got = {code, body}; }}); return {answered, ...got}; };

test("the loader: the fixture add-on is loaded, mounted, listed; off answers 503 with install: true; settings are live", async t => {
  const {addons, stateDir} = mk(t, [{dir: FIXTURES, source: "path"}]);
  await addons.load();
  assert.deepEqual(addons.states(), {echo: "not-installed"});
  assert.deepEqual(await call(addons, "/v1/echo/hi"), {answered: true, code: 200, body: {echo: "hi", api: 1, id: "echo", sys: "sys for echo"}});
  assert.equal((await call(addons, "/v1/echoes")).answered, false, "a prefix is a whole segment");
  assert.equal((await call(addons, "/v1/todos")).answered, false);
  assert.deepEqual(await call(addons, "/v1/echo/none"), {answered: true, code: 404, body: {error: {message: "not found"}}}, "its prefix, but it did not answer");
  const thrown = await call(addons, "/v1/echo/throw");
  assert.deepEqual([thrown.code, thrown.body.error.message], [500, "Echo: echo broke"], "a throw in handle is a 500, not a crash");
  const v = addons.view({editable: true, local: true}).addons[0];
  assert.deepEqual({...v, freeBytes: 1}, {id: "echo", name: "Echo", about: "The tests' add-on: answers what it was sent.", version: "1.0.0", source: "path", state: "not-installed", on: true, loaded: true, routes: ["/v1/echo"],
    download: {bytes: 1000, words: "one small file"}, assets: [{id: "model", label: "Echo model", present: false, bytes: 0}], bytes: 0, freeBytes: 1,
    settings: [{key: "loud", label: "Answer in capitals", help: "The echo comes back in capital letters.", type: "bool", value: false, locked: false}, {key: "keep", label: "Echoes kept", help: "", type: "choice", choices: [0, 50], value: 0, locked: false}],
    actions: [], error: null, dir: path.join(FIXTURES, "echo"), dataDir: path.join(stateDir, "addons", "echo")});
  assert.ok(v.freeBytes > 0);
  assert.equal("dir" in addons.view({}).addons[0], false, "the folder goes only to the Mac's own board and local programs");
  addons.patch("echo", {loud: true});
  assert.equal((await call(addons, "/v1/echo/hi")).body.echo, "HI", "a setting applies at once");
  mkdirSync(path.join(stateDir, "addons", "echo"), {recursive: true}); writeFileSync(path.join(stateDir, "addons", "echo", "model.bin"), "x");
  assert.deepEqual([addons.states().echo, addons.installed("echo"), addons.extra("echo")], ["ready", true, {loud: true}]);
  addons.patch("echo", {on: false});
  assert.deepEqual(await call(addons, "/v1/echo/hi"), {answered: true, code: 503, body: {error: {message: "Echo is not loaded on the Mac (Settings > Add-ons)"}, install: true}});
  assert.deepEqual([addons.states().echo, addons.installed("echo")], ["off", false]);
  assert.throws(() => addons.patch("nope", {on: true}), e => e.code === 404);
});

test("a bad add-on never stops the others: bad JSON, an API too new, a throw in create are each state error with the reason, their routes 503", async t => {
  const {addons, logs} = mk(t, [{dir: FIXTURES, source: "path"}, {dir: BAD, source: "path"}]);
  await addons.load();
  assert.deepEqual(addons.states(), {echo: "not-installed", broken: "error", thrower: "error", "too-new": "error"});
  const by = Object.fromEntries(addons.view({}).addons.map(a => [a.id, a]));
  assert.match(by.broken.error, /addon\.json does not parse/);
  assert.match(by.thrower.error, /did not load: no good/);
  assert.match(by["too-new"].error, /needs a newer Roundhouse/);
  assert.deepEqual([by.thrower.loaded, by.thrower.name], [false, "Thrower"]);
  assert.deepEqual(await call(addons, "/v1/thrower/x"), {answered: true, code: 503, body: {error: {message: "Thrower is not loaded on the Mac (Settings > Add-ons)"}, install: true}});
  assert.equal((await call(addons, "/v1/too-new")).answered, false, "a manifest that failed the check mounts nothing");
  assert.equal((await call(addons, "/v1/echo/a")).code, 200);
  assert.equal(logs.length, 3);
});

test("a later folder with the same id replaces the earlier one; a second add-on may not take a route that is owned; a folder others can write is refused", async t => {
  const dir = tempDir(t, "rh-addons-two-"), second = path.join(dir, "second"), third = path.join(dir, "third"), open = path.join(dir, "open");
  cpSync(path.join(FIXTURES, "echo"), path.join(second, "echo"), {recursive: true});
  writeFileSync(path.join(second, "echo", "addon.json"), readFileSync(path.join(FIXTURES, "echo", "addon.json"), "utf8").replace('"1.0.0"', '"2.0.0"'));
  cpSync(path.join(FIXTURES, "echo"), path.join(third, "echo-two"), {recursive: true});
  writeFileSync(path.join(third, "echo-two", "addon.json"), readFileSync(path.join(FIXTURES, "echo", "addon.json"), "utf8").replace('"id": "echo"', '"id": "echo-two"'));
  cpSync(path.join(FIXTURES, "echo"), path.join(open, "open-one"), {recursive: true});
  writeFileSync(path.join(open, "open-one", "addon.json"), JSON.stringify({id: "open-one", name: "Open", version: "1", api: 1}));
  chmodSync(path.join(open, "open-one"), 0o777);
  const {addons} = mk(t, [{dir: FIXTURES, source: "builtin"}, {dir: second, source: "path"}, {dir: third, source: "path"}, {dir: open, source: "path"}]);
  await addons.load();
  const by = Object.fromEntries(addons.view({}).addons.map(a => [a.id, a]));
  assert.deepEqual([by.echo.version, by.echo.source], ["2.0.0", "path"]);
  assert.match(by["echo-two"].error, /\/v1\/echo already belongs to the add-on echo/);
  assert.match(by["open-one"].error, /writable by other users/);
  chmodSync(path.join(open, "open-one"), 0o700);
});

// ---- what an add-on may say about chats (docs/add-ons.md "Chats")
const CHAT = new URL("./fixtures/addons-chat", import.meta.url).pathname;
const chatBase = notes => ({appId: a => String(a || "chat"), terminal: {row: () => null, mark: (id, p) => notes.push(["mark", id, Object.keys(p).sort().join()]), read: id => notes.push(["read", id])}, notes: {add: (text, from, app, extra) => { notes.push(["note", text, app, extra && extra.kind || null]); return {id: notes.length}; }}});
const DOC_ROW = {id: 7, app: "tuner", text: "<context>\nopen doc: Plan (docs/plan.doc, Local) — page 1\n</context>\n\nmake the title bold"};

test("chatKind: the first add-on that claims a key says how it runs; no add-on, an add-on that is off, and one that throws say nothing", async t => {
  const none = mk(t, [{dir: FIXTURES, source: "path"}]); await none.addons.load();
  assert.equal(none.addons.chatKind("docs/plan.doc"), null, "an add-on with no chatKind");
  assert.deepEqual(none.addons.routeVerdicts(DOC_ROW), []);
  const {addons} = mk(t, [{dir: CHAT, source: "path"}], {base: chatBase([])}); await addons.load();
  assert.deepEqual(addons.states(), {"doc-chat": "ready"});
  assert.deepEqual([addons.chatKind("docs/plan.doc"), addons.chatKind("draft:new"), addons.chatKind("docs/plan.DOC_normal")], [{lean: true}, {lean: true}, {lean: true}]);
  assert.deepEqual([addons.chatKind("general"), addons.chatKind(""), addons.chatKind(undefined), addons.chatKind("Draft:x")], [null, null, null, null]);
  addons.get("doc-chat").inst.chatKind = () => { throw new Error("boom"); };
  assert.equal(addons.chatKind("docs/plan.doc"), null, "a throw is not the chat's failure");
  addons.get("doc-chat").inst.chatKind = () => ({lean: true, sys: "Doc rules."});
  assert.deepEqual(addons.chatKind("x"), {lean: true, sys: "Doc rules."});
  addons.get("doc-chat").inst.chatKind = () => ({lean: "yes", sys: "x"});
  assert.equal(addons.chatKind("x"), null, "lean must be true");
  addons.get("doc-chat").inst.chatKind = () => ({lean: true});
  addons.patch("doc-chat", {on: false});
  assert.equal(addons.chatKind("docs/plan.doc"), null, "off: not asked");
});

test("routeVerdicts: an add-on's verdict is offered only for the rows it names; a head that is not capitals or is the helper's own is dropped; run() hands the row over and its throw is null", async t => {
  const notes = [], {addons} = mk(t, [{dir: CHAT, source: "path"}], {base: chatBase(notes)}); await addons.load();
  const [v] = addons.routeVerdicts(DOC_ROW);
  assert.deepEqual([v.id, v.head, /exactly CHAT/.test(v.sys)], ["doc-chat", "CHAT", true]);
  assert.deepEqual(addons.routeVerdicts({...DOC_ROW, app: "guitar"}), [], "not one of its apps");
  assert.deepEqual(addons.routeVerdicts({...DOC_ROW, text: "no open doc named"}), []);
  assert.equal(v.run(DOC_ROW), "FORWARDED #7 [tuner] to the doc chat for Plan: make the title bold");
  assert.deepEqual(notes, [["note", "→ sent to the chat for Plan", "tuner", null], ["note", "make the title bold", "tuner", "chat"], ["mark", 7, "answered,chat,done,helper,hold"], ["read", 7]]);
  const inst = addons.get("doc-chat").inst, real = inst.routeVerdict;
  for (const head of ["chat", "ANSWER", "NEEDS_AI", "C", "CHAT NOW", 3]) { inst.routeVerdict = r => ({...real(r), head}); assert.deepEqual(addons.routeVerdicts(DOC_ROW), [], String(head)); }
  inst.routeVerdict = () => ({head: "CHAT", sys: "say CHAT", run: () => { throw new Error("boom"); }});
  assert.equal(addons.routeVerdicts(DOC_ROW)[0].run(DOC_ROW), null);
  inst.routeVerdict = () => { throw new Error("boom"); };
  assert.deepEqual(addons.routeVerdicts(DOC_ROW), []);
  inst.routeVerdict = real; addons.patch("doc-chat", {on: false});
  assert.deepEqual(addons.routeVerdicts(DOC_ROW), [], "off: not asked");
});
