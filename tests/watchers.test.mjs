// tests/watchers.test.mjs — Watchers phase 1 (docs/plans/2026-12-15-watchers.md; to-do #480): the store (bridge/watchers.mjs:
// bounds, refusals, ok / late / error), the CLI's --service-beat, tools/service-beat.mjs, and /v1/watchers on a real
// bridge (a process on this Mac writes; the board key and a web page may only read).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {mkdtempSync, rmSync, writeFileSync, readFileSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {watchersLoad, watchersSave, watcherBeat, watcherParse, watchersView, watcherState, watcherBeatText, WATCHERS_MAX, WATCHER_LABEL_MAX, WATCHER_ERROR_MAX, WATCHER_EVERY_DEFAULT_S} from "../bridge/watchers.mjs";
import {watcherArgs} from "../bridge/server.mjs";
import {sortWatchers} from "../views/watchers.mjs"; // thin bridge M8: the list as the board draws it
import {boardRouteOk, appBoardRouteOk} from "../bridge/board.mjs";
import {beatArgs, serviceBeat} from "../tools/service-beat.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const T = 1_800_000_000_000, MIN = 60000;

test("a beat is stored with the bridge's clock; ok, then late after two missed intervals, error while the newest beat has one", () => {
  const box = {watchers: {}};
  watcherBeat(box, {id: "ci-watch", label: "CI failures", everySec: 300}, T);
  assert.equal(watcherState(box.watchers["ci-watch"], T + 10 * MIN), "ok", "missed one run: still ok");
  assert.equal(watcherState(box.watchers["ci-watch"], T + 10 * MIN + 1), "late", "missed two runs: late");
  watcherBeat(box, {id: "ci-watch", label: "CI failures", everySec: 300, error: "o/r: HTTP 502"}, T + MIN);
  const v = watchersView(box, T + 2 * MIN).watchers[0];
  assert.deepEqual(v, {id: "ci-watch", label: "CI failures", at: T + MIN, everySec: 300, nextAt: T + 6 * MIN, state: "error", error: "o/r: HTTP 502", okAt: T}, "okAt stays the last good pass");
  watcherBeat(box, {id: "ci-watch", label: "CI failures", everySec: 300}, T + 3 * MIN);
  assert.equal(watchersView(box, T + 3 * MIN).watchers[0].state, "ok", "a good pass clears the error");
  assert.equal(box.watchers["ci-watch"].error, undefined);
  watcherBeat(box, {id: "nightly", label: "Nightly"}, T + 4 * MIN);
  assert.equal(box.watchers.nightly.everySec, WATCHER_EVERY_DEFAULT_S);
  assert.deepEqual(watchersView(box, T + 4 * MIN).watchers.map(w => w.id), ["nightly", "ci-watch"], "newest beat first");
});

test("limits: ids, labels, errors and every are checked or capped; past the cap the one heard from longest ago goes", () => {
  for (const [b, rx] of [[null, /a beat is/], [{id: "Bad Id", label: "x"}, /id is/], [{id: "../x", label: "x"}, /id is/], [{id: "a".repeat(41), label: "x"}, /id is/], [{id: "a", label: "  "}, /needs a label/], [{id: "a", label: "x", everySec: 5}, /every is/], [{id: "a", label: "x", everySec: 1.5}, /every is/], [{id: "a", label: "x", everySec: 8 * 24 * 3600}, /every is/]]) {
    assert.throws(() => watcherParse(b), e => e.code === 400 && rx.test(e.message), JSON.stringify(b));
  }
  const p = watcherParse({id: "a", label: "L".repeat(500) + "\n x", error: "E\n".repeat(500)});
  assert.equal([...p.label].length, WATCHER_LABEL_MAX); assert.ok(p.label.endsWith("…"));
  assert.equal([...p.error].length, WATCHER_ERROR_MAX); assert.doesNotMatch(p.error, /\n/, "one line");
  const box = {watchers: {}};
  for (let i = 0; i < WATCHERS_MAX; i++) watcherBeat(box, {id: "w" + i, label: "W" + i}, T + i);
  watcherBeat(box, {id: "w0", label: "W0"}, T + 100); // w0 is now the newest; w1 the oldest
  watcherBeat(box, {id: "new", label: "New"}, T + 200);
  assert.equal(Object.keys(box.watchers).length, WATCHERS_MAX);
  assert.ok(box.watchers.w0 && box.watchers.new && !box.watchers.w1, "the oldest beat went, not the first id");
  const before = JSON.stringify(box);
  assert.throws(() => watcherBeat(box, {id: "x", label: ""}, T));
  assert.equal(JSON.stringify(box), before, "a refused beat changes nothing");
});

test("the file: written 600, read back; a broken file or a bad entry is none, not a crash", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-watchers-")), f = path.join(dir, "watchers-state.json");
  try {
    assert.deepEqual(watchersLoad(f), {watchers: {}});
    const box = {watchers: {}}; watcherBeat(box, {id: "a", label: "A", everySec: 60, error: "x"}, T);
    watchersSave(f, box);
    assert.equal(statSync(f).mode & 0o777, 0o600);
    assert.deepEqual(watchersLoad(f), box);
    writeFileSync(f, "{nope"); assert.deepEqual(watchersLoad(f), {watchers: {}});
    writeFileSync(f, JSON.stringify({watchers: {"Bad Id": {label: "x", at: 1}, ok: {label: "Ok", at: T, everySec: 1}}}));
    assert.deepEqual(watchersLoad(f), {watchers: {ok: {label: "Ok", at: T, everySec: WATCHER_EVERY_DEFAULT_S}}}, "a bad id dropped, a bad every defaulted");
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test("--service-beat parses; tools/service-beat.mjs sends the same words and never throws; both boards may read /v1/watchers, only the Mac's may change a watcher", () => {
  assert.deepEqual(watcherArgs(["--service-beat", "ci-watch", "--label", "CI failures", "--every", "300"], "--service-beat"), {method: "POST", path: "/v1/watchers", body: {id: "ci-watch", label: "CI failures", everySec: 300}});
  assert.deepEqual(watcherArgs(["--service-beat", "x", "--label", "X", "--error", "boom"], "--service-beat"), {method: "POST", path: "/v1/watchers", body: {id: "x", label: "X", error: "boom"}});
  assert.throws(() => watcherArgs(["--service-beat", "x"], "--service-beat"), /needs the watcher's id and --label/);
  assert.throws(() => watcherArgs(["--service-beat", "x", "--label", "X", "--every", "soon"], "--service-beat"), /whole number/);
  assert.deepEqual(beatArgs({id: "a", label: "A", everySec: 300, error: "--x\nfailed"}), ["--service-beat", "a", "--label", "A", "--every", "300", "--error=--x failed"]);
  assert.deepEqual(beatArgs({id: "a", label: "A", everySec: 300, error: ""}), ["--service-beat", "a", "--label", "A", "--every", "300"]);
  assert.equal(serviceBeat([path.join(tmpdir(), "no-such-cli-" + process.pid)], {id: "a", label: "A"}), false, "a missing CLI is false, not a throw");
  assert.equal(watcherBeatText({id: "a", everySec: 300}), "watcher a: ok, next due in 5 min");
  assert.ok(boardRouteOk("GET", "/v1/watchers")); assert.ok(!boardRouteOk("POST", "/v1/watchers"));
  assert.ok(appBoardRouteOk("GET", "/v1/watchers"), "phase 4: the app's board shows the line too (through the relay)");
  for (const p of ["/v1/watchers/ci", "/v1/watchers/issues/run"]) { assert.ok(boardRouteOk("POST", p), p); assert.ok(!appBoardRouteOk("POST", p), p); }
  for (const p of ["/v1/watchers/other", "/v1/watchers/ci/run/x", "/v1/watchers/ci/"]) assert.ok(!boardRouteOk("POST", p), p);
});

// ---------------------------------------------------------------- a real bridge
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
async function bridge(t) {
  const dir = tempDir(t, "nr-watchers-");
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  return {port, dir, out: () => out};
}
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(data != null ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {}), ...(headers || {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
const cli = (port, ...a) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN, ...a, "--port", String(port)], {env: {...process.env, NR_TEST_PROFILE: "{}"}, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { out += d; });
  c.on("exit", code => resolve({code, out}));
});

test("bridge: --service-beat stores a beat; GET /v1/watchers serves it with its state; a web page's and the board's POST are refused", async t => {
  const B = await bridge(t);
  assert.deepEqual(sortWatchers((await raw(B.port, "GET", "/v1/watchers")).json.watchers).map(w => [w.id, w.state]), [["ci", "off"], ["issues", "off"], ["changes", "off"], ["stories", "off"], ["minutes", "off"], ["merge", "new"], ["relay", "off"], ["work", "new"], ["decisions", "new"], ["plan", "off"], ["disk", "new"], ["worktrees", "new"], ["processes", "new"]], "no beat yet: the bridge's own watchers, off (plan: this bridge runs without Claude; disk is on by default; minutes and relay only once set up)");
  const a = await cli(B.port, "--service-beat", "ci-watch", "--label", "CI failures", "--every", "300");
  assert.equal(a.code, 0, a.out); assert.match(a.out, /watcher ci-watch: ok, next due in 5 min/);
  const e = await cli(B.port, "--service-beat", "live-merge", "--label", "Live merger", "--error", "<b>$(whoami)</b> secret-ish");
  assert.equal(e.code, 0, e.out);
  const g = (await raw(B.port, "GET", "/v1/watchers")).json.watchers.filter(w => w.by !== "bridge");
  assert.deepEqual(g.map(w => [w.id, w.state]), [["live-merge", "error"], ["ci-watch", "ok"]]);
  assert.equal(g[0].error, "<b>$(whoami)</b> secret-ish", "error text is data, stored as sent");
  assert.equal(g[1].nextAt, g[1].at + 300000);
  assert.equal(statSync(path.join(B.dir, "jobs", "state", "watchers-state.json")).mode & 0o777, 0o600);
  assert.doesNotMatch(B.out(), /whoami|secret-ish/, "the log has the id only");
  assert.equal((await raw(B.port, "POST", "/v1/watchers", {origin: "https://evil.example"}, {id: "x", label: "X"})).status, 403);
  const page = await raw(B.port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  assert.ok(key, "the board page has its key");
  assert.equal((await raw(B.port, "GET", "/v1/watchers", {"x-board-key": key, "sec-fetch-site": "same-origin"})).status, 200);
  assert.equal((await raw(B.port, "POST", "/v1/watchers", {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + B.port}, {id: "x", label: "X"})).status, 403);
  const bad = await raw(B.port, "POST", "/v1/watchers", {}, {id: "x", label: "X", everySec: 1});
  assert.equal(bad.status, 400); assert.match(bad.json.error.message, /every is/);
  assert.equal((await raw(B.port, "GET", "/v1/watchers")).json.watchers.length, WATCHER_TABLE.length + 2, "a refused beat changes nothing (WATCHER_TABLE.length of the bridge's own, 2 beats)");
  // a retired job's line goes with {delete: true}, from this Mac only; the bridge's own watchers have no such thing
  const local = {"content-type": "application/json"};
  assert.equal((await raw(B.port, "POST", "/v1/watchers/ci-watch", {origin: "https://evil.example"}, {delete: true})).status, 403);
  assert.equal((await raw(B.port, "POST", "/v1/watchers/ci-watch", local, {on: false})).status, 400);
  assert.deepEqual((await raw(B.port, "POST", "/v1/watchers/ci-watch", local, {delete: true})).json, {deleted: "ci-watch"});
  assert.equal((await raw(B.port, "POST", "/v1/watchers/ci-watch", local, {delete: true})).status, 404);
  assert.equal((await raw(B.port, "POST", "/v1/watchers/__proto__", local, {delete: true})).status, 404);
  assert.notEqual((await raw(B.port, "POST", "/v1/watchers/ci", local, {delete: true})).status, 200);
  assert.equal((await raw(B.port, "GET", "/v1/watchers")).json.watchers.length, WATCHER_TABLE.length + 1);
  const m = await cli(B.port, "--service-beat", "x");
  assert.equal(m.code, 2); assert.match(m.out, /needs the watcher's id and --label/);
});

// ---------------------------------------------------------------- phase 3: the bridge runs the watchers (to-do #483)
import {EventEmitter} from "node:events";
import {watcherScheduler, watchersConfigLoad, watchersConfigPatch, watchersViewAll, watcherSettingsView, WATCHER_FAILS_ROW, WATCHER_KILL_GRACE_MS, WATCHER_TABLE} from "../bridge/watchers.mjs";

// A fake world: a clock, children that exit when told, kill() that records its calls, timers fired by hand.
function world(t, cfg = {ci: {on: true, owners: ["me"]}, minutes: {on: false}, disk: {on: false}, worktrees: {on: false}, processes: {on: false}, work: {on: false}, merge: {on: false}, decisions: {on: false}, plan: {on: false}}) {
  const dir = tempDir(t, "nr-sched-");
  writeFileSync(path.join(dir, "watchers.json"), JSON.stringify(cfg));
  let clock = T; const kids = [], kills = [], timers = [], alive = new Set(), failing = [], recovered = [];
  const spawn = (cmd, args, opts) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    c.pid = 1000 + kids.length; c.cmd = cmd; c.args = args; c.opts = opts; alive.add(c.pid);
    c.finish = (code, err = "") => { if (err) c.stderr.emit("data", err); alive.delete(c.pid); c.emit("exit", code, null); };
    kids.push(c); return c;
  };
  const kill = (pid, sig) => { kills.push([pid, sig]); if (sig === 0) { if (!alive.has(Math.abs(pid))) throw Object.assign(new Error("ESRCH"), {code: "ESRCH"}); return; } };
  const s = watcherScheduler({stateFile: path.join(dir, "watchers-state.json"), configDir: dir, toolsDir: "/tools", node: "/node", env: {BRIDGE_URL: "http://127.0.0.1:1"}, spawn, kill, now: () => clock,
    onFailing: (id, label, error) => { failing.push([id, label, error]); return 77; }, onRecovered: (id, todo) => recovered.push([id, todo]),
    setTimer: (fn, ms) => { const x = {fn, ms}; timers.push(x); return x; }, clearTimer: x => { if (x) x.cleared = true; }});
  const state = () => watchersLoad(path.join(dir, "watchers-state.json")).watchers;
  return {dir, s, kids, kills, timers, alive, failing, recovered, state, at: ms => { clock = ms; }, now: () => clock};
}

test("scheduler: an on watcher runs ONE niced, detached pass when due; the next is due an interval after it ends; off ones never run", t => {
  const w = world(t);
  w.s.start();
  assert.equal(w.s.tick(), null, "nothing at once on a bridge start: a new watcher is staggered");
  w.at(T + 30000);
  assert.equal(w.s.tick(), "ci");
  const c = w.kids[0];
  assert.deepEqual([c.cmd, ...c.args], ["/usr/bin/nice", "-n", "15", "/node", "/tools/ci-watch.mjs", "--once"]);
  assert.equal(c.opts.detached, true); assert.equal(c.opts.env.WATCHER_BY_BRIDGE, "1"); assert.equal(c.opts.env.BRIDGE_URL, "http://127.0.0.1:1");
  assert.equal(w.state().ci.pid, c.pid, "the running pass's pid is in the file (a restart stops it)");
  assert.equal(w.s.tick(), null, "one pass at a time");
  w.at(T + 90000); c.finish(0);
  const e = w.state().ci;
  assert.deepEqual([e.at, e.exit, e.okAt, e.nextAt, e.pid, e.error], [T + 90000, 0, T + 90000, T + 90000 + 300000, undefined, undefined]);
  w.at(T + 90000 + 299000); assert.equal(w.s.tick(), null);
  w.at(T + 90000 + 300000); assert.equal(w.s.tick(), "ci");
  assert.equal(w.kids.length, 2); assert.ok(!w.kids.some(k => k.args.includes("/tools/todo-sources-poll.mjs")), "issues is off");
});

test("scheduler: a failing pass backs off 1x, 2x, 4x; the third in a row files ONE row, a good pass ticks it", t => {
  const w = world(t);
  const pass = (code, err) => { w.s.runNow("ci"); w.kids.at(-1).finish(code, err); return w.state().ci; };
  let e = pass(1, "ci-watch: o/r: HTTP 502\nci-watch: o/x: HTTP 503 Service Unavailable\n");
  assert.equal(e.error, "o/x: HTTP 503 Service Unavailable", "the last stderr line, its tool prefix dropped");
  assert.equal(e.nextAt - e.at, 300000); assert.equal(e.fails, 1);
  e = pass(1, "boom"); assert.equal(e.nextAt - e.at, 600000);
  assert.deepEqual(w.failing, []);
  e = pass(2, "boom 3"); assert.equal(e.nextAt - e.at, 1200000); assert.equal(e.fails, WATCHER_FAILS_ROW);
  assert.deepEqual(w.failing, [["ci", "CI failures", "boom 3"]]); assert.equal(e.failTodo, 77);
  pass(1, "boom 4");
  assert.equal(w.failing.length, 1, "one row, not one per pass");
  e = pass(0);
  assert.deepEqual(w.recovered, [["ci", 77]]); assert.equal(e.failTodo, undefined); assert.equal(e.fails, undefined); assert.equal(e.error, undefined);
});

test("scheduler: a hung pass is stopped by group (TERM, then KILL) at its timeout and counts as failed", t => {
  const w = world(t);
  w.s.runNow("ci");
  const c = w.kids[0];
  assert.equal(w.timers[0].ms, 600000);
  w.timers[0].fn();
  assert.deepEqual(w.kills, [[-c.pid, "SIGTERM"]]);
  assert.equal(w.timers[1].ms, WATCHER_KILL_GRACE_MS);
  w.timers[1].fn();
  assert.deepEqual(w.kills.at(-1), [-c.pid, "SIGKILL"]);
  c.finish(null);
  assert.equal(w.state().ci.error, "ran past its 10 min time limit and was stopped");
  assert.equal(w.s.running(), null);
});

test("scheduler: a bridge restart neither runs a watcher twice nor early: a pass left running is stopped, the next waits a minute; nextAt is kept", t => {
  const w = world(t, {ci: {on: true, owners: ["me"]}, issues: {on: true, github: ["o/r"]}, minutes: {on: false}, disk: {on: false}, worktrees: {on: false}, processes: {on: false}, work: {on: false}, merge: {on: false}, decisions: {on: false}, plan: {on: false}});
  w.s.runNow("ci");
  const c = w.kids[0];
  // the bridge dies here; its child (detached) lives on
  const w2 = watcherScheduler({stateFile: path.join(w.dir, "watchers-state.json"), configDir: w.dir, toolsDir: "/tools", spawn: () => { throw new Error("must not run"); }, kill: (pid, sig) => { w.kills.push([pid, sig]); if (sig === 0 && !w.alive.has(pid)) throw Object.assign(new Error("ESRCH"), {code: "ESRCH"}); }, now: () => T + 1000});
  w2.start();
  assert.deepEqual(w.kills, [[c.pid, 0], [-c.pid, "SIGKILL"]], "the old pass's group is stopped");
  const e = watchersLoad(path.join(w.dir, "watchers-state.json")).watchers;
  assert.deepEqual([e.ci.error, e.ci.fails, e.ci.nextAt, e.ci.pid, e.ci.interruptedAt], [undefined, undefined, T + 1000 + 60000, undefined, T + 1000], "interrupted, not failed (msg #681)");
  assert.equal(watchersViewAll(watchersLoad(path.join(w.dir, "watchers-state.json")), watchersConfigLoad(w.dir), T + 2000).watchers.find(x => x.id === "ci").state, "new", "not failing on the board");
  assert.equal(e.issues.nextAt, T + 1000 + 60000, "the second watcher staggered a minute on");
  assert.equal(w2.tick(), null, "nothing runs at once");
});

test("scheduler: a pass killed by a restart is interrupted, never a failure: no error, no backoff, no fail counted; an old restart error is undone (msg #681)", t => {
  const w = world(t);
  // a good pass, then a failed one (fails 1), then a pass the bridge stop takes
  w.s.runNow("ci"); w.at(T + 1000); w.kids[0].finish(0);
  w.s.runNow("ci"); w.at(T + 2000); w.kids[1].finish(1, "boom");
  w.s.runNow("ci"); const c = w.kids[2];
  w.s.stop();
  assert.deepEqual(w.kills.at(-1), [-c.pid, "SIGTERM"]);
  c.finish(null); // its exit after the stop is not read as a failed pass
  let e = w.state().ci;
  assert.deepEqual([e.error, e.fails, e.at, e.pid], ["boom", 1, T + 2000, c.pid], "the last finished pass stands; the pid stays for the next start");
  w.at(T + 5000);
  const w2 = watcherScheduler({stateFile: path.join(w.dir, "watchers-state.json"), configDir: w.dir, toolsDir: "/tools", spawn: () => { throw new Error("must not run"); }, kill: () => { throw Object.assign(new Error("ESRCH"), {code: "ESRCH"}); }, now: () => T + 5000});
  w2.start();
  e = w.state().ci;
  assert.deepEqual([e.error, e.fails, e.nextAt, e.pid, e.interruptedAt], ["boom", 1, T + 5000 + 60000, undefined, T + 5000], "no fail counted for the interrupted pass; run again a minute on");
  // an older bridge's record: the restart counted as a failure
  const box = watchersLoad(path.join(w.dir, "watchers-state.json"));
  box.watchers.ci = {...box.watchers.ci, error: "stopped by a bridge restart", fails: 1, nextAt: T + 99 * MIN};
  watchersSave(path.join(w.dir, "watchers-state.json"), box);
  w2.start();
  e = w.state().ci;
  assert.deepEqual([e.error, e.fails, e.nextAt], [undefined, undefined, T + 5000 + 60000], "undone: no error, no fail, no backoff");
  // the next pass ends well: interruptedAt goes
  w.s.runNow("ci"); w.kids.at(-1).finish(0);
  assert.equal(w.state().ci.interruptedAt, undefined);
});

test("scheduler: Run now starts at once, or queues behind the running one; issues gets watchers.json", t => {
  const w = world(t, {ci: {on: true, owners: ["me"]}, issues: {on: true, github: ["o/r"]}, minutes: {on: false}, disk: {on: false}, worktrees: {on: false}, processes: {on: false}, work: {on: false}, merge: {on: false}, decisions: {on: false}, plan: {on: false}});
  assert.deepEqual(w.s.runNow("issues"), {started: true});
  assert.deepEqual(w.kids[0].args.slice(3), ["/tools/todo-sources-poll.mjs", "--once", "--watchers", path.join(w.dir, "watchers.json")]);
  assert.deepEqual(w.s.runNow("issues"), {started: false, running: true});
  assert.deepEqual(w.s.runNow("ci"), {started: false, queued: true});
  w.kids[0].finish(0);
  assert.equal(w.s.tick(), "ci", "the queued one runs on the next look");
  assert.throws(() => w.s.runNow("nope"), e => e.code === 404);
});

test("config: watchers.json is checked; a change is merged and refused when bad; the view hides a launch agent's beat while the bridge runs that watcher", t => {
  const dir = tempDir(t, "nr-wcfg-");
  assert.deepEqual(watchersConfigLoad(dir).ci, {on: false, everySec: 300, owners: [], repos: [], exclude: [], branches: "all", errorLines: true}, "no file: every watcher off");
  let c = watchersConfigPatch(dir, "ci", {on: true, owners: ["me"], everySec: 600});
  assert.deepEqual([c.ci.on, c.ci.owners, c.ci.everySec], [true, ["me"], 600]);
  c = watchersConfigPatch(dir, "ci", {branches: "default"});
  assert.deepEqual([c.ci.on, c.ci.owners, c.ci.branches], [true, ["me"], "default"], "merged, not replaced");
  for (const [id, p, rx] of [["ci", {everySec: 30}, /every is/], ["ci", {owners: ["a/b"]}, /owners/], ["ci", {branches: "some"}, /branches/], ["ci", {on: "yes"}, /on is/], ["issues", {github: ["x/y"]}, /not a setting here/], ["nope", {on: true}, /no watcher/]]) {
    assert.throws(() => watchersConfigPatch(dir, id, p), rx, JSON.stringify(p));
  }
  assert.equal(watchersConfigLoad(dir).ci.everySec, 600, "a refused change wrote nothing");
  writeFileSync(path.join(dir, "watchers.json"), "{nope");
  assert.equal(watchersConfigLoad(dir).bad, true); assert.equal(watchersConfigLoad(dir).ci.on, false, "a broken file: all off, never a crash");
  writeFileSync(path.join(dir, "watchers.json"), JSON.stringify({ci: {on: true, owners: ["me"]}, issues: {on: false, jira: {host: "x", token: {file: "~/.t"}}}}));
  const box = {watchers: {}};
  watcherBeat(box, {id: "ci-watch", label: "CI failures"}, T);
  watcherBeat(box, {id: "nightly", label: "Nightly"}, T);
  assert.throws(() => watcherBeat(box, {id: "ci", label: "x"}, T), /the bridge runs itself/);
  const v = watchersViewAll(box, watchersConfigLoad(dir), T + MIN, {running: "ci"});
  assert.deepEqual(sortWatchers(v.watchers).map(w => [w.id, w.state]), [["ci", "running"], ["issues", "off"], ["changes", "off"], ["stories", "off"], ["minutes", "new"], ["merge", "new"], ["relay", "off"], ["work", "new"], ["decisions", "new"], ["plan", "new"], ["disk", "new"], ["worktrees", "new"], ["processes", "new"], ["nightly", "ok"]], "the old ci-watch beat is hidden while the bridge runs CI");
  assert.deepEqual(watcherSettingsView(watchersConfigLoad(dir)).issues, {on: false, everySec: 300, sources: {github: 0, gitlab: 0, plans: 0, jira: true}}, "no Jira token path on the board");
});

const FAKE_TOOL = `import fs from "node:fs";
const out = process.env.NR_HOOK_STATE + "/fake-" + process.argv[1].split("/").pop() + ".json";
fs.writeFileSync(out, JSON.stringify({argv: process.argv.slice(2), env: {url: process.env.BRIDGE_URL, state: process.env.NR_HOOK_STATE, byBridge: process.env.WATCHER_BY_BRIDGE}}));
if (fs.existsSync(process.env.NR_HOOK_STATE + "/fail")) { console.error("ci-watch: gh: HTTP 401"); process.exit(1); }
`;

test("bridge: the Mac's board turns CI on and the bridge runs its pass with its own address; Run now; failing shows; a web page, the app's board and a bad change are refused", async t => {
  const tools = tempDir(t, "nr-wtools-");
  writeFileSync(path.join(tools, "ci-watch.mjs"), FAKE_TOOL); writeFileSync(path.join(tools, "todo-sources-poll.mjs"), FAKE_TOOL);
  const dir = tempDir(t, "nr-watchers-"), port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools, BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh")}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const st = path.join(dir, "jobs", "state");
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const until = async (f, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out:\n" + out); await new Promise(r => setTimeout(r, 100)); } };
  const get = async () => (await raw(port, "GET", "/v1/watchers")).json.watchers.find(w => w.id === "ci");

  assert.equal((await raw(port, "POST", "/v1/watchers/ci", {origin: "https://evil.example"}, {on: true})).status, 403, "a web page");
  assert.equal((await raw(port, "POST", "/v1/watchers/ci", {"x-nr-board": "app", "x-nr-app": "chat"}, {on: true})).status, 403, "the app's board");
  const bad = await raw(port, "POST", "/v1/watchers/ci", board, {on: true, everySec: 5});
  assert.equal(bad.status, 400); assert.match(bad.json.error.message, /every is/);
  const on = await raw(port, "POST", "/v1/watchers/ci", board, {on: true, owners: ["me"]});
  assert.equal(on.status, 200, on.text);
  assert.deepEqual([on.json.settings.on, on.json.settings.owners], [true, ["me"]]);
  const ran = await until(() => { try { return JSON.parse(readFileSync(path.join(st, "fake-ci-watch.mjs.json"), "utf8")); } catch { return null; } });
  assert.deepEqual(ran, {argv: ["--once"], env: {url: "http://127.0.0.1:" + port, state: st, byBridge: "1"}}, "the bridge's own address and state folder, nothing from a shell");
  const ok = await until(async () => { const w = await get(); return w.state === "ok" && w; });
  assert.equal(ok.on, true); assert.equal(ok.nextAt - ok.at, 300000);
  // Run now, failing this time: the error shows on the line
  writeFileSync(path.join(st, "fail"), "");
  const rn = await raw(port, "POST", "/v1/watchers/ci/run", board, {});
  assert.equal(rn.status, 200, rn.text); assert.ok(rn.json.run.started || rn.json.run.queued, rn.text); // queued when another watcher's pass (one on by default) is running: a loaded machine
  const failed = await until(async () => { const w = await get(); return w.state === "error" && w; });
  assert.equal(failed.error, "gh: HTTP 401"); assert.equal(failed.fails, 1);
  const s = await raw(port, "GET", "/v1/watchers?settings=1", board);
  assert.equal(s.json.editable, true); assert.equal(s.json.settings.ci.on, true); assert.deepEqual(s.json.gh, {error: "gh is not installed"}, "the gh line (a fake, missing gh here)");
  assert.match(out, /watcher ci: pass failed/); assert.doesNotMatch(out, /HTTP 401/, "the log has the id only");
  const off = await raw(port, "POST", "/v1/watchers/ci", board, {on: false});
  assert.equal(off.json.watcher.state, "off");
  assert.equal(JSON.parse(readFileSync(path.join(st, "watchers.json"), "utf8")).ci.on, false);
});
