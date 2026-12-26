// tests/addons-install.test.mjs: an add-on's install, update, uninstall and check as background jobs
// (bridge/addon-jobs.mjs, docs/add-ons.md "Installing"), with the fixture add-on and its fake installer
// (tests/helpers/fake-addon-install.mjs). First without a bridge (progress, the result, cancel, the limits), then on a
// real bridge (the routes, the Work row, and who may start an install).
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, writeFileSync, mkdirSync, existsSync, statSync} from "node:fs";
import path from "node:path";
import {createAddons} from "../bridge/addons.mjs";
import {createAddonJobs, addonLine, sizeWords, jobRowLabel, INTERRUPTED, ADDONS_STATE_FILE} from "../bridge/addon-jobs.mjs";
import {addonsBridge, FIXTURES, until, sleep} from "./helpers/addons-bridge.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function mk(t, opts = {}) {
  const stateDir = tempDir(t, "rh-addons-jobs-"), dataDir = path.join(stateDir, "addons", "echo"), events = [];
  mkdirSync(dataDir, {recursive: true});
  const addons = createAddons({dirs: [{dir: FIXTURES, source: "path"}], stateDir, env: {}});
  await addons.load();
  const jobs = createAddonJobs({addons, stateDir, agentEvent: e => events.push(e), noTaskpolicy: true, env: {PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, BRIDGE_TOKEN: "secret"}, ...opts});
  stopFirst(t, async () => { jobs.shutdown(); await until(() => !jobs.running(), 5000).catch(() => {}); });
  const echo = () => addons.view({editable: true}).addons.find(a => a.id === "echo");
  const mode = m => writeFileSync(path.join(dataDir, "test-mode"), m);
  const ended = () => until(() => !jobs.running() && echo().last);
  return {stateDir, dataDir, events, addons, jobs, echo, mode, ended};
}

test("the words: an ADDON line, a size, the Work row's label", () => {
  assert.deepEqual(addonLine('ADDON {"step": "Downloading the note model", "pct": 0.42}'), {step: "Downloading the note model", pct: 0.42});
  assert.deepEqual(addonLine('ADDON {"done": true}'), {done: true});
  assert.deepEqual(addonLine('ADDON {"error": "no network"}'), {error: "no network"});
  assert.deepEqual(addonLine('ADDON {"pct": 7}'), {pct: 1});
  for (const l of ["ADDON nope", "addon {}", " ADDON {\"done\": true}", "ADDON []", "ADDON {}", "Downloading…"]) assert.equal(addonLine(l), null, l);
  assert.deepEqual([3e9, 1.24e9, 1.6e10, 5.5e8, 1000, 0].map(sizeWords), ["3 GB", "1.2 GB", "16 GB", "550 MB", "1 KB", "0 KB"]);
  assert.equal(jobRowLabel("Write part", {action: "install", step: "Downloading the note model", pct: 0.42}), "Installing Write part: downloading the note model, 42%");
  assert.equal(jobRowLabel("Echo", {action: "uninstall", step: "", pct: null}), "Removing Echo");
});

test("an install: progress reaches the list and the Work row, the result is kept, installed.json is written, the sizes are measured; then update, check, uninstall", async t => {
  const x = await mk(t);
  assert.deepEqual([x.echo().state, x.echo().actions], ["not-installed", ["install"]]);
  x.mode("held");
  const job = x.jobs.start("echo", "install");
  assert.deepEqual([job.action, job.status], ["install", "running"]);
  assert.deepEqual([x.echo().state, x.echo().actions], ["installing", ["cancel"]]);
  await until(() => x.echo().job && x.echo().job.pct === 0.25);
  assert.equal(x.echo().job.step, "Downloading the model");
  writeFileSync(path.join(x.dataDir, "go"), "");
  await x.ended();
  const e = x.echo();
  assert.deepEqual([e.state, e.last.action, e.last.status, e.last.log, e.actions, "job" in e], ["ready", "install", "done", ["a plain line of output"], ["check", "uninstall"], false]);
  assert.deepEqual(x.events.map(v => v.event + (v.state ? ":" + v.state : "")), ["start", "status", "status", "status", "done:done"]);
  assert.deepEqual([x.events[0].id, x.events[0].label, x.events[1].text, x.events[3].text], ["addon-echo", "Installing Echo", "Installing Echo: downloading the model, 25%", "Installing Echo: trying it once"]);
  assert.equal(JSON.parse(readFileSync(path.join(x.dataDir, "installed.json"), "utf8")).installVersion, "1");
  const log = path.join(x.dataDir, "install.log");
  assert.equal(statSync(log).mode & 0o777, 0o600);
  assert.match(readFileSync(log, "utf8"), /== install .*\nADDON \{"step":"Downloading the model","pct":0.25\}\na plain line of output\n/);
  const ran = JSON.parse(readFileSync(path.join(x.dataDir, "last-run.json"), "utf8"));
  assert.deepEqual([ran.args, ran.state, ran.id, ran.cwd.endsWith("/fixtures/addons/echo")], [["--json"], x.stateDir, "echo", true]);
  assert.deepEqual(ran.env.filter(k => !k.startsWith("__")), ["ADDON_DATA_DIR", "ADDON_ID", "BRIDGE_STATE_DIR", "HOME", "PATH", "TMPDIR"].filter(k => k !== "TMPDIR" || process.env.TMPDIR), "a minimal env: never the bridge's token");
  await until(() => x.echo().bytes >= 2048);
  assert.ok(x.echo().assets[0].bytes >= 2048);
  // an older install than the manifest's installVersion: state update
  writeFileSync(path.join(x.dataDir, "installed.json"), JSON.stringify({installVersion: "0"}));
  assert.deepEqual([x.echo().state, x.echo().actions], ["update", ["update", "check", "uninstall"]]);
  x.jobs.start("echo", "update"); await until(() => x.echo().state === "ready");
  assert.deepEqual(JSON.parse(readFileSync(path.join(x.dataDir, "last-run.json"), "utf8")).args, ["--json", "--update"]);
  x.jobs.start("echo", "check"); await until(() => x.echo().last.action === "check" && !x.jobs.running());
  assert.deepEqual([x.echo().last.status, x.echo().last.log], ["done", ["echo: OK"]]);
  // uninstall: the installer's files go, the add-on's own data stays unless asked
  writeFileSync(path.join(x.dataDir, "data.txt"), "mine");
  x.jobs.start("echo", "uninstall"); await until(() => x.echo().state === "not-installed" && !x.jobs.running());
  assert.deepEqual([existsSync(path.join(x.dataDir, "model.bin")), existsSync(path.join(x.dataDir, "data.txt")), existsSync(path.join(x.dataDir, "installed.json"))], [false, true, false]);
  x.jobs.start("echo", "uninstall", {data: true}); await until(() => !existsSync(path.join(x.dataDir, "data.txt")));
  await until(() => !x.jobs.running());
});

test("one job at a time; cancel kills the whole process group and frees the heavy slot", async t => {
  const x = await mk(t, {killAfterMs: 300});
  x.mode("hang");
  x.jobs.start("echo", "install");
  assert.equal(x.addons.heavy.busy(), "installing Echo");
  assert.throws(() => x.jobs.start("echo", "install"), e => e.code === 409 && /installing already/.test(e.message));
  assert.throws(() => x.jobs.start("echo", "check"), e => e.code === 409);
  const pid = +await until(() => existsSync(path.join(x.dataDir, "pid")) && readFileSync(path.join(x.dataDir, "pid"), "utf8"));
  const child = +readFileSync(path.join(x.dataDir, "child-pid"), "utf8");
  assert.ok(alive(pid) && alive(child));
  assert.throws(() => x.jobs.cancel("nope"), e => e.code === 404);
  x.jobs.cancel("echo");
  await x.ended();
  await until(() => !alive(pid) && !alive(child));
  assert.deepEqual([x.echo().last.status, x.echo().state, x.addons.heavy.busy()], ["cancelled", "not-installed", null]);
  assert.equal(x.events.at(-1).state, "stopped");
  assert.equal(existsSync(path.join(x.dataDir, "installed.json")), false);
});

test("a failed install says why: the script's own error line, or its last line and exit code; no output for too long ends it", async t => {
  // the two that fail by themselves run with the usual quiet limit: on a loaded Mac a script can take longer than a
  // short one just to start, and would be ended for its silence instead
  let x = await mk(t, {killAfterMs: 200});
  x.mode("fail"); x.jobs.start("echo", "install"); await x.ended();
  assert.deepEqual([x.echo().last.status, x.echo().last.error, x.echo().last.log, x.echo().state], ["error", "boom: the download broke (exit 3)", ["starting", "boom: the download broke"], "not-installed"]);
  assert.deepEqual(x.events.slice(-2).map(e => e.text || e.state), ["boom: the download broke (exit 3)", "failed"]);
  x.mode("error"); x.jobs.start("echo", "install"); await until(() => x.echo().last.error === "no network" && !x.jobs.running());
  x = await mk(t, {quietMs: 400, killAfterMs: 200});
  x.mode("silent"); x.jobs.start("echo", "install");
  // the pid the job itself saved when it started the script, not the file the script writes: on a loaded Mac the
  // script can be ended for its silence before it has got as far as writing one
  const pid = JSON.parse(readFileSync(path.join(x.stateDir, ADDONS_STATE_FILE), "utf8")).job.pid;
  assert.ok(pid > 1 && alive(pid));
  await until(() => /no output for 1 minute: stopped/.test((x.echo().last || {}).error || "") && !x.jobs.running());
  await until(() => !alive(pid));
});

test("refused before it starts: too little disk, an unknown add-on, an add-on that did not load; a job a previous bridge left is marked interrupted", async t => {
  const x = await mk(t, {freeBytes: () => 0});
  assert.throws(() => x.jobs.start("echo", "install"), e => e.code === 409 && e.message === "needs 1 KB free; this Mac has 0 KB");
  assert.throws(() => x.jobs.start("nope", "install"), e => e.code === 404);
  assert.throws(() => x.jobs.start("echo", "format"), e => e.code === 404);
  assert.equal(x.jobs.running(), null);
  writeFileSync(path.join(x.stateDir, ADDONS_STATE_FILE), JSON.stringify({job: {id: "echo", action: "install", pid: 999999, script: "/nowhere/install.mjs", started: 1}, last: {}, sizes: {}}));
  x.jobs.startup();
  assert.deepEqual([x.echo().last.status, x.echo().last.error, x.echo().state], ["error", INTERRUPTED, "not-installed"]);
  assert.deepEqual(x.events.at(-1), {id: "addon-echo", event: "done", state: "failed"});
});

// ================================================================ on a bridge
test("on a bridge: the Mac's board starts an install, the list and the Work row show it, a second is 409, cancel stops it; a restart marks a running one interrupted", async t => {
  const dir = tempDir(t, "rh-addons-ib-");
  const b = await addonsBridge(t, {dir});
  const start = await b.keyed("POST", "/v1/addons/echo/install", {});
  assert.deepEqual([start.status, start.json.job.action, start.json.addon.state], [200, "install", "installing"]);
  await until(async () => (await b.addon("echo")).state === "ready");
  const e = await b.addon("echo", b.keyed);
  assert.deepEqual([e.last.status, e.actions], ["done", ["check", "uninstall"]]);
  const row = (await b.req("GET", "/v1/agents")).json.agents.find(a => a.id === "addon-echo");
  assert.ok(row, "a Work row for the job");
  assert.equal((await b.req("GET", "/v1/jobs")).json.addons.echo, "ready");
  // hang, a second job, cancel
  writeFileSync(path.join(b.state, "addons", "echo", "test-mode"), "hang");
  assert.equal((await b.local("POST", "/v1/addons/echo/update", {})).status, 200);
  assert.equal((await b.keyed("POST", "/v1/addons/echo/check", {})).status, 409);
  assert.equal((await b.req("GET", "/v1/jobs")).json.addons.echo, "installing");
  const gone = await b.keyed("DELETE", "/v1/addons/echo/job");
  assert.deepEqual([gone.status, gone.json], [200, {ok: true}]);
  await until(async () => (await b.addon("echo")).last.status === "cancelled");
  assert.equal((await b.keyed("DELETE", "/v1/addons/echo/job")).status, 404);
  assert.equal((await b.keyed("POST", "/v1/addons/echo/cancel", {})).status, 404, "the same cancel as a POST (what the board sends)");
  assert.equal((await b.local("POST", "/v1/addons/echo/format", {})).status, 405);
  // a job running when the bridge goes: the next bridge says interrupted
  assert.equal((await b.keyed("POST", "/v1/addons/echo/update", {})).status, 200);
  const pid = +await until(() => { try { return readFileSync(path.join(b.state, "addons", "echo", "pid"), "utf8"); } catch { return ""; } });
  b.child.kill("SIGTERM");
  await until(() => b.child.exitCode !== null || b.child.signalCode !== null);
  await until(() => !alive(pid));
  const b2 = await addonsBridge(t, {dir});
  assert.deepEqual([(await b2.addon("echo")).last.error, (await b2.addon("echo")).state], [INTERRUPTED, "ready"]);
});

test("who may start an install: the Mac's board, a local program, and a device that carries the bridge's token (install only); never a page without it, the app's board, or any caller when the bridge has no token", async t => {
  const b = await addonsBridge(t, {args: ["--token", "sesame"], web: "open", env: {BRIDGE_ADDONS_FREE_BYTES: "0"}}); // no disk: an allowed start answers 409, a refused one 401 / 403
  const page = {origin: "http://music.example", "sec-fetch-site": "cross-site", "content-type": "application/json", "x-nr-app": "music"};
  const withToken = {...page, authorization: "Bearer sesame"};
  assert.equal((await b.req("POST", "/v1/addons/echo/install", page, {})).status, 401, "no token: not let in at all");
  assert.equal((await b.req("POST", "/v1/addons/echo/install", {...page, authorization: "Bearer wrong"}, {})).status, 401);
  const ok = await b.req("POST", "/v1/addons/echo/install", withToken, {});
  assert.deepEqual([ok.status, ok.json.error.message], [409, "needs 1 KB free; this Mac has 0 KB"], "allowed: it got as far as the disk check");
  for (const [method, p] of [["POST", "/v1/addons/echo/update"], ["POST", "/v1/addons/echo/uninstall"], ["POST", "/v1/addons/echo/check"], ["POST", "/v1/addons/echo"], ["POST", "/v1/addons/echo/cancel"], ["DELETE", "/v1/addons/echo/job"]])
    assert.equal((await b.req(method, p, withToken, method === "POST" ? {on: false} : undefined)).status, 403, method + " " + p + " is the Mac's own");
  const list = (await b.req("GET", "/v1/addons", withToken)).json;
  assert.deepEqual([list.editable, list.addons.find(a => a.id === "echo").actions, "dir" in list.addons[0]], [false, ["install"], false]);
  assert.ok([401, 403, 404].includes((await b.app("POST", "/v1/addons/echo/install", {})).status), "the app's board");
  // a bridge with no token: nobody but the Mac itself
  const open = await addonsBridge(t, {web: "open", env: {BRIDGE_ADDONS_FREE_BYTES: "0"}});
  assert.equal((await open.req("POST", "/v1/addons/echo/install", withToken, {})).status, 403);
  assert.equal((await open.req("POST", "/v1/addons/echo/install", page, {})).status, 403);
  assert.deepEqual((await open.req("GET", "/v1/addons", page)).json.addons.find(a => a.id === "echo").actions, []);
  assert.equal((await open.local("POST", "/v1/addons/echo/install", {})).status, 409, "a program on this Mac");
  assert.equal((await open.keyed("POST", "/v1/addons/echo/install", {})).status, 409, "the Mac's board");
});

// ================================================================ the real installers (no network, no model)
const {spawnSync} = await import("node:child_process");
const ROOT = new URL("..", import.meta.url).pathname;
const sh = (script, args, env) => spawnSync(path.join(ROOT, script), args, {encoding: "utf8", env: {PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: env.HOME, ...env}});
const mac = process.platform === "darwin" ? {} : {skip: "the installers are macOS shell scripts"};

test("Write part's installer: --remove takes away its own install and leaves a linked setup, the takes stay unless --data; --check names the fix; the old path still runs it", mac, t => {
  const dir = tempDir(t, "rh-parts-inst-"), parts = path.join(dir, "state", "parts"), linked = path.join(dir, "elsewhere");
  const env = {HOME: dir, BRIDGE_STATE_DIR: path.join(dir, "state")};
  for (const d of ["venv/bin", "anticipation", "weights/music-medium-800k", "20261204-141502-a1b2"]) mkdirSync(path.join(parts, d), {recursive: true});
  writeFileSync(path.join(parts, "engine.json"), JSON.stringify({py: path.join(parts, "venv/bin/python"), repo: path.join(parts, "anticipation"), weights: path.join(parts, "weights/music-medium-800k")}));
  const own = sh("bridge/addons/write-part/install.sh", ["--json", "--remove"], env);
  assert.equal(own.status, 0, own.stderr);
  assert.deepEqual(own.stdout.split("\n").filter(l => l.startsWith("ADDON ")).map(l => JSON.parse(l.slice(6))), [{step: "Removing the note model"}, {done: true}]);
  assert.deepEqual(["venv", "anticipation", "weights", "engine.json", "20261204-141502-a1b2"].map(n => existsSync(path.join(parts, n))), [false, false, false, false, true]);
  // a linked setup: only engine.json goes
  for (const d of ["venv/bin", "anticipation", "weights"]) mkdirSync(path.join(linked, d), {recursive: true});
  writeFileSync(path.join(parts, "engine.json"), JSON.stringify({py: path.join(linked, "venv/bin/python"), repo: path.join(linked, "anticipation"), weights: path.join(linked, "weights")}));
  const link = sh("bridge/addons/write-part/install.sh", ["--remove", "--data"], env);
  assert.equal(link.status, 0, link.stderr);
  assert.match(link.stdout, /the linked setup at .*elsewhere was left as it is/);
  assert.deepEqual([existsSync(path.join(linked, "venv/bin")), existsSync(path.join(parts, "engine.json")), existsSync(path.join(parts, "20261204-141502-a1b2"))], [true, false, false]);
  const check = sh("bridge/parts/install.sh", ["--check"], env);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /no .*engine\.json — run bridge\/parts\/install\.sh/);
  assert.equal(sh("bridge/addons/write-part/install.sh", ["--nope"], env).status, 2);
  // the bridge's job names the data folder: ADDON_DATA_DIR wins
  const other = path.join(dir, "other-parts"); mkdirSync(path.join(other, "venv"), {recursive: true});
  assert.equal(sh("bridge/addons/write-part/install.sh", ["--json", "--remove"], {...env, ADDON_DATA_DIR: other}).status, 0);
  assert.equal(existsSync(path.join(other, "venv")), false);
});

test("Dictation's installer: --remove deletes the model files and keeps words.txt and clips unless --data; --check names the fix; the old path still runs it", mac, t => {
  const dir = tempDir(t, "rh-tr-inst-"), tr = path.join(dir, "state", "transcribe");
  const env = {HOME: dir, BRIDGE_STATE_DIR: path.join(dir, "state")};
  mkdirSync(path.join(tr, "clips"), {recursive: true});
  for (const f of ["ggml-large-v3-turbo.bin", "ggml-silero-v5.1.2.bin", "ggml-large-v3-turbo.bin.part", "words.txt"]) writeFileSync(path.join(tr, f), "x");
  const r = sh("bridge/addons/dictation/install.sh", ["--json", "--remove"], env);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split("\n").filter(l => l.startsWith("ADDON ")).map(l => JSON.parse(l.slice(6))), [{step: "Removing the speech model"}, {done: true}]);
  assert.deepEqual(["ggml-large-v3-turbo.bin", "ggml-silero-v5.1.2.bin", "ggml-large-v3-turbo.bin.part", "words.txt", "clips"].map(n => existsSync(path.join(tr, n))), [false, false, false, true, true]);
  assert.equal(sh("bridge/addons/dictation/install.sh", ["--remove", "--data"], env).status, 0);
  assert.deepEqual(["words.txt", "clips"].map(n => existsSync(path.join(tr, n))), [false, false]);
  const check = sh("bridge/transcribe/install.sh", ["--check"], env);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /fix: bridge\/transcribe\/install\.sh/);
  assert.equal(sh("bridge/addons/dictation/install.sh", ["--nope"], env).status, 2);
});

test("the built-in add-ons name their installer's scripts, and the scripts are there and executable", () => {
  for (const id of ["dictation", "write-part"]) {
    const m = JSON.parse(readFileSync(path.join(ROOT, "bridge/addons", id, "addon.json"), "utf8"));
    for (const a of ["install", "update", "uninstall", "check"]) { assert.equal(m[a][0], "install.sh", id + " " + a); assert.ok(statSync(path.join(ROOT, "bridge/addons", id, m[a][0])).mode & 0o100, id + ": install.sh is executable"); }
    assert.ok(m.installVersion && m.download.bytes > 0, id);
  }
});

// ================================================================ the contract with the board
// tests/contract/addons.json: GET /v1/addons as this code serves it, one page per state, plus the size words. The
// board's spec (board/test/Test/AddonsSpec.purs) decodes the same file, so the two cannot drift.
// ADDONS_CONTRACT_WRITE=1 node --test tests/addons-install.test.mjs rewrites it.
test("the contract: tests/contract/addons.json is what GET /v1/addons serves in each state", async t => {
  const file = new URL("./contract/addons.json", import.meta.url).pathname;
  const x = await mk(t, {killAfterMs: 200});
  const norm = v => JSON.parse(JSON.stringify(v), (k, val) => k === "freeBytes" ? 212000000000 : k === "started" || k === "ended" ? 1797350000000 : (k === "bytes" && val > 0 && val < 1e6) ? 4096 : val);
  const page = (opts = {editable: true}) => norm(x.addons.view(opts));
  const pages = {};
  pages.notInstalled = page();
  x.mode("hang"); x.jobs.start("echo", "install");
  await until(() => x.echo().job && x.echo().job.pct === 0.25);
  pages.installing = page();
  x.jobs.cancel("echo"); await x.ended(); await until(() => x.echo().last.status === "cancelled");
  pages.cancelled = page();
  x.mode("fail"); x.jobs.start("echo", "install"); await until(() => x.echo().last.status === "error" && !x.jobs.running());
  pages.failed = page();
  x.mode("ok"); x.jobs.start("echo", "install"); await until(() => x.echo().state === "ready" && x.echo().bytes > 0);
  pages.ready = page();
  pages.readOnly = page({editable: false});
  writeFileSync(path.join(x.dataDir, "installed.json"), JSON.stringify({installVersion: "0"}));
  pages.update = page();
  x.addons.patch("echo", {on: false, loud: true});
  pages.off = page();
  const made = {note: "GET /v1/addons in each state, made by tests/addons-install.test.mjs from the fixture add-on (ADDONS_CONTRACT_WRITE=1 rewrites it); read by board/test/Test/AddonsSpec.purs. sizes: [bytes, the words for them].",
    sizes: [3e9, 1.24e9, 1.6e10, 5.5e8, 2300000000, 1000, 0].map(b => [b, sizeWords(b)]), pages};
  if (process.env.ADDONS_CONTRACT_WRITE) writeFileSync(file, JSON.stringify(made, null, 1) + "\n");
  assert.deepEqual(made, JSON.parse(readFileSync(file, "utf8")), "tests/contract/addons.json is out of date: ADDONS_CONTRACT_WRITE=1 node --test tests/addons-install.test.mjs");
});
