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
const envFor = (dir, more = {}) => { const e = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("LIGHT_"))); return {...e, LIGHT_DIR: dir, LIGHT_POLL_SECS: "1", LIGHT_BATTERY_CMD: "true", ...more}; };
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
    assert.deepEqual(fs.readdirSync(dir).sort(), ["jobs", "queue", "slot.1"], "the stale folder was moved aside and removed");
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

test("light.sh with LIGHT_YIELD=1 waits while the load is above LIGHT_LOAD_MAX, naming the busiest processes, and gives up (75) at LIGHT_WAIT_SECS", () => {
  const dir = lockDir(), load = path.join(dir, "load"), marker = path.join(dir, "ran");
  try {
    fs.writeFileSync(load, "9.5\n");
    const fake = {LIGHT_LOAD_CMD: `cat ${load}`, LIGHT_LOAD_MAX: "4"};
    const y = light(dir, ["touch", marker], {...fake, LIGHT_YIELD: "1", LIGHT_WAIT_SECS: "1"});
    assert.equal(y.status, 75); assert.equal(fs.existsSync(marker), false, "never ran");
    assert.match(y.stderr, /busy \(load 9\.5, limit 4\).*gives way.*Busiest now:/); assert.match(y.stderr, /% cpu  pid \d+/);
    assert.match(y.stderr, /still busy after \d+s \(load 9\.5, limit 4\); not run: touch/);
    assert.equal(light(dir, ["touch", marker], fake).status, 0, "a bridge not marked LIGHT_YIELD runs whatever the load");
    fs.writeFileSync(load, "3.9\n"); fs.rmSync(marker);
    const ok = light(dir, ["touch", marker], {...fake, LIGHT_YIELD: "1", LIGHT_WAIT_SECS: "0"});
    assert.equal(ok.status, 0, ok.stderr); assert.equal(ok.stderr, "", "under the limit: no wait, no message"); assert.ok(fs.existsSync(marker));
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh with LIGHT_YIELD=1 goes on once the load drops", async () => {
  const dir = lockDir(), load = path.join(dir, "load");
  fs.writeFileSync(load, "50\n");
  const c = spawn("bash", [LIGHT, "echo", "ran"], {env: envFor(dir, {LIGHT_YIELD: "1", LIGHT_LOAD_CMD: `cat ${load}`, LIGHT_LOAD_MAX: "4"})});
  try {
    let out = "", err = "";
    c.stdout.on("data", d => { out += d; });
    c.stderr.on("data", d => { err += d; if (/gives way/.test(err)) fs.writeFileSync(load, "1\n"); });
    const code = await new Promise(r => c.on("close", r));
    assert.equal(code, 0, err); assert.equal(out.trim(), "ran"); assert.match(err, /free again after \d+s; going on/);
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
    const script = path.join(dir, "test.sh"); fs.writeFileSync(script, "if false; then xcodebuild test; fi\necho ran\n");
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
  const top = idle => fs.writeFileSync(path.join(bin, "top"), "#!/bin/sh\n" + ["98.0", ...idle].map(i => `echo 'CPU usage: 1.0% user, 1.0% sys, ${i}% idle'\n`).join(""), {mode: 0o755});
  const run = () => light(dir, ["echo", "ran"], {LIGHT_YIELD: "1", LIGHT_WAIT_SECS: "0", LIGHT_LANE: "small", PATH: bin + ":" + process.env.PATH});
  try {
    top(["40.0", "40.0", "40.0"]); assert.equal(run().status, 0, "60% in use: goes on, whatever the load average says");
    top(["2.0", "60.0", "58.0"]); assert.equal(run().status, 0, "one busy second of three is not a busy machine");
    top(["5.0", "9.0", "4.0"]); const r = run(); assert.equal(r.status, 75); assert.match(r.stderr, /the machine is busy/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

// ---- to-do #2734: the line, the memory brake, wrapper scripts, frozen jobs ----
const until = async (what, ok) => { const t0 = Date.now(); while (!ok()) { assert.ok(Date.now() - t0 < 30000, `never: ${what}`); await new Promise(r => setTimeout(r, 25)); } };
const tickets = dir => { try { return fs.readdirSync(path.join(dir, "queue")).filter(f => /^\d+-/.test(f)).sort(); } catch { return []; } };
const start = (dir, args, more = {}) => {
  const c = spawn("bash", [LIGHT, ...args], {env: envFor(dir, more), stdio: ["ignore", "pipe", "pipe"], detached: true});
  const j = {c, out: "", err: "", ended: new Promise(r => c.on("close", code => r(code)))};
  c.stdout?.on("data", d => { j.out += d; }); c.stderr?.on("data", d => { j.err += d; });
  return j;
};
const stop = j => { try { process.kill(-j.c.pid, "SIGKILL"); } catch { /* it ended */ } };   // its group: a waiting job sleeps in a child
const free = (dir, name) => fs.rmSync(path.join(dir, name), {recursive: true, force: true});

test("light.sh serves jobs in the order they came, each lane its own line; the one job limit holds while they pass", async () => {
  const dir = lockDir(), log = path.join(dir, "order"), jobs = [];
  try {
    fs.writeFileSync(path.join(dir, "limits"), "max=1\nsmall=1\n");
    hold(dir, 1, process.pid);
    for (const n of ["a", "b", "c"]) {
      jobs.push(start(dir, ["sh", "-c", `echo ${n} >> ${log}`], {LIGHT_LANE: "big"}));
      await until(`${n} stands in line`, () => tickets(dir).length === jobs.length);
    }
    const small = light(dir, ["sh", "-c", "basename $LIGHT_HELD"], {LIGHT_WAIT_SECS: "0"});
    assert.equal(small.stdout.trim(), "small.1", "the other lane's line does not hold it up: " + small.stderr);
    const last = light(dir, ["true"], {LIGHT_LANE: "big", LIGHT_WAIT_SECS: "0"});
    assert.equal(last.status, 75); assert.match(last.stderr, /1 heavy jobs already running; waiting for a slot.*3 before me in line/);
    free(dir, "slot.1");
    for (const j of jobs) assert.equal(await j.ended, 0, j.err);
    assert.equal(fs.readFileSync(log, "utf8"), "a\nb\nc\n"); assert.deepEqual(tickets(dir), [], "no ticket is left");
  } finally { for (const j of jobs) stop(j); fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh: a waiter that died, or whose pid is another program now, is out of the line; a live one keeps its place", async () => {
  const dir = lockDir(); let w;
  try {
    fs.mkdirSync(path.join(dir, "queue"));
    for (const pid of [deadPid(), process.pid]) fs.writeFileSync(path.join(dir, "queue", `1000000000000000-big-${pid}`), "old job");
    const r = light(dir, ["echo", "ran"], {LIGHT_WAIT_SECS: "0"});
    assert.equal(r.status, 0, r.stderr); assert.deepEqual(tickets(dir), []);
    hold(dir, 1, process.pid); w = start(dir, ["echo", "first"], {LIGHT_MAX: "1", LIGHT_POLL_SECS: "60"});
    await until("the first says it waits", () => /waiting for a slot/.test(w.err));   // it sleeps a minute now, so it stays in line
    free(dir, "slot.1");
    const late = light(dir, ["true"], {LIGHT_MAX: "1", LIGHT_WAIT_SECS: "0"});
    assert.equal(late.status, 75, "a slot is free, but someone came first"); assert.match(late.stderr, /waiting in line: 1 heavy jobs came first/);
  } finally { if (w) stop(w); fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh: a call that gave up keeps its place for the same command from the same folder, and holds nobody up meanwhile", () => {
  const dir = lockDir(), kept = () => fs.readdirSync(path.join(dir, "queue")).filter(f => f.startsWith("place.")).map(f => path.join(dir, "queue", f));
  try {
    hold(dir, 1, process.pid);
    const env = {LIGHT_MAX: "1", LIGHT_WAIT_SECS: "0"};
    assert.equal(light(dir, ["echo", "mine"], env).status, 75);
    assert.equal(kept().length, 1); const came = kept()[0];
    assert.equal(light(dir, ["echo", "mine"], env).status, 75);
    assert.equal(kept()[0], came, "called again: the time it first came");
    assert.equal(light(dir, ["echo", "other"], env).status, 75); assert.equal(kept().length, 2, "another command has its own place");
    free(dir, "slot.1");
    assert.equal(light(dir, ["echo", "third"], env).status, 0, "nobody waits for a caller that is away");
    free(dir, "slot.1");
    assert.equal(light(dir, ["echo", "mine"], env).stdout.trim(), "mine"); assert.equal(kept().length, 1, "its place is used up");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh: no limit on the wait by default; stopped while it waits it leaves the line and keeps its place", async () => {
  const dir = lockDir(); let w;
  try {
    assert.match(fs.readFileSync(LIGHT, "utf8"), /^WAIT="\$\{LIGHT_WAIT_SECS:-\}"/m);
    hold(dir, 1, process.pid);
    w = start(dir, ["true"], {LIGHT_MAX: "1"});
    await until("it waits", () => /waiting for a slot/.test(w.err));
    w.c.kill("SIGTERM"); assert.equal(await w.ended, 143);
    assert.deepEqual(tickets(dir), []); assert.equal(fs.readdirSync(path.join(dir, "queue")).length, 1);
  } finally { if (w) stop(w); fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh: a limit that was lowered counts the jobs above it too", () => {
  const dir = lockDir();
  try {
    fs.mkdirSync(path.join(dir, "slot.3")); fs.writeFileSync(path.join(dir, "slot.3", "pid"), `${process.pid}\n`); hold(dir, 2, process.pid);
    assert.equal(light(dir, ["true"], {LIGHT_MAX: "2", LIGHT_WAIT_SECS: "0"}).status, 75, "slot.1 is free, but two run");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh: a slot whose pid belongs to another process now is stale", {skip: process.platform !== "darwin"}, () => {
  const dir = lockDir();
  try {
    hold(dir, 1, process.pid); fs.writeFileSync(path.join(dir, "slot.1", "start"), "Mon Jan  1 00:00:00 2024\n");
    const r = light(dir, ["sh", "-c", "cat $LIGHT_HELD/start"], {LIGHT_MAX: "1", LIGHT_WAIT_SECS: "0"});
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /\d\d:\d\d:\d\d \d{4}/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

// to-do #2776: free swap says nothing on a Mac (macOS adds swap as it goes); the kernel's memory pressure level does.
const calm = {LIGHT_YIELD: "1", LIGHT_LOAD_CMD: "echo 1", LIGHT_LOAD_MAX: "4", LIGHT_LANE: "big", LIGHT_WAIT_SECS: "0"};   // CPU idle, a big job, one look

test("light.sh brake: at critical memory pressure (4) a second big job waits and says so; alone, small, or at a lower level it goes on", () => {
  const dir = lockDir(), limits = t => fs.writeFileSync(path.join(dir, "limits"), "max=2\nsmall=2\n" + t);
  const run = (mem, more = {}) => { const r = light(dir, ["true"], {...calm, LIGHT_MEM_CMD: `echo ${mem}`, ...more}); free(dir, "slot.2"); free(dir, "small.1"); return r; };
  try {
    limits("compressor_mb=20000\n"); hold(dir, 1, process.pid);   // one big job runs
    const crit = run("4 5000"); assert.equal(crit.status, 75); assert.match(crit.stderr, /short of memory \(macOS says memory pressure is critical, level 4\); a big job waits for memory/);
    const comp = run("1 25000"); assert.equal(comp.status, 75); assert.match(comp.stderr, /the compressor holds 25000 MB, limit 20000/);
    for (const level of [1, 2]) assert.equal(run(level + " 5000").status, 0, "level " + level + " is not critical");
    assert.equal(run("4 25000", {LIGHT_LANE: "small"}).status, 0, "a small job does not wait for memory");
    assert.equal(run("4 25000", {LIGHT_YIELD: ""}).status, 0, "a bridge that does not give way has no brake");
    assert.equal(run("").status, 0, "a machine that cannot say: no brake");
    limits("compressor_mb=0\nswap_free_mb=0\n"); assert.equal(run("4 25000").status, 0, "0 still turns each check off");
    limits("compressor_mb=0\nswap_free_mb=99999999\n"); assert.equal(run("1 5000").status, 0, "an old swap_free_mb does no harm");
    assert.equal(run("4 5000").status, 75, "and does not turn the pressure check off");
    free(dir, "slot.1"); limits("compressor_mb=20000\n");
    const alone = light(dir, ["echo", "ran"], {...calm, LIGHT_MEM_CMD: "echo 4 25000"});
    assert.equal(alone.status, 0, "no big job runs: it starts at once"); assert.equal(alone.stdout, "ran\n"); assert.equal(alone.stderr, "");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh brake: reads the pressure level and the compressor from the Mac's own tools, and never free swap", {skip: process.platform !== "darwin"}, () => {
  const dir = lockDir(), bin = path.join(dir, "bin"); fs.mkdirSync(bin); hold(dir, 1, process.pid);
  const fake = (level, pages) => {
    fs.writeFileSync(path.join(bin, "sysctl"), `#!/bin/sh\ncase "$2" in vm.swapusage) echo "total = 14336.00M  used = 14335.00M  free = 1.00M  (encrypted)" ;; kern.memorystatus_vm_pressure_level) echo ${level} ;; hw.memsize) echo 68719476736 ;; *) echo 16 ;; esac\n`, {mode: 0o755});
    fs.writeFileSync(path.join(bin, "vm_stat"), `#!/bin/sh\necho "Mach Virtual Memory Statistics: (page size of 16384 bytes)"\necho "Pages stored in compressor:   9999999."\necho "Pages occupied by compressor:   ${pages}."\n`, {mode: 0o755});
    const r = light(dir, ["true"], {...calm, LIGHT_LOAD_MAX: "", PATH: bin + ":" + process.env.PATH}); free(dir, "slot.2"); return r;
  };
  try {
    assert.equal(fake(1, 1000).status, 0, "1 MB of swap free: goes on"); assert.equal(fake("", 1000).status, 0, "no level to read: goes on");
    assert.match(fake(4, 1000).stderr, /memory pressure is critical/);
    assert.match(fake(1, 1582254).stderr, /the compressor holds 24722 MB, limit 19660/, "30% of 64 GB");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh brake: after LIGHT_YIELD_SECS one job of a lane runs alone, never a second beside it; CPU is the average of three looks", () => {
  const dir = lockDir(), busy = {...calm, LIGHT_LOAD_CMD: "echo 9", LIGHT_MEM_CMD: "true"};
  try {
    const alone = light(dir, ["echo", "ran"], {...busy, LIGHT_YIELD_SECS: "0"});
    assert.equal(alone.status, 0, alone.stderr); assert.match(alone.stderr, /still short of cpu after \d+s .*no other heavy job runs; going on alone/);
    hold(dir, 1, process.pid);
    const second = light(dir, ["echo", "ran"], {...busy, LIGHT_YIELD_SECS: "0"});
    assert.equal(second.status, 75, "one big job runs: this one waits for the CPU"); assert.match(second.stderr, /waiting for CPU/);
    free(dir, "slot.1");
    const n = path.join(dir, "n"), seq = `echo x >> ${n}; case $(wc -l < ${n}) in *1) echo 9 ;; *) echo 1 ;; esac`;
    assert.equal(light(dir, ["true"], {...busy, LIGHT_LOAD_CMD: seq}).status, 0, "9, 1, 1: not busy");
    assert.equal(fs.readFileSync(n, "utf8"), "x\nx\nx\n");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

// Dec 24: the first in line had LIGHT_YIELD_SECS=3600, so the whole line stood still behind it with every slot free.
test("light.sh brake: LIGHT_YIELD_SECS can shorten the 5 minutes, never stretch them: the first in line holds up everyone behind it", () => {
  const dir = lockDir(), job = ["echo", "ran"], busy = {...calm, LIGHT_LOAD_CMD: "echo 9", LIGHT_MEM_CMD: "true"};
  const waited = secs => { for (const f of fs.readdirSync(path.join(dir, "queue"))) if (f.startsWith("place.")) fs.renameSync(path.join(dir, "queue", f), path.join(dir, "queue", f.replace(/\d+$/, String((Date.now() - secs * 1000) * 1000)))); };   // as if it came then
  try {
    for (const more of [{LIGHT_YIELD_SECS: "3600"}, {LIGHT_YIELD_SECS: "5m"}, {}]) {
      assert.equal(light(dir, job, {...busy, ...more}).status, 75, "just came: it waits");
      waited(200); assert.equal(light(dir, job, {...busy, ...more}).status, 75, "200 s: it still waits");
      waited(310); const r = light(dir, job, {...busy, ...more});
      assert.equal(r.status, 0, JSON.stringify(more) + r.stderr); assert.match(r.stderr, /going on alone/); free(dir, "slot.1");
    }
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh --status says in plain words why each job waits", async () => {
  const dir = lockDir(), jobs = [], cpu = path.join(dir, "cpu"), mem = path.join(dir, "mem");
  const status = () => light(dir, ["--status"], {LIGHT_SAMPLE_SECS: "0.1"}).stdout;
  const says = re => until("--status says " + re, () => re.test(status()));
  try {
    hold(dir, 1, process.pid); hold(dir, 2, process.pid); fs.writeFileSync(cpu, "1\n"); fs.writeFileSync(mem, "4 100\n");
    const env = {...calm, LIGHT_WAIT_SECS: "", LIGHT_LOAD_CMD: "cat " + cpu, LIGHT_MEM_CMD: "cat " + mem};
    jobs.push(start(dir, ["echo", "one"], env)); await until("one waits", () => tickets(dir).length === 1);
    jobs.push(start(dir, ["echo", "two"], env));
    await says(/  1\. big  pid \d+  0 min  echo one\n     why: all 2 places are taken\n  2\. big  pid \d+  0 min  echo two\n     why: all 2 places are taken\n/);
    free(dir, "slot.2");
    await says(/echo one\n     why: macOS says memory pressure is critical, level 4, and another job of its lane runs; it starts when that job ends or memory is free again\n[^\n]*echo two\n     why: it is not first in line/);
    fs.writeFileSync(cpu, "9\n"); fs.writeFileSync(mem, "1 100\n");
    await says(/echo one\n     why: the CPU is busy \(load 9, limit 4\) and this bridge gives way; after 300 s in line it runs anyway, if no other job of its lane does\n/);
    fs.writeFileSync(cpu, "1\n");
    for (const j of jobs) { assert.equal(await j.ended, 0, j.err); }
    assert.deepEqual(tickets(dir), []);
  } finally { for (const j of jobs) stop(j); fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh lane guess: a wrapper around a simulator script is big, two levels down; comments and light.sh itself do not count", () => {
  const dir = lockDir(), repo = path.join(dir, "repo"), far = path.join(dir, "scratch"); fs.mkdirSync(path.join(repo, "tools"), {recursive: true}); fs.mkdirSync(far);
  const w = (f, t) => { fs.writeFileSync(f, t); return f; };
  const lane = (script, more = {}) => { const r = light(dir, ["bash", script], {LIGHT_SMALL_MAX: "1", LIGHT_WAIT_SECS: "0", ...more}); const at = r.stdout.trim(); free(dir, "slot.1"); free(dir, "small.1"); return at; };
  const say = 'basename "$LIGHT_HELD"; exit\n';
  try {
    w(path.join(repo, "tools/test.sh"), say + "xcodebuild test\n");
    w(path.join(repo, "tools/ui.sh"), say + '"$ROOT/tools/test.sh" ui\n');
    assert.equal(lane(w(path.join(far, "abs.sh"), say + `${repo}/tools/test.sh unit\n`)), "slot.1", "one level, a full path");
    assert.equal(lane(w(path.join(far, "cd.sh"), say + `cd ${repo} && tools/test.sh unit | tail\n`)), "slot.1", "beside the folder it goes to");
    assert.equal(lane(w(path.join(repo, "tools/beside.sh"), say + '"$(dirname "$0")/test.sh" unit\n')), "slot.1", "beside itself");
    assert.equal(lane(w(path.join(repo, "tools/here.sh"), say + '"$HERE"/test.sh unit\n')), "slot.1");
    const two = w(path.join(far, "two.sh"), say + `bash ${repo}/tools/ui.sh\n`);
    assert.equal(lane(two), "slot.1", "two levels");
    assert.equal(lane(two, {LIGHT_LANE: "small"}), "small.1", "LIGHT_LANE wins");
    assert.equal(lane(w(path.join(far, "unit.sh"), say + `# not ${repo}/tools/test.sh, no xcodebuild\nbash ${LIGHT} node --test tests/x.test.mjs\nbash ${far}/unit.sh\n`)), "small.1");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh LIGHT_SILENT_SECS ends a job that prints nothing (124), its own group only; one that prints goes on, output and status intact", async () => {
  const dir = lockDir(); let other;
  try {
    const pids = path.join(dir, "pids"); other = spawn("sleep", ["60"]);
    const r = light(dir, ["sh", "-c", `echo hello; sleep 60 & echo $! > ${pids}; wait`], {LIGHT_SILENT_SECS: "5"});   // long enough for a loaded Mac to start the shell
    assert.equal(r.status, 124, r.stderr); assert.equal(r.stdout, "hello\n"); assert.match(r.stderr, /ended after 5s without output/);
    const gone = pid => { try { process.kill(pid, 0); return false; } catch { return true; } };
    await until("its child is gone too", () => gone(+fs.readFileSync(pids, "utf8")));
    assert.equal(gone(other.pid), false, "nobody else is stopped");
    const big = light(dir, ["sh", "-c", "echo err >&2; head -c 300000 /dev/zero | tr '\\0' x; test -f $LIGHT_HELD/out && exit 7"], {LIGHT_SILENT_SECS: "30"});
    assert.equal(big.status, 7, big.stderr); assert.equal(big.stdout.length, 300000); assert.equal(big.stderr, "err\n");
    const left = light(dir, ["sh", "-c", "sleep 60 & echo $! > " + pids + "; echo done"], {LIGHT_SILENT_SECS: "30"});
    process.kill(+fs.readFileSync(pids, "utf8"));
    assert.equal(left.status, 0); assert.equal(left.stdout, "done\n", "a child left behind does not keep the slot");
    assert.equal(light(dir, ["sleep", "60"], {LIGHT_SILENT_SECS: "30", LIGHT_TIMEOUT_SECS: "1"}).status, 124, "both limits together");
  } finally { other?.kill(); fs.rmSync(dir, {recursive: true, force: true}); }
});

test("light.sh --status: job, minutes held, CPU and output of each slot, 'looks frozen' only when silent and idle; the line in order", async () => {
  const dir = lockDir(), log = path.join(dir, "log"), ago = min => new Date(Date.now() - min * 60000); let job, w;
  const slot = (name, pid, min, cmd) => { const d = path.join(dir, name); fs.mkdirSync(d); fs.writeFileSync(path.join(d, "cmd"), cmd); fs.writeFileSync(path.join(d, "pid"), `${pid}\n`); fs.utimesSync(path.join(d, "pid"), ago(min), ago(min)); };
  const status = (more = {}) => { const r = light(dir, ["--status"], {LIGHT_SAMPLE_SECS: "0.2", LIGHT_HELD: "/inside/a/slot", ...more}); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  try {
    assert.match(status(), /no job holds a slot/);
    const fd = fs.openSync(log, "w"); job = spawn("sleep", ["60"], {stdio: ["ignore", fd, fd]}); fs.closeSync(fd);
    slot("slot.1", job.pid, 25, "tools/test.sh ui"); slot("slot.2", deadPid(), 5, "gone"); slot("small.1", process.pid, 3, "node walk");
    fs.utimesSync(log, ago(17), ago(17));
    let out = status();
    assert.match(out, /slot\.1  pid \d+  held 25 min  cpu 0\.0 s in 0\.2 s  output 10[12]\d s ago  looks frozen\n    tools\/test\.sh ui\n/);
    assert.match(out, /slot\.2  pid \d+ has ended/); assert.match(out, /small\.1  pid \d+  held 3 min/); assert.equal(out.match(/looks frozen/g).length, 1);
    fs.utimesSync(log, ago(1), ago(1)); assert.doesNotMatch(status(), /looks frozen/, "its log grew a minute ago");
    fs.utimesSync(log, ago(17), ago(17));
    // a fake ps: the job used half a second of CPU between the two looks
    const bin = path.join(dir, "bin"), n = path.join(dir, "n"); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "ps"), `#!/bin/sh\necho x >> ${n}\nif [ $(wc -l < ${n}) -eq 1 ]; then echo "${job.pid} 1 0:10.00"; else echo "${job.pid} 1 0:10.50"; fi\n`, {mode: 0o755});
    out = status({PATH: bin + ":" + process.env.PATH});
    assert.match(out, /cpu 0\.5 s/); assert.doesNotMatch(out, /looks frozen/, "silent but working");
    fs.writeFileSync(path.join(dir, "slot.1", "out"), ""); assert.match(status(), /slot\.1 .*output \d s ago/, "LIGHT_SILENT_SECS notes the time itself");
    w = start(dir, ["echo", "next one"], {LIGHT_MAX: "1", LIGHT_LANE: "big"});
    await until("it waits", () => tickets(dir).length === 1);
    assert.match(status(), /waiting, first come first served:\n  1\. big  pid \d+  0 min  echo next one/);
  } finally { job?.kill(); if (w) stop(w); fs.rmSync(dir, {recursive: true, force: true}); }
});
