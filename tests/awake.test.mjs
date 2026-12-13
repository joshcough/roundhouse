// tests/awake.test.mjs — bridge/awake.mjs (#2006, plan O2): one caffeinate child while work runs or a card waits,
// released 10 minutes after the last reason ends, never with the setting off, killed at shutdown; and a real bridge
// (with a fake caffeinate) shows it on GET /v1/status and leaves no child behind when it exits.
import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {createAwake, awakeSetting, awakeRowCounts, AWAKE_ROW_STALE_MS, AWAKE_LINGER_MS, AWAKE_RESPAWN_MS, CAFFEINATE} from "../bridge/awake.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";

function fakes() {
  const clock = {t: 1_000_000}, spawned = [];
  const spawnFn = (bin, args, opts) => {
    const c = new EventEmitter(); c.bin = bin; c.args = args; c.opts = opts; c.killed = false;
    c.kill = sig => { c.killed = sig; setImmediate(() => c.emit("exit", null, sig)); return true; };
    spawned.push(c); return c;
  };
  return {clock, spawned, spawn: spawnFn, now: () => clock.t};
}
const live = spawned => spawned.filter(c => !c.killed && !c.dead);

test("awake: starts on the first reason with caffeinate -i -s -w <pid> from an argv list, one child only", () => {
  const f = fakes(), a = createAwake({pid: 4242, spawn: f.spawn, now: f.now});
  a.update(0);
  assert.equal(f.spawned.length, 0, "no reason: nothing");
  a.update(1);
  assert.equal(f.spawned.length, 1);
  assert.equal(f.spawned[0].bin, CAFFEINATE);
  assert.equal(CAFFEINATE, "/usr/bin/caffeinate");
  assert.deepEqual(f.spawned[0].args, ["-i", "-s", "-w", "4242"]);
  assert.ok(!f.spawned[0].opts.shell, "no shell");
  for (let i = 0; i < 5; i++) { f.clock.t += 15000; a.update(3); }
  assert.equal(f.spawned.length, 1, "still one child");
  const s = a.status();
  assert.deepEqual(Object.keys(s).sort(), ["enabled", "on", "reasons", "since"]);
  assert.equal(s.on, true); assert.equal(s.reasons, 3); assert.equal(s.since, 1_000_000);
});

test("awake: holds through the 10-minute linger and releases at 10 minutes after the last reason", async () => {
  const f = fakes(), a = createAwake({spawn: f.spawn, now: f.now});
  a.update(2);
  f.clock.t += 60000; a.update(0); // the last reason ended here
  const ended = f.clock.t;
  f.clock.t = ended + AWAKE_LINGER_MS - 1000; a.update(0);
  assert.equal(live(f.spawned).length, 1, "still held at 9:59");
  assert.equal(a.status().on, true);
  f.clock.t = ended + AWAKE_LINGER_MS; a.update(0);
  assert.equal(f.spawned[0].killed, "SIGTERM", "released at 10:00");
  assert.equal(a.status().on, false); assert.equal(a.status().since, null);
  f.clock.t += 60000; a.update(0);
  assert.equal(f.spawned.length, 1, "nothing new while idle");
  f.clock.t += 60000; a.update(1);
  assert.equal(f.spawned.length, 2, "a new reason starts a new child");
});

test("awake: a reason inside the linger keeps the same child", () => {
  const f = fakes(), a = createAwake({spawn: f.spawn, now: f.now});
  a.update(1); f.clock.t += 1000; a.update(0);
  f.clock.t += 5 * 60000; a.update(1);
  f.clock.t += 9 * 60000; a.update(0);
  assert.equal(f.spawned.length, 1); assert.equal(f.spawned[0].killed, false, "9 min after the newer end: still held");
});

test("awake: a child that dies early is replaced on a later check, at most once a minute", () => {
  const f = fakes(), a = createAwake({spawn: f.spawn, now: f.now});
  a.update(1);
  f.spawned[0].dead = true; f.spawned[0].emit("exit", 1, null);
  assert.equal(a.status().on, false);
  f.clock.t += 15000; a.update(1);
  assert.equal(f.spawned.length, 1, "not inside the minute");
  f.clock.t += AWAKE_RESPAWN_MS; a.update(1);
  assert.equal(f.spawned.length, 2, "replaced");
  assert.equal(a.status().since, 1_000_000, "since keeps the start of the hold");
  f.spawned[1].emit("error", new Error("boom"));
  assert.equal(a.status().on, false, "a spawn error drops the child too");
});

test("awake: off never spawns, and the status says so", () => {
  const f = fakes(), a = createAwake({on: false, spawn: f.spawn, now: f.now});
  for (let i = 0; i < 4; i++) { a.update(5); f.clock.t += 60000; }
  assert.equal(f.spawned.length, 0);
  assert.deepEqual(a.status(), {on: false, enabled: false, since: null, reasons: 0});
});

test("awake: stop() kills the child at once and nothing spawns after it (restart leaks nothing)", () => {
  const f = fakes(), a = createAwake({spawn: f.spawn, now: f.now});
  a.update(1); a.stop();
  assert.equal(f.spawned[0].killed, "SIGTERM");
  f.clock.t += 5 * 60000; a.update(4);
  assert.equal(f.spawned.length, 1, "stopped is final");
  const b = createAwake({spawn: f.spawn, now: f.now}); // the restarted bridge
  b.update(1);
  assert.equal(live(f.spawned).length, 1, "the old child is gone, only the new bridge's child lives");
  b.stop();
  assert.equal(live(f.spawned).length, 0, "no orphan");
});

test("awakeSetting: on/off words, anything else is 'bad' (the caller reads bad as off)", () => {
  for (const v of ["on", "ON", "yes", "1", "true"]) assert.equal(awakeSetting(v), "on");
  for (const v of ["off", "no", "0", "false", "none"]) assert.equal(awakeSetting(v), "off");
  assert.equal(awakeSetting("maybe"), "bad");
  assert.equal(awakeSetting(undefined), null); assert.equal(awakeSetting(""), null);
});

test("awakeRowCounts: running/waiting rows with a sign of life in the last 6 h; never a quiet, finished or stale hand-made row", () => {
  const now = 100 * 3600000, h = 3600000;
  assert.equal(awakeRowCounts({state: "running", startedAt: now - 1000}, now), true);
  assert.equal(awakeRowCounts({state: "waiting", startedAt: now - 50 * h, lastAt: now - 5 * h}, now), true, "an old row still updated counts");
  assert.equal(awakeRowCounts({state: "running", startedAt: now - 50 * h, statusAt: now - h}, now), true, "--agent-status is a sign of life");
  assert.equal(awakeRowCounts({state: "running", startedAt: now - AWAKE_ROW_STALE_MS}, now), false, "a hand-made row untouched for 6 h");
  assert.equal(awakeRowCounts({state: "running", startedAt: now - 1000, quietAt: now - 10}, now), false);
  assert.equal(awakeRowCounts({state: "running"}, now), false, "no time at all: stale");
  for (const state of ["done", "stopped", "failed", "paused"]) assert.equal(awakeRowCounts({state, startedAt: now}, now), false, state);
  assert.equal(awakeRowCounts(null, now), false);
});

// ---- a real bridge with a fake caffeinate
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname; // the test profile with awake unset (it says off)
const FAKE = new URL("./helpers/fake-caffeinate.mjs", import.meta.url).pathname;
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise(r => setTimeout(r, 50)); } };
function bridge(t, args, env = {}) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-awake-")), port = testPort(), log = path.join(jobs, "caff.log");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs, ...args],
      {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: "", BRIDGE_AWAKE: "", BRIDGE_AWAKE_BIN: FAKE, BRIDGE_AWAKE_TICK_MS: "100", FAKE_CAFFEINATE_LOG: log, NR_TEST_PROFILE: JSON.stringify({awake: null}), ...env}});
    let out = "";
    const fakesOf = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
    t.after(() => { child.kill("SIGKILL"); for (const c of fakesOf()) { try { process.kill(c.pid, "SIGKILL"); } catch {} } rmSync(jobs, {recursive: true, force: true, maxRetries: 10}); });
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({child, jobs, base: "http://127.0.0.1:" + port, fakes: fakesOf, out: () => out}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
const status = async B => (await (await fetch(B.base + "/v1/status")).json()).awake;
const agent = (B, body) => fetch(B.base + "/v1/agents", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});

test("bridge --awake on: a running row holds one child watching the bridge's pid; status shows counts only; SIGTERM leaves no child", async t => {
  const B = await bridge(t, ["--awake", "on"]);
  assert.deepEqual(await status(B), {on: false, enabled: true, since: null, reasons: 0});
  assert.equal((await agent(B, {id: "secret-title-row", event: "start", label: "A private title"})).status, 200);
  const s = await until(async () => { const v = await status(B); return v.on ? v : null; });
  assert.ok(s, "holding: " + B.out());
  assert.equal(s.reasons, 1); assert.equal(typeof s.since, "number");
  assert.ok(!JSON.stringify(s).includes("private"), "counts only, no titles");
  const f = await until(() => B.fakes().length ? B.fakes() : null);
  assert.equal(f.length, 1, "one child");
  assert.deepEqual(f[0].args, ["-i", "-s", "-w", String(B.child.pid)]);
  await new Promise(r => setTimeout(r, 400));
  assert.equal(B.fakes().length, 1, "still one child after more checks");
  B.child.kill("SIGTERM");
  await until(() => B.child.exitCode != null || B.child.signalCode != null);
  assert.ok(await until(() => !alive(f[0].pid)), "the child is gone after the bridge exits");
});

test("bridge --awake on: SIGKILL of the bridge still leaves no child (-w pid)", async t => {
  const B = await bridge(t, ["--awake", "on"]);
  await agent(B, {id: "r1", event: "start", label: "r1"});
  assert.ok(await until(async () => (await status(B)).on));
  const pid = (await until(() => B.fakes()[0]))?.pid;
  B.child.kill("SIGKILL");
  assert.ok(await until(() => !alive(pid)), "the -w watch ends the child");
});

test("bridge: on by default at home (no hook.json); an open card is a reason too", async t => {
  const B = await bridge(t, [], {BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort()}); // decisions on: a card nobody can answer is never shown
  assert.equal((await status(B)).enabled, process.platform === "darwin", "home default: on (a Mac)");
  if (process.platform !== "darwin") return;
  const card = {id: "ask-awake12345", kind: "permission", session: "s1", tool: "Bash", summary: "rm a file", detail: "x", repo: "r", agent_type: "builder", app: "chat", hash: "h".repeat(64)};
  assert.equal((await fetch(B.base + "/v1/asks", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(card)})).status, 200);
  const s = await until(async () => { const v = await status(B); return v.on ? v : null; });
  assert.ok(s, "a card holds it: " + B.out());
  assert.equal(s.reasons, 1);
  assert.ok(await until(() => B.fakes().length === 1));
});

test("bridge: off by flag, by BRIDGE_AWAKE=off, and by default on a second Mac (hook.json profile generic): never a child", async t => {
  for (const [args, env, pre] of [[["--awake", "off"], {}, null], [[], {BRIDGE_AWAKE: "off"}, null], [[], {}, "generic"], [["--awake", "bogus"], {}, null]]) {
    const jobs = mkdtempSync(path.join(tmpdir(), "nr-awake-state-")), stateDir = path.join(jobs, "state");
    if (pre) { mkdirSync(stateDir, {recursive: true}); writeFileSync(path.join(stateDir, "hook.json"), JSON.stringify({profile: pre, roots: ["/tmp"]})); }
    t.after(() => rmSync(jobs, {recursive: true, force: true, maxRetries: 10}));
    const B = await bridge(t, [...args, "--state-dir", stateDir], env);
    await agent(B, {id: "r1", event: "start", label: "r1"});
    await new Promise(r => setTimeout(r, 400));
    const s = await status(B);
    assert.equal(s.enabled, false, JSON.stringify([args, env, pre]));
    assert.equal(s.on, false);
    assert.equal(B.fakes().length, 0, "no child");
  }
});

test("bridge: a hand-made running row left for 7 h is no reason; a fresh one is; an unreadable hook.json means off", async t => {
  const mk = () => { const jobs = mkdtempSync(path.join(tmpdir(), "nr-awake-state-")), stateDir = path.join(jobs, "state"); mkdirSync(stateDir, {recursive: true}); t.after(() => rmSync(jobs, {recursive: true, force: true, maxRetries: 10})); return stateDir; };
  const row = (id, at) => ({id, label: id, model: "", state: "running", startedAt: at, brief: "", messages: []});
  const stale = mk(), now = Date.now();
  writeFileSync(path.join(stale, "agents.json"), JSON.stringify({last: 2, agents: [row("old-hand-row", now - 7 * 3600000)], young: []}));
  const B = await bridge(t, ["--awake", "on", "--state-dir", stale]);
  await new Promise(r => setTimeout(r, 400));
  assert.deepEqual(await status(B), {on: false, enabled: true, since: null, reasons: 0}, "the stale row holds nothing");
  assert.equal(B.fakes().length, 0);
  const fresh = mk();
  writeFileSync(path.join(fresh, "agents.json"), JSON.stringify({last: 2, agents: [row("old-hand-row", now - 7 * 3600000), row("new-hand-row", now - 60000)], young: []}));
  const C = await bridge(t, ["--awake", "on", "--state-dir", fresh]);
  const s = await until(async () => { const v = await status(C); return v.on ? v : null; });
  assert.ok(s, "the fresh row holds: " + C.out()); assert.equal(s.reasons, 1);
  const bad = mk();
  writeFileSync(path.join(bad, "hook.json"), "{not json");
  const D = await bridge(t, ["--state-dir", bad]);
  assert.equal((await status(D)).enabled, false, "unreadable hook.json: off");
});
