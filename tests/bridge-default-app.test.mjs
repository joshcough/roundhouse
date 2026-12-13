// tools/tests/bridge-default-app.test.mjs: `node --test tools/tests/bridge-default-app.test.mjs`. A --say with no --app on this
// chat-only bridge lands in app chat. Needs a bridge with profile.defaultApp (audit A3); skipped against an older one.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WRAPPER = path.resolve(HERE, "../tools/bridge.mjs");
const LIB = process.env.CLAUDE_BRIDGE_DIR || path.resolve(HERE, "..");
const hasFeature = (() => { try { return /profile\.defaultApp/.test(fs.readFileSync(path.join(LIB, "bridge/server.mjs"), "utf8")); } catch { return false; } })();
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

test("--say without --app goes to chat", { skip: !hasFeature && "the bridge here has no profile.defaultApp yet" }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nr-defapp-home-")), port = await freePort();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, CLAUDE_BRIDGE_DIR: LIB, BRIDGE_TOKEN: "", BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_PORT: "", BRIDGE_URL: "" };
  const srv = spawn(process.execPath, [WRAPPER, "--port", String(port), "--jobs-dir", path.join(home, "jobs")], { env, stdio: "ignore" });
  t.after(() => srv.kill("SIGKILL"));
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  const say = spawnSync(process.execPath, [WRAPPER, "--say", "forgot the flag", "--port", String(port)], { env, encoding: "utf8" });
  assert.equal(say.status, 0, say.stderr);
  const chat = await (await fetch(`http://127.0.0.1:${port}/v1/inbox?app=chat`)).json();
  assert.deepEqual(chat.notes.map(n => n.text), ["forgot the flag"]);
  const nr = await (await fetch(`http://127.0.0.1:${port}/v1/inbox?app=guitar`)).json();
  assert.deepEqual(nr.notes, []);
});
