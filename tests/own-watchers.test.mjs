// tests/own-watchers.test.mjs (story #432): your own watchers. A name, a command and how often, kept in watchers.json under
// "own" (bridge/own-watchers.mjs), run by the bridge in a lane of their own with the built-in protocol (one pass, its last
// line the result), a time limit, and no shell. AC5: add, edit, on/off, run, rows, failure and timeout; and a slow script
// never holds the bridge or the built-in watchers up.
import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {spawn} from "node:child_process";
import {writeFileSync, readFileSync, chmodSync} from "node:fs";
import path from "node:path";
import * as httpx from "./helpers/http-request.mjs";
import {ownArgv, ownAdd, ownPatch, ownDelete, ownIdFor, ownCheck, OWN_MAX} from "../bridge/own-watchers.mjs";
import {watchersConfigLoad, watchersConfigPatch, watchersOwnChange, watcherScheduler, watchersLoad, watchersViewAll, watcherResultLine, watcherResultParse as watcherResultParseOf, watcherHistoryLoad, watcherSettingsView, watcherBeat, OWN_NO_RESULT, WATCHERS_CONFIG_FILE} from "../bridge/watchers.mjs";
import {watcherAbout} from "../views/watchers.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {until as untilSeen, passedSince} from "./helpers/wait.mjs";

const T = Date.parse("2026-12-23T12:00:00Z");
const HOME = "/Users/someone";

test("the command is split into words as a shell would, and nothing more: quotes, backslashes, ~/; no $, globs, pipes or ;", () => {
  assert.deepEqual(ownArgv("node ~/bin/jira-ready.mjs --project DEMO", HOME), ["node", HOME + "/bin/jira-ready.mjs", "--project", "DEMO"]);
  assert.deepEqual(ownArgv(`python3 "my script.py" 'a b' c\\ d`, HOME), ["python3", "my script.py", "a b", "c d"]);
  assert.deepEqual(ownArgv("echo '$HOME;' \"a | b\" \\> '`id`' *", HOME), ["echo", "$HOME;", "a | b", ">", "`id`", "*"], "quoted, every word is literal: no shell ever sees it");
  for (const c of ["|", ";", "&&", ">", "<", "$HOME", "`id`"]) assert.throws(() => ownArgv("echo hi " + c + " x", HOME), /This command has a .+ outside quotes/, c);
  assert.deepEqual(ownArgv(`say "a \\"quoted\\" word" x~/y`, HOME), ["say", `a "quoted" word`, "x~/y"], "~ only at a word's start");
  assert.deepEqual(ownArgv("  ~  ", HOME), [HOME]);
  for (const [bad, why] of [["", /empty/], ["   ", /empty/], ["echo 'open", /never closed/], ["a\nb", /one line/], [Array(70).fill("w").join(" "), /more than 64 words/]]) assert.throws(() => ownArgv(bad, HOME), why, JSON.stringify(bad));
});

test("add: a name, a command, how often and a time limit, checked; on by default; ids from the name, unique; at most 20", () => {
  let r = ownAdd([], {name: "Jira: ready for dev", command: "node ~/bin/jira-ready.mjs", everySec: 600}, HOME);
  assert.equal(r.id, "own-jira-ready-for-dev");
  assert.deepEqual(r.list, [{id: "own-jira-ready-for-dev", name: "Jira: ready for dev", command: "node ~/bin/jira-ready.mjs", everySec: 600, timeoutSec: 60, on: true}]);
  r = ownAdd(r.list, {name: "Jira: ready for dev!", command: "true", on: false, timeoutSec: 5}, HOME);
  assert.equal(r.id, "own-jira-ready-for-dev-2", "a second of the same name gets its own id");
  assert.equal(r.list[1].on, false);
  assert.equal(ownIdFor("***", new Set()), "own-watcher");
  for (const [body, why] of [
    [{name: "", command: "true"}, /name/], [{name: "x", command: ""}, /command/], [{name: "x"}, /command/],
    [{name: "x", command: "true", everySec: 30}, /1 minute to 24 hours/], [{name: "x", command: "true", everySec: 90000}, /1 minute to 24 hours/],
    [{name: "x", command: "true", timeoutSec: 1}, /time limit/], [{name: "x", command: "true", timeoutSec: 601}, /time limit/],
    [{name: "x", command: "true", on: "yes"}, /on is true or false/], [{name: "x", command: "true", shell: true}, /not a setting/],
    [{name: "x".repeat(61), command: "true"}, /at most 60/], [{name: "x", command: "echo 'open"}, /never closed/], [{name: "x", command: "echo hi | wc"}, /outside quotes/],
  ]) assert.throws(() => ownAdd([], body, HOME), why, JSON.stringify(body));
  const full = Array.from({length: OWN_MAX}, (_, i) => ownCheck({id: "own-w" + i, name: "w" + i, command: "true"}, HOME));
  assert.throws(() => ownAdd(full, {name: "one more", command: "true"}, HOME), e => e.code === 409);
  assert.throws(() => ownAdd([ownCheck({id: "own-a", name: "Nightly report", command: "true"}, HOME)], {name: "nightly  report", command: "true"}, HOME), /You already have a watcher called "Nightly report"\./);
});

test("edit and delete: any of name, command, every, time limit, on; the id stays; an unknown one is a 404", () => {
  const {list} = ownAdd([], {name: "Ready", command: "true"}, HOME);
  const edited = ownPatch(list, "own-ready", {name: "Ready for dev", command: "node x.mjs", everySec: 3600, timeoutSec: 120}, HOME);
  assert.deepEqual(edited[0], {id: "own-ready", name: "Ready for dev", command: "node x.mjs", everySec: 3600, timeoutSec: 120, on: true});
  assert.equal(ownPatch(edited, "own-ready", {on: false}, HOME)[0].on, false);
  assert.throws(() => ownPatch(edited, "own-ready", {command: " "}, HOME), /command/);
  assert.throws(() => ownPatch(edited, "own-nope", {on: false}, HOME), e => e.code === 404);
  assert.deepEqual(ownDelete(edited, "own-ready"), []);
  assert.throws(() => ownDelete([], "own-ready"), e => e.code === 404);
});

test("watchers.json: your own are kept under own, through a built-in watcher's change too; a beat may not take an own- id", t => {
  const dir = tempDir(t, "nr-own-");
  writeFileSync(path.join(dir, WATCHERS_CONFIG_FILE), JSON.stringify({disk: {minFreeGB: 30}}));
  const r = watchersOwnChange(dir, list => ownAdd(list, {name: "Ready", command: "true", everySec: 300}));
  assert.equal(r.result.id, "own-ready");
  watchersConfigPatch(dir, "disk", {minFreeGB: 40});
  const file = JSON.parse(readFileSync(path.join(dir, WATCHERS_CONFIG_FILE), "utf8"));
  assert.equal(file.disk.minFreeGB, 40);
  assert.deepEqual(file.own.map(w => w.id), ["own-ready"], "a built-in change keeps your own");
  const cfg = watchersConfigLoad(dir);
  const v = watchersViewAll({watchers: {}}, cfg, T).watchers.find(w => w.id === "own-ready");
  assert.deepEqual([v.label, v.group, v.on, v.everySec, v.state, v.by], ["Ready", "own", true, 300, "new", "bridge"]);
  const s = watcherSettingsView(cfg)["own-ready"];
  assert.deepEqual(s, {name: "Ready", command: "true", everySec: 300, timeoutSec: 60, on: true, own: true});
  assert.equal(watcherAbout("own-ready", s).next, "true · time limit 1 minute");
  watchersOwnChange(dir, list => ownPatch(list, "own-ready", {command: "curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456' https://example.test"}));
  assert.doesNotMatch(watcherSettingsView(watchersConfigLoad(dir), null, {hide: true})["own-ready"].command, /abcdefghijklmnop/, "the app's board never sees a secret in a command line");
  assert.throws(() => watcherBeat({watchers: {}}, {id: "own-ready", label: "x"}, T), /your own/);
  writeFileSync(path.join(dir, WATCHERS_CONFIG_FILE), "{not json");
  assert.throws(() => watchersOwnChange(dir, list => ownAdd(list, {name: "x", command: "true"})), e => e.code === 409, "a broken file is never rewritten");
});

// A scheduler lane with a fake spawn and a fake clock; timers are kept so a test can fire them.
function lane(t, cfg, {ownLane = true} = {}) {
  const dir = tempDir(t, "nr-own-");
  writeFileSync(path.join(dir, WATCHERS_CONFIG_FILE), JSON.stringify(cfg));
  const kids = [], calls = [], timers = [], killed = [];
  let clock = T, next = 0;
  const spawnF = (cmd, args, opts) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    c.pid = 3000 + kids.length; c.cmd = cmd; c.args = args; c.opts = opts;
    c.finish = (code, out = "", err = "", sig = null) => { if (out) c.stdout.emit("data", out); if (err) c.stderr.emit("data", err); c.emit("exit", code, sig); c.emit("close", code, sig); };
    kids.push(c); return c;
  };
  const s = watcherScheduler({stateFile: path.join(dir, "watchers-state.json"), historyFile: path.join(dir, "watchers-history.json"), configDir: dir, toolsDir: "/tools", node: "/node", env: {PATH: "/usr/bin"}, home: HOME, ownLane,
    spawn: spawnF, kill: (pid, sig) => { killed.push([pid, sig]); }, now: () => clock,
    setTimer: (f, ms) => { const x = {f, ms}; timers.push(x); return x; }, clearTimer: x => { if (x) x.cleared = true; },
    onRows: (id, label, rows, h, result) => { calls.push({id, label, keys: rows.map(r => r.key), have: h, lines: result && result.lines}); const m = {}; for (const r of rows) m[r.key] = h[r.key] || ++next; return m; }});
  return {dir, s, kids, calls, timers, killed, tick: ms => { clock += ms; }, state: () => watchersLoad(path.join(dir, "watchers-state.json")).watchers, history: id => watcherHistoryLoad(path.join(dir, "watchers-history.json"))[id] || []};
}
const OWN = (extra = {}) => ({id: "own-ready", name: "Ready for dev", command: "node ~/bin/ready.mjs --project DEMO", everySec: 600, timeoutSec: 30, on: true, ...extra});

test("run: the command's words with no shell, niced, in the home folder; its rows become to-dos by key; the bare JSON form counts; no result leaves its rows", t => {
  const w = lane(t, {own: [OWN()]});
  assert.deepEqual(w.s.runNow("own-ready"), {started: true});
  const c = w.kids[0];
  assert.equal(c.cmd, "/usr/bin/nice");
  assert.deepEqual(c.args, ["-n", "15", "node", HOME + "/bin/ready.mjs", "--project", "DEMO"], "argv: never a shell");
  assert.equal(c.opts.cwd, HOME); assert.equal(c.opts.detached, true);
  assert.equal(c.opts.env.WATCHER_ID, "own-ready"); assert.equal(c.opts.env.WATCHER_CONFIG, undefined, "its command is not handed to it");
  c.finish(0, "looking...\n" + watcherResultLine({rows: [{key: "DEMO-1", title: "DEMO-1 is no longer blocked"}], note: "1 story moved", lines: ["moved DEMO-1"]}) + "\n");
  assert.deepEqual(w.calls.at(-1), {id: "own-ready", label: "Ready for dev", keys: ["DEMO-1"], have: {}, lines: ["moved DEMO-1"]});
  let e = w.state()["own-ready"];
  assert.deepEqual([e.rows, e.note, e.error, e.nextAt], [{"DEMO-1": 1}, "1 story moved", undefined, T + 600000]);
  assert.equal(w.history("own-ready")[0].found, "1 story moved");
  w.s.runNow("own-ready"); w.kids[1].finish(0, JSON.stringify({rows: [{key: "DEMO-1", title: "DEMO-1 is no longer blocked"}, {key: "DEMO-2", title: "DEMO-2 too"}]}) + "\n");
  assert.deepEqual(w.calls.at(-1).keys, ["DEMO-1", "DEMO-2"], "a bare JSON last line is the same result");
  w.s.runNow("own-ready"); w.kids[2].finish(0, "moved nothing today\n");
  assert.equal(w.calls.length, 2, "no result line: its rows are left as they were");
  e = w.state()["own-ready"];
  assert.deepEqual([e.error, e.note, e.rows], [undefined, OWN_NO_RESULT, {"DEMO-1": 1, "DEMO-2": 2}]);
});

test("failure: a non-zero exit fails with its last stderr line; its output is kept with the pass; it backs off; the next good pass clears it", t => {
  const w = lane(t, {own: [OWN()]});
  w.s.runNow("own-ready");
  w.kids[0].finish(2, "checked 3 stories\n", "ready: JIRA_TOKEN is not set\n");
  const e = w.state()["own-ready"];
  assert.equal(e.error, "JIRA_TOKEN is not set");
  assert.equal(e.fails, 1);
  const p = w.history("own-ready")[0];
  assert.equal(p.ok, false);
  assert.match(p.output, /checked 3 stories/); assert.match(p.output, /JIRA_TOKEN is not set/);
  const v = watchersViewAll(watchersLoad(path.join(w.dir, "watchers-state.json")), watchersConfigLoad(w.dir), T).watchers.find(x => x.id === "own-ready");
  assert.deepEqual([v.state, v.error], ["error", "JIRA_TOKEN is not set"]);
  w.s.runNow("own-ready"); w.kids[1].finish(0, watcherResultLine({rows: []}));
  assert.equal(w.state()["own-ready"].error, undefined);
  w.s.runNow("own-ready"); w.kids[2].finish(0, "x\n", "", null);
  w.s.runNow("own-ready");
  assert.equal(w.kids.length, 4);
  const bad = lane(t, {own: [OWN({command: "no-such-program-here"})]});
  bad.s.runNow("own-ready"); bad.kids[0].emit("error", Object.assign(new Error("spawn no-such-program-here ENOENT"), {code: "ENOENT"}));
  assert.match(bad.state()["own-ready"].error, /could not start: spawn no-such-program-here ENOENT/);
});

test("timeout: past its time limit the pass's process group is stopped (TERM, then KILL); failed, timed out, with its last output", t => {
  const w = lane(t, {own: [OWN({timeoutSec: 30})]});
  w.s.runNow("own-ready");
  const c = w.kids[0];
  c.stdout.emit("data", "asking Jira...\n");
  const limit = w.timers.find(x => x.ms === 30000);
  assert.ok(limit, "its own time limit, not the built-ins' 10 minutes");
  limit.f();
  assert.deepEqual(w.killed.at(-1), [-c.pid, "SIGTERM"], "the whole group");
  w.timers.at(-1).f();
  assert.deepEqual(w.killed.at(-1), [-c.pid, "SIGKILL"]);
  c.finish(null, "", "", "SIGKILL");
  assert.equal(w.state()["own-ready"].error, "ran past its 30 s time limit and was stopped");
  const p = w.history("own-ready")[0];
  assert.deepEqual([p.ok, p.timedOut, p.limitSec], [false, true, 30]);
  assert.match(p.output, /asking Jira/);
});

test("on/off and lanes: an off watcher never runs; on, it runs when due; the own lane runs only your own, the built-in lane never runs them", t => {
  const w = lane(t, {own: [OWN({on: false}), OWN({id: "own-other", name: "Other", command: "true", everySec: 60})], disk: {on: true}});
  w.s.start();
  w.tick(31000); assert.equal(w.s.tick(), null, "the first one on starts a staggered minute on");
  w.tick(60000); assert.equal(w.s.tick(), "own-other");
  assert.equal(w.kids.length, 1, "own-ready is off; disk is not this lane's");
  w.kids[0].finish(0, "");
  watchersOwnChange(w.dir, list => ownPatch(list, "own-ready", {on: true}));
  w.tick(600000); assert.equal(w.s.tick(), "own-ready");
  const built = lane(t, {own: [OWN()], disk: {on: true}}, {ownLane: false});
  built.s.start(); built.tick(10 * 60000);
  assert.equal(built.s.tick(), "disk"); built.kids[0].finish(0, watcherResultLine({rows: []}));
  built.tick(10 * 60000); assert.notEqual(built.s.tick(), "own-ready");
  assert.ok(built.kids.every(k => k.args[3] !== HOME + "/bin/ready.mjs"), "the built-in lane never runs your command");
});

test("deleted while its pass runs: the pass's end keeps nothing", t => {
  const w = lane(t, {own: [OWN()]});
  w.s.runNow("own-ready");
  watchersOwnChange(w.dir, list => ownDelete(list, "own-ready"));
  w.kids[0].finish(0, watcherResultLine({rows: [{key: "a", title: "A"}]}));
  assert.equal(w.state()["own-ready"], undefined);
  assert.equal(w.calls.length, 0);
});

// ---- on a real bridge: the routes, who may do what, rows as to-dos, a slow script beside a built-in watcher
function raw(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {...(data ? {"content-type": "application/json"} : {}), ...headers}}, res => {
      let text = ""; res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({status: res.statusCode, json, text}); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
}
const SCRIPT = `#!/usr/bin/env node
const fs = require("fs"), f = process.argv[2];
const rows = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
console.log("checked " + rows.length);
console.log("WATCHER-RESULT " + JSON.stringify({rows, note: rows.length + " ready"}));
`;
const FAKE_DISK = `console.log("WATCHER-RESULT " + JSON.stringify({rows: [], note: "fine"}));\n`;

test("bridge: add from the Mac's board, its rows become For You to-dos, edit, off ticks them, a slow one times out while a built-in watcher still runs; the app's board may only switch it", async t => {
  const tools = tempDir(t, "nr-own-tools-"), dir = tempDir(t, "nr-own-b-"), port = testPort();
  writeFileSync(path.join(tools, "watch-disk.mjs"), FAKE_DISK);
  const script = path.join(tools, "ready.cjs"), rowsFile = path.join(tools, "rows.json");
  writeFileSync(script, SCRIPT); chmodSync(script, 0o755);
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools, BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh")}, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  stopFirst(t, child);
  await bridgeUp(child, () => out);
  const st = path.join(dir, "jobs", "state");
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const app = {"x-nr-board": "app", "x-nr-app": "chat", "x-nr-device": "ipad-1"};
  const until = (what, fn) => untilSeen(() => what + "\n" + out, fn, child);
  const todos = async () => (await raw(port, "GET", "/v1/todos?all=1")).json.todos || [];
  const entry = id => watchersLoad(path.join(st, "watchers-state.json")).watchers[id] || {};
  const passDone = async (id, after) => until("a pass of " + id, () => { const e = entry(id); return e.at > after && !e.pid ? e : null; });

  // AC1: add (Mac's board); it saves to watchers.json and runs a first pass at once
  writeFileSync(rowsFile, JSON.stringify([{key: "DEMO-7", title: "DEMO-7 is no longer blocked", detail: "Moved to Ready for development"}]));
  const add = await raw(port, "POST", "/v1/watchers/own", board, {name: "Ready for dev", command: `node ${script} ${rowsFile}`, everySec: 3600, timeoutSec: 30});
  assert.equal(add.status, 200, add.text);
  assert.equal(add.json.id, "own-ready-for-dev");
  const id = add.json.id;
  assert.deepEqual(JSON.parse(readFileSync(path.join(st, "watchers.json"), "utf8")).own.map(w => [w.id, w.on]), [[id, true]]);
  await passDone(id, 0);
  // AC2: its rows are For You to-dos; the card shows the run, its note and its output
  const row = await until("the row as a to-do", async () => (await todos()).find(x => x.title === "DEMO-7 is no longer blocked"));
  assert.equal(row.kind, "for-you"); assert.equal(row.done, false);
  let card = (await raw(port, "GET", "/v1/watchers/" + id, board)).json;
  assert.deepEqual([card.watcher.state, card.watcher.note, card.watcher.group, card.limitSec, card.settings.command], ["ok", "1 ready", "own", 30, `node ${script} ${rowsFile}`]);
  assert.equal(card.passes[0].ok, true); assert.match(card.passes[0].output, /checked 1/);
  assert.deepEqual(card.open, [row.id]);
  // the app's board: reads it, may switch it, never add or change a command, nor Run now
  const appPage = await raw(port, "GET", "/v1/watchers?settings=1", app);
  assert.equal(appPage.status, 200, appPage.text); assert.equal(appPage.json.editable, false);
  assert.equal(appPage.json.settings[id].name, "Ready for dev");
  assert.equal((await raw(port, "POST", "/v1/watchers/own", app, {name: "x", command: "true"})).status, 403, "adding is the Mac's board's");
  assert.equal((await raw(port, "POST", "/v1/watchers/" + id, app, {command: "true"})).status, 403, "a command is changed on the Mac's board");
  assert.equal((await raw(port, "POST", "/v1/watchers/" + id, app, {on: false, command: "true"})).status, 403);
  assert.equal((await raw(port, "POST", "/v1/watchers/" + id + "/run", app, {})).status, 403);
  const appOn = await raw(port, "POST", "/v1/watchers/" + id, app, {on: true});
  assert.equal(appOn.status, 200, "the app's board may switch it: " + appOn.text);
  assert.equal(appOn.json.settings.command.includes(script), true);
  assert.equal((await raw(port, "POST", "/v1/watchers/" + id, {"x-forwarded-for": "100.64.0.9"}, {on: false})).status, 403, "never a proxied call");
  // edit (the Mac's board): name, how often
  const ed = await raw(port, "POST", "/v1/watchers/" + id, board, {name: "Ready for development", everySec: 1800});
  assert.equal(ed.status, 200, ed.text);
  assert.deepEqual([ed.json.watcher.label, ed.json.watcher.everySec], ["Ready for development", 1800]);
  assert.equal((await raw(port, "POST", "/v1/watchers/" + id, board, {command: "echo 'open"})).status, 400);
  assert.equal((await raw(port, "POST", "/v1/watchers/" + id, board, {command: "echo hi | wc -c"})).status, 400, "a pipe outside quotes is refused: there is no shell");
  assert.equal((await raw(port, "POST", "/v1/watchers/own", board, {name: "ready for DEVELOPMENT", command: "true"})).status, 409, "the same name twice is refused");
  // off: its row ticks (nothing watches it now); on again
  const off = await raw(port, "POST", "/v1/watchers/" + id, board, {on: false});
  assert.equal(off.status, 200, off.text); assert.equal(off.json.watcher.state, "off");
  assert.equal((await todos()).find(x => x.id === row.id).done, true, "turned off: its row ticks");
  const on = await raw(port, "POST", "/v1/watchers/" + id, board, {on: true});
  assert.equal(on.status, 200, on.text); assert.equal(on.json.watcher.on, true);

  // AC3: a failing script and a slow one; the built-in disk watcher runs meanwhile, and the bridge answers at once
  const fail = await raw(port, "POST", "/v1/watchers/own", board, {name: "Broken", command: `node -e "console.log('half'); console.error('broken: no token'); process.exit(3)"`, timeoutSec: 30});
  assert.equal(fail.status, 200, fail.text);
  const fe = await passDone(fail.json.id, 0);
  assert.equal(fe.error, "no token");
  card = (await raw(port, "GET", "/v1/watchers/" + fail.json.id, board)).json;
  assert.equal(card.watcher.state, "error"); assert.match(card.passes[0].output, /half/);
  // a script that ends only when the test lets it: what must happen while one runs cannot lose a race with its time limit
  const holdScript = path.join(tools, "hold.cjs"), release = path.join(tools, "release");
  writeFileSync(holdScript, `const fs = require("fs"); setInterval(() => { if (fs.existsSync(process.argv[2])) process.exit(0); }, 50);\n`);
  const held = await raw(port, "POST", "/v1/watchers/own", board, {name: "Held", command: `node ${holdScript} ${release}`, timeoutSec: 600});
  assert.equal(held.status, 200, held.text);
  await until("the held script running", () => entry(held.json.id).pid);
  const status = await raw(port, "GET", "/v1/status");
  assert.equal(status.status, 200); assert.ok(entry(held.json.id).pid, "the bridge answers while a script runs");
  const asked = Date.now();
  assert.equal((await raw(port, "POST", "/v1/watchers/disk/run", board, {})).status, 200);
  await until("the built-in disk pass", () => passedSince(entry("disk"), asked));
  assert.ok(entry(held.json.id).pid, "the built-in watcher ran while your script was still running");
  writeFileSync(release, "");
  await passDone(held.json.id, 0);
  const slow = await raw(port, "POST", "/v1/watchers/own", board, {name: "Slow", command: `node -e "console.log('started'); setTimeout(() => {}, 60000)"`, timeoutSec: 5});
  assert.equal(slow.status, 200, slow.text);
  const se = await passDone(slow.json.id, 0);
  assert.equal(se.error, "ran past its 5 s time limit and was stopped");
  card = (await raw(port, "GET", "/v1/watchers/" + slow.json.id, board)).json;
  assert.deepEqual([card.passes[0].timedOut, card.passes[0].limitSec], [true, 5]); assert.match(card.passes[0].output, /started/);

  // delete: gone from the file, the list and the history
  const del = await raw(port, "POST", "/v1/watchers/" + fail.json.id, board, {delete: true});
  assert.equal(del.status, 200, del.text);
  assert.equal((await raw(port, "GET", "/v1/watchers")).json.watchers.some(w => w.id === fail.json.id), false);
  assert.equal(JSON.parse(readFileSync(path.join(st, "watchers.json"), "utf8")).own.some(w => w.id === fail.json.id), false);
  assert.doesNotMatch(out, /no token|DEMO-7/, "the bridge's log names ids, never a script's words");
});

// AC4: the docs' worked example, run against a made-up Jira: the unblocked issue moves, the one Jira will not move is a
// row, the blocked one stays; its last line is the protocol's result.
test("docs/examples/jira-ready.mjs: moves an unblocked issue, files a row for one it cannot move, leaves a blocked one", async t => {
  const http = await import("node:http");
  const moved = [];
  const link = (key, done) => ({type: {inward: "is blocked by"}, inwardIssue: {key, fields: {status: {statusCategory: {key: done ? "done" : "indeterminate"}}}}});
  const issues = [
    {key: "DEMO-7", fields: {summary: "Seven", issuelinks: [link("DEMO-5", true)]}},
    {key: "DEMO-8", fields: {summary: "Eight", issuelinks: [link("DEMO-6", true)]}},
    {key: "DEMO-4", fields: {summary: "Four", issuelinks: [link("DEMO-2", false)]}},
  ];
  const server = http.createServer((req, res) => {
    let body = ""; req.on("data", d => { body += d; }); req.on("end", () => {
      assert.equal(req.headers.authorization, "Basic " + Buffer.from("me@example.com:tok").toString("base64"));
      const u = new URL(req.url, "http://x"), m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/transitions$/.exec(u.pathname);
      const send = j => { res.writeHead(j ? 200 : 204, {"content-type": "application/json"}); res.end(j ? JSON.stringify(j) : ""); };
      if (u.pathname === "/rest/api/3/search/jql") { assert.equal(u.searchParams.get("jql"), "project = DEMO AND status = Blocked"); return send({issues}); }
      if (m && req.method === "GET") return send({transitions: m[1] === "DEMO-8" ? [{id: "9", name: "Done"}] : [{id: "31", name: "Ready for development"}]});
      if (m && req.method === "POST") { moved.push([m[1], JSON.parse(body).transition.id]); return send(null); }
      res.writeHead(404); res.end();
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const run = extra => new Promise(resolve => {
    const c = spawn(process.execPath, [new URL("../docs/examples/jira-ready.mjs", import.meta.url).pathname], {env: {...process.env, JIRA_URL: `http://127.0.0.1:${server.address().port}`, JIRA_EMAIL: "me@example.com", JIRA_TOKEN: "tok", ...extra}});
    let out = ""; c.stdout.on("data", d => { out += d; }); c.on("close", code => resolve({code, out}));
  });
  const r = await run({});
  assert.equal(r.code, 0, r.out);
  const res = watcherResultParseOf(r.out);
  assert.deepEqual(res.rows.map(x => x.key), ["DEMO-8"]);
  assert.match(res.rows[0].title, /DEMO-8 is unblocked but cannot move to Ready for development/);
  assert.deepEqual(res.lines, ["DEMO-7 moved to Ready for development (DEMO-5 done)"]);
  assert.equal(res.note, "3 waiting; 1 moved; 1 needs you");
  assert.deepEqual(moved, [["DEMO-7", "31"]]);
  assert.match(r.out, /DEMO-4: still waiting on DEMO-2/);
  const dry = await run({DRY_RUN: "1"});
  assert.deepEqual(moved.length, 1, "a dry run moves nothing");
  assert.match(watcherResultParseOf(dry.out).note, /1 could move/);
  const none = await new Promise(resolve => { const c = spawn(process.execPath, [new URL("../docs/examples/jira-ready.mjs", import.meta.url).pathname], {env: {PATH: process.env.PATH}}); let e = ""; c.stderr.on("data", d => { e += d; }); c.on("close", code => resolve({code, e})); });
  assert.equal(none.code, 1); assert.match(none.e, /set JIRA_URL, JIRA_EMAIL and JIRA_TOKEN/);
});
