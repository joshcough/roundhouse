#!/usr/bin/env node
// tools/install-nightly-suites.sh against a stand-in bridge, a throwaway HOME and LaunchAgents folder, always --no-load or
// --print: no launch agent is loaded and no real bridge is asked.
//   node --test tests/install-nightly-suites.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {spawn, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {ownAdd, ownPatch, ownDelete, ownArgv} from "../bridge/own-watchers.mjs";
import {tempDir, stopFirst} from "./helpers/temp.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), TOOL = path.join(ROOT, "tools", "install-nightly-suites.sh");
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRIDGE_|LIGHT_|NIGHTLY_|NR_|SWIFT_NIGHTLY)/.test(k) && k !== "CLAUDE_CONFIG_DIR" && k !== "NODE_TEST_CONTEXT"));
// the bridge's own rules for the watchers (bridge/own-watchers.mjs), behind the same paths
async function world(t) {
  const home = fs.realpathSync(tempDir(t, "install-nightly-")), state = path.join(home, "my state"), la = path.join(home, "LA"), b = {own: [], outside: {"swift-nightly": 1}};
  fs.mkdirSync(state); fs.mkdirSync(la);
  const s = http.createServer((q, a) => {
    let d = ""; q.on("data", x => d += x); q.on("end", () => {
      const body = JSON.parse(d || "{}"), id = q.url.split("/")[3], say = (c, j) => { a.writeHead(c, {"content-type": "application/json"}); a.end(JSON.stringify(j)); };
      try {
        if (id === "own") { const r = ownAdd(b.own, body, home); b.own = r.list; return say(200, {id: r.id}); }
        if (id.startsWith("own-")) { b.own = body.delete ? ownDelete(b.own, id) : ownPatch(b.own, id, body, home); return say(200, {id}); }
        if (b.outside[id] && body.delete) { delete b.outside[id]; return say(200, {deleted: id}); }
        say(404, {error: {message: "no watcher"}});
      } catch (e) { say(e.code || 500, {error: {message: e.message}}); }
    });
  });
  await new Promise(r => s.listen(0, "127.0.0.1", r));
  stopFirst(t, () => new Promise(r => { s.closeAllConnections(); s.close(r); }));
  const env = {...clean, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude-x"), BRIDGE_URL: "http://127.0.0.1:" + s.address().port, BRIDGE_TOKEN: "s3cret", NR_HOOK_STATE: state, LIGHT_YIELD: "1", LAUNCH_AGENTS_DIR: la};
  const run = (...a) => new Promise(r => { const p = spawn("bash", [TOOL, ...a], {env}); let out = ""; p.stdout.on("data", x => out += x); p.stderr.on("data", x => out += x); p.once("exit", status => r({status, out})); });
  const conf = j => fs.writeFileSync(path.join(state, "nightly-suites.json"), JSON.stringify(j));
  conf({start: "02:05", repos: [{name: "a", path: "/x/a", command: "true"}]});
  return {home, state, la, b, run, conf, plist: path.join(la, "com.nrchat.nightlysuites.x.plist")};
}
const value = (x, key) => (x.match(new RegExp(`<key>${key}</key><(?:string|integer)>([^<]*)<`)) || [])[1];

test("install: the agent at the config's hour with the profile's bridge and no token, one watcher with its switch, the old 3:00 run retired; again: nothing twice, the switch kept", async t => {
  const w = await world(t), old = path.join(w.la, "com.nrchat.swiftnightly.x.plist");
  fs.writeFileSync(old, "<plist/>");
  let r = await w.run("--no-load");
  assert.equal(r.status, 0, r.out);
  const x = fs.readFileSync(w.plist, "utf8");
  assert.deepEqual([value(x, "Label"), value(x, "Hour"), value(x, "Minute"), value(x, "NIGHTLY_WATCHER"), value(x, "NR_HOOK_STATE"), value(x, "LIGHT_YIELD")], ["com.nrchat.nightlysuites.x", "2", "5", "own-nightly-tests", w.state, "1"]);
  assert.match(x, /<string>[^<]*\/tools\/nightly-suites\.mjs<\/string>\s*<\/array>/);
  assert.doesNotMatch(x, /s3cret|BRIDGE_TOKEN/);
  if (process.platform === "darwin") assert.equal(spawnSync("plutil", ["-lint", w.plist]).status, 0);
  assert.equal(w.b.own.length, 1);
  const {command, ...rest} = w.b.own[0];
  assert.deepEqual(rest, {id: "own-nightly-tests", name: "Nightly tests", everySec: 1800, timeoutSec: 60, on: true});
  const argv = ownArgv(command, w.home);
  assert.deepEqual(argv.slice(1), [path.join(ROOT, "tools/nightly-suites.mjs"), "--state", w.state, "--report"]);
  const pass = spawnSync(argv[0], argv.slice(1), {encoding: "utf8", env: clean});
  assert.equal(pass.stdout, 'WATCHER-RESULT {"rows":[],"note":"no night has run yet"}\n', "the command the bridge will run works as it is");
  assert.ok(!fs.existsSync(old), "the old agent is gone");
  assert.deepEqual(w.b.outside, {}, "and its line");
  w.b.own[0].on = false;
  r = await w.run("--no-load");
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(w.b.own.map(o => o.on), [false]);
  r = await w.run("--uninstall");
  assert.equal(r.status, 0, r.out);
  assert.ok(!fs.existsSync(w.plist)); assert.deepEqual(w.b.own, []);
  assert.ok(fs.existsSync(path.join(w.state, "nightly-suites.json")));
});

test("a mistake in the config stops the install before anything is written; --print writes nothing", async t => {
  const w = await world(t);
  assert.match((await w.run("--print")).out, /<key>Hour<\/key><integer>2<\/integer>/);
  w.conf({repos: [{name: "a", path: "/x/a"}]});
  const r = await w.run("--no-load");
  assert.equal(r.status, 1); assert.match(r.out, /a needs a "command"/);
  assert.deepEqual(fs.readdirSync(w.la), []); assert.deepEqual(w.b.own, []);
});
