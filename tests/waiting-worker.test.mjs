// tests/waiting-worker.test.mjs: a worker that waits on its own live background job keeps its slot (to-do #4191: two
// workers waited for a long run with a background wait each; after 30 minutes the bridge ended both, "no sign of life",
// then their waits, "parent finished", while those processes still ran, and called their slots free).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import * as httpx from "./helpers/http-request.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {waitFor} from "./helpers/wait.mjs";
import {agentsAuto, agentsSweep, agentsView, agentsReconcile, agentsReconcileNeeds, agentsStalls, AGENT_QUIET_MS} from "../bridge/agents.mjs";
import {queueWorkers} from "../bridge/queue.mjs";
import {todosSettle, todosStart, todoStarted} from "../bridge/todos.mjs";

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "rh-waiting-")));
process.env.BRIDGE_TASKS_BASE = BASE;
const DIR = path.join(BASE, "-proj", "s1", "tasks");
mkdirSync(DIR, {recursive: true});
const outOf = id => path.join(DIR, id + ".output"), MIN = 60 * 1000, H = 60 * MIN;
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id);
const states = (b, ...ids) => ids.map(id => find(b, id).state);
const reread = b => JSON.parse(JSON.stringify(b)); // what a restarted bridge reads back
let T = 500_000_000, n = 0;

// A worker that started a wait in the background at minute 1 and ended its turn at minute 2 (so Claude Code's own file
// says "finished"). w.pass(m, held): one reconcile pass and sweep at minute m; held: does a process hold the job's output?
function world(job = {}) {
  const t0 = (T += 20 * H), id = "wait" + ++n, w = {b: {last: 0, agents: [], young: [], spawns: [], made: []}, t0, id, session: true};
  writeFileSync(outOf(id), ""); utimesSync(outOf(id), new Date(t0 + MIN), new Date(t0 + MIN));
  agentsAuto(w.b, {event: "start", session: "s1", agentId: "w1", agentType: "general-purpose"}, t0);
  agentsAuto(w.b, {event: "task", session: "s1", taskId: id, agentId: "w1", type: "shell", label: "Wait until the nightly tests end", cmd: "sh -c 'until test -e /x/done; do sleep 60; done'", out: outOf(id), ...job}, t0 + MIN);
  agentsAuto(w.b, {event: "stop", session: "s1", agentId: "w1", inFlight: [id]}, t0 + 2 * MIN);
  w.pass = (m, held) => {
    const now = t0 + m * MIN, r = agentsReconcile(w.b, {held: () => held, sessionAlive: () => w.session, agentEnd: a => a.id === "w1" ? {finished: true, error: "", mtime: t0 + 2 * MIN, metaAt: t0 + 2 * MIN} : null}, now);
    agentsSweep(w.b, now + 1); agentsStalls(w.b, now + 2);
    return r.ended.map(e => e.id + ": " + e.why);
  };
  w.passes = (from, to, held) => { const out = []; for (let m = from; m <= to; m++) out.push(...w.pass(m, held)); return out; };
  w.live = () => queueWorkers(w.b).live;
  w.shown = (m, id = "w1") => agentsView(w.b, 0, t0 + m * MIN).agents.find(a => a.id === id);
  return w;
}

test("a worker whose own background wait is alive is waiting, hours long, and holds its slot", () => {
  const w = world();
  assert.deepEqual(w.passes(3, 6 * 60, true), []);
  assert.deepEqual([...states(w.b, "w1", w.id), w.live()], ["waiting", "running", 1]);
  assert.deepEqual([w.shown(360).show.group, w.shown(360).show.kind, w.shown(360).quietAt], ["working", "waiting", undefined]);
});

test("its job ended and did not wake it: it gets the usual 30 minutes from that end, then it ends", () => {
  const w = world();
  w.passes(3, 120, true);
  assert.deepEqual(w.passes(121, 122, false), [w.id + ": process gone"]);
  assert.deepEqual(w.passes(123, 151, false), []); assert.equal(w.live(), 1, "29 minutes after: still its slot");
  assert.deepEqual(w.passes(152, 154, false), ["w1: no sign of life"]);
  assert.equal(w.live(), 0);
});

test("a worker with nothing of its own alive ends after 30 minutes as before; a server it left up does not keep it", () => {
  for (const job of [null, {label: "Dev server on port 24555", service: true}]) {
    const w = world(job || {});
    if (!job) { w.b.agents = w.b.agents.filter(a => !a.task); w.b.young = w.b.young.filter(a => !a.task); }
    assert.deepEqual(w.passes(3, 31, true), []);
    assert.deepEqual(w.passes(32, 34, true), ["w1: no sign of life"]);
  }
});

test("the process is gone while the bridge was down: after the restart the job ends, then the worker, not at once and not never", () => {
  const w = world();
  w.passes(3, 20, true); w.b = reread(w.b);
  assert.deepEqual(w.passes(200, 201, false), [w.id + ": process gone"]); assert.equal(w.live(), 1);
  assert.deepEqual(w.passes(202, 235, false), ["w1: no sign of life"]);
  const v = world(); v.passes(3, 20, true); v.b = reread(v.b);
  assert.deepEqual(v.passes(200, 260, true), [], "still alive after the restart: still waiting"); assert.equal(v.live(), 1);
});

test("no answer about the process (lsof fails) for ever: the job's 6 hours end it, then the worker", () => {
  const w = world();
  w.passes(3, 10, true);
  w.passes(11, 7 * H / MIN, null);
  assert.deepEqual([...states(w.b, "w1", w.id), w.live()], ["stopped", "stopped", 0]);
});

// What the bridge wrote before this fix: both rows ended, the process still there.
function wrongEnd(w, m) {
  const at = w.t0 + m * MIN, end = (id, ended) => Object.assign(find(w.b, id), {state: "stopped", stopBy: "auto", stateBy: "auto", stateAt: at, finishedAt: at, endedAt: w.t0 + 2 * MIN, ended});
  end("w1", "no sign of life"); end(w.id, "parent finished"); delete find(w.b, w.id).stopBy;
}

test("a worker that was ended wrongly comes back while its job's process lives, and its to-do follows; its own next call brings it back too", () => {
  const w = world(); w.passes(3, 30, true);
  const todos = {last: 0, next: 1, todos: [{id: 1, title: "Fix it", kind: "for-claude", created: w.t0, done: false}]};
  todosStart(todos, [1], find(w.b, "w1"), w.t0);
  wrongEnd(w, 33); w.b = reread(w.b); assert.equal(w.live(), 0);
  assert.deepEqual(w.pass(34, false), []); assert.equal(w.live(), 0, "its process is gone: it stays ended");
  assert.deepEqual(w.pass(35, null), []); assert.equal(w.live(), 0, "not known: it stays ended");
  w.pass(36, true);
  assert.deepEqual([...states(w.b, "w1", w.id), w.live()], ["waiting", "running", 1]);
  for (const id of ["w1", w.id]) assert.deepEqual([find(w.b, id).ended, find(w.b, id).endedAt, find(w.b, id).finishedAt], [undefined, undefined, undefined]);
  assert.deepEqual(w.passes(37, 9 * 60, true), []);
  todosSettle(todos, w.b.agents, w.t0 + 9 * H);
  assert.deepEqual([todoStarted(todos.todos[0]), todos.todos[0].work.last], [true, "waiting"]);

  const v = world(); v.passes(3, 30, true); wrongEnd(v, 33);
  agentsAuto(v.b, {event: "activity", session: "s1", agentId: "w1", what: "Running tests"}, v.t0 + 40 * MIN);
  assert.deepEqual([states(v.b, "w1")[0], v.live()], ["running", 1]);
});

test("an end that was right stays: closed on the board, its session gone, or longer ago than its to-do waits", () => {
  const back = (m, change) => { const w = world(); w.passes(3, 30, true); wrongEnd(w, 33); change(w, find(w.b, "w1")); w.pass(m, true); return w.live(); };
  assert.equal(back(36, () => {}), 1);
  assert.equal(back(36, (w, a) => { a.stateBy = "board"; }), 0);
  assert.equal(back(36, (w, a) => { a.ended = "session closed"; }), 0);
  assert.equal(back(36, w => { w.session = false; }), 0);
  assert.equal(back(33 + 6 * 60, () => {}), 0);
});

const get = (port, p) => new Promise((resolve, reject) => httpx.request({host: "127.0.0.1", port, path: p, headers: {host: "127.0.0.1:" + port, "content-type": "application/json"}}, res => { let s = ""; res.on("data", d => { s += d; }); res.on("end", () => resolve(JSON.parse(s))); }).on("error", reject).end());

test("bridge: with a real process, one waiting worker is kept and one that was ended wrongly comes back; the free slots count both", async t => {
  const base = realpathSync(tempDir(t, "rh-waiting-b-")), tasks = path.join(base, "tasks", "-proj", "s1", "tasks"), st = path.join(base, "jobs", "state"), subs = path.join(base, "claude", "projects", "-proj", "s1", "subagents");
  for (const d of [tasks, st, subs]) mkdirSync(d, {recursive: true});
  const ago = Date.now() - 40 * MIN, old = new Date(ago), row = (id, over) => ({id, auto: true, label: id, model: "", state: "waiting", stateBy: "auto", startedAt: ago, lastAt: ago, stateAt: ago, brief: "", messages: [], session: "s1", rev: 5, act: {text: "x", at: ago}, ...over});
  const out = id => path.join(tasks, id + ".output");
  for (const id of ["j1", "j2"]) {
    const fd = openSync(out(id), "a"), c = spawn("/bin/sleep", ["300"], {stdio: ["ignore", fd, fd]}); closeSync(fd); utimesSync(out(id), old, old);
    stopFirst(t, () => { try { c.kill("SIGKILL"); } catch { /* ended */ } });
  }
  for (const id of ["w1", "w2", "w3"]) for (const [f, text] of [[`agent-${id}.jsonl`, '{"type":"assistant","message":{"content":[]}}\n'], [`agent-${id}.meta.json`, '{"finished":true}']]) { writeFileSync(path.join(subs, f), text); utimesSync(path.join(subs, f), old, old); }
  const ended = {state: "stopped", finishedAt: Date.now() - 5 * MIN, endedAt: ago};
  writeFileSync(path.join(st, "agents.json"), JSON.stringify({last: 10, agents: [row("w1"), row("j1", {parent: "w1", state: "running", task: {type: "shell", out: out("j1"), held: true}}),
    row("w2", {...ended, stopBy: "auto", ended: "no sign of life"}), row("j2", {...ended, parent: "w2", ended: "parent finished", task: {type: "shell", out: out("j2"), held: true}}), row("w3")]}));
  writeFileSync(path.join(base, "coordinator.md"), "# c\n\n## Limits\n\n- workers: 4\n");
  const {port, out: said} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(base, "jobs"), "--no-claude"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_COORDINATOR_FILE: path.join(base, "coordinator.md"), BRIDGE_TASKS_BASE: path.join(base, "tasks"), BRIDGE_CLAUDE_DIRS: path.join(base, "claude"), BRIDGE_RECONCILE_MS: "500"}});
  const of = async () => Object.fromEntries((await get(port, "/v1/agents")).agents.map(a => [a.id, a.state]));
  assert.ok(await waitFor(async () => { const s = await of(); return s.w2 === "waiting" && s.w3 === "stopped"; }, 60000), JSON.stringify(await of()) + said());
  assert.deepEqual(await of(), {w1: "waiting", j1: "running", w2: "waiting", j2: "running", w3: "stopped"});
  const q = await get(port, "/v1/queue-ready"); assert.deepEqual([q.live, q.free], [2, 2]);
});
