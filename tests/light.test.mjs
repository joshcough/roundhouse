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
