#!/usr/bin/env node
// tools/light.sh (the machine-wide heavy-job lock): one slot per heavy job, niced, so a test suite or build never loads the Mac.
//   node --test tests/light.test.mjs
// No load is made here on purpose: every "job" is a tiny sleep or echo, and the lock folder is a temp folder.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIGHT = path.join(ROOT, "tools/light.sh");
const lockDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "light-test-"));
// every LIGHT_* the caller runs under is dropped (pr-gate runs this file inside light.sh with LIGHT_HELD and LIGHT_TIMEOUT_SECS set;
// an inherited LIGHT_TIMEOUT_SECS made light.sh run the command under its timer, so the slot held the timer's pid)
const envFor = (dir, more = {}) => { const e = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("LIGHT_"))); return {...e, LIGHT_DIR: dir, LIGHT_POLL_SECS: "1", ...more}; };
const light = (dir, args, more = {}, opts = {}) => spawnSync("bash", [LIGHT, ...args], {env: envFor(dir, more), encoding: "utf8", timeout: 20000, ...opts});
const hold = (dir, i, pid) => { fs.rmSync(path.join(dir, `slot.${i}`), {recursive: true, force: true}); fs.mkdirSync(path.join(dir, `slot.${i}`)); fs.writeFileSync(path.join(dir, `slot.${i}`, "pid"), `${pid}\n`); };
const deadPid = () => { const r = spawnSync("sh", ["-c", "echo $$"], {encoding: "utf8"}); return +r.stdout.trim(); }; // gone once it printed

test("light.sh runs the command niced, keeps its stdin, output and exit status; the slot holds the command's own pid", () => {
  const dir = lockDir();
  try {
    const r = light(dir, ["sh", "-c", 'echo "nice=$(ps -o nice= -p $$ | tr -d " ")"; echo "slot=$(cat $LIGHT_HELD/pid)"; echo "me=$$"; cat; exit 7'], {}, {input: "from stdin\n"});
    assert.equal(r.status, 7, r.stderr);
    const out = Object.fromEntries(r.stdout.trim().split("\n").filter(l => l.includes("=")).map(l => l.split("=")));
    const base = +spawnSync("ps", ["-o", "nice=", "-p", String(process.pid)], {encoding: "utf8"}).stdout.trim() || 0;
    assert.equal(+out.nice, Math.min(20, base + 15), "15 above the caller's own nice level");
    assert.equal(out.slot, out.me, "exec: the slot's pid is the command's pid");
    assert.match(r.stdout, /from stdin/);
    assert.equal(light(dir, ["true"], {LIGHT_NICE: "5"}).status, 0);
    assert.equal(light(dir, []).status, 2, "usage");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh counts: with one slot held by a live job it takes the second; with both held it waits, then gives up (75) without running", () => {
  const dir = lockDir();
  try {
    hold(dir, 1, process.pid);
    const r = light(dir, ["sh", "-c", "basename $LIGHT_HELD"]);
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), "slot.2");
    hold(dir, 2, process.pid);
    const marker = path.join(dir, "ran");
    const w = light(dir, ["touch", marker], {LIGHT_WAIT_SECS: "1"});
    assert.equal(w.status, 75); assert.match(w.stderr, /2 heavy jobs already running.*waiting/); assert.match(w.stderr, /no slot after/);
    assert.equal(fs.existsSync(marker), false, "the command never ran");
    assert.equal(light(dir, ["touch", marker], {LIGHT_MAX: "3"}).status, 0, "LIGHT_MAX raises the limit");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh takes over a slot whose job is gone (even kill -9: nothing to clean up)", () => {
  const dir = lockDir();
  try {
    hold(dir, 1, deadPid());
    const r = light(dir, ["sh", "-c", "basename $LIGHT_HELD"], {LIGHT_MAX: "1", LIGHT_WAIT_SECS: "0"});
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), "slot.1");
    assert.deepEqual(fs.readdirSync(dir).sort(), ["slot.1"], "the stale folder was moved aside and removed");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh waits its turn: a second job starts once the first one ends", async () => {
  // no timed sleeps: the first job (cat) holds its slot until the test closes its stdin, which it does only once the
  // second job has said it is waiting, so a loaded Mac cannot let the first job end before the second one looks
  const dir = lockDir();
  const first = spawn("bash", [LIGHT, "cat"], {env: envFor(dir, {LIGHT_MAX: "1"}), stdio: ["pipe", "ignore", "pipe"]});
  const firstDone = new Promise(r => first.on("exit", r));
  let second;
  try {
    const t0 = Date.now();
    while (!fs.existsSync(path.join(dir, "slot.1", "pid")) && Date.now() - t0 < 15000) await new Promise(r => setTimeout(r, 50));
    assert.ok(fs.existsSync(path.join(dir, "slot.1", "pid")), "the first job took slot.1");
    let out = "", err = "", released = false, outBeforeRelease = "";
    const c = second = spawn("bash", [LIGHT, "echo", "second"], {env: envFor(dir, {LIGHT_MAX: "1", LIGHT_WAIT_SECS: "30"})});
    const done = new Promise(resolve => c.on("close", code => resolve(code)));
    c.stdout.on("data", d => { out += d; if (!released) outBeforeRelease += d; });
    c.stderr.on("data", d => { err += d; if (!released && /waiting for a slot/.test(err)) { released = true; first.stdin.end(); } });
    const code = await done;
    assert.equal(code, 0, err); assert.equal(out.trim(), "second");
    assert.match(err, /waiting for a slot/); assert.match(err, /got slot\.1 after/);
    assert.equal(outBeforeRelease, "", "it ran only after the first job let go");
  } finally {
    if (second && second.exitCode == null) second.kill();
    if (first.exitCode == null) { first.stdin.end(); first.kill(); }
    await firstDone;
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test("light.sh inside a held slot (LIGHT_HELD) runs at once, taking no second slot; LIGHT_TIMEOUT_SECS kills a job that runs too long (124)", () => {
  const dir = lockDir();
  try {
    hold(dir, 1, process.pid); hold(dir, 2, process.pid);
    const r = spawnSync("bash", [LIGHT, "echo", "nested"], {env: {...envFor(dir), LIGHT_HELD: path.join(dir, "slot.1"), LIGHT_WAIT_SECS: "0"}, encoding: "utf8"});
    assert.equal(r.status, 0); assert.equal(r.stdout.trim(), "nested");
    fs.rmSync(path.join(dir, "slot.2"), {recursive: true});
    const t0 = Date.now(), k = light(dir, ["sleep", "10"], {LIGHT_TIMEOUT_SECS: "1"});
    assert.equal(k.status, 124, k.stderr); assert.match(k.stderr, /killed after 1s/);
    assert.ok(Date.now() - t0 < 6000);
    assert.equal(light(dir, ["sh", "-c", "exit 3"], {LIGHT_TIMEOUT_SECS: "5"}).status, 3, "the status passes through the limit too");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh: tools/light.sh and claude/tools/light.sh are the same script", () => {
  assert.equal(fs.readFileSync(LIGHT, "utf8"), fs.readFileSync(path.join(ROOT, "claude/tools/light.sh"), "utf8"));
});

test("light.sh keeps each bridge's slots in its own state folder (NR_HOOK_STATE), so one bridge never waits on another's", () => {
  const a = lockDir(), b = lockDir();
  try {
    const env = (state, more = {}) => ({...envFor(a, more), LIGHT_DIR: "", NR_HOOK_STATE: state});
    fs.mkdirSync(path.join(a, "light")); hold(path.join(a, "light"), 1, process.pid); hold(path.join(a, "light"), 2, process.pid);   // bridge A is full
    const r = spawnSync("bash", [LIGHT, "sh", "-c", "echo $LIGHT_HELD"], {env: env(b, {LIGHT_WAIT_SECS: "0"}), encoding: "utf8"});
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), path.join(b, "light", "slot.1"), "bridge B used its own slots");
    const w = spawnSync("bash", [LIGHT, "true"], {env: env(a, {LIGHT_WAIT_SECS: "0"}), encoding: "utf8"});
    assert.equal(w.status, 75, "bridge A still waits on its own slots");
  } finally { fs.rmSync(a, {recursive: true, force: true}); fs.rmSync(b, {recursive: true, force: true}); }
});

test("light.sh waiting for a slot names each holder's pid and command, again every LIGHT_REPORT_SECS, and gives up (75)", () => {
  const dir = lockDir();
  try {
    hold(dir, 1, process.pid); hold(dir, 2, process.pid);
    const r = light(dir, ["true"], {LIGHT_WAIT_SECS: "2", LIGHT_REPORT_SECS: "1"});
    assert.equal(r.status, 75);
    assert.match(r.stderr, new RegExp(`slot\\.1: pid ${process.pid}  \\S*node`)); assert.match(r.stderr, new RegExp(`slot\\.2: pid ${process.pid}`));
    assert.match(r.stderr, /still waiting after \d+s/); assert.match(r.stderr, /no slot after \d+s; not run: true/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh with LIGHT_YIELD=1 waits while the load is above LIGHT_LOAD_MAX, naming the busiest processes, then gives up (75)", () => {
  const dir = lockDir(), load = path.join(dir, "load"), marker = path.join(dir, "ran");
  try {
    fs.writeFileSync(load, "9.5\n");
    const fake = {LIGHT_LOAD_CMD: `cat ${load}`, LIGHT_LOAD_MAX: "4"};
    const y = light(dir, ["touch", marker], {...fake, LIGHT_YIELD: "1", LIGHT_YIELD_SECS: "1"});
    assert.equal(y.status, 75); assert.equal(fs.existsSync(marker), false, "never ran");
    assert.match(y.stderr, /busy \(load 9\.5, limit 4\).*gives way.*Busiest now:/); assert.match(y.stderr, /% cpu  pid \d+/);
    assert.match(y.stderr, /still busy after \d+s \(load 9\.5\); not run: touch/);
    assert.equal(light(dir, ["touch", marker], fake).status, 0, "a bridge not marked LIGHT_YIELD runs whatever the load");
    fs.writeFileSync(load, "3.9\n"); fs.rmSync(marker);
    const ok = light(dir, ["touch", marker], {...fake, LIGHT_YIELD: "1", LIGHT_YIELD_SECS: "0"});
    assert.equal(ok.status, 0, ok.stderr); assert.equal(ok.stderr, "", "under the limit: no wait, no message"); assert.ok(fs.existsSync(marker));
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh with LIGHT_YIELD=1 goes on once the load drops", async () => {
  const dir = lockDir(), load = path.join(dir, "load");
  fs.writeFileSync(load, "50\n");
  const c = spawn("bash", [LIGHT, "echo", "ran"], {env: envFor(dir, {LIGHT_YIELD: "1", LIGHT_LOAD_CMD: `cat ${load}`, LIGHT_LOAD_MAX: "4", LIGHT_YIELD_SECS: "30"})});
  try {
    let out = "", err = "";
    c.stdout.on("data", d => { out += d; });
    c.stderr.on("data", d => { err += d; if (/gives way/.test(err)) fs.writeFileSync(load, "1\n"); });
    const code = await new Promise(r => c.on("close", r));
    assert.equal(code, 0, err); assert.equal(out.trim(), "ran"); assert.match(err, /load down to 1 after \d+s; going on/);
  } finally { if (c.exitCode == null) c.kill(); fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh runs a server-like command without a slot, with a warning; ordinary commands still take one", () => {
  const dir = lockDir();
  try {
    hold(dir, 1, process.pid); hold(dir, 2, process.pid);   // all slots busy: a server must not wait for one
    for (const cmd of [["sh", "-c", "echo ${LIGHT_HELD:-none}", "up"], ["sh", "-c", "echo ${LIGHT_HELD:-none} # make run"], ["sh", "-c", "echo ${LIGHT_HELD:-none} # docker compose up -d"], ["sh", "-c", "echo ${LIGHT_HELD:-none} # npm start"]]) {
      const r = light(dir, cmd, {LIGHT_WAIT_SECS: "0"});
      assert.equal(r.status, 0, `${cmd}: ${r.stderr}`); assert.equal(r.stdout.trim(), "none");
      assert.match(r.stderr, /looks like a server.*takes no slot \(do not wrap those in light\.sh\)/);
    }
    fs.rmSync(path.join(dir, "slot.2"), {recursive: true});
    const t = light(dir, ["sh", "-c", "basename $LIGHT_HELD # npm run test; tests/start.test.mjs"]);
    assert.equal(t.status, 0, t.stderr); assert.equal(t.stdout.trim(), "slot.2", "npm run test is not a server"); assert.equal(t.stderr, "");
    fs.rmSync(path.join(dir, "slot.2"), {recursive: true});
    const f = light(dir, ["sh", "-c", "basename $LIGHT_HELD", "up"], {LIGHT_NOT_SERVER: "1"});
    assert.equal(f.stdout.trim(), "slot.2", "LIGHT_NOT_SERVER=1 takes a slot anyway");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh small lane (to-do #2729): off by default; on, a small job runs beside full big slots, a simulator job still waits", () => {
  const dir = lockDir(), slot = "basename $LIGHT_HELD", now = {LIGHT_WAIT_SECS: "0"};
  try {
    hold(dir, 1, process.pid); hold(dir, 2, process.pid);
    assert.equal(light(dir, ["sh", "-c", slot], now).status, 75, "no small lane set: it waits as before");
    assert.equal(light(dir, ["sh", "-c", slot], {...now, LIGHT_SMALL_MAX: "2"}).stdout.trim(), "small.1");
    fs.writeFileSync(path.join(dir, "limits"), "max=2\nsmall=1\n");
    assert.equal(light(dir, ["sh", "-c", slot], now).stdout.trim(), "small.1", "the limits file sets it too");
    const script = path.join(dir, "test.sh"); fs.writeFileSync(script, "# runs xcodebuild test\necho ran\n");
    for (const big of [["sh", "-c", slot + " # xcodebuild test"], ["bash", script], ["sh", "-c", "bash " + script]]) {
      const r = light(dir, big, now);
      assert.equal(r.status, 75, big.join(" ")); assert.match(r.stderr, /2 heavy jobs already running/);
    }
    assert.equal(light(dir, ["bash", script], {...now, LIGHT_LANE: "small"}).status, 0, "LIGHT_LANE wins over the guess");
    fs.writeFileSync(path.join(dir, "limits"), "max=3\nsmall=1\n");
    assert.equal(light(dir, ["bash", script], now).stdout.trim(), "ran", "max=3 opens a third big slot");
    fs.writeFileSync(path.join(dir, "limits"), "max=lots\n");
    assert.equal(light(dir, ["bash", script], now).status, 75, "a limit that is no number: the default of 2");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh: a limit raised while a job waits lets it in", async () => {
  const dir = lockDir();
  hold(dir, 1, process.pid); hold(dir, 2, process.pid);
  const c = spawn("bash", [LIGHT, "echo", "ran"], {env: envFor(dir, {LIGHT_LANE: "big", LIGHT_WAIT_SECS: "30"})});
  try {
    let out = "", err = "";
    c.stdout.on("data", d => { out += d; });
    c.stderr.on("data", d => { err += d; if (/waiting for a slot/.test(err)) fs.writeFileSync(path.join(dir, "limits"), "max=3\n"); });
    assert.equal(await new Promise(r => c.on("close", r)), 0, err);
    assert.equal(out.trim(), "ran"); assert.match(err, /got slot\.3 after/);
  } finally { if (c.exitCode == null) c.kill(); fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh with LIGHT_YIELD=1 on a Mac looks at the CPU in use now, not at the load average", {skip: process.platform !== "darwin"}, () => {
  const dir = lockDir(), bin = path.join(dir, "bin"); fs.mkdirSync(bin);
  const top = idle => fs.writeFileSync(path.join(bin, "top"), "#!/bin/sh\necho 'CPU usage: 1.0% user, 1.0% sys, 98.0% idle'\necho 'CPU usage: 50.0% user, 10.0% sys, " + idle + "% idle'\n", {mode: 0o755});
  const run = () => light(dir, ["echo", "ran"], {LIGHT_YIELD: "1", LIGHT_YIELD_SECS: "0", PATH: bin + ":" + process.env.PATH});
  try {
    top("40.0"); assert.equal(run().status, 0, "60% in use: goes on, whatever the load average says");
    top("5.0"); const r = run(); assert.equal(r.status, 75); assert.match(r.stderr, /the machine is busy/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
