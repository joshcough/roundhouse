#!/usr/bin/env node
// tools/light.sh off the charger: a new heavy job waits below 40%, every job below 15% (the limits file says otherwise).
//   node --test tests/light-battery.test.mjs
// pmset is a stand-in that prints what the test wrote, in a throwaway lock folder: never the real battery or the real line.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {tempDir} from "./helpers/temp.mjs";

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools"), LIGHT = path.join(TOOLS, "light.sh"), WARM = path.join(TOOLS, "warm-wait.mjs");
const ls = d => { try { return fs.readdirSync(d); } catch { return []; } };
const batt = (from, pct, state) => `Now drawing from '${from}'\n -InternalBattery-0 (id=1234567)\t${pct}%; ${state}; 1:10 remaining present: true\n`;
const OFF = pct => batt("Battery Power", pct, "discharging"), CHARGING = pct => batt("AC Power", pct, "charging"), WEAK = pct => batt("AC Power", pct, "discharging");

function world(t) {
  const dir = tempDir(t, "light-battery-"), bin = path.join(dir, "bin"), said = path.join(dir, "batt"), order = path.join(dir, "order"), kids = [];
  fs.mkdirSync(bin);
  const pmset = body => fs.writeFileSync(path.join(bin, "pmset"), "#!/bin/sh\n" + body + "\n", {mode: 0o755});
  pmset(`cat "${said}"`);
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(LIGHT_|NR_HOOK_STATE|ROUNDHOUSE_)/.test(k)));
  const env = {...base, PATH: bin + ":" + process.env.PATH, LIGHT_DIR: dir, LIGHT_POLL_SECS: "1", LIGHT_BATTERY_SECS: "1"};
  const w = {dir, env, pmset,
    power: text => { fs.writeFileSync(said + ".new", text); fs.renameSync(said + ".new", said); },
    limits: text => fs.writeFileSync(path.join(dir, "limits"), text),
    // one look: 0 = it ran, 75 = it waits
    look: (lane, more = {}, cmd = ["true"]) => spawnSync("bash", [LIGHT, ...cmd], {env: {...env, LIGHT_LANE: lane, LIGHT_WAIT_SECS: "0", ...more}, encoding: "utf8", timeout: 30000}),
    start: (name, lane, more = {}) => { const c = spawn("bash", [LIGHT, "sh", "-c", `echo ${name} >> ${order}`], {env: {...env, LIGHT_LANE: lane, ...more}, stdio: ["ignore", "ignore", "pipe"], detached: true}); const j = {c, err: "", ended: new Promise(r => c.on("close", r))}; c.stderr.on("data", d => { j.err += d; }); kids.push(c); return j; },
    order: () => { try { return fs.readFileSync(order, "utf8").trim().split("\n").join(" "); } catch { return ""; } },
    line: () => ls(path.join(dir, "queue")).filter(f => /^\d+-/.test(f)).sort(),
    until: async (what, ok) => { for (const t0 = Date.now(); !ok();) { assert.ok(Date.now() - t0 < 40000, "never: " + what); await new Promise(r => setTimeout(r, 50)); } }};
  t.after(() => { for (const c of kids) try { process.kill(-c.pid, "SIGKILL"); } catch { /* it ended */ } });
  return w;
}

test("off the charger: a heavy job waits below 40% and says so in plain words; a small one goes on down to 15%", t => {
  const w = world(t);
  w.power(OFF(39));
  const r = w.look("big");
  assert.equal(r.status, 75, r.stderr); assert.match(r.stderr, /the Mac is off the charger, its battery at 39%; heavy jobs wait for the charger or 40%/);
  assert.match(r.stderr, /not run: true/);
  assert.equal(w.look("small").status, 0, "39%, small");
  for (const pct of [40, 41]) { const g = (w.power(OFF(pct)), w.look("big")); assert.equal(g.status, 0, pct + "%: " + g.stderr); assert.equal(g.stderr, ""); }
  w.power(OFF(15)); assert.equal(w.look("small").status, 0, "15%, small");
  w.power(OFF(14));
  assert.equal(w.look("big").status, 75);
  const s = w.look("small"); assert.equal(s.status, 75); assert.match(s.stderr, /its battery at 14%; all jobs wait for the charger or 15%/);
});

test("on the charger everything runs; while its battery still falls, heavy jobs wait below 15%", t => {
  const w = world(t);
  for (const text of [CHARGING(5), batt("AC Power", 100, "charged"), batt("AC Power", 9, "finishing charge"), WEAK(39), WEAK(15), batt("AC Power", 30, "AC attached; not charging"), batt("Battery Power", 30, "AC attached; not charging")]) {
    w.power(text); const r = w.look("big"); assert.equal(r.status, 0, text + r.stderr);
  }
  for (const text of [WEAK(14), batt("AC Power", 14, "AC attached; not charging")]) {
    w.power(text); const r = w.look("big");
    assert.equal(r.status, 75, text); assert.match(r.stderr, /on the charger but its battery does not fill, at 14%; heavy jobs wait until it fills or has 15%/);
    assert.equal(w.look("small").status, 0, "a small one goes on");
  }
});

test("no battery, no pmset, a failing, hanging or odd one: nothing waits", t => {
  const w = world(t), goes = what => { const r = w.look("big"); assert.equal(r.status, 0, what + r.stderr); assert.equal(r.stderr, "", what); };
  w.power("Now drawing from 'AC Power'\n"); goes("a Mac without a battery");
  w.power("Now drawing from 'UPS Power'\n -Some UPS (id=1)\t9%; discharging; 0:10 remaining present: true\n"); goes("a UPS is not the Mac's battery");
  w.power(OFF(5).replace("present: true", "present: false")); goes("a battery that is not there");
  w.power("nonsense 3%\n"); goes("odd words");
  w.power(OFF(5)); w.pmset(`cat "${path.join(w.dir, "batt")}"; exit 1`); goes("pmset fails");
  w.pmset("exec sleep 60"); goes("pmset hangs");
  fs.rmSync(path.join(w.dir, "bin/pmset"));
  const r = w.look("big", {LIGHT_BATTERY_CMD: "no-such-pmset -g batt"}); assert.equal(r.status, 0, "no pmset at all (Linux): " + r.stderr);
});

test("the limits file sets both numbers, 0 switches them off, anything else means the defaults", t => {
  const w = world(t), at = (pct, lane) => { w.power(OFF(pct)); return w.look(lane).status; };
  w.limits("battery=60\nbattery_small=30\n");
  assert.deepEqual([at(59, "big"), at(60, "big"), at(29, "small"), at(30, "small")], [75, 0, 75, 0]);
  w.power(WEAK(29)); assert.equal(w.look("big").status, 75, "battery_small is the floor on a weak charger too");
  w.limits("battery=0\n"); assert.deepEqual([at(3, "big"), at(3, "small")], [0, 0], "battery=0: no check at all");
  w.limits("battery_small=0\n"); assert.deepEqual([at(39, "big"), at(3, "small")], [75, 0], "battery_small=0: only heavy jobs wait");
  w.power(WEAK(3)); assert.equal(w.look("big").status, 0);
  for (const text of ["battery=lots\nbattery_small=\n", "max=2\n"]) { w.limits(text); assert.deepEqual([at(39, "big"), at(41, "big"), at(14, "small")], [75, 0, 75], text); }
});

test("heavy by its words: whole suites and package builds count, also in the small lane; a few named tests do not", t => {
  const w = world(t); w.power(OFF(30));
  const guess = cmd => w.look("", {}, ["sh", "-c", "true # " + cmd]).status;
  for (const c of ["npm test", "npm run build", "swift test", "swift build -c release", "tools/test-clean-home.sh", "xcodebuild test", "cargo build"]) assert.equal(guess(c), 75, c);
  for (const c of ["node --test tests/one.test.mjs", "npm run lint", "git status"]) assert.equal(guess(c), 0, c);
  w.limits("max=1\nsmall=2\n"); assert.equal(guess("npm test"), 75, "with a small lane");
  assert.equal(w.look("small", {}, ["sh", "-c", "true # npm test"]).status, 0, "LIGHT_LANE wins over the guess");
});

test("waiting for the charger: small jobs pass, it says so once, and on the charger the line goes on in the old order", async t => {
  const w = world(t); w.limits("max=1\n"); w.power(OFF(39));
  const jobs = [];
  for (const n of ["one", "two", "three"]) { jobs.push(w.start(n, "big", {LIGHT_REPORT_SECS: "4"})); await w.until(n + " waits", () => /heavy jobs wait for the charger/.test(jobs.at(-1).err)); }
  const s = w.look("small", {}, ["true"]); assert.equal(s.status, 0, "a small job is not held up by the line: " + s.stderr);
  w.power(OFF(38));
  const st = () => spawnSync("bash", [LIGHT, "--status"], {env: {...w.env, LIGHT_SAMPLE_SECS: "0.1"}, encoding: "utf8"}).stdout;
  await w.until("--status says why", () => (st().match(/why: the Mac is off the charger, its battery at 38%; heavy jobs wait/g) || []).length === 3);
  assert.equal(w.order(), ""); assert.equal(w.line().length, 3);
  for (const j of jobs) assert.equal(j.err.match(/off the charger/g).length, 1, "said once: " + j.err);
  w.power(CHARGING(38));
  for (const j of jobs) assert.equal(await j.ended, 0, j.err);
  assert.equal(w.order(), "one two three");
});

test("above the limit again it goes on; the time limits around the job do not run while it waits, and warm-wait says why it waits", async t => {
  const w = world(t), log = path.join(w.dir, "w.log"), warm = (...a) => spawnSync(process.execPath, [WARM, "--log", log, "--max", "3", ...a], {env: {...w.env, LIGHT_LANE: "big", LIGHT_SILENT_SECS: "2", LIGHT_TIMEOUT_SECS: "2"}, encoding: "utf8", timeout: 60000});
  w.power(OFF(20));
  const a = warm("--", LIGHT, "echo", "ran"); assert.equal(a.status, 75); assert.match(a.stdout, /still running after .*off the charger, its battery at 20%/); assert.doesNotMatch(a.stdout, /QUIET/);
  assert.equal(warm().status, 75, "longer than both limits: still waiting");
  w.power(OFF(41));
  let r; for (let i = 0; i < 8; i++) { r = warm(); if (r.status !== 75) break; }
  assert.equal(r.status, 0, r.stdout); assert.match(r.stdout, /\nran$/m);
});

test("what runs goes on when the charger is pulled", async t => {
  const w = world(t), go = path.join(w.dir, "go"); w.power(CHARGING(30));
  const c = spawn("bash", [LIGHT, "sh", "-c", `until [ -f ${go} ]; do sleep 0.1; done; exit 7`], {env: {...w.env, LIGHT_LANE: "big"}, stdio: "ignore", detached: true}), ended = new Promise(r => c.on("close", r));
  t.after(() => { try { process.kill(-c.pid, "SIGKILL"); } catch { /* it ended */ } });
  await w.until("it runs", () => fs.existsSync(path.join(w.dir, "slot.1/pid")));
  w.power(OFF(5)); assert.equal(w.look("big").status, 75, "a new one waits");
  fs.writeFileSync(go, ""); assert.equal(await ended, 7);
});
