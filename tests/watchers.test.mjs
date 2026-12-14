// tests/watchers.test.mjs — Watchers phase 1 (docs/plans/2026-12-15-watchers.md; to-do #480): the store (bridge/watchers.mjs:
// bounds, refusals, ok / late / error), the CLI's --service-beat, tools/service-beat.mjs, and /v1/watchers on a real
// bridge (a process on this Mac writes; the board key and a web page may only read).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import http from "node:http";
import {mkdtempSync, rmSync, writeFileSync, readFileSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {watchersLoad, watchersSave, watcherBeat, watcherParse, watchersView, watcherState, watcherBeatText, WATCHERS_MAX, WATCHER_LABEL_MAX, WATCHER_ERROR_MAX, WATCHER_EVERY_DEFAULT_S} from "../bridge/watchers.mjs";
import {watcherArgs} from "../bridge/server.mjs";
import {boardRouteOk, appBoardRouteOk} from "../bridge/board.mjs";
import {beatArgs, serviceBeat} from "../tools/service-beat.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";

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

test("--service-beat parses; tools/service-beat.mjs sends the same words and never throws; the Mac's board may read /v1/watchers, the app's board not yet", () => {
  assert.deepEqual(watcherArgs(["--service-beat", "ci-watch", "--label", "CI failures", "--every", "300"], "--service-beat"), {method: "POST", path: "/v1/watchers", body: {id: "ci-watch", label: "CI failures", everySec: 300}});
  assert.deepEqual(watcherArgs(["--service-beat", "x", "--label", "X", "--error", "boom"], "--service-beat"), {method: "POST", path: "/v1/watchers", body: {id: "x", label: "X", error: "boom"}});
  assert.throws(() => watcherArgs(["--service-beat", "x"], "--service-beat"), /needs the watcher's id and --label/);
  assert.throws(() => watcherArgs(["--service-beat", "x", "--label", "X", "--every", "soon"], "--service-beat"), /whole number/);
  assert.deepEqual(beatArgs({id: "a", label: "A", everySec: 300, error: "--x\nfailed"}), ["--service-beat", "a", "--label", "A", "--every", "300", "--error=--x failed"]);
  assert.deepEqual(beatArgs({id: "a", label: "A", everySec: 300, error: ""}), ["--service-beat", "a", "--label", "A", "--every", "300"]);
  assert.equal(serviceBeat([path.join(tmpdir(), "no-such-cli-" + process.pid)], {id: "a", label: "A"}), false, "a missing CLI is false, not a throw");
  assert.equal(watcherBeatText({id: "a", everySec: 300}), "watcher a: ok, next due in 5 min");
  assert.ok(boardRouteOk("GET", "/v1/watchers")); assert.ok(!boardRouteOk("POST", "/v1/watchers"));
  assert.ok(!appBoardRouteOk("GET", "/v1/watchers"), "phase 1: the Mac's board only (APP_BOARD_MAC_ONLY)");
});

// ---------------------------------------------------------------- a real bridge
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
async function bridge(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-watchers-"));
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}, stdio: ["ignore", "pipe", "pipe"]});
  t.after(() => { child.kill("SIGKILL"); rmSync(dir, {recursive: true, force: true, maxRetries: 10}); });
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  return {port, dir, out: () => out};
}
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = http.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(data != null ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {}), ...(headers || {})}}, res => {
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
  assert.deepEqual((await raw(B.port, "GET", "/v1/watchers")).json, {watchers: []}, "no beat yet: none");
  const a = await cli(B.port, "--service-beat", "ci-watch", "--label", "CI failures", "--every", "300");
  assert.equal(a.code, 0, a.out); assert.match(a.out, /watcher ci-watch: ok, next due in 5 min/);
  const e = await cli(B.port, "--service-beat", "live-merge", "--label", "Live merger", "--error", "<b>$(whoami)</b> secret-ish");
  assert.equal(e.code, 0, e.out);
  const g = (await raw(B.port, "GET", "/v1/watchers")).json.watchers;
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
  assert.equal((await raw(B.port, "GET", "/v1/watchers")).json.watchers.length, 2, "a refused beat changes nothing");
  const m = await cli(B.port, "--service-beat", "x");
  assert.equal(m.code, 2); assert.match(m.out, /needs the watcher's id and --label/);
});
