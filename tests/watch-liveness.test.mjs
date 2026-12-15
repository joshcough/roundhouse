// tests/watch-liveness.test.mjs — the watcher's liveness (to-do #277): /health, /v1/status and /v1/ai-session carry
// `watcher` {alive, since, lastPoll, downSince, earOff, aiRegistered, notListening, notice}; `--status` with no text
// prints it. A real bridge on a free high port, with the alive and not-listening windows shortened by env.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {writeFileSync, unlinkSync} from "node:fs";
import path from "node:path";
import {startBridgeProc, RUN_BRIDGE} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function bridge(t) {
  const dir = tempDir(t, "nr-watch-live-");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_WATCH_ALIVE_MS: "1500", BRIDGE_NOT_LISTENING_MS: "700"}});
  const B = "http://127.0.0.1:" + port;
  return {port, B, state: path.join(dir, "jobs", "state"), get: p => fetch(B + p).then(r => r.json()),
    post: (p, o) => fetch(B + p, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(o)}).then(r => r.json())};
}
const cli = (port, ...args) => new Promise(res => { const c = spawn(process.execPath, [RUN_BRIDGE, "--port", String(port), ...args], {stdio: ["ignore", "pipe", "pipe"]}); let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; }); c.on("exit", code => res({code, o})); });

test("watcher liveness: /health says alive and since when; no AI registered is never 'not listening'; a registered AI with no watcher for the window is", async t => {
  const b = await bridge(t);
  let w = (await b.get("/health")).watcher;
  assert.equal(w.alive, false); assert.equal(w.aiRegistered, false); assert.equal(w.notListening, false); assert.equal(w.notice, null);
  await b.post("/v1/ai-session", {session: "sess-live-1", terminal: "tab-1", pid: process.pid});
  await sleep(900);
  w = (await b.get("/health")).watcher;
  assert.equal(w.aiRegistered, true); assert.equal(w.alive, false);
  assert.equal(w.notListening, true, JSON.stringify(w)); assert.match(w.notice, /^Claude isn't listening/);
  assert.equal((await b.get("/v1/status")).watcher.notListening, true, "the board's poll carries it");
  assert.equal((await b.get("/v1/ai-session")).watcher.notListening, true);
  const c1 = await cli(b.port, "--status");
  assert.equal(c1.code, 0, c1.o); assert.match(c1.o, /^watcher: NOT alive/); assert.match(c1.o, /Claude isn't listening/);

  const t0 = Date.now();
  await b.get("/v1/terminal?since=0&app=chat&ear=1");
  w = (await b.get("/health")).watcher;
  assert.equal(w.alive, true); assert.equal(w.notListening, false); assert.equal(w.notice, null);
  assert.ok(w.since >= t0 - 50 && w.since <= Date.now(), "since: this stretch's first poll");
  const since = w.since;
  await sleep(300); await b.get("/v1/terminal?since=0&app=chat&ear=1");
  assert.equal((await b.get("/health")).watcher.since, since, "a poll inside the stretch keeps its start");
  // The watcher's long-poll stays parked while the CLI starts: on a loaded Mac a node start took longer than the 1.5 s
  // alive window, and --status then said "NOT alive ... last poll 2 s ago" with nothing wrong.
  const held = new AbortController();
  const holding = fetch(b.B + "/v1/terminal?since=999&app=chat&ear=1&wait=25", {signal: held.signal}).catch(() => {});
  const c2 = await cli(b.port, "--status");
  held.abort(); await holding;
  assert.match(c2.o, /^watcher: alive since /);
  // a parked long-poll is alive however long it waits
  const parked = fetch(b.B + "/v1/terminal?since=999&app=chat&ear=1&wait=3").then(r => r.json());
  await sleep(2000);
  assert.equal((await b.get("/health")).watcher.alive, true, "parked: alive");
  await parked;
  // a plain GET (a health check, no ear=1) is not a watcher
  await sleep(1700);
  await b.get("/v1/terminal?since=0&app=chat");
  w = (await b.get("/health")).watcher;
  assert.equal(w.alive, false); assert.equal(w.notListening, true);
  // ear.off: the person is at the terminal on purpose, so no notice
  writeFileSync(path.join(b.state, "ear.off"), "");
  w = (await b.get("/health")).watcher;
  assert.equal(w.earOff, true); assert.equal(w.notListening, false);
  unlinkSync(path.join(b.state, "ear.off"));
  // a new stretch starts a new since
  await b.get("/v1/terminal?since=0&app=chat&ear=1");
  assert.ok((await b.get("/health")).watcher.since > since);
});
