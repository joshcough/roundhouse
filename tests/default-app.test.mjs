// tests/default-app.test.mjs — audit A3 (a note with no --app lands where a client reads it) and D1 (/health says which code runs).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {startBridgeProc, RUN_BRIDGE_PROFILE} from "./helpers/bridge-proc.mjs";

async function bridge(t, profile) {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-defapp-"));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 10}));
  const b = await startBridgeProc(t, {script: RUN_BRIDGE_PROFILE, args: ["--no-claude", "--web", "none", "--jobs-dir", path.join(dir, "jobs")], env: {NR_TEST_PROFILE: JSON.stringify(profile), BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TOKEN: "", BRIDGE_DECIDE_ADDR: ""}});
  b.base = "http://127.0.0.1:" + b.port;
  b.cli = (...a) => new Promise(r => { const c = spawn(process.execPath, [RUN_BRIDGE_PROFILE, ...a, "--port", String(b.port)], {env: {...process.env, NR_TEST_PROFILE: JSON.stringify(profile), BRIDGE_TOKEN: ""}, stdio: ["ignore", "pipe", "pipe"]}); let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; }); c.on("exit", code => r({code, out: o})); });
  b.notes = async app => (await (await fetch(b.base + "/v1/inbox?app=" + app)).json()).notes.map(n => n.text);
  return b;
}

test("A3: --say with no --app on a chat bridge lands in the board's app (the board's thread), not the default one", async t => {
  const b = await bridge(t, {boardApp: "tuner"});
  assert.equal((await b.cli("--say", "forgot the flag")).code, 0);
  assert.deepEqual(await b.notes("tuner"), ["forgot the flag"]);
  assert.deepEqual(await b.notes("chat"), []);
  assert.equal((await b.cli("--say", "explicit", "--app", "guitar")).code, 0, "an explicit --app still wins");
  assert.deepEqual(await b.notes("guitar"), ["explicit"]);
  assert.equal((await b.cli("--status", "working on it")).code, 0);
  assert.equal((await (await fetch(b.base + "/v1/status?app=tuner")).json()).now.text, "working on it");
  assert.equal((await (await fetch(b.base + "/v1/status?app=chat")).json()).now, null);
  assert.equal((await b.cli("--deploy-in", "5")).code, 0);
  assert.equal((await (await fetch(b.base + "/v1/status?app=tuner")).json()).deployInMs > 0, true);
});

test("A3: profile.defaultApp wins over boardApp; a profile with neither keeps the default app (chat)", async t => {
  const d = await bridge(t, {defaultApp: "tuner", boardApp: "chat"});
  await d.cli("--say", "to tuner"); assert.deepEqual(await d.notes("tuner"), ["to tuner"]);
  const n = await bridge(t, {});
  await n.cli("--say", "legacy"); assert.deepEqual(await n.notes("chat"), ["legacy"]);
});

test("D1: /health reports the running commit, branch and start time", async t => {
  const b = await bridge(t, {});
  const h = await (await fetch(b.base + "/health")).json();
  const head = spawnSync("git", ["-C", path.dirname(new URL(import.meta.url).pathname), "rev-parse", "HEAD"], {encoding: "utf8"}).stdout.trim();
  assert.equal(h.ok, true); assert.equal(h.commit, head); assert.ok(!Number.isNaN(Date.parse(h.startedAt)));
  assert.equal(typeof h.branch, "string");
});
