#!/usr/bin/env node
// The Processes records, whose job each one is, and the cleanup (bridge/processes.mjs, tools/watch-processes.mjs,
// tools/job-record.mjs; story #569). node --test tests/processes.test.mjs
// Every process here is a `sleep` this file started, in a state folder of its own; nothing else is ever signalled.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import * as httpx from "./helpers/http-request.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {processesView, processFacts, lastLine, processVerdict, callNote, callNoteAdd, recordsRead, ownerOf, psTable} from "../bridge/processes.mjs";
import {psNow, quietFor} from "../tools/job-record.mjs";
import {processesPass, stopOne} from "../tools/watch-processes.mjs";

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools"), LIGHT = path.join(TOOLS, "light.sh"), WARM = path.join(TOOLS, "warm-wait.mjs");
const MIN = 60000, sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, f) => { for (let i = 0; i < 300; i++) { const v = f(); if (v) return v; await sleep(100); } assert.fail("never: " + what); };
const alive = pid => { try { process.kill(pid, 0); return !/^Z/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {encoding: "utf8"}).stdout.trim() || "Z"); } catch { return false; } };

function world(t, agents) {
  const state = tempDir(t, "rh-processes-"), light = path.join(state, "light"), wt = path.join(state, "wt"), groups = [];
  fs.mkdirSync(path.join(light, "jobs"), {recursive: true}); fs.mkdirSync(wt);
  fs.writeFileSync(path.join(light, "limits"), "max=1\n");
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(LIGHT_|NR_HOOK_STATE|ROUNDHOUSE_|CLAUDE)/.test(k)));
  const w = {state, light, wt, env: {...base, NR_HOOK_STATE: state, LIGHT_BATTERY_CMD: "true", LIGHT_POLL_SECS: "1", LIGHT_LANE: "big"},
    jobs: list => fs.writeFileSync(path.join(state, "agents.json"), JSON.stringify({agents: list})),
    start: (cmd, args, more = {}, cwd = wt) => { const c = spawn(cmd, args, {cwd, env: {...w.env, ...more}, detached: true, stdio: ["ignore", "ignore", "ignore"]}); groups.push(c.pid); return c; },
    box: () => JSON.parse(fs.readFileSync(path.join(state, "agents.json"), "utf8")),
    view: (now = Date.now()) => processesView(light, {procs: psNow(), box: w.box(), now}),
    row: re => w.view().processes.find(p => re.test(p.cmd)),
    pass: (now = Date.now(), cfg = {}, deps = {}) => processesPass({cfg, dir: state}, {now, ...deps}),
    record: (id, f) => fs.writeFileSync(path.join(light, "jobs", id), Object.entries({state: "running", pid: 0, asked: Date.now() * 1000, began: Math.floor(Date.now() / 1000), cwd: "/", cmd: id, ...f}).map(([k, v]) => k + "=" + v).join("\n") + "\n")};
  w.jobs(agents || []);
  t.after(() => { for (const g of groups) { try { process.kill(-g, "SIGKILL"); } catch { /* ended */ } } });
  return w;
}
const running = (id, more = {}) => ({id, label: "Job " + id, state: "running", startedAt: Date.now() - 60 * MIN, ...more});
const done = (id, agoMin, more = {}) => ({...running(id), state: "done", finishedAt: Date.now() - agoMin * MIN, ...more});
const lstart = pid => spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {encoding: "utf8", env: {...process.env, LC_ALL: "C", TZ: "UTC0"}}).stdout.trim();

test("a finished job's hung test is stopped with its children, the slot is free, the one in line behind it goes on; one chat line", async t => {
  const w = world(t, [running("a1", {story: "me/repo#5"}), running("b2")]);
  const log = path.join(w.state, "hung.log"), pids = path.join(w.state, "pids");
  // as a worker starts it: warm-wait, light.sh, a script, its child in a process group of its own (a browser)
  const hung = path.join(w.wt, "walk.mjs"); fs.writeFileSync(hung, `import {spawn} from "node:child_process"; import fs from "node:fs";\nconst c = spawn("sleep", ["300"], {detached: true, stdio: "ignore"}); fs.writeFileSync(${JSON.stringify(pids)}, process.pid + " " + c.pid); console.log("started"); setInterval(() => {}, 1e6);\n`);
  w.start(process.execPath, [WARM, "--log", log, "--max", "1", "--", LIGHT, "node", hung], {ROUNDHOUSE_AGENT_ID: "a1"});
  const [script, child] = await until("the test runs", () => { try { const x = fs.readFileSync(pids, "utf8").split(" ").map(Number); return x.length === 2 && x; } catch { return null; } });
  t.after(() => { try { process.kill(child, "SIGKILL"); } catch { /* stopped */ } });
  w.start("bash", [LIGHT, "sh", "-c", `echo ran > ${path.join(w.state, "next")}`], {ROUNDHOUSE_AGENT_ID: "b2"});
  await until("the next one waits", () => w.row(/echo ran/)?.known);
  const v = w.view().processes, test1 = v.find(p => p.slot), over = v.find(p => p.id === test1.parent), next = v.find(p => p.state === "waiting");
  assert.deepEqual([test1.job.id, test1.job.story, test1.by, test1.sure, test1.kind], ["a1", "me/repo#5", "environment", "sure", "test"]);
  assert.equal(over.job.id, "a1"); assert.deepEqual([next.place, next.job.id], [1, "b2"]);

  assert.deepEqual((await w.pass()).lines, undefined, "a running job's: nothing"); assert.ok(alive(script));
  w.jobs([done("a1", 4), running("b2")]);
  assert.match((await w.pass()).note, /nothing to stop/); assert.ok(alive(script), "4 minutes after it finished: its worker may be resumed");
  w.jobs([done("a1", 6), running("b2")]);
  const dry = await w.pass(Date.now(), {dryRun: true});
  assert.match(dry.note, /^dry run: .*would stop/); assert.match(dry.summary.actions[0].did, /would stop/); assert.ok(alive(script)); assert.equal(dry.lines, undefined);
  const r = await w.pass();
  assert.equal(alive(script), false); assert.equal(alive(child), false, "the child in its own process group too");
  assert.equal(r.lines.length, 1); assert.match(r.lines[0], /^CLEANUP: Stopped a leftover of "Job a1": node walk\.mjs\. 1 test was waiting behind it\.$/);
  await until("the next one ran", () => fs.existsSync(path.join(w.state, "next")));
});

test("a running job's quiet test is only told of, once; its place and its process stay, and its worker reads it at the check-in", async t => {
  const w = world(t, [running("a1")]), log = path.join(w.state, "q.log");
  w.start(process.execPath, [WARM, "--log", log, "--max", "1", "--", LIGHT, "sleep", "300"], {ROUNDHOUSE_AGENT_ID: "a1"});
  const p = await until("it runs", () => { const x = w.row(/^sleep 300/); return x && x.slot && x; });
  const t0 = Date.now(); await w.pass(t0);
  assert.equal((await w.pass(t0 + 14 * MIN)).lines, undefined, "14 minutes: not yet");
  const told = await w.pass(t0 + 16 * MIN);
  assert.equal(told.lines.length, 1); assert.match(told.lines[0], /^QUIET TEST: "Job a1" \(a1\): no CPU, no output for 1[56] minutes: sleep 300\. Not stopped/);
  assert.equal((await w.pass(t0 + 17 * MIN)).lines, undefined, "said once"); assert.equal((await w.pass(t0 + 400 * MIN)).lines, undefined); assert.ok(alive(p.pid), "and never stopped");
  assert.ok(quietFor(JSON.parse(fs.readFileSync(log + ".state.json", "utf8")).job, w.env, t0 + 20 * MIN) >= 15 * MIN, "what warm-wait says at its next check-in");
});

test("a resumed worker's test is spared, also when it is resumed while the pass runs; so is one whose helper still works", async t => {
  const w = world(t, [done("a1", 30), done("c3", 30), running("d4", {parent: "c3"})]);
  w.start("bash", [LIGHT, "sleep", "301"], {ROUNDHOUSE_AGENT_ID: "a1", LIGHT_MAX: "9"}); w.start("bash", [LIGHT, "sleep", "302"], {ROUNDHOUSE_AGENT_ID: "c3", LIGHT_MAX: "9"});
  const [a, c] = await until("both run", () => { const x = [w.row(/301/), w.row(/302/)]; return x[0]?.state === "running" && x[1]?.state === "running" && x; });
  let reads = 0;
  await w.pass(Date.now(), {}, {read: () => { if (++reads === 3) w.jobs([running("a1"), done("c3", 30), running("d4", {parent: "c3"})]); return w.box(); }});
  assert.ok(reads >= 3); assert.ok(alive(a.pid)); assert.ok(alive(c.pid));
  await w.pass(); assert.ok(alive(a.pid), "running again");
  w.jobs([done("a1", 30), done("c3", 30), done("d4", 1)]);
  await w.pass(); assert.equal(alive(a.pid), false); assert.equal(alive(c.pid), false);
});

test("a worker that only ended its turn with no report is not finished: its test is never stopped, however long; one the person stopped is", async t => {
  const w = world(t, []), c = w.start("sleep", ["300"]);
  w.record("r1", {pid: c.pid, start: lstart(c.pid), agent: "a1", kind: "test", cmd: "node long.mjs"});
  const gone = {...running("a1"), state: "stopped", finishedAt: Date.now() - 90 * MIN};
  w.jobs([{...gone, stopBy: "auto"}]);
  assert.equal(w.row(/long/).job.finished, false); await w.pass(); assert.ok(alive(c.pid));
  w.jobs([{...gone, stopBy: "auto", report: "All done"}]); assert.equal(w.row(/long/).job.finished, true, "it had reported");
  w.jobs([{...gone, stopBy: "auto", ended: "asked"}]); assert.equal(w.row(/long/).job.finished, true, "the person stopped it");
});

test("a loop that only waits for something is never called quiet", async t => {
  const w = world(t, [running("a1")]), a = w.start("sleep", ["300"]), b = w.start("sleep", ["300"]), t0 = Date.now();
  w.record("r1", {pid: a.pid, start: lstart(a.pid), agent: "a1", kind: "test", cmd: 'sh -c until grep -q BUILD x.log; do sleep 5; done; tail x.log'});
  w.record("r2", {pid: b.pid, start: lstart(b.pid), agent: "a1", kind: "test", cmd: "node long.mjs"});
  await w.pass(t0); await w.pass(t0 + 16 * MIN);
  const v = w.view(t0 + 16 * MIN).processes, of = re => v.find(p => re.test(p.cmd));
  assert.ok(!of(/until/).quiet); assert.equal(of(/long/).quiet, true);
});

test("a job the board calls a wait is never told of as a quiet test; the test it starts through light.sh, and a job with another name, still are", async t => {
  const task = (id, label, log) => ({...running(id, {label, parent: "a1"}), task: {type: "shell", cmd: `node /x/warm-wait.mjs --until-done --log ${log} -- /x/morning.sh`}});
  const w = world(t, []), logs = ["one", "two"].map(n => path.join(w.state, n + ".log")), c = [0, 1, 2].map(() => w.start("sleep", ["300"])), t0 = Date.now();
  w.jobs([running("a1"), task("j1", "Wait until the nightly tests end", logs[0]), task("j2", "Run the tests", logs[1])]);
  const rec = (id, i, more) => w.record(id, {pid: c[i].pid, start: lstart(c[i].pid), agent: "a1", kind: "test", cmd: id + ".sh", ...more});
  rec("morning", 0, {log: logs[0]}); rec("suite", 1, {log: logs[1]}); rec("inner", 2, {slot: path.join(w.light, "slot.1")});
  await w.pass(t0);
  const told = (await w.pass(t0 + 16 * MIN)).lines || [];
  assert.deepEqual(told.map(l => /minutes: (\w+)/.exec(l)[1]).sort(), ["inner", "suite"]);
});

test("a wait script is never called quiet; the last line of its output is served; a reply's facts say what it is, also when it has ended", async t => {
  const w = world(t, [running("a1", {story: "me/repo#5", todoIds: [7]})]), a = w.start("sleep", ["300"]), t0 = Date.now(), log = path.join(w.state, "x.log");
  fs.writeFileSync(log, "one\n\u001b[32mTest \"two\" started\u001b[0m\n----\n");
  w.record("w1", {pid: a.pid, start: lstart(a.pid), agent: "a1", kind: "test", cmd: "light.sh node long.mjs", log});
  w.record("r1", {pid: a.pid, start: lstart(a.pid), agent: "a1", kind: "test", cmd: "node long.mjs", parent: "w1"});
  w.record("r2", {pid: a.pid, start: lstart(a.pid), agent: "a1", kind: "test", cmd: "/x/tools/waitui.sh"});
  await w.pass(t0); await w.pass(t0 + 16 * MIN);
  const view = processesView(w.light, {procs: psNow(), box: w.box(), now: t0 + 16 * MIN, lastOf: f => lastLine(f, s => s.replace("two", "2"))}), of = id => view.processes.find(p => p.id === id);
  assert.ok(!of("r2").quiet); assert.equal(of("r1").quiet, true); assert.equal(of("r1").last, 'Test "2" started', "from the runner's log, masked");
  assert.equal(processesView(w.light, {procs: psNow(), box: w.box()}).processes[0].last, undefined);
  const f = processFacts(view, "r1").join("; ");
  assert.match(f, /^test running for 1[56]m; job a1 "Job a1" \(running\); story me\/repo#5; to-do #7; quiet for 1[56]m; .*its last line "Test '2' started"; pid \d+; also of this job: .*r2 \(test\).*; command: node long\.mjs$/);
  assert.deepEqual(processFacts(view, "gone"), ["not running any more"]);
  fs.symlinkSync(log, log + ".l"); assert.equal(lastLine(log + ".l"), ""); assert.equal(lastLine(w.state), ""); assert.equal(lastLine("/no/such"), "");
});

test("a pid that was used again, an unknown start time and a process with no record are spared", async t => {
  const w = world(t, [done("a1", 30)]), one = w.start("sleep", ["303"]), two = w.start("sleep", ["304"]), three = w.start("sleep", ["305"]);
  await until("they run", () => lstart(three.pid));
  w.record("1-1", {pid: one.pid, start: "Sat Dec 26 01:02:03 2020", agent: "a1", pgid: one.pid});
  w.record("2-2", {pid: two.pid, start: "", agent: "a1", pgid: two.pid});
  fs.mkdirSync(path.join(w.light, "slot.1")); fs.writeFileSync(path.join(w.light, "slot.1/pid"), three.pid + "\n"); fs.writeFileSync(path.join(w.light, "slot.1/cmd"), "sleep 305 in " + w.wt);
  assert.deepEqual(w.view().processes.map(p => [p.id, p.known, p.job]), [["slot.1", false, null]]);
  await w.pass(Date.now() + 5 * MIN);
  for (const c of [one, two, three]) assert.ok(alive(c.pid));
  assert.deepEqual(recordsRead(w.light), [], "records of what is over are removed");
});

test("what a test left behind when it ended is still its job's: stopped after the job finished", async t => {
  const w = world(t, [running("a1")]), pid = path.join(w.state, "left");
  const test1 = path.join(w.wt, "t.mjs"); fs.writeFileSync(test1, `import {spawn} from "node:child_process"; import fs from "node:fs";\nconst c = spawn("sleep", ["306"], {detached: true, stdio: "ignore"}); c.unref(); fs.writeFileSync(${JSON.stringify(pid)}, String(c.pid)); setInterval(() => { if (fs.existsSync(${JSON.stringify(pid + ".go")})) process.exit(0); }, 100);\n`);
  w.start("bash", [LIGHT, "node", test1], {ROUNDHOUSE_AGENT_ID: "a1"});
  const left = +await until("it runs", () => { try { return fs.readFileSync(pid, "utf8"); } catch { return ""; } });
  t.after(() => { try { process.kill(left, "SIGKILL"); } catch { /* stopped */ } });
  await w.pass(); fs.writeFileSync(pid + ".go", "");
  await until("the test is over", () => w.row(/t\.mjs/)?.state === "left");
  await w.pass(); assert.ok(alive(left)); w.jobs([done("a1", 6)]);
  await w.pass(); assert.equal(alive(left), false);
});

test("whose it is: the hook's note of the call, the main session's own, the worktree (likely), and not known when it is not sure", async t => {
  const now = Date.now(), w = world(t, [running("a1"), running("b2")]);
  const sh = (words, session = "s1") => ({id: "x", chain: ["/bin/zsh -c source /x/snap.sh && eval '" + words.replace(/'/g, "'\"'\"'").replace(/\n/g, "\\012") + "' < /dev/null && pwd -P >| /tmp/cwd", "claude"], start: now, session, cwd: "/", cmd: "node x", asked: now});
  const say = (words, agent, session = "s1") => callNote(words, {agent, session, at: now - 1000}), who = (r, calls, box = w.box()) => { const o = ownerOf(r, {box, calls}); return [o.job && (o.job.main ? "main" : o.job.id), o.by, o.sure]; };
  const words = "cd /r && FOO='a b' tools/light.sh node --test \\\n tests/x.test.mjs | tail -5";
  assert.deepEqual(who(sh(words), [say(words, "a1"), say("tools/light.sh npm test", "b2")]), ["a1", "call", "sure"]);
  assert.deepEqual(who(sh(words), [say(words, "")]), ["main", "call", "sure"]);
  assert.deepEqual(who(sh(words), [say(words, "a1"), say(words, "b2")]), [null, "", ""], "two workers, the same words");
  assert.deepEqual(who(sh(words), [say(words, "a1", "s2")]), [null, "", ""], "another session's");
  assert.equal(JSON.stringify(say("tools/light.sh secret-word", "a1")).includes("secret"), false, "a hash, not the words");
  const box = {agents: [running("a1", {worktree: "/r/wt/one"}), done("b2", 10, {worktree: "/r/wt/two"}), running("c3", {worktree: "/r/wt/one-more"})]};
  assert.deepEqual(who({...sh("x"), cwd: "/r/wt/one/tests"}, [], box), ["a1", "worktree", "likely"]);
  assert.deepEqual(who({...sh("x"), cmd: "node --test /r/wt/one-more/a.mjs"}, [], box), ["c3", "worktree", "likely"]);
  assert.deepEqual(who({...sh("x"), cmd: "diff /r/wt/one/a /r/wt/two/a"}, [], box), [null, "", ""], "two worktrees");
  assert.deepEqual(who({...sh("x"), cwd: "/r/wt/two"}, [], box), [null, "", ""], "started after that job had finished: somebody else's");
  assert.equal(processVerdict({known: true, job: {main: true}, quiet: true}, now), ""); assert.equal(processVerdict({known: true, job: null, quiet: true}, now), "");
  // for real: a shell that evals the words, as Claude Code runs them; the call is kept once it was found, the callers' words are not
  const real = `cd ${w.wt} && LIGHT_MAX=9 bash ${LIGHT} sleep 307`; callNoteAdd(w.light, callNote(real, {agent: "b2", session: "s1", at: Date.now()}));
  w.start("/bin/sh", ["-c", `eval '${real}' < /dev/null && pwd`], {CLAUDE_CODE_SESSION_ID: "s1"}, "/");
  await until("it runs", () => w.row(/sleep 307/)?.state === "running");
  assert.deepEqual([w.row(/sleep 307/).job.id, w.row(/sleep 307/).by], ["b2", "call"]);
  await w.pass(); fs.unlinkSync(path.join(w.light, "calls.jsonl"));
  assert.equal(w.row(/sleep 307/).job.id, "b2"); assert.equal(recordsRead(w.light)[0].chain.length, 0);
});

test("a finished job's simulator is shut down, once it is sure that it is on and nobody else's test runs in it", async t => {
  const w = world(t, [done("a1", 30), running("b2")]), U = "AAAAAAAA-0000-4000-8000-000000000001", asked = [];
  const deps = {simUp: () => true, simctl: a => { asked.push(a.join(" ")); return {status: 0, stdout: `== Devices ==\n    iPhone (${U}) (Booted)`}; }};
  w.record("sim-" + U, {state: "simulator", udid: U, boot: "1", agent: "a1", cmd: "simulator " + U});
  const c = w.start("bash", [LIGHT, "sleep", "308"], {ROUNDHOUSE_AGENT_ID: "b2"}); await until("it runs", () => w.row(/308/)?.state === "running");
  const f = path.join(w.light, "jobs", fs.readdirSync(path.join(w.light, "jobs")).find(n => /-/.test(n) && !n.startsWith("sim-"))), was = fs.readFileSync(f, "utf8");
  fs.writeFileSync(f, was.replace("cmd=sleep 308", "cmd=sleep 308 " + U)); await w.pass(Date.now(), {}, deps); assert.deepEqual(asked, ["list devices booted"], "b2's test names it"); asked.length = 0;
  fs.writeFileSync(f, was); await w.pass(Date.now(), {}, deps);
  assert.deepEqual(asked, ["list devices booted", "shutdown " + U]); assert.ok(alive(c.pid));
});

// A shut down simulator keeps the file with its boot time (SIM_SILENT_DEVICES: such a folder of this test's own), so only simctl knows.
function shutSim(t, w, U, name) {
  const devices = path.join(w.state, "devices"), was = process.env.SIM_SILENT_DEVICES, run = path.join(devices, U, "data/var/run"), file = path.join(w.light, "jobs", "sim-" + U);
  fs.mkdirSync(run, {recursive: true}); fs.writeFileSync(path.join(run, "launchd_bootstrap.plist"), "<key>SIMULATOR_BOOT_TIME</key>\n<string>1798276073</string>");
  if (name) fs.writeFileSync(path.join(devices, U, "device.plist"), `<?xml version="1.0"?><dict><key>deviceType</key><string>x.iPad</string>\n\t<key>name</key>\n\t<string>${name}</string></dict>`);
  process.env.SIM_SILENT_DEVICES = devices; t.after(() => { if (was === undefined) delete process.env.SIM_SILENT_DEVICES; else process.env.SIM_SILENT_DEVICES = was; });
  return {file, age: () => { const at = new Date(Date.now() - 2 * MIN); fs.utimesSync(file, at, at); }};
}
const OTHER = "BBBBBBBB-0000-4000-8000-000000000002", NONE_ON = `== Devices ==\n-- iOS 27.2 --\n    Another (${OTHER}) (Booted) \n`;

for (const [what, agent] of [["finished", done("a1", 30)], ["running", running("a1")]]) test(`a ${what} job's simulator that was shut down leaves the list, though its boot file still matches`, async t => {
  const w = world(t, [agent]), U = "AAAAAAAA-0000-4000-8000-000000000003", s = shutSim(t, w, U), asked = [];
  const answer = (status, stdout) => ({simctl: a => { asked.push(a.join(" ")); return {status: a[0] === "shutdown" ? 1 : status, stdout}; }}), pass = deps => w.pass(Date.now(), {}, deps);
  await pass(answer(0, NONE_ON)); assert.deepEqual(asked, [], "no simulator is recorded: simctl is not asked");
  w.record("sim-" + U, {state: "simulator", udid: U, boot: "1798276073", agent: "a1", cmd: "simulator " + U});
  await pass(answer(0, NONE_ON)); assert.ok(fs.existsSync(s.file), "younger than a minute: it may just be starting");
  s.age();
  for (const [status, out] of [[1, NONE_ON], [null, null], [0, ""], [0, "something else"]]) { await pass(answer(status, out)); assert.ok(fs.existsSync(s.file), "simctl gave no answer: nothing is removed"); }
  await pass(answer(0, NONE_ON.replace("Another", `Mine (${U}) (Booted) \n    Another`)));
  assert.equal(w.view().processes.length, 1, "it is on: it stays");
  asked.length = 0; const r = await pass(answer(0, NONE_ON));
  assert.deepEqual(asked, ["list devices booted"], "asked once a pass"); assert.equal(fs.existsSync(s.file), false); assert.deepEqual(w.view().processes, []); assert.match(r.note, /^0 running/);
});

test("Stop on a simulator takes it off the list at once, also when it was off already; not when simctl gives no answer", async t => {
  const w = world(t, [running("a1")]), U = "AAAAAAAA-0000-4000-8000-000000000004", s = shutSim(t, w, U), rec = () => { w.record("sim-" + U, {state: "simulator", udid: U, boot: "1798276073", agent: "a1", cmd: "simulator " + U}); s.age(); };
  const stop = (status, stdout) => stopOne(w.light, "sim-" + U, {simctl: a => a[0] === "shutdown" ? {status: 0} : {status, stdout}});
  rec(); assert.equal(await stop(1, ""), false); assert.ok(fs.existsSync(s.file));
  assert.equal(await stop(0, NONE_ON), false); assert.equal(fs.existsSync(s.file), false);
  rec(); assert.equal(await stop(0, NONE_ON + `    Mine (${U}) (Booted) `), true); assert.equal(fs.existsSync(s.file), false);
});

test("a simulator's row carries the simulator's own name", async t => {
  const w = world(t, [running("a1")]), U = "AAAAAAAA-0000-4000-8000-000000000005"; shutSim(t, w, U, "Test &amp; Play iPad");
  w.record("sim-" + U, {state: "simulator", udid: U, boot: "1798276073", agent: "a1", cmd: "simulator " + U});
  assert.equal(w.view().processes[0].name, "Test & Play iPad");
});

test("ps lines, on a Mac and on Linux", () => {
  const z = psTable("  14 12 12 Sat Dec 26 12:15:33 2026 0:00.00 <defunct>\n 15 12 12 Sat Dec 26 12:15:33 2026 0:00.00 [sleep] <defunct>\n");
  assert.equal(z.size, 0, "one that has ended and only waits for its parent to notice is over");
  const m = psTable("  12     1    12 Sat Dec 26 12:15:33 2026    1:02.50 node x y\n 13 12 12 Sat Dec  6 02:15:33 2026 1-00:00:01 sh\n");
  assert.deepEqual(m.get(12), {ppid: 1, pgid: 12, start: Date.UTC(2026, 11, 26, 12, 15, 33), cpu: 62.5, command: "node x y"}); assert.equal(m.get(13).cpu, 86401);
});

test("bridge: GET /v1/processes serves the records; Stop is his own tap only, and only for a recorded one", async t => {
  const dir = tempDir(t, "rh-processes-bridge-"), RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TICK_MS: "3600000"}});
  const req = (method, p, headers = {}) => new Promise((ok, no) => { const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...headers}}, res => { let s = ""; res.on("data", d => s += d); res.on("end", () => ok({status: res.statusCode, text: s})); }); r.on("error", no); r.end(method === "POST" ? "{}" : undefined); });
  const c = spawn("bash", [LIGHT, "sleep", "309"], {env: {...process.env, LIGHT_HELD: "", LIGHT_BATTERY_CMD: "true", LIGHT_DIR: path.join(dir, "jobs/state/light"), ROUNDHOUSE_JOB_ID: ""}, stdio: "ignore", detached: true}); t.after(() => { try { process.kill(-c.pid, "SIGKILL"); } catch { /* stopped */ } });
  let p; for (let i = 0; i < 100 && !(p && p.state === "running"); i++) { await sleep(100); p = JSON.parse((await req("GET", "/v1/processes")).text).processes[0]; }
  assert.deepEqual([p.cmd, p.state, p.known, p.pid], ["sleep 309", "running", true, c.pid]);
  assert.equal((await req("POST", `/v1/processes/${p.id}/stop`)).status, 403); assert.ok(alive(c.pid));
  const key = (/name="board-key" content="([^"]*)"/.exec((await req("GET", "/board/")).text) || [])[1], mine = {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + port};
  assert.equal((await req("POST", "/v1/processes/nope/stop", mine)).status, 404);
  // Reply on its row: stored with its facts as of now; one that has ended is still sent; an id that is none is refused
  const say = (process, headers = mine) => new Promise((ok, no) => { const body = JSON.stringify({text: "what is this?", replyTo: {kind: "process", process, snippet: "Test, for Export"}}); const r = httpx.request({host: "127.0.0.1", port, method: "POST", path: "/v1/terminal", headers: {host: "127.0.0.1:" + port, "content-type": "application/json", "content-length": Buffer.byteLength(body), ...headers}}, res => { res.resume(); res.on("end", () => ok(res.statusCode)); }); r.on("error", no); r.end(body); });
  assert.deepEqual([await say(p.id), await say("9-9"), await say("../x")], [200, 200, 400]);
  const said = JSON.parse((await req("GET", "/v1/terminal?since=0")).text).msgs.map(m => m.replyTo);
  assert.deepEqual([said[0].kind, said[0].process, said[0].snippet, said[0].who], ["process", p.id, "Test, for Export", "Process"]);
  assert.match(said[0].facts.join("; "), /^test running for 0m; job not known; .*command: sleep 309$/); assert.deepEqual(said[1].facts, ["not running any more"]); assert.equal(said.length, 2);
  const r = await req("POST", `/v1/processes/${p.id}/stop`, mine); assert.deepEqual([r.status, JSON.parse(r.text)], [200, {id: p.id, stopped: true}]);
  assert.equal(alive(c.pid), false);
});
