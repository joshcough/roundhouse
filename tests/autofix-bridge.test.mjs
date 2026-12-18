// tests/autofix-bridge.test.mjs — auto-fix (story #327) through a real bridge: the switch route and who may use it, the
// Changes round that files ONE For Claude row, the served chip and switch list, and that a to-do never serves its
// autofix field. No forge: the rows are posted as the Changes watcher posts them.
import test from "node:test";
import assert from "node:assert/strict";
import * as httpx from "./helpers/http-request.mjs";
import {existsSync, readFileSync} from "node:fs";
import path from "node:path";
import {startBridgeProc, RUN_BRIDGE_PROFILE} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

function raw(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {...(data ? {"content-type": "application/json"} : {}), ...headers}}, res => {
      let text = ""; res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({status: res.statusCode, json, text}); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
}

const URL1 = "https://github.com/Acme/Shop-API/pull/41";
const row = o => ({id: "Acme/Shop-API#41", title: "Rate limiter", state: "open", url: URL1, repo: "Shop-API", source: "rate-limit", target: "main", pipeline: "passed", ...o});
const watched = o => ({id: "Acme/Shop-API#50", title: "Someone else's", state: "open", url: "https://github.com/Acme/Shop-API/pull/50", repo: "Shop-API", source: "x", target: "main", role: "watch", pipeline: "passed", ...o});

test("AC1, AC2, AC4, AC5: the switch from the Mac, a failed round files one row (a repeat none), the chip is served, review/watch rows never", async t => {
  const dir = tempDir(t, "nr-af-");
  const b = await startBridgeProc(t, {script: RUN_BRIDGE_PROFILE, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}});
  const port = b.port, st = path.join(dir, "jobs", "state");
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const round = rows => raw(port, "POST", "/v1/changes", {}, {changes: rows});
  const changes = async () => (await raw(port, "GET", "/v1/changes", board)).json;
  const fixRows = async () => (await raw(port, "GET", "/v1/todos")).json.todos.filter(x => !x.done && /^Fix change /.test(x.title));

  assert.equal((await round([row(), watched()])).status, 200);
  let v = await changes();
  assert.deepEqual(v.autofix, {max: 3, repos: []}, "AC1: off by default, the switch list served");
  assert.equal(v.changes.find(c => c.id === "Acme/Shop-API#41").autofixRepo, "acme/shop-api");
  assert.equal(v.changes.find(c => c.id === "Acme/Shop-API#50").autofixRepo, undefined, "AC4: no switch key on a watched row");

  // AC1: the app's board may not switch it; a bad body is refused with fixed words
  const app = await raw(port, "POST", "/v1/changes/autofix", {"x-nr-board": "app"}, {repo: "acme/shop-api", on: true});
  assert.notEqual(app.status, 200, app.text);
  const bad = await raw(port, "POST", "/v1/changes/autofix", board, {repo: "../secret", on: true});
  assert.equal(bad.status, 400); assert.doesNotMatch(bad.text, /secret/);
  // the Mac's board switches it on; every caller reads the same list
  const sw = await raw(port, "POST", "/v1/changes/autofix", board, {repo: "Acme/Shop-API", on: true});
  assert.equal(sw.status, 200, sw.text);
  assert.deepEqual(sw.json.autofix.repos, ["acme/shop-api"]);
  assert.deepEqual((await raw(port, "GET", "/v1/changes")).json.autofix.repos, ["acme/shop-api"], "the CLI's read agrees");
  assert.ok(existsSync(path.join(st, "autofix.json")));

  // AC2: a failed round files one For Claude row; the same round again files none; the watched row's failure none (AC4)
  assert.equal((await round([row({pipeline: "failed"}), watched({pipeline: "failed"})])).status, 200);
  let fr = await fixRows();
  assert.equal(fr.length, 1, JSON.stringify(fr));
  assert.equal(fr[0].kind, "for-claude");
  assert.equal(fr[0].title, "Fix change Acme/Shop-API#41: pipeline failed (auto-fix 1 of 3)");
  assert.equal(fr[0].autofix, undefined, "the row's autofix field is never served");
  await round([row({pipeline: "failed"}), watched({pipeline: "failed"})]);
  assert.equal((await fixRows()).length, 1, "never two for one event");

  // AC5: the chip
  v = await changes();
  assert.deepEqual(v.changes.find(c => c.id === "Acme/Shop-API#41").autofix, {state: "queued", n: 1, max: 3, todo: fr[0].id});
  assert.equal(v.changes.find(c => c.id === "Acme/Shop-API#50").autofix, undefined);

  // green: the queued row ticks itself and the chip goes; the state file holds ids, never forge text
  await round([row({pipeline: "passed"}), watched()]);
  assert.equal((await fixRows()).length, 0);
  assert.equal((await changes()).changes.find(c => c.id === "Acme/Shop-API#41").autofix, undefined);
  assert.doesNotMatch(readFileSync(path.join(st, "autofix.json"), "utf8"), /Rate limiter/);

  // off: the list empties for every caller
  const off = await raw(port, "POST", "/v1/changes/autofix", {}, {repo: "acme/shop-api", on: false});
  assert.equal(off.status, 200, off.text);
  assert.deepEqual((await changes()).autofix.repos, []);
});
