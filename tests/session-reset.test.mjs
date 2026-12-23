// tests/session-reset.test.mjs — Clear and Restart beside Compact (story #357, bridge/compact.mjs, docs/compact.md).
// Pure rules first (which launch lines Restart may rerun, sendClear and sendRestart against a fake tmux runner), then
// throwaway bridges with a fake tmux binary and a stub session: the status, his tap only, Clear only idle, Restart mid-turn
// too, and the wake line typed once the new session registers from the same pane. No real tmux or Claude is touched.
import test from "node:test";
import assert from "node:assert/strict";
import * as httpx from "./helpers/http-request.mjs";
import {spawn} from "node:child_process";
import {writeFileSync, readFileSync, chmodSync, existsSync, rmSync} from "node:fs";
import path from "node:path";
import * as C from "../bridge/compact.mjs";
import {launchPlan} from "../tools/tmux-launch.mjs";
import {boardRouteOk, appBoardRouteOk, APP_BOARD_MAC_ONLY} from "../bridge/board.mjs";
import {allows} from "../bridge/actor.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {pairedApp} from "./helpers/app-key.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out"); await sleep(50); } };
// tmux's own answer for a launcher pane: the start command wrapped in double quotes
const LAUNCH = args => `"${launchPlan({env: {PATH: "/usr/bin:/bin"}, tmux: "/t", name: "x", dir: "/w", args, setEnv: {CLAUDE_CONFIG_DIR: "/h/.claude-home"}}).args.at(-1)}"`;

// ================================================================ pure
test("launcherCommand: only a Roundhouse launch that starts fresh may be rerun", () => {
  assert.deepEqual(C.launcherCommand(LAUNCH([])), {ok: true});
  assert.deepEqual(C.launcherCommand(LAUNCH(["--model", "opus 4", "--dangerously-skip-permissions"])), {ok: true});
  assert.deepEqual(C.launcherCommand(LAUNCH(["--model=opus"])), {ok: true});
  for (const [args, why] of [[["--continue"], /--continue/], [["-c"], /-c,/], [["--resume", "abc"], /--resume/], [["-r"], /-r,/], [["-p", "hi"], /-p,/], [["fix it's bug"], /a prompt/], [["--model", "x", "do it"], /a prompt/], [["--dangerously-skip-permissions", "do it"], /a prompt/], [["--some-new-flag", "x"], /a prompt/], [["--session-id", "abc"], /--session-id/], [["--fork-session"], /--fork-session/]])
    assert.match(C.launcherCommand(LAUNCH(args)).why, why, JSON.stringify(args));
  for (const cmd of ["", "-zsh", "\"claude\"", "\"exec env sh\""]) assert.match(C.launcherCommand(cmd).why, /not started by a Roundhouse launcher/, cmd);
  assert.deepEqual(C.shellWords("exec env A=1 claude --model 'opus 4' 'it'\\''s'"), ["exec", "env", "A=1", "claude", "--model", "opus 4", "it's"]);
});

const promptWith = text => ["─".repeat(40), "❯ " + text, "─".repeat(40)].join("\n"); // Claude's prompt box
function fakeRun({panePid = 500, start = LAUNCH([]), fail = ""} = {}) {
  const calls = []; let typed = "";
  const run = async (file, args) => {
    calls.push(args);
    if (args[2] === "send-keys" && args.includes("-l")) typed += args.at(-1);
    if (args[2] === "capture-pane") return promptWith(typed);
    if (args[2] === fail) throw new Error(fail + " failed");
    if (args[2] === "display-message") return `${panePid} 0 0 ${start}\n`;
    return "";
  };
  return {run, calls};
}
const parents = {900: 800, 800: 500, 500: 1}, ppidOf = async p => parents[p] || 1;
const T = {socket: "/tmp/tmux-501/default", pane: "%3"};

test("sendClear types /clear and Return; sendRestart respawns the pane only when it holds Claude and a launcher started it", async () => {
  const c = fakeRun();
  assert.deepEqual(await C.sendClear({tmux: "/bin/tmux", target: T, claudePid: 900, run: c.run, ppidOf, pauseMs: 0}), {ok: true});
  assert.deepEqual(c.calls.filter(a => a[2] === "send-keys"), [["-S", T.socket, "send-keys", "-t", "%3", "-l", "/clear"], ["-S", T.socket, "send-keys", "-t", "%3", "Enter"]]);
  const r = fakeRun();
  assert.deepEqual(await C.sendRestart({tmux: "/bin/tmux", target: T, claudePid: 900, run: r.run, ppidOf}), {ok: true});
  assert.deepEqual(r.calls.at(-1), ["-S", T.socket, "respawn-pane", "-k", "-t", "%3"]);
  for (const [o, f, why] of [[{}, {start: "\"-zsh\""}, /not started by a Roundhouse launcher/], [{}, {start: LAUNCH(["--continue"])}, /--continue/], [{}, {panePid: 777}, /not running in the tmux pane/], [{}, {fail: "display-message"}, /pane is gone/], [{tmux: ""}, {}, /not installed/]]) {
    const x = fakeRun(f);
    const res = await C.sendRestart({tmux: "/bin/tmux", target: T, claudePid: 900, run: x.run, ppidOf, ...o});
    assert.equal(res.ok, false); assert.match(res.why, why);
    assert.equal(x.calls.filter(a => a[2] === "respawn-pane").length, 0, String(why));
  }
});

test("the routes: on the Mac's board list and the app's (to-do #1834), POST only, the person's tap only", () => {
  for (const p of ["/v1/session/clear", "/v1/session/restart"]) {
    assert.equal(boardRouteOk("POST", p), true); assert.equal(boardRouteOk("GET", p), false);
    assert.equal(appBoardRouteOk("POST", p), true); assert.equal(appBoardRouteOk("GET", p), false); assert.ok(!APP_BOARD_MAC_ONLY[p]);
  }
  assert.deepEqual(["person", "claude", "unknown"].map(a => allows("session-reset", a)), [true, false, false]);
});

// ================================================================ throwaway bridges with a fake tmux
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
function fakeTmux(dir, start) { // logs each call; display-message answers this test's pid as the pane's and the given start command
  const log = path.join(dir, "tmux.log"), bin = path.join(dir, "tmux");
  writeFileSync(bin, `#!${process.execPath}
const fs = require("fs"); const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + "\\n");
const typed = () => fs.readFileSync(${JSON.stringify(log)}, "utf8").trim().split("\\n").map(l => JSON.parse(l)).reduce((s, x) => x[2] !== "send-keys" ? s : x.includes("-l") ? s + x.at(-1) : "", "");
if (a[2] === "capture-pane") {
  if (typed() && fs.existsSync(${JSON.stringify(path.join(dir, "slow"))})) process.stdout.write("  Start fresh?\\n  ❯ 1. Yes");
  else process.stdout.write(["─".repeat(40), "❯ " + typed(), "─".repeat(40)].join("\\n"));
}
if (a[2] === "display-message") process.stdout.write(${JSON.stringify(String(process.pid) + " ")} + (fs.existsSync(${JSON.stringify(path.join(dir, "inmode"))}) ? "1" : "0") + ${JSON.stringify(" 0 " + start)} + "\\n");
`);
  chmodSync(bin, 0o755);
  return {bin, dialogOnType: () => writeFileSync(path.join(dir, "slow"), ""), inMode: on => on ? writeFileSync(path.join(dir, "inmode"), "") : rmSync(path.join(dir, "inmode"), {force: true}), calls: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []};
}
async function bridge(t, {start = LAUNCH([]), env = {}, args = []} = {}) {
  const dir = tempDir(t, "nr-reset-");
  const tm = fakeTmux(dir, start), port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none", ...args],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_PHONE_RELAY: "", BRIDGE_SUPERVISED: "0", NR_TEST_PROFILE: "{}",
      BRIDGE_TMUX: tm.bin, BRIDGE_COMPACT_IDLE_MS: "300", BRIDGE_COMPACT_TICK_MS: "100000", BRIDGE_COMPACT_RECENT_MS: "1", BRIDGE_COMPACT_WHEN_DONE: "",
      BRIDGE_SESSION_WAKE_DELAY_MS: "100", BRIDGE_SESSION_WAKE_RETRY_MS: "100", BRIDGE_SESSION_WAKE_WAIT_MS: "3000", ...env}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const b = {tm, dir, out: () => out, origin: "http://127.0.0.1:" + port};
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
  const SOCK = "/tmp/fake-tmux-sock";
  b.register = (id = "sess-1", source = "startup", pane = "%3") => b.req("POST", "/v1/ai-session", null, {session: id, terminal: pane, pid: process.pid, tmux: {socket: SOCK, pane}, source});
  b.hook = (event, id = "sess-1") => b.req("POST", "/v1/ai-session/heartbeat", null, {session: id, event, pid: process.pid});
  b.session = async () => (await b.keyed("GET", "/v1/status")).json.session;
  b.typed = () => b.tm.calls().filter(a => a[2] === "send-keys" && a[5] === "-l").map(a => a[6]);
  b.respawns = () => b.tm.calls().filter(a => a[2] === "respawn-pane");
  return b;
}

test("Clear: greyed mid-turn, his tap only; types /clear when idle, then the wake line once the cleared session registers", async t => {
  const b = await bridge(t);
  await b.register(); await b.hook("PreToolUse");
  // wait for Restart's own tmux check to answer: until then the status says "Still checking", and the two snapshots
  // compared below could fall either side of its answer (CI run 51274910568, to-do #2397)
  let s = await until(async () => { const x = await b.session(); return x && !/Still checking/.test(x.restart.why) && x; });
  assert.equal(s.clear.ready, false); assert.match(s.clear.why, /middle of a turn/);
  const app = (await b.req("GET", "/v1/status", {"x-nr-board": "app", "x-nr-app": "chat"})).json;
  assert.ok(app.compact); assert.deepEqual(app.session, await b.session(), "the app's board gets the same menu (to-do #1834)");
  assert.equal((await b.req("GET", "/v1/status", {"x-nr-app": "chat"})).json.session, undefined, "not a board: no menu");
  assert.equal((await b.keyed("POST", "/v1/session/clear", {})).status, 409);
  await b.hook("Stop");
  s = await until(async () => { const x = await b.session(); return x.clear.ready && x; });
  assert.equal((await b.req("POST", "/v1/session/clear", null, {})).status, 403, "a local program is not his tap");
  assert.deepEqual(b.typed(), []);
  const r = await b.keyed("POST", "/v1/session/clear", {});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(b.typed(), ["/clear"]);
  s = await b.session();
  assert.equal(s.clear.ready, false); assert.match(s.clear.why, /being cleared/); assert.equal(s.after.state, "waiting");
  await b.register("sess-1b", "compact"); await sleep(400);
  assert.deepEqual(b.typed(), ["/clear"], "a compact registration in the window is not the cleared session");
  await b.register("sess-2", "clear", "%9"); await sleep(400);
  assert.deepEqual(b.typed(), ["/clear"], "another pane is not it");
  b.tm.inMode(true); // the pane in copy mode: the wake line waits and is tried again (code review 5)
  await b.register("sess-2", "clear"); await sleep(500);
  assert.deepEqual(b.typed(), ["/clear"], "never typed into copy mode");
  assert.match((await b.session()).after.state, /waking/);
  b.tm.inMode(false);
  await until(() => b.typed().length === 2);
  assert.match(b.typed()[1], /^Roundhouse: the board cleared this session\. Start the chat watcher now/);
  s = await until(async () => { const x = await b.session(); return x.after.state === "back" && x; });
  await b.hook("Stop", "sess-2");
  await until(async () => (await b.session()).clear.ready, 3000);
});

test("Clear refused after it typed (to-do #2095): while it looks, and after, the status never says Claude is being cleared", async t => {
  const b = await bridge(t);
  await b.register(); await b.hook("Stop");
  await until(async () => { const x = await b.session(); return x.clear.ready && x; });
  b.tm.dialogOnType(); // a dialog comes up as /clear goes in: no Return, and about 2 s of looking
  let answer = null; const seen = [];
  const press = b.keyed("POST", "/v1/session/clear", {}).then(r => { answer = r; });
  while (!answer) { const x = await b.session(); if (!answer) seen.push(x.after || null); await sleep(100); }
  await press;
  assert.equal(answer.status, 409); assert.match(answer.json.error.message, /^\/clear was not sent: /);
  assert.ok(seen.length > 2); assert.deepEqual(seen.filter(Boolean), [], "no \"Clearing...\" while it looks");
  assert.equal(b.tm.calls().filter(a => a.at(-1) === "Enter").length, 0);
  const s = await b.session();
  assert.equal(s.after, undefined); assert.equal(s.clear.ready, true, "the lock is let go");
});

test("Restart: works mid-turn, says what stops with it, respawns the pane, closes the old session's cards, wakes the new one", async t => {
  const b = await bridge(t, {env: {BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort()}}); // a decision path, so a permission card opens
  await b.register(); await b.hook("PreToolUse");
  assert.equal((await b.req("POST", "/v1/agents", null, {id: "w1", event: "start", label: "A worker"})).status, 200);
  const card = {id: "ask-" + "x".repeat(10), kind: "permission", session: "sess-1", tool: "Bash", summary: "ls", detail: "", repo: "r", agent_type: "", app: "chat", hash: "h".repeat(64)};
  b.req("POST", "/v1/asks", null, card).catch(() => {}); // the hook long-polls its card: do not wait on it
  await until(async () => (await b.req("GET", "/v1/asks")).json.asks.length === 1);
  const s = await until(async () => { const x = await b.session(); return x && x.restart.ready && x; });
  assert.deepEqual({midTurn: s.restart.midTurn, workers: s.restart.workers, cards: s.restart.cards}, {midTurn: true, workers: 1, cards: 1});
  assert.equal((await b.req("POST", "/v1/session/restart", null, {})).status, 403);
  assert.equal(b.respawns().length, 0);
  const r = await b.keyed("POST", "/v1/session/restart", {});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(b.respawns(), [["-S", "/tmp/fake-tmux-sock", "respawn-pane", "-k", "-t", "%3"]]);
  assert.equal((await b.keyed("POST", "/v1/session/restart", {})).status, 409, "one at a time");
  assert.equal((await b.keyed("POST", "/v1/session/compact", {})).status, 409, "nothing else types meanwhile");
  await b.register("sess-new", "clear"); await sleep(400);
  assert.deepEqual(b.typed(), [], "after Restart the new session starts (source startup), not clear");
  await b.register("sess-new", "startup");
  await until(() => b.typed().length === 1);
  assert.match(b.typed()[0], /the board restarted this session/);
  assert.equal((await b.req("GET", "/v1/asks")).json.asks.length, 0, "the old session's card closed");
  await until(async () => (await b.session()).after.state === "back");
});

test("Restart refused for a pane no launcher started; no wake comes back: the status says to look at the terminal", async t => {
  const b = await bridge(t, {start: "\"-zsh\""});
  await b.register(); await b.hook("Stop");
  const s = await until(async () => { const x = await b.session(); return x && !/checking/.test(x.restart.why) && x; });
  assert.equal(s.restart.ready, false); assert.match(s.restart.why, /not started by a Roundhouse launcher/);
  assert.equal((await b.keyed("POST", "/v1/session/restart", {})).status, 409);
  assert.equal(b.respawns().length, 0);
  await until(async () => (await b.session()).clear.ready);
  assert.equal((await b.keyed("POST", "/v1/session/clear", {})).status, 200);
  const lost = await until(async () => { const x = await b.session(); return x.after.state === "lost" && x; }, 6000);
  assert.match(lost.after.why, /did not come back after Clear; look at its terminal/);
  await until(async () => (await b.session()).clear.ready, 3000); // the lock is let go
  await b.register("sess-late", "clear"); // it comes back late after all: woken, no longer "lost" (code review 4)
  await until(() => b.typed().length === 2);
  await until(async () => (await b.session()).after.state === "back");
});

test("the app's board (to-do #1834): a paired device clears and restarts; an unpaired one, a forged key and a caller without the bridge's token are refused, and nothing is typed", async t => {
  const TOKEN = "tok-reset", bearer = {authorization: "Bearer " + TOKEN};
  const b = await bridge(t, {args: ["--token", TOKEN]});
  const plain = b.req; // the session's own calls carry the token too
  b.req = (method, p, headers, body) => plain(method, p, {...bearer, ...(headers || {})}, body);
  await b.register(); await b.hook("Stop");
  const board = {"x-nr-board": "app", "x-nr-app": "chat", "x-nr-device": "ipad-1"};
  const key = pairedApp(path.join(b.dir, "jobs", "state"))["x-nr-app-key"], paired = {...board, "x-nr-app-key": key};
  const s = await until(async () => { const x = (await b.req("GET", "/v1/status", paired)).json.session; return x && x.clear.ready && x.restart.ready && x; });
  assert.deepEqual([s.clear.why, s.restart.why], ["", ""]);
  for (const kind of ["clear", "restart"]) {
    const p = "/v1/session/" + kind;
    for (const [who, headers] of [["never paired", board], ["a forged key", {...board, "x-nr-app-key": "x".repeat(43)}], ["another device with the key", {...paired, "x-nr-device": "ipad-2"}]]) {
      const r = await b.req("POST", p, headers, {});
      assert.deepEqual([r.status, r.json.error.code], [403, "person-proof"], kind + ": " + who);
    }
    for (const auth of [{}, {authorization: "Bearer nope"}]) {
      const r = await plain("POST", p, {...paired, ...auth}, {});
      assert.deepEqual([r.status, r.json.error.code], [401, "token"], kind + ": paired, but without the bridge's token");
    }
    assert.equal((await b.req("GET", p, paired)).status, 403, "POST only");
  }
  assert.deepEqual([b.typed(), b.respawns()], [[], []]);
  const c = await b.req("POST", "/v1/session/clear", paired, {});
  assert.equal(c.status, 200, c.text); assert.deepEqual(b.typed(), ["/clear"]);
  assert.match(b.out(), /clear \(app board\)/);
  await b.register("sess-1b", "clear");
  await until(async () => { const x = (await b.req("GET", "/v1/status", paired)).json.session; return x.after && x.after.state === "back" && x.restart.ready; });
  const r = await b.req("POST", "/v1/session/restart", paired, {});
  assert.equal(r.status, 200, r.text); assert.equal(b.respawns().length, 1);
});
