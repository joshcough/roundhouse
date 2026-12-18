// tests/compact.test.mjs — Compact the main Claude from the board (to-do #516, bridge/compact.mjs, docs/compact.md).
// Pure rules first (the tmux target, when it may compact, when the setting fires), then sendCompact against a fake tmux
// runner, the launcher's plan (tools/tmux-launch.mjs, bin/roundhouse-claude), then throwaway bridges with a fake tmux
// binary: no tmux means no button and no setting; with tmux the keyed board's Compact types /compact only when idle,
// and "Compact Claude when all work is finished" does it once after a worker finishes. No real tmux or Claude is touched.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawn, execFile} from "node:child_process";
import {mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import * as C from "../bridge/compact.mjs";
import {launchPlan, tmuxMode, nameForConfig, tmuxBin} from "../tools/tmux-launch.mjs";
import {boardRouteOk, appBoardRouteOk, APP_BOARD_MAC_ONLY} from "../bridge/board.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp, stopProc} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out"); await sleep(50); } };
const S = {id: "sess-1"}, stop = at => ({session: "sess-1", event: "Stop", at});

// ================================================================ pure
test("the tmux target: from $TMUX's socket and $TMUX_PANE; anything else is no target", () => {
  assert.deepEqual(C.tmuxTargetOf({TMUX: "/private/tmp/tmux-501/default,123,0", TMUX_PANE: "%7"}), {socket: "/private/tmp/tmux-501/default", pane: "%7"});
  for (const env of [{}, {TMUX: "/tmp/x,1,0"}, {TMUX_PANE: "%1"}, {TMUX: "rel/sock,1,0", TMUX_PANE: "%1"}, {TMUX: "/tmp/x,1,0", TMUX_PANE: "1"}, {TMUX: "/tmp/x,1,0", TMUX_PANE: "%1;rm"}])
    assert.equal(C.tmuxTargetOf(env), null, JSON.stringify(env));
  assert.equal(C.validTarget({socket: "/tmp/a\nb", pane: "%1"}), false);
});

test("findTmux: BRIDGE_TMUX, else Homebrew's and the usual places, else PATH; none is empty", () => {
  const has = set => p => set.includes(p);
  assert.equal(C.findTmux({BRIDGE_TMUX: "/x/tmux"}, has(["/x/tmux"])), "/x/tmux");
  assert.equal(C.findTmux({BRIDGE_TMUX: "/x/tmux"}, has([])), "");
  assert.equal(C.findTmux({PATH: "/opt/bin"}, has(["/opt/homebrew/bin/tmux", "/opt/bin/tmux"])), "/opt/homebrew/bin/tmux");
  assert.equal(C.findTmux({PATH: "/opt/bin"}, has(["/opt/bin/tmux"])), "/opt/bin/tmux");
  assert.equal(C.findTmux({PATH: "/opt/bin"}, has([])), "");
});

test("when it may compact: the last hook a Stop a while ago, no worker live, no open question or card, not at the terminal", () => {
  const now = 100000;
  assert.deepEqual(C.compactBlockers({session: S, hook: stop(now - 20000), now}), []);
  assert.match(C.compactBlockers({session: null, now})[0], /No main Claude/);
  assert.match(C.compactBlockers({session: S, hook: {...stop(now - 20000), event: "PreToolUse"}, now})[0], /middle of a turn/);
  assert.match(C.compactBlockers({session: S, hook: {...stop(now - 20000), session: "other"}, now})[0], /middle of a turn/, "another session's hook says nothing");
  assert.match(C.compactBlockers({session: S, hook: stop(now - 2000), now})[0], /just finished/);
  assert.match(C.compactBlockers({session: S, hook: stop(now - 20000), now, auto: true})[0], /just finished/, "the setting waits a minute");
  const agents = [{state: "running"}, {state: "queued"}, {state: "running", task: {type: "shell"}}, {state: "done"}, {state: "paused"}];
  assert.deepEqual(C.compactBlockers({session: S, hook: stop(now - 20000), now, agents}), ["2 workers are still running."], "a background task row is not a worker");
  const todos = [{source: "question", done: false}, {source: "question", done: true}, {source: "quick", done: false}];
  assert.deepEqual(C.compactBlockers({session: S, hook: stop(now - 20000), now, todos, asks: 2, earOff: true}), ["1 question is waiting for you.", "2 cards are waiting for an answer.", "You are at the terminal (ear.off is set)."]);
});

test("the setting fires once after work: a worker finished since the last compact and the main thread had a turn after it", () => {
  const now = 1000000, done = at => ({state: "done", finishedAt: at});
  assert.equal(C.autoCompactDue({session: S, hook: stop(now - 1000), agents: [done(now - 5000)], lastCompactAt: 0, now}), true);
  assert.equal(C.autoCompactDue({session: S, hook: stop(now - 9000), agents: [done(now - 5000)], lastCompactAt: 0, now}), false, "it has not read the report yet");
  assert.equal(C.autoCompactDue({session: S, hook: stop(now - 1000), agents: [done(now - 500000)], lastCompactAt: now - 400000, now}), false, "nothing finished since the last compact");
  assert.equal(C.autoCompactDue({session: S, hook: stop(now - 1000), agents: [done(now - 5000)], lastCompactAt: now - 60000, now}), false, "two compacts at least two minutes apart");
  assert.equal(C.autoCompactDue({session: S, hook: stop(now - 1000), agents: [{state: "done", finishedAt: now - 5000, task: {}}], now}), false, "a task row is not work");
  assert.equal(C.autoCompactDue({session: S, hook: stop(now - 1000), agents: [], now}), false);
});

// ================================================================ sendCompact (a fake tmux)
function fakeRun({panePid = 500, inMode = 0, dead = 0, activity = "", fail = ""} = {}) {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args]);
    const cmd = args[2];
    if (cmd === fail) throw new Error(cmd + " failed");
    if (cmd === "display-message") return `${panePid} ${inMode} ${dead}\n`;
    if (cmd === "list-clients") return activity;
    return "";
  };
  return {run, calls};
}
const parents = {900: 800, 800: 500, 500: 1}, ppidOf = async p => parents[p] || 1;
const T = {socket: "/tmp/tmux-501/default", pane: "%3"};

test("sendCompact: checks the pane is Claude's, then types /compact and Return into it", async () => {
  const f = fakeRun();
  assert.deepEqual(await C.sendCompact({tmux: "/bin/tmux", target: T, claudePid: 900, run: f.run, ppidOf, pauseMs: 0}), {ok: true});
  const sends = f.calls.filter(c => c[3] === "send-keys").map(c => c.slice(1));
  assert.deepEqual(sends, [["-S", T.socket, "send-keys", "-t", "%3", "-l", "/compact"], ["-S", T.socket, "send-keys", "-t", "%3", "Enter"]]);
});

test("sendCompact refuses: no tmux, not Claude's pane, pane gone, copy mode, someone typing; never a key sent", async () => {
  const now = 10_000_000_000;
  const cases = [
    [{tmux: ""}, {}, /not installed/],
    [{target: {socket: "x", pane: "%1"}}, {}, /not running inside tmux/],
    [{}, {panePid: 777}, /not running in the tmux pane/],
    [{claudePid: 0}, {}, /not running in the tmux pane/],
    [{}, {fail: "display-message"}, /pane is gone/],
    [{}, {dead: 1}, /pane is gone/],
    [{}, {inMode: 1}, /copy mode/],
    [{}, {activity: `${Math.floor((now - 5000) / 1000)}\n`}, /typed in Claude's terminal/],
  ];
  for (const [o, r, why] of cases) {
    const f = fakeRun(r);
    const res = await C.sendCompact({tmux: "/bin/tmux", target: T, claudePid: 900, run: f.run, ppidOf, now, pauseMs: 0, ...o});
    assert.equal(res.ok, false); assert.match(res.why, why);
    assert.equal(f.calls.filter(c => c.includes("send-keys")).length, 0, String(why));
  }
  const old = fakeRun({activity: `${Math.floor((now - 120000) / 1000)}\n`});
  assert.equal((await C.sendCompact({tmux: "/bin/tmux", target: T, claudePid: 900, run: old.run, ppidOf, now, pauseMs: 0})).ok, true, "typing two minutes ago is fine");
  const refused = fakeRun({fail: "send-keys"});
  assert.match((await C.sendCompact({tmux: "/bin/tmux", target: T, claudePid: 900, run: refused.run, ppidOf, now, pauseMs: 0})).why, /tmux refused/);
});

// ================================================================ the launcher
test("launchPlan: inside tmux new-session -A when tmux is there; directly when off, missing or already in tmux", () => {
  const env = {PATH: "/usr/bin:/bin"};
  const p = launchPlan({env, tmux: "/opt/homebrew/bin/tmux", name: "claude-home", dir: "/w", args: ["--model", "opus 4"], setEnv: {CLAUDE_CONFIG_DIR: "/h/.claude-home"}});
  assert.equal(p.tmux, true);
  assert.deepEqual([p.file, ...p.args], ["/opt/homebrew/bin/tmux", "new-session", "-A", "-s", "claude-home", "-c", "/w", "exec env PATH=/usr/bin:/bin CLAUDE_CONFIG_DIR=/h/.claude-home claude --model 'opus 4'"]);
  // A tmux server started by another profile holds CLAUDE_CONFIG_DIR: unset in the caller means cleared inside the session.
  const u = launchPlan({env, tmux: "/t", name: "x", args: ["a"]});
  assert.equal(u.args.at(-1), "exec env -u CLAUDE_CONFIG_DIR PATH=/usr/bin:/bin claude a");
  assert.equal(launchPlan({env, tmux: "/t", name: "x", setEnv: {CLAUDE_CONFIG_DIR: "/p"}}).args.at(-1), "exec env PATH=/usr/bin:/bin CLAUDE_CONFIG_DIR=/p claude");
  for (const [o, why] of [[{tmux: ""}, /not installed/], [{mode: "off"}, /turned off/], [{env: {...env, TMUX: "/tmp/s,1,0"}}, /already inside/]]) {
    const d = launchPlan({env, tmux: "/t", name: "x", args: ["a"], ...o});
    assert.deepEqual([d.file, d.args, d.tmux], ["claude", ["a"], false]); assert.match(d.why, why);
  }
  assert.equal(launchPlan({env, tmux: "/t", mode: "work.main", name: "x"}).args[3], "work-main");
  assert.deepEqual([tmuxMode("").on, tmuxMode("no").on, tmuxMode("on").name], [true, false, ""]);
  assert.deepEqual(["/Users/j/.claude-home", "", undefined, "/Users/j/.claude"].map(nameForConfig), ["claude-home", "claude", "claude", "claude"]);
  assert.equal(tmuxBin({ROUNDHOUSE_TMUX_BIN: "none", PATH: "/usr/bin"}), "");
  assert.equal(tmuxBin({ROUNDHOUSE_TMUX_BIN: "/x/tmux"}), "/x/tmux");
});

test("bin/roundhouse-claude --roundhouse-dry-run: the tmux line with CLAUDE_CONFIG_DIR, or claude directly", async () => {
  const BIN = new URL("../bin/roundhouse-claude", import.meta.url).pathname;
  const dry = env => new Promise(r => execFile(process.execPath, [BIN, "--roundhouse-dry-run", "--resume"], {cwd: tmpdir(), env: {PATH: "/usr/bin:/bin", ...env}, encoding: "utf8"}, (e, out, err) => r(out + err)));
  assert.match(await dry({ROUNDHOUSE_TMUX_BIN: "/fake/tmux", CLAUDE_CONFIG_DIR: "/h/.claude-home"}), /inside tmux session claude-home: \/fake\/tmux new-session -A -s claude-home -c \S+ exec env PATH=\/usr\/bin:\/bin CLAUDE_CONFIG_DIR=\/h\/.claude-home claude --resume/);
  assert.match(await dry({ROUNDHOUSE_TMUX_BIN: "none"}), /tmux is not installed: claude --resume/);
  assert.match(await dry({ROUNDHOUSE_TMUX_BIN: "/fake/tmux", ROUNDHOUSE_TMUX: "off"}), /turned off: claude --resume/);
});

test("the route is on both boards' lists (#1492: the iPad and Mac apps' board has Compact too); POST only", () => {
  assert.equal(boardRouteOk("POST", "/v1/session/compact"), true);
  assert.equal(boardRouteOk("GET", "/v1/session/compact"), false);
  assert.equal(appBoardRouteOk("POST", "/v1/session/compact"), true);
  assert.equal(appBoardRouteOk("GET", "/v1/session/compact"), false);
  assert.ok(!APP_BOARD_MAC_ONLY["/v1/session/compact"]);
});

// ================================================================ throwaway bridges with a fake tmux
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
function fakeTmux(dir) { // logs each call; display-message answers this test's pid as the pane's (the "Claude" pid registered below)
  const log = path.join(dir, "tmux.log"), bin = path.join(dir, "tmux");
  writeFileSync(bin, `#!${process.execPath}
const fs = require("fs"); const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + "\\n");
if (a[2] === "display-message") process.stdout.write(${JSON.stringify(String(process.pid))} + " 0 0\\n");
`);
  chmodSync(bin, 0o755);
  return {bin, log, calls: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []};
}
async function bridge(t, {env = {}, settings = null} = {}) {
  const dir = tempDir(t, "nr-compact-"), state = path.join(dir, "jobs", "state");
  if (settings) { mkdirSync(state, {recursive: true}); writeFileSync(path.join(state, "settings.json"), JSON.stringify(settings), {mode: 0o600}); }
  const tm = fakeTmux(dir), port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_PHONE_RELAY: "", BRIDGE_SUPERVISED: "0", NR_TEST_PROFILE: "{}",
      BRIDGE_TMUX: tm.bin, BRIDGE_COMPACT_IDLE_MS: "300", BRIDGE_COMPACT_AUTO_IDLE_MS: "300", BRIDGE_COMPACT_TICK_MS: "150", BRIDGE_COMPACT_GAP_MS: "1", BRIDGE_COMPACT_RECENT_MS: "1", BRIDGE_COMPACT_WHEN_DONE: "", ...env}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const b = {port, state, tm, out: () => out, origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
  b.keyed = async (method, p, body) => {
    if (!b.key) b.key = (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1];
    return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", ...(method === "POST" ? {origin: b.origin} : {})}, body);
  };
  b.register = tmux => b.req("POST", "/v1/ai-session", null, {session: "sess-1", terminal: "%3", pid: process.pid, ...(tmux ? {tmux} : {})});
  b.hook = event => b.req("POST", "/v1/ai-session/heartbeat", null, {session: "sess-1", event, pid: process.pid});
  b.compact = async () => (await b.keyed("GET", "/v1/status")).json.compact;
  b.app = (method, p, body) => b.req(method, p, {"x-nr-board": "app", "x-nr-app": "chat"}, body); // the app's bundled board (BoardRelay's headers)
  b.settingKeys = async () => (await b.keyed("GET", "/v1/bridge/settings")).json.settings.map(s => s.key);
  b.sends = () => b.tm.calls().filter(a => a[2] === "send-keys");
  return b;
}

test("no tmux (the session registered without a pane): no compact in the status, no setting, POST refused, nothing typed", async t => {
  const b = await bridge(t);
  assert.equal((await b.register(null)).status, 200);
  await b.hook("Stop");
  assert.equal(await b.compact(), undefined);
  assert.ok(!(await b.settingKeys()).includes("compactWhenDone"));
  const r = await b.keyed("POST", "/v1/session/compact", {});
  assert.equal(r.status, 409); assert.match(r.json.error.message, /not running inside tmux/);
  assert.deepEqual(b.tm.calls(), []);
});

test("inside tmux: the button is greyed with the reason mid-turn, types /compact once idle; only his tap may press it", async t => {
  const b = await bridge(t);
  await b.register({socket: "/tmp/fake-tmux-sock", pane: "%3"});
  await b.hook("PreToolUse");
  let c = await b.compact();
  assert.equal(c.ready, false); assert.match(c.why, /middle of a turn/);
  assert.ok((await b.settingKeys()).includes("compactWhenDone"));
  assert.equal((await b.keyed("POST", "/v1/session/compact", {})).status, 409);
  assert.deepEqual(b.sends(), [], "mid-turn: nothing typed");
  await b.hook("Stop");
  c = await until(async () => { const x = await b.compact(); return x.ready && x; });
  assert.equal(c.why, "");
  assert.equal((await b.req("POST", "/v1/session/compact", null, {})).status, 403, "a local program (the CLI) is not his tap: refused");
  assert.deepEqual(b.sends(), []);
  const r = await b.keyed("POST", "/v1/session/compact", {});
  assert.equal(r.status, 200, r.text); assert.equal(r.json.ok, true);
  assert.deepEqual(b.sends().map(a => a.slice(0, 2).concat(a.slice(3))), [["-S", "/tmp/fake-tmux-sock", "-t", "%3", "-l", "/compact"], ["-S", "/tmp/fake-tmux-sock", "-t", "%3", "Enter"]]);
  await until(() => /compact \(board\): typed \/compact into tmux pane %3/.test(b.out())); // stdout can trail the HTTP answer
});

test("the app's board (#1492): its status carries compact as the Mac's does; a plain app status and an unpaired press get none", async t => {
  const b = await bridge(t);
  await b.register({socket: "/tmp/fake-tmux-sock", pane: "%3"});
  await b.hook("Stop");
  const c = await until(async () => { const r = await b.app("GET", "/v1/status"); return r.status === 200 && r.json.compact && r.json.compact.ready && r.json.compact; });
  assert.deepEqual({ready: c.ready, why: c.why}, {ready: true, why: ""});
  assert.equal((await b.req("GET", "/v1/status", {"x-nr-app": "chat"})).json.compact, undefined, "not a board: no button");
  const no = await b.app("POST", "/v1/session/compact", {});
  assert.deepEqual([no.status, no.json.error.code], [403, "person-proof"], "an app that never paired is not his tap");
  assert.deepEqual(b.sends(), []);
});

test("a running worker or an open question greys it with the reason", async t => {
  const b = await bridge(t);
  await b.register({socket: "/tmp/fake-tmux-sock", pane: "%3"});
  await b.hook("Stop");
  assert.equal((await b.req("POST", "/v1/agents", null, {id: "w1", event: "start", label: "A worker"})).status, 200);
  const c = await until(async () => { const x = await b.compact(); return /worker/.test(x.why) && x; });
  assert.equal(c.ready, false); assert.equal(c.why, "1 worker is still running.");
  assert.equal((await b.keyed("POST", "/v1/session/compact", {})).status, 409);
  assert.deepEqual(b.sends(), []);
});

test("the setting: once a worker finishes and Claude has read its report, the bridge compacts by itself, once", async t => {
  const b = await bridge(t, {settings: {compactWhenDone: true}});
  await b.register({socket: "/tmp/fake-tmux-sock", pane: "%3"});
  assert.equal((await b.req("POST", "/v1/agents", null, {id: "w1", event: "start", label: "A worker"})).status, 200);
  await b.hook("Stop");
  await sleep(600);
  assert.deepEqual(b.sends(), [], "a worker is running: no compact");
  assert.equal((await b.req("POST", "/v1/agents", null, {id: "w1", event: "done", state: "done", report: "done"})).status, 200);
  await sleep(600);
  assert.deepEqual(b.sends(), [], "Claude has not had a turn since the worker finished");
  await b.hook("UserPromptSubmit"); await b.hook("Stop");
  await until(() => b.sends().length === 2);
  await until(() => /compact \(all work finished\)/.test(b.out())); // the fake tmux logs Enter before the bridge prints its line
  await sleep(800);
  assert.equal(b.sends().length, 2, "once: no new work, no second compact");
});

test("a same-session re-register without tmux or pid (term-watch --takeover) keeps the tmux and pid it had; another session does not inherit them", async t => {
  const b = await bridge(t);
  await b.register({socket: "/tmp/fake-tmux-sock", pane: "%3"});
  await b.hook("Stop");
  assert.ok(await b.compact());
  assert.equal((await b.req("POST", "/v1/ai-session", null, {session: "sess-1", terminal: "%3", takeover: true})).status, 200);
  await b.hook("Stop");
  assert.ok(await b.compact(), "Compact survives the bare re-register");
  assert.equal((await b.req("POST", "/v1/ai-session", null, {session: "sess-2", terminal: "%3", takeover: true})).status, 200);
  await b.hook("Stop");
  assert.equal(await b.compact(), undefined);
});
