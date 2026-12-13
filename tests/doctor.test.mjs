// tests/doctor.test.mjs — tools/bridge-doctor.mjs (work-ready plan B5) against a throwaway bridge and fake settings files:
// read-only, one line per check ending "ok" or one sentence, every other hook on our events listed, and GET /v1/doctor.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {profileFree} from "./helpers/profile-free.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";

const DOCTOR = new URL("../tools/bridge-doctor.mjs", import.meta.url).pathname;
const HOOK = new URL("../tools/bridge-hook.mjs", import.meta.url).pathname;

function startBridge(t, args = [], env = {}) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-doc-")), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", jobs, ...args],
      {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: "", ...env}});
    let out = "";
    t.after(() => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true, maxRetries: 10}); });
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({url: "http://127.0.0.1:" + port, jobs}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
function fakeHome(withHook = true) {
  const home = mkdtempSync(path.join(tmpdir(), "nr-doc-home-")), cwd = mkdtempSync(path.join(tmpdir(), "nr-doc-cwd-")), state = path.join(home, ".roundhouse-bridge");
  mkdirSync(path.join(home, ".claude/plugins/cache/omc/1.0/hooks"), {recursive: true}); mkdirSync(state, {recursive: true}); mkdirSync(path.join(cwd, ".claude"));
  const user = {hooks: {PreToolUse: [{matcher: "Bash", hooks: [{type: "command", command: "rtk hook rewrite"}]}], Stop: [{hooks: [{type: "command", command: "say done"}]}]}};
  if (withHook) for (const ev of ["SessionStart", "PreToolUse", "Stop"]) (user.hooks[ev] || (user.hooks[ev] = [])).push({hooks: [{type: "command", command: `node "${HOOK}"`}]});
  if (withHook) user.hooks.PreToolUse.push({matcher: "AskUserQuestion", hooks: [{type: "command", command: `node "${HOOK}" --wait`, timeout: 1860}]});
  writeFileSync(path.join(home, ".claude/settings.json"), JSON.stringify(user));
  writeFileSync(path.join(home, ".claude/plugins/cache/omc/1.0/hooks/hooks.json"), JSON.stringify({hooks: {UserPromptSubmit: [{hooks: [{type: "command", command: "omc keyword"}]}], Stop: [{hooks: [{type: "command", command: "omc persist"}]}]}}));
  writeFileSync(path.join(cwd, ".claude/settings.json"), JSON.stringify({hooks: {SessionStart: [{hooks: [{type: "command", command: "echo project-start"}]}]}}));
  return {home, cwd, state};
}
const doctor = (h, url, extra = {}) => spawnSync(process.execPath, [DOCTOR, "--url", url, "--state", h.state], {encoding: "utf8", env: {...profileFree(), NR_DOCTOR_HOME: h.home, NR_DOCTOR_CWD: h.cwd, NR_DOCTOR_TAILSCALE: "", ...extra}});
const snapshot = dir => { const out = {}; (function walk(d) { for (const n of readdirSync(d, {withFileTypes: true})) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else out[p] = readFileSync(p, "utf8"); } })(dir); return out; };

test("doctor, a second Mac done right: helper off, lock on, loopback, decisions off, keeper not installed, the hook with its --wait entry; every line ends ok, and other hooks on our events are listed", async t => {
  const B = await startBridge(t, ["--no-claude", "--web", "none"]), h = fakeHome();
  writeFileSync(path.join(h.state, "hook.json"), JSON.stringify({profile: "generic", roots: [h.cwd]}));
  const before = snapshot(h.home);
  const r = doctor(h, B.url);
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout.trim().split("\n");
  for (const want of [/^address: listens on 127\.0\.0\.1:\d+ \(this Mac only\), ok$/, /^helper: off \(starts no Claude session\), ok$/, /^decisions: off .*, ok$/, /^browser lock: on \(web pages refused\), ok$/, /^board: on at http:\/\/127\.0\.0\.1:\d+\/board\/ \(a browser on this Mac only\), ok$/,
    /^keeper: not installed .*, ok$/, /^keep awake: off \(--awake off.*\), ok$/, /^hook: registered \(user\) on 3 events, profile generic, ok$/, /^question cards: on \(the --wait entry is registered\), ok$/]) assert.ok(out.some(l => want.test(l)), want + "\n" + r.stdout);
  assert.ok(out.some(l => /^other PreToolUse hooks: user: rtk hook rewrite, ok$/.test(l)), r.stdout);
  assert.ok(out.some(l => /^other Stop hooks: user: say done \| plugin omc: omc persist, ok$/.test(l)), "a plugin's hook on the same event shows: " + r.stdout);
  assert.ok(out.some(l => /^other SessionStart hooks: project: echo project-start, ok$/.test(l)), r.stdout);
  assert.ok(!out.some(l => /UserPromptSubmit/.test(l)), "an event the hook is not on is not listed");
  assert.deepEqual(snapshot(h.home), before, "read-only: nothing written");
});

test("doctor, a second Mac done wrong: helper on, lock off, no hook, keeper installed: each line says what to change", async t => {
  const B = await startBridge(t, ["--claude", "read", "--web", "open"], {CLAUDE_BIN: "/nonexistent/claude"}), h = fakeHome(false);
  writeFileSync(path.join(h.state, "hook.json"), JSON.stringify({profile: "generic", roots: [h.cwd]}));
  mkdirSync(path.join(h.home, "Library/LaunchAgents"), {recursive: true});
  writeFileSync(path.join(h.home, "Library/LaunchAgents/com.roundhouse.claude-keeper.plist"), "<plist/>");
  const out = doctor(h, B.url).stdout;
  assert.match(out, /^browser lock: off .*\. Turn it on: --web none/m);
  assert.match(out, /^keeper: installed and running: .*\. Remove it at work/m);
  assert.match(out, /^hook: not registered .*\. Run node tools\/hook-install\.mjs/m);
});

test("doctor: a bridge that is down, one that wants a token, and the home profile (no hook.json) say so plainly", async t => {
  const h = fakeHome();
  assert.match(doctor(h, "http://127.0.0.1:9").stdout, /^bridge: not answering on http:\/\/127\.0\.0\.1:9\. Start it/m);
  const B = await startBridge(t, ["--no-claude", "--token", "s3cret"]);
  assert.match(doctor(h, B.url).stdout, /^bridge: answers on .* but wants a token\. Pass --token/m);
  const ok = spawnSync(process.execPath, [DOCTOR, "--url", B.url, "--state", h.state, "--token", "s3cret"], {encoding: "utf8", env: {...profileFree(), NR_DOCTOR_HOME: h.home, NR_DOCTOR_CWD: h.cwd, NR_DOCTOR_TAILSCALE: ""}}).stdout;
  assert.match(ok, /^token: set, ok$/m);
  assert.match(ok, /^hook: registered \(user\) on 3 events, profile home \(no hook\.json\), ok$/m);
  assert.match(ok, /^browser lock: off .*, ok$/m, "home: the open bridge is how home works, no advice");
});

test("doctor: with BRIDGE_MAC_CONFIRM=1 the decisions line says approvals are on (board + Mac dialog), as /v1/doctor does", async t => {
  const B = await startBridge(t, ["--no-claude", "--web", "none"], {BRIDGE_MAC_CONFIRM: "1"}), h = fakeHome();
  const j = await (await fetch(B.url + "/v1/doctor")).json();
  assert.equal(j.approvals, "on"); assert.equal(j.macConfirm, true);
  const r = doctor(h, B.url);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^decisions: taken on the board, an Allow only after a confirmation dialog on this Mac \(BRIDGE_MAC_CONFIRM\), ok$/m, r.stdout);
  assert.doesNotMatch(r.stdout, /^decisions: off/m);
});

test("GET /v1/doctor answers the bridge's own settings and nothing secret; behind the browser lock a web page gets 403", async t => {
  const B = await startBridge(t, ["--no-claude", "--web", "none", "--token", "tok-123"]);
  const r = await fetch(B.url + "/v1/doctor", {headers: {authorization: "Bearer tok-123"}});
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(j).sort(), ["approvals", "board", "claude", "decisions", "host", "port", "push", "token", "web"]); assert.equal(j.board, true);
  assert.deepEqual([j.claude, j.web, j.token, j.decisions, j.host], ["off", "none", true, "off", "127.0.0.1"]);
  assert.ok(!JSON.stringify(j).includes("tok-123"), "the token itself is never shown");
  assert.equal((await fetch(B.url + "/v1/doctor")).status, 401);
  assert.equal((await fetch(B.url + "/v1/doctor", {headers: {authorization: "Bearer tok-123", origin: "https://example.org"}})).status, 403);
});

test("doctor: BRIDGE_TESTS_PEER_HEADER set on the bridge is a line that says to unset it (code review should-fix 6)", async t => {
  const B = await startBridge(t, ["--no-claude", "--web", "none"], {BRIDGE_TESTS_PEER_HEADER: "x-test-peer"}), h = fakeHome();
  const r = doctor(h, B.url);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^tests peer header: BRIDGE_TESTS_PEER_HEADER is set: .*\. Unset it and restart the bridge: it is for tests only\.$/m);
  const C = await startBridge(t, ["--no-claude", "--web", "none"], {BRIDGE_TESTS_PEER_HEADER: ""});
  assert.doesNotMatch(doctor(h, C.url).stdout, /tests peer header/);
});
