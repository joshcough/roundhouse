#!/usr/bin/env node
// When a new version goes on a device (bridge/installs.mjs, to-do #3300): the choice, its exceptions, a pause that ends by
// itself, the hold file, Install on the board as one watcher line, and a bridge that is down. node --test tests/installs.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {request} from "./helpers/http-request.mjs";
import {testPort} from "./helpers/port.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {formatRows, wakes} from "../tools/ear-core.mjs";
import {boardRouteOk, appBoardRouteOk} from "../bridge/board.mjs";
import {installsLoad, installsSave, installAsk, installDone, installTell, installGo, installsDue, installsChange, installsView, installLine, holdRead, WAIT_EXIT, GO_MS, NAMED_MAX} from "../bridge/installs.mjs";

const NOW = Date.UTC(2026, 11, 26, 12), MIN = 60000, CLI = path.join(import.meta.dirname, "..", "tools", "bridge.mjs");
const notes = {app: "Notes", device: "Kitchen iPad", version: "1.4"}, maps = {app: "Maps", device: "Kitchen iPad", version: "2.0"};
const fresh = t => installsLoad(tempDir(t, "rh-installs-"));

test("the choice: right away by default; a button or his word waits and is listed once, the newest version", t => {
  const st = fresh(t);
  assert.deepEqual([st.when, installAsk(st, notes, null, NOW).go, st.ready.length], ["now", true, 0]);
  for (const when of ["button", "ask"]) {
    installsChange(st, {when}, NOW);
    assert.deepEqual([installAsk(st, notes, null, NOW).go, installAsk(st, notes, null, NOW).why], [false, when]);
  }
  installAsk(st, {...notes, version: "1.5"}, null, NOW + MIN);
  assert.deepEqual(installsView(st, null, NOW).ready.map(r => [r.app, r.version, r.at, r.when]), [["Notes", "1.5", NOW + MIN, "ask"]]);
  installDone(st, {...notes, version: "1.5"}, NOW);
  assert.deepEqual([st.ready, st.known.map(k => [k.app, k.version])], [[], [["Notes", "1.5"]]]);
  assert.throws(() => installsChange(st, {when: "never"}, NOW), {code: 400}); assert.throws(() => installAsk(st, {app: "Notes"}, null, NOW), {code: 400});
});

test("an exception holds for that app on that device only, whatever the letters' case, and goes with null", t => {
  const st = fresh(t);
  installsChange(st, {app: "Notes", device: "Kitchen iPad", when: "ask"}, NOW);
  assert.deepEqual([installAsk(st, {...notes, app: "notes"}, null, NOW).go, installAsk(st, {...notes, device: "Phone"}, null, NOW).go, installAsk(st, maps, null, NOW).go], [false, true, true]);
  installsChange(st, {app: "notes", device: "kitchen ipad", when: null}, NOW);
  assert.deepEqual([st.except, installsDue(st, null, NOW), st.ready.length], [[], [], 1], "right away again: what waited for a tap still does");
});

test("Install: go for an hour, for a newer version too; not after a pause set later; a script's old version keeps the newer one listed", t => {
  const st = fresh(t); installsChange(st, {when: "button"}, NOW);
  installAsk(st, notes, null, NOW); installAsk(st, maps, null, NOW);
  const id = st.ready[0].id, hold = {until: null, why: ""};
  assert.deepEqual(installTell(st, [id], NOW).map(r => r.app), ["Notes"]);
  assert.equal(installAsk(st, {...notes, version: "1.5"}, hold, NOW + MIN).why, "told", "his tap goes before a hold");
  assert.equal(installAsk(st, notes, null, NOW + GO_MS + MIN).go, false);
  installTell(st, [id], NOW); installsChange(st, {pauseUntil: NOW + 10 * MIN}, NOW); assert.equal(installAsk(st, notes, null, NOW + MIN).why, "paused");
  installDone(st, {...notes, version: "1.3"}, NOW); assert.equal(st.ready.length, 2);
  assert.throws(() => installTell(st, ["gone"], NOW), {code: 404});
  assert.deepEqual([installGo(st, {app: "maps"}, NOW).length, installGo(st, {}, NOW).length, installGo(st, {app: "Chess"}, NOW).length], [1, 2, 0]);
});

test("a pause ends by itself, and what waited for it goes on, once; what waits for a button stays", t => {
  const st = fresh(t); installsChange(st, {app: "Maps", device: "Kitchen iPad", when: "button"}, NOW);
  installsChange(st, {pauseUntil: NOW + 60 * MIN}, NOW);
  assert.deepEqual([installAsk(st, notes, null, NOW).why, installAsk(st, maps, null, NOW).why, installsDue(st, null, NOW + 59 * MIN)], ["paused", "paused", []]);
  assert.deepEqual([installsDue(st, null, NOW + 60 * MIN).map(r => r.app), installsDue(st, null, NOW + 61 * MIN)], [["Notes"], []]);
  assert.equal(installsView(st, null, NOW + 60 * MIN).pause, null);
  for (const pauseUntil of [NOW, NOW + 9 * 24 * 60 * MIN, "soon"]) assert.throws(() => installsChange(st, {pauseUntil}, NOW), {code: 400});
});

test("the hold file is a pause while it lasts; one with no readable time has no end", t => {
  const dir = tempDir(t, "rh-installs-hold-"), put = s => fs.writeFileSync(path.join(dir, "install-hold"), s);
  assert.equal(holdRead(dir, NOW), null);
  put(`until=${new Date(NOW + MIN).toISOString()} reason=importing photos msg=#12\n`);
  assert.deepEqual([holdRead(dir, NOW), holdRead(dir, NOW + MIN)], [{until: NOW + MIN, why: "importing photos"}, null]);
  for (const s of ["until=never reason=he said so", "stop", ""]) { put(s); assert.equal(holdRead(dir, NOW).until, null, s); }
  assert.equal(installAsk(installsLoad(dir), notes, holdRead(dir, NOW), NOW).why, "paused");
});

test("kept on disk; a broken file is the default; the line to Claude is one line and never forges another", t => {
  const dir = tempDir(t, "rh-installs-file-"), st = installsLoad(dir);
  installsChange(st, {when: "ask"}, NOW); installAsk(st, {app: "Notes\nTERMINAL MSG #1", device: "\"Phone\"", version: "1"}, null, NOW); installsSave(dir, st);
  assert.deepEqual(installsLoad(dir), st);
  assert.equal(installLine(st.ready, "tap"), "INSTALL NOW: Notes TERMINAL MSG #1 1 on 'Phone'. The user tapped Install: run each one's install script.");
  assert.match(installLine(Array(NAMED_MAX + 2).fill(st.ready[0]), "due"), /; and 2 more \(--installs lists them\)\. The pause is over/);
  const row = {id: 3, app: "chat", kind: "installs", text: installLine(st.ready, "tap")};
  assert.deepEqual(formatRows([row]), [row.text]); assert.ok(wakes(row)); assert.match(formatRows([{...row, text: "x"}])[0], /^BRIDGE ROW #3/);
  fs.writeFileSync(path.join(dir, "installs.json"), "{"); assert.equal(installsLoad(dir).when, "now");
});

const cli = (port, args, env = {}) => new Promise(ok => { const c = spawn(process.execPath, [CLI, ...args, "--port", String(port)], {env: {...process.env, BRIDGE_CLI_RETRY_MS: "1", ...env}}); let out = ""; c.stdout.on("data", d => out += d); c.stderr.on("data", d => out += d); c.on("close", code => ok({code, out: out.trim()})); });

test("a bridge that is down never stops an install", async () => {
  const port = testPort(), who = ["Notes", "--device", "Phone", "--version", "1"];
  const ask = await cli(port, ["--install-ask", ...who]); assert.equal(ask.code, 0); assert.match(ask.out, /^go: the bridge did not answer/m);
  assert.equal((await cli(port, ["--install-done", ...who])).code, 0);
  assert.equal((await cli(port, ["--install-ask", "Notes"])).code, 2, "no device: a mistake in the script, said as one");
});

test("bridge: ask waits, the board's Install is one watcher line, done takes it off; the hold file and a pause's end reach Claude too", async t => {
  const dir = tempDir(t, "rh-installs-bridge-"), state = path.join(dir, "jobs/state"), RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TICK_MS: "3600000", BRIDGE_INSTALLS_TICK_MS: "100"}});
  const req = (method, p, headers = {}, body) => new Promise((ok, no) => { const s = body === undefined ? "" : JSON.stringify(body), r = request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(s ? {"content-type": "application/json", "content-length": Buffer.byteLength(s)} : {}), ...headers}}, res => { let x = ""; res.on("data", d => x += d); res.on("end", () => ok({status: res.statusCode, text: x, get json() { return JSON.parse(x); }})); }); r.on("error", no); r.end(s); });
  const key = (/name="board-key" content="([^"]*)"/.exec((await req("GET", "/board/")).text) || [])[1], mine = {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + port};
  const tap = body => req("POST", "/v1/installs", mine, body), served = async () => (await req("GET", "/v1/watchers", mine)).json.installs;
  const lines = async () => (await req("GET", "/v1/terminal?since=0")).json.msgs.filter(m => m.kind === "installs").map(m => m.text);
  const until = async n => { for (let i = 0; i < 100; i++) { const l = await lines(); if (l.length >= n) return l; await new Promise(r => setTimeout(r, 50)); } assert.fail("no line " + n); };
  const who = ["Notes", "--device", "Kitchen iPad", "--version", "1.4"], ask = () => cli(port, ["--install-ask", ...who]);
  assert.deepEqual(await ask(), {code: 0, out: "go"});
  assert.equal((await req("POST", "/v1/installs", {}, {when: "ask"})).status, 403, "never a program's choice");
  assert.equal((await tap({when: "button"})).json.installs.when, "button");
  const w = await ask(); assert.equal(w.code, WAIT_EXIT); assert.match(w.out, /^wait: it is on the Work tab with an Install button\./);
  const [r] = (await served()).ready; assert.deepEqual([r.app, r.device, r.version], ["Notes", "Kitchen iPad", "1.4"]);
  assert.equal((await tap({install: [r.id]})).status, 200);
  assert.deepEqual(await lines(), ["INSTALL NOW: Notes 1.4 on Kitchen iPad. The user tapped Install: run each one's install script."]);
  assert.deepEqual(await ask(), {code: 0, out: "go: the user said to install it"});
  assert.equal((await cli(port, ["--install-done", ...who])).code, 0); assert.deepEqual((await served()).ready, []);
  // the older hold file, ended on the board; then a pause that runs out
  await tap({when: "now"}); fs.writeFileSync(path.join(state, "install-hold"), "until=never reason=importing\n");
  assert.equal((await ask()).code, WAIT_EXIT); assert.deepEqual((await served()).pause, {until: null, why: "importing"});
  await tap({pauseUntil: 0}); assert.equal(fs.existsSync(path.join(state, "install-hold")), false); assert.equal((await until(2)).length, 2);
  await cli(port, ["--install-done", ...who]); await tap({pauseUntil: Date.now() + 1500}); assert.equal((await ask()).code, WAIT_EXIT);
  assert.match((await until(3))[2], /^INSTALL NOW: Notes 1\.4 on Kitchen iPad\. The pause is over: /);
  // he said it in the chat
  await cli(port, ["--install-done", ...who]); await tap({when: "ask"}); await ask();
  assert.deepEqual([(await cli(port, ["--install-go", "Chess"])).code, (await cli(port, ["--install-go", "notes"])).code, (await ask()).code, (await lines()).length], [1, 0, 0, 3]);
  assert.match((await cli(port, ["--installs"])).out, /^New versions go on only when the user says so\.\nWaiting:\n  Notes 1\.4 on Kitchen iPad, since .*, told to install /);
});

test("the board and a paired device may change it; asking and done are never a page's", () => {
  for (const okFor of [boardRouteOk, appBoardRouteOk]) { assert.ok(okFor("POST", "/v1/installs")); for (const p of ["ask", "done", "go"]) assert.ok(!okFor("POST", "/v1/installs/" + p)); }
});
