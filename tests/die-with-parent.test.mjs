// tests/die-with-parent.test.mjs — a test's bridge goes when its test process is killed (tests/helpers/die-with-parent.mjs):
// a bridge orphaned by a killed run held its port for an hour and failed another worktree's suite with EADDRINUSE.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {testPort} from "./helpers/port.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("a test bridge exits within seconds when the process that started it is killed with SIGKILL", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-orphan-")), port = testPort();
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 10}));
  // the middle process plays the test file: it starts a bridge, prints its pid once the bridge is up, then waits
  const mid = `const {spawn} = require("node:child_process");
    const c = spawn(process.execPath, [${JSON.stringify(RUN)}, "--port", "${port}", "--jobs-dir", ${JSON.stringify(path.join(dir, "jobs"))}, "--no-claude", "--web", "none"],
      {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: ""}, stdio: ["ignore", "pipe", "inherit"]});
    let out = ""; c.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) { console.log("BRIDGE " + c.pid); out = ""; } });`;
  const m = spawn(process.execPath, ["-e", mid], {stdio: ["ignore", "pipe", "pipe"]});
  let text = "";
  m.stdout.on("data", d => { text += d; });
  const end = Date.now() + 60000;
  while (!/BRIDGE (\d+)/.test(text)) { assert.ok(Date.now() < end, "bridge never came up: " + text); await new Promise(r => setTimeout(r, 50)); }
  const pid = Number(/BRIDGE (\d+)/.exec(text)[1]);
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
  assert.ok(alive(pid));
  m.kill("SIGKILL");
  const gone = Date.now() + 10000;
  while (alive(pid) && Date.now() < gone) await new Promise(r => setTimeout(r, 100));
  assert.ok(!alive(pid), "the orphaned bridge is still running");
});
