// tests/lock-waits.test.mjs — to-do #832 (msg #943: "tons of stuff is stuck"). Two jobs queued on the machine's test
// slot, held by another job's test run, printed nothing and showed "Stuck: no output since it started, 24m"; a 6-hour
// `until [ -s <task>.output ]` loop on the empty output of a task that had ended was listed the same way.
//   - tools/file-lock.mjs says who it waits for in a wait record; bridge/lockwaits.mjs reads the records and the test slot
//   - bridge/agents.mjs: a job that waits on a lock reads "Waiting for test slot · held by <label> · {last}", grey, under
//     Working; an agent that only waits on such jobs the same; neither is Stuck
//   - a wait loop that can never end is "Orphaned", with Stop (only that row can be stopped)
// The bridge end to end, with real processes: tests/lock-waits-bridge.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, utimesSync, realpathSync, existsSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import * as agents from "../bridge/agents.mjs";
import {readSlot, readWaits, scriptOf, lockWaits, testSlotDirs, TEST_SLOT} from "../bridge/lockwaits.mjs";
import {waitFor} from "./helpers/wait.mjs";
const {agentsAuto, agentsSweep, agentsView, agentsReconcile, agentsReconcileNeeds, agentsStalls, agentStuck, agentsStopCheck, agentsStopClose, orphanWaitOf, psParse, procTrees} = agents;

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "rh-lockw-")));
process.env.BRIDGE_TASKS_BASE = BASE;
const DIR = path.join(BASE, "-proj", "s1", "tasks");
mkdirSync(DIR, {recursive: true});
const outOf = id => path.join(DIR, id + ".output");
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const MIN = 60 * 1000;
let T = 290_000_000;
const row = (b, id, now) => { agentsSweep(b, now); return agentsView(b, 0, now).agents.find(a => a.id === id); };
const job = (b, id, label, t0, more = {}) => { writeFileSync(outOf(id), ""); utimesSync(outOf(id), new Date(t0), new Date(t0)); agentsAuto(b, {event: "task", session: "s1", taskId: id, type: "shell", label, out: outOf(id), ...more}, t0); };
// the reconcile once a minute: `lock` says what each job waits on (as lockwaits.mjs lockWaits answers), by task id
const passes = (b, t0, from, to, lock, more = {}) => { for (let m = from; m <= to; m++) { agentsReconcile(b, {held: () => true, busy: () => false, sessionAlive: () => true, lock: o => lock(path.basename(o, ".output")), ...more}, t0 + m * MIN); agentsSweep(b, t0 + m * MIN + 1); agentsStalls(b, t0 + m * MIN + 2); } };

test("a job queued on the test slot for 24 min is not Stuck: 'Waiting for test slot · held by <the holder's agent> · {last}', grey, under Working", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "holder-agent", agentType: "general-purpose"}, t0);
  [...b.agents, ...b.young].find(a => a.id === "holder-agent").label = "Other app gate";
  job(b, "lk-hold", "Run the other app's tests", t0, {agentId: "holder-agent"});
  job(b, "lk1", "Run the app UI tests", t0);
  const holder = {pid: 4242, what: "other tests", since: t0, key: outOf("lk-hold")};
  passes(b, t0, 1, 24, id => id === "lk1" ? {name: "test slot", since: 0, holder} : null);
  const now = t0 + 24 * MIN + 5000, r = row(b, "lk1", now);
  assert.deepEqual([r.show.group, r.show.kind, r.show.tone, r.show.line], ["working", "waiting", "grey", "Waiting for test slot · held by Other app gate · {last}"]);
  assert.equal(r.lastAt, t0 + MIN, "{last} counts from when it began to wait");
  assert.deepEqual(r.lock, {name: "test slot", by: "Other app gate", since: t0 + MIN}, "the same facts as data, for a client's own job line");
  assert.equal(agentStuck(b.agents.find(a => a.id === "lk1"), now), null, "its to-do does not say stuck either");
  assert.equal(agentsView(b, 0, now).agents.filter(a => a.show.group === "look").some(a => a.id === "lk1"), false, "not under Needs a look");
  assert.equal(JSON.stringify(agentsView(b, 0, now)).includes("4242"), false, "no pid is served");
});

test("the holder's label: its own job's when no agent started it, else what the lock says, else 'another run'; quotes and tokens never pass", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "lk-h2", "Run the \"gate\" {last} tests", t0);
  for (const id of ["lk2", "lk3", "lk4"]) job(b, id, "Run tests " + id, t0);
  passes(b, t0, 1, 2, id => ({lk2: {name: "test slot", since: 0, holder: {pid: 9, what: "", key: outOf("lk-h2")}}, lk3: {name: "test slot", since: t0 - 5 * MIN, holder: {pid: 9, what: "app-one tests", key: ""}}, lk4: {name: "live lock", since: 0, holder: {pid: 9, what: "", key: ""}}})[id] || null);
  const now = t0 + 2 * MIN + 5000;
  assert.equal(row(b, "lk2", now).show.line, "Waiting for test slot · held by Run the 'gate' 'last' tests · {last}");
  assert.equal(row(b, "lk3", now).show.line, "Waiting for test slot · held by app-one tests · {last}");
  assert.equal(row(b, "lk3", now).lastAt, t0 - 5 * MIN, "a wait record's own start is kept");
  assert.equal(row(b, "lk4", now).show.line, "Waiting for live lock · held by another run · {last}");
});

test("the wait ends: the job reads as running again and is stuck only 20 min after its last sign of life; unknown (no ps) keeps the mark for two minutes only", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "lk5", "Run the app tests", t0);
  const wait = () => ({name: "test slot", since: 0, holder: {pid: 9, what: "x tests", key: ""}});
  passes(b, t0, 1, 30, wait);
  assert.equal(row(b, "lk5", t0 + 30 * MIN + 5000).show.kind, "waiting");
  passes(b, t0, 31, 45, () => null);
  const mid = row(b, "lk5", t0 + 45 * MIN + 5000);
  assert.deepEqual([mid.show.group, mid.show.kind, mid.lock], ["working", "working", undefined], "it got the slot: running, and not stuck for the time it queued");
  passes(b, t0, 46, 51, () => null);
  assert.equal(row(b, "lk5", t0 + 51 * MIN + 5000).show.kind, "stalled", "idle and silent for 20 min after the wait: stuck as before");
  // ps failed: no `lock` fact at all
  const b2 = box();
  job(b2, "lk6", "Run the app tests", t0);
  passes(b2, t0, 1, 25, wait);
  for (let m = 26; m <= 28; m++) agentsReconcile(b2, {held: () => true, busy: () => null, sessionAlive: () => true}, t0 + m * MIN);
  assert.equal(row(b2, "lk6", t0 + 26 * MIN).show.kind, "waiting", "one pass without ps: still waiting");
  assert.equal(row(b2, "lk6", t0 + 28 * MIN).show.kind, "working", "an old mark is not shown");
});

test("an agent that only waits on jobs queued on a lock is waiting, not Stuck; with a job of its own that is not queued it is judged as before", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "wk1", agentType: "general-purpose"}, t0);
  agentsAuto(b, {event: "start", session: "s1", agentId: "wk2", agentType: "general-purpose"}, t0);
  job(b, "lk7", "Run the app tests", t0 + MIN, {agentId: "wk1"});
  job(b, "lk8", "Run the app tests", t0 + MIN, {agentId: "wk2"});
  job(b, "lk9", "Build the app", t0 + MIN, {agentId: "wk2"});
  const wait = id => id === "lk7" || id === "lk8" ? {name: "test slot", since: 0, holder: {pid: 9, what: "app-two tests", key: ""}} : null;
  passes(b, t0, 2, 30, wait);
  const now = t0 + 30 * MIN + 5000, a = row(b, "wk1", now);
  assert.equal(agentStuck(b.agents.find(x => x.id === "wk1"), now), null);
  assert.deepEqual([a.show.group, a.show.kind, a.show.tone, a.show.line], ["working", "waiting", "grey", "Waiting for test slot · held by app-two tests · {last}"]);
  assert.equal(a.lastAt, t0 + 2 * MIN);
  assert.equal(a.stall, undefined);
  assert.equal(row(b, "wk2", now).show.line.includes("Waiting for test slot"), false, "one of its jobs is not queued: its own line");
  assert.equal("lockWait" in a, false, "the store's field is not served");
});

test("orphaned: an `until [ -s <task>.output ]` loop on the empty output of a task that ended is flagged with Stop, after two passes; Stop is refused for a job at work", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "or-gone", "Run the unit tests", t0);
  utimesSync(outOf("or-gone"), new Date(t0 + MIN), new Date(t0 + MIN)); // it ran a minute (a job that ends at once is never listed)
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "or-gone", status: "completed"}]}, t0 + MIN);
  job(b, "or1", "Waiting for another job", t0, {cmd: `until [ -s ${outOf("or-gone")} ]; do sleep 5; done`});
  job(b, "or2", "Waiting for another job", t0, {cmd: `until [ -s ${outOf("or-live")} ]; do sleep 5; done`});
  job(b, "or-live", "Run the UI tests", t0);
  const stored = id => [...b.agents, ...b.young].find(a => a.id === id);
  assert.equal(stored("or-gone").state !== "running", true, "the watched task ended");
  assert.equal(orphanWaitOf(stored("or1").task.cmd), outOf("or-gone"), "the loop's file, from the row's stored command");
  assert.deepEqual(agentsReconcileNeeds(b).awaits.sort(), [outOf("or-gone"), outOf("or-live")].sort(), "the reconcile asks about the watched files");
  const awaited = o => o === outOf("or-gone") ? {empty: true, held: false} : {empty: true, held: true};
  passes(b, t0, 1, 1, () => null, {awaited});
  assert.notEqual(row(b, "or1", t0 + MIN + 5).show.kind, "orphaned", "one pass is not enough");
  passes(b, t0, 2, 6 * 60, () => null, {awaited});
  const now = t0 + 6 * 60 * MIN + 5000, r = row(b, "or1", now);
  assert.deepEqual([r.show.group, r.show.kind, r.show.tone, r.actions], ["working", "orphaned", "grey", ["stop"]], "to-do #1054: Claude's (the Work check wakes it), never his: grey under Working");
  assert.equal(r.show.line, "Waiting on Run the unit tests · it ended without output · {state}");
  const live = row(b, "or2", now);
  assert.notEqual(live.show.kind, "orphaned", "a loop on a task that still runs is no orphan");
  assert.deepEqual([live.show.group, live.show.kind, live.show.line, live.actions.includes("stop")], ["working", "waiting", "Waiting on Run the UI tests · {state}", false], "a wait on a job that still runs: a healthy wait, however long (to-do #1054)");
  const fresh = t0 + 6 * 60 * MIN;
  job(b, "or-new", "Run the lint", fresh); // a job at work (young, then listed): neither orphaned nor stuck
  const listedAt = fresh + 2 * MIN;
  assert.equal(row(b, "or-new", listedAt).actions.includes("stop"), false);
  assert.throws(() => agentsStopCheck(b, "or-new", listedAt), {code: 409});
  assert.throws(() => agentsStopCheck(b, "nope", now), {code: 404});
  const a = agentsStopCheck(b, "or1", now);
  assert.equal(agentsStopClose(b, a, now), true);
  const after = row(b, "or1", now + 1);
  assert.deepEqual([after.state, after.show.group, after.actions.includes("stop")], ["stopped", "finished", false]);
  assert.match(after.show.line, /ended: closed by/);
});

test("orphaned: not while the watched file has output or a writer, nor for any other loop; the flag goes when the facts change", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "or3", "Waiting for another job", t0, {cmd: `until [ -s ${outOf("or-none")} ]; do sleep 5; done`}); // a task with no row (archived): the file's facts alone
  job(b, "or4", "Waiting for the build", t0, {cmd: `until grep -q done ${outOf("or-none")}; do sleep 5; done`});
  let fact = {empty: true, held: false};
  passes(b, t0, 1, 3, () => null, {awaited: () => fact});
  assert.equal(row(b, "or3", t0 + 3 * MIN + 5).show.kind, "orphaned");
  assert.notEqual(row(b, "or4", t0 + 3 * MIN + 5).show.kind, "orphaned");
  fact = {empty: false, held: false};
  passes(b, t0, 4, 4, () => null, {awaited: () => fact});
  assert.notEqual(row(b, "or3", t0 + 4 * MIN + 5).show.kind, "orphaned", "the file has output now");
  fact = {empty: true, held: null};
  passes(b, t0, 5, 8, () => null, {awaited: () => fact});
  assert.notEqual(row(b, "or3", t0 + 8 * MIN + 5).show.kind, "orphaned", "lsof unknown is not 'held by nobody'");
  assert.equal(orphanWaitOf("while [ ! -s '/tmp/x/tasks/abc.output' ]; do sleep 2; done"), "/tmp/x/tasks/abc.output");
  assert.equal(orphanWaitOf("until [ -f /tmp/x/tasks/abc.output ]; do sleep 2; done"), "");
});

test("lockwaits: the test slot's holder, the wait records, the script a process runs, and who waits on whom", t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "rh-lockw-slot-")));
  const slot = path.join(dir, "test.lock"), waits = path.join(dir, "waits");
  assert.equal(readSlot(slot), null, "free");
  mkdirSync(slot); mkdirSync(waits);
  assert.equal(readSlot(slot), null, "being taken: no pid yet");
  writeFileSync(path.join(slot, "pid"), process.pid + "\n"); writeFileSync(path.join(slot, "repo"), "app-ui\n");
  const s = readSlot(slot);
  assert.deepEqual([s.name, s.pid, s.what, s.since > 0], [TEST_SLOT, process.pid, "app-ui tests", true]);
  assert.equal(readSlot(slot, {isAlive: () => false}), null, "a dead holder holds nothing");
  writeFileSync(path.join(slot, "repo"), "/Users/x/secret/app \"q\"\n");
  assert.equal(readSlot(slot).what, "app q tests", "no path, no quotes");
  // wait records
  const now = Date.now(), rec = (pid, more = {}) => writeFileSync(path.join(waits, pid + ".json"), JSON.stringify({pid, name: "test slot", lock: "/x/suite.lock", since: new Date(now - 60000).toISOString(), holder: {pid: 77, at: new Date(now - 120000).toISOString(), what: "test-clean-home (whole) in /Users/x/repo-wt/one"}, ...more}));
  rec(101); rec(102); rec(103, {holder: {pid: 78, what: "x"}}); writeFileSync(path.join(waits, "104.json"), "{not json"); writeFileSync(path.join(waits, "notes.txt"), "x");
  const live = new Set([101, 103, 104, 77]);
  const w = readWaits(waits, {isAlive: p => live.has(p), now});
  assert.deepEqual(w.map(x => [x.pid, x.name, x.holder.pid, x.holder.what]), [[101, "test slot", 77, "test-clean-home (whole) in one"]], "a live waiter on a live holder; paths cut to their last part");
  assert.deepEqual(readdirSync(waits).sort(), ["101.json", "103.json", "104.json", "notes.txt"], "a dead waiter's record is removed, nothing else");
  assert.deepEqual(readWaits(path.join(dir, "none")), []);
  // the script a process runs
  assert.deepEqual(["/bin/bash tools/test.sh one AppUITests", "bash /Users/x/app/tools/test.sh quick", "/bin/sh -c tools/test.sh one X | tail -40", "zsh -c tools/test.sh", "node /x/tools/suite-lock.mjs whole -- /bin/sh x.sh", "tools/test.sh full", "sleep 10", "-zsh", "grep -n lock tools/test.sh", "env A=1 bash -x tools/test.sh"].map(scriptOf),
    ["test.sh", "test.sh", "", "", "suite-lock.mjs", "test.sh", "sleep", "", "grep", "test.sh"]);
  // who waits: jobs a (holds the slot), b (queued behind it), c (runs something else), d (the same script, but at work: another slot's run)
  const procs = psParse(["  10     1   0:00.01 /bin/zsh -c tools/test.sh one A", "  11    10   0:00.02 /bin/bash tools/test.sh one A", "  12    11   9:00.00 xcodebuild test",
    "  20     1   0:00.01 /bin/zsh -c tools/test.sh quick | tail -40", "  21    20   0:00.02 /bin/bash tools/test.sh quick", "  22    21   0:00.00 sleep 10", "  23    20   0:00.00 tail -40",
    "  30     1   0:00.01 /bin/zsh -c npm run build", "  31    30   3:00.00 node build.mjs",
    "  40     1   0:00.01 /bin/bash tools/test.sh full", "  50     1   0:00.01 node tools/suite-lock.mjs whole -- sh t.sh"].join("\n"));
  assert.equal(procs.get(11).command, "/bin/bash tools/test.sh one A");
  const trees = procTrees(procs, new Map([["a", [10]], ["b", [20]], ["c", [30]], ["d", [40]], ["e", [50]]]));
  const got = lockWaits({trees, procs, slots: [null, {name: TEST_SLOT, pid: 11, what: "app tests", since: 5}], waits: [{pid: 50, name: "test slot", since: 7, holder: {pid: 31, what: "suite", since: 6}}], busy: k => k === "d" ? true : false});
  assert.deepEqual([...got.keys()].sort(), ["b", "e"]);
  assert.deepEqual(got.get("b"), {name: TEST_SLOT, since: 0, holder: {pid: 11, what: "app tests", since: 5, key: "a"}});
  assert.deepEqual(got.get("e"), {name: "test slot", since: 7, holder: {pid: 31, what: "suite", since: 6, key: "c"}});
  assert.equal(lockWaits({trees, procs, slots: [{name: TEST_SLOT, pid: 999, what: "", since: 5}], busy: () => false}).size, 0, "a holder ps does not know: nobody is said to wait");
  // where the slot is looked for: the bridge's state folder, under its current name and its earlier one
  const dirs = testSlotDirs("/home/x");
  assert.equal(dirs[0], "/home/x/.roundhouse-bridge/test.lock");
  assert.equal(dirs.length, 2);
  assert.equal(path.basename(dirs[1]), "test.lock");
});

test("file-lock: a taker that waits writes a wait record naming the holder, and removes it when the wait ends", async t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "rh-lockw-rec-")));
  const lock = path.join(dir, "suite.lock"), waits = path.join(dir, "waits");
  const at = new Date().toISOString();
  writeFileSync(lock, JSON.stringify({pid: process.pid, at, what: "the first run"}) + "\n"); // held by this (live) process
  const lib = fileURLToPath(new URL("../tools/file-lock.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import {acquireLock} from ${JSON.stringify(lib)}; try { acquireLock(${JSON.stringify(lock)}, "second", {waitMs: 60000, name: "suite lock", slot: "test slot"})(); console.log("got it"); } catch (e) { console.log(e.message); }`], {env: {...process.env, RH_LOCK_WAITS_DIR: waits}, stdio: ["ignore", "pipe", "inherit"]});
  t.after(() => { try { child.kill("SIGKILL"); } catch {} });
  let out = ""; child.stdout.on("data", d => { out += d; });
  const file = path.join(waits, child.pid + ".json");
  assert.ok(await waitFor(() => existsSync(file), 60000), "the record appears while it waits");
  const rec = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(rec, {pid: child.pid, name: "test slot", lock, since: rec.since, holder: {pid: process.pid, at, what: "the first run"}});
  assert.ok(Date.parse(rec.since) > 0);
  assert.deepEqual(readWaits(waits).map(w => [w.pid, w.name, w.holder.pid, w.holder.what]), [[child.pid, "test slot", process.pid, "the first run"]], "the bridge reads it");
  const {rmSync} = await import("node:fs");
  rmSync(lock); // the first run ends
  await new Promise(r => child.once("exit", r));
  assert.match(out, /got it/);
  assert.equal(existsSync(file), false, "the record is gone with the wait");
});
