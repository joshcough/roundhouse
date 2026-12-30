// The installer and "Use this Mac" look at the same port (nr#195): a new install takes the one the apps look at, an install
// that is there keeps its own, and the installer says how an app connects. No port of a real bridge is ever asked here: who
// listens is made up, and the installs go into a made-up home with stand-ins for git, claude and launchctl.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {APP_PORT, appsLine, choosePort} from "../tools/install-lib.mjs";
import {resolveBridge} from "../tools/bridge-target.mjs";
import {profileFree} from "./helpers/profile-free.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);

test("the installer's first port is the one the apps look at", () => {
  const swift = readFileSync(path.join(REPO, "swift/Sources/BridgeChat/ThisMac.swift"), "utf8");
  assert.equal(+swift.match(/public static let port = (\d+)/)[1], APP_PORT);
});

test("choosePort: a new install takes the apps' port; an earlier install and --port are kept, and then no port is looked at", async () => {
  const asked = [], free = async p => { asked.push(p); return false; };
  assert.equal(await choosePort({listening: free}), APP_PORT);
  assert.ok(!asked.includes(8787), "8787 can be somebody else's: not even looked at");
  asked.length = 0;
  assert.equal(await choosePort({installed: 8787, listening: free}), 8787, "an install that exists keeps its port");
  assert.equal(await choosePort({given: "9001", installed: 8787, listening: free}), 9001);
  assert.deepEqual(asked, []);
  assert.equal(await choosePort({listening: async p => p === APP_PORT}), APP_PORT + 1, "taken: the next free one");
  assert.equal(await choosePort({listening: free, reserved: new Set([APP_PORT])}), APP_PORT + 1);
  assert.equal(await choosePort({listening: async () => true}), null);
});

test("appsLine: says what to press, or the exact address to type", () => {
  assert.match(appsLine(APP_PORT), /Use this Mac/); assert.doesNotMatch(appsLine(APP_PORT), /http/);
  assert.match(appsLine(8787), /type http:\/\/127\.0\.0\.1:8787$/);
});

const skip = process.platform === "darwin" ? false : "the installer is macOS only";
function home() {
  const h = mkdtempSync(path.join(tmpdir(), "nr-port-")), bin = path.join(h, "fakebin"), src = path.join(h, "src");
  mkdirSync(bin); mkdirSync(src);
  for (const n of ["git", "claude", "launchctl"]) { writeFileSync(path.join(bin, n), `#!/bin/sh\n[ "${n}" = launchctl ] && [ "$1" = print ] && exit 1\nexit 0\n`); chmodSync(path.join(bin, n), 0o755); }
  const cfg = path.join(h, ".claude"), env = profileFree({HOME: h, CLAUDE_CONFIG_DIR: cfg, PATH: `${bin}:${process.env.PATH}`});
  const run = (...a) => spawnSync(process.execPath, [path.join(REPO, "tools/install-agent-console.mjs"), "--src", src, ...a], {encoding: "utf8", env});
  return {h, cfg, run};
}

test("dry run: an install that exists keeps the port it has, and is told the address to type", {skip}, () => {
  const {h, cfg, run} = home(), state = path.join(h, ".roundhouse-bridge"), label = "com.roundhouse.bridge.unittest";
  mkdirSync(cfg); mkdirSync(state);
  writeFileSync(path.join(cfg, "agent-console-install.json"), JSON.stringify({version: 1, src: path.join(h, "src"), code: h, state, port: 18995, label, created: {}, cloned: [], agent: {label, port: 18995}}));
  const r = run("--dry-run");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /port \(--port\) +18995/); assert.match(r.stdout, /Apps: .*type http:\/\/127\.0\.0\.1:18995/);
});

test("dry run: another port writes bridge.json with that address and state, so a command in a Terminal finds the bridge", {skip}, () => {
  const {h, cfg, run} = home();
  const r = run("--dry-run", "--port", "18997", "--label", "com.roundhouse.bridge.unittest");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /5b\. The bridge's address for commands/); assert.ok(r.stdout.includes(`"url": "http://127.0.0.1:18997"`), r.stdout);
  assert.match(r.stdout, /Apps: .*type http:\/\/127\.0\.0\.1:18997/);
  assert.ok(!existsSync(cfg), "a dry run writes nothing");
  // one that is there and names something else is left alone
  mkdirSync(cfg); writeFileSync(path.join(cfg, "bridge.json"), JSON.stringify({url: "http://127.0.0.1:18996", state: path.join(h, "other")}));
  assert.match(run("--dry-run", "--port", "18997", "--label", "com.roundhouse.bridge.unittest").stdout, /left alone: it names http:\/\/127\.0\.0\.1:18996/);
  assert.equal(resolveBridge({env: {HOME: h}, home: h}).port, 18996);
});
