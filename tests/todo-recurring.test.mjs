// tests/todo-recurring.test.mjs — recurring to-dos (story #324, docs/plans/2026-12-18-recurring.md): --every on an add,
// the row turns ready once at each due time (the settle's readyAt, the TODO READY id), a tick records the run under Done
// and re-arms the row, a run missed while the Mac slept fires once, pause / resume / drop, and the safety rule: a
// schedule only makes a row ready (AC5). Every clock is injected; times are built in this process's local time.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {todosAdd, todosAct, todosView, todosSettle, todosText, todoWaits, todoReady, todoActions, TODO_RUNS_KEEP} from "../bridge/todos.mjs";
import {queueReadyRows} from "../bridge/queue.mjs";
import {todoArgs as todoArgsAt} from "../bridge/server.mjs";
import {boardTodoAction} from "../bridge/board.mjs";
import {spawn} from "node:child_process";
import {startBridgeProc, RUN_BRIDGE} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const H = 3600e3, MIN = 60e3;
const L = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const NOW = L(2026, 12, 18, 12, 0); // a Friday
const todoArgs = (argv, cmd) => todoArgsAt(argv, cmd, () => null, "/");
const box0 = () => ({last: 0, next: 0, todos: []});
const add = (box, more = {}, now = NOW) => todosAdd(box, {title: "Look at last night's CI", detail: "why", kind: "for-claude", every: "daily 07:00", ...more}, now);
const served = (box, id, now) => todosView(box, null, {now}).todos.find(x => x.id === id);
const runsOf = (box, id) => box.todos.filter(x => x.runOf === id);

test("AC1: --every on --todo-add reaches the bridge as typed; a bad schedule, --every with --not-before or --closes-on is refused before it", () => {
  for (const spec of ["24h", "daily 07:00", "mon 09:00", "weekdays 09:00"]) assert.equal(todoArgs(["--todo-add", "T", "--no-detail", "--every", spec], "--todo-add").body.every, spec);
  assert.throws(() => todoArgs(["--todo-add", "T", "--no-detail", "--every", "5m"], "--todo-add"), /--every: .*at least 15m/);
  assert.throws(() => todoArgs(["--todo-add", "T", "--no-detail", "--every", "daily 07:00", "--not-before", "2h"], "--todo-add"), /not both/);
  assert.throws(() => todoArgs(["--todo-add", "T", "--no-detail", "--every", "daily 07:00", "--closes-on", "agent:w1:done"], "--todo-add"), /closes-on/);
  assert.deepEqual(todoArgs(["--todo-every", "4", "none"], "--todo-every").body, {action: "every", every: "none"});
  assert.throws(() => todoArgs(["--todo-every", "4", "fooday 09:00"], "--todo-every"), /--todo-every 4: /);
});

test("AC1: the row stores the schedule and its first due time, and is served with a repeats chip naming its next time", () => {
  const box = box0();
  const t = add(box);
  const due = L(2026, 12, 19, 7, 0);
  assert.deepEqual(t.every, {kind: "at", min: 420, text: "daily 07:00"});
  assert.equal(t.notBefore, due);
  assert.equal(t.blk, true);
  const r = served(box, t.id, NOW);
  assert.deepEqual(r.repeat, {text: "daily 07:00", next: due, runs: 0});
  assert.equal(r.blocked, true, "it waits for its time like a not-before row");
  assert.equal(r.chips.length, 1);
  assert.deepEqual(r.chips[0], {kind: "repeat", id: String(t.id), role: "repeats", text: "daily 07:00 · next Dec 19 07:00", tone: "plain"});
  assert.deepEqual(r.waits, [{notBefore: due, label: "next Dec 19 07:00"}]);
  assert.equal(r.every, undefined, "the stored schedule is never served raw");
  assert.ok(r.actions.includes("pause") && r.actions.includes("drop") && !r.actions.includes("resume"));
  assert.match(todosText([r], {now: NOW}), /· repeats daily 07:00 · next Dec 19 07:00/);
  assert.doesNotMatch(todosText([r]), /not before/);
  const span = add(box, {every: "24h"});
  assert.equal(span.notBefore, NOW + 24 * H, "a span: the first time is one span from now");
});

test("AC1: a bad schedule, a result or open row, --every with --not-before or closes-on, is a 400", () => {
  const box = box0();
  for (const every of ["5m", "daily 25:00", "fooday 09:00", "daily", {kind: "span", ms: H}, ["24h"], 24]) assert.throws(() => add(box, {every}), e => e.code === 400, JSON.stringify(every));
  for (const kind of ["result", "open"]) assert.throws(() => add(box, {kind}), /only a for-you or for-claude row repeats/);
  assert.throws(() => add(box, {notBefore: "2h"}), /not both/);
  assert.throws(() => todosAdd(box, {title: "x", detail: "y", kind: "for-claude", every: "24h", closesOn: ["agent:w1:done"]}, NOW, () => ({id: "w1", state: "running"})), /closes-on condition holds for good/);
  assert.equal(box.todos.length, 0);
});

test("AC2: ready once at the due time (the TODO READY id), never before; the queue picks it up", () => {
  const box = box0();
  const t = add(box), due = L(2026, 12, 19, 7, 0);
  assert.deepEqual(todosSettle(box, null, due - 1).ready, []);
  assert.deepEqual(queueReadyRows(box, due - 1).map(x => x.id), []);
  assert.deepEqual(todosSettle(box, null, due).ready, [t.id]);
  assert.equal(t.readyAt, due);
  assert.deepEqual(todosSettle(box, null, due + MIN).ready, [], "once");
  assert.deepEqual(queueReadyRows(box, due + MIN).map(x => x.id), [t.id]);
  const r = served(box, t.id, due + MIN);
  assert.equal(r.blocked, false);
  assert.deepEqual(r.repeat, {text: "daily 07:00", due, runs: 0});
  assert.equal(r.chips[0].text, "daily 07:00 · due since Dec 19 07:00");
});

test("moved to ready by hand: served due is the ready time, never an unset (1970) time (UI review)", () => {
  const box = box0();
  const t = add(box), now = L(2026, 12, 18, 23, 0);
  todosAct(box, t.id, "notbefore", now, {notBefore: "none"});
  todosSettle(box, null, now);
  const r = served(box, t.id, now + MIN);
  assert.equal(r.repeat.due, now);
  delete t.readyAt;
  const r2 = served(box, t.id, now + MIN);
  assert.equal(r2.repeat.due, undefined);
  assert.equal(r2.chips[0].text, "daily 07:00 · due now");
});

test("AC2: a tick re-arms the row (next time, steps unticked, worker and push cleared) and records the run under Done", () => {
  const box = box0();
  const t = add(box, {detail: undefined, why: "nightly", steps: ["Open CI", "Say what is red"]}), due = L(2026, 12, 19, 7, 0);
  todosSettle(box, null, due);
  t.pushedAt = due; t.work = {agent: "w1", label: "CI look", at: due};
  const at = due + 12 * MIN;
  todosAct(box, t.id, "step", at, {step: 1});
  const r = todosAct(box, t.id, "step", at, {step: 2});
  assert.equal(r.todo.done, false, "the recurring row stays open");
  assert.equal(r.step.closed, false);
  assert.equal(typeof r.run, "number");
  assert.equal(t.notBefore, L(2026, 12, 20, 7, 0));
  assert.equal(t.blk, true);
  assert.equal(t.runs, 1);
  assert.equal(t.lastRun, at);
  for (const k of ["readyAt", "pushedAt", "work", "closedByStep", "doneAt"]) assert.equal(t[k], undefined, k);
  assert.ok(t.stepState.every(x => !x.done), "steps unticked for the next run");
  const [rec] = runsOf(box, t.id);
  assert.equal(rec.id, r.run);
  assert.equal(rec.done, true);
  assert.equal(rec.doneAt, at);
  assert.equal(rec.run, 1);
  assert.equal(rec.doneNote, "Run 1 of #" + t.id + " · daily 07:00 · Dec 19 07:12");
  assert.ok(rec.stepState.every(x => x.done), "the record keeps the steps as ticked");
  assert.equal(rec.every, undefined, "a record does not repeat");
  const v = todosView(box, null, {now: at}), sr = v.todos.find(x => x.id === rec.id);
  assert.equal(sr.runOf.todo, t.id);
  assert.equal(sr.stepTicks, undefined, "a record's steps are history");
  assert.throws(() => todosAct(box, rec.id, "step", at, {step: 1, done: false}), /finished run/);
  assert.equal(sr.tab, "done", "his own tick: straight to Done");
  assert.equal(sr.runOf.text, "Run 1 · Dec 19 07:12");
  assert.deepEqual(sr.actions, ["delete"], "a record is deleted, never un-ticked");
  assert.equal(served(box, t.id, at).chips[0].text, "daily 07:00 · next Dec 20 07:00");
  assert.deepEqual(todosSettle(box, null, L(2026, 12, 20, 7, 0)).ready, [t.id], "and it fires again at the next time");
});

test("AC2: a CLI tick and a worker's finished report re-arm it too; the record carries who and why", () => {
  const box = box0();
  const t = add(box, {every: "1h"});
  todosSettle(box, null, NOW + H);
  const r = todosAct(box, t.id, "done", NOW + H + MIN, {}, () => null, () => null, false);
  assert.equal(r.todo.done, false);
  const rec = box.todos.find(x => x.id === r.run);
  assert.equal(rec.doneBy, "claude");
  assert.equal(t.notBefore, NOW + 2 * H + MIN, "a span counts from the tick");
  // a worker on the next run reports done: the settle's work check ticks it through the same re-arm
  todosSettle(box, null, NOW + 3 * H);
  t.work = {agent: "w9", label: "CI look", at: NOW + 3 * H};
  const agents = [{id: "w9", label: "CI look", state: "done", result: {status: "done"}}];
  const s = todosSettle(box, agents, NOW + 3 * H + MIN);
  assert.equal(t.done, false);
  assert.equal(s.closed.length, 1);
  const rec2 = box.todos.find(x => x.id === s.closed[0]);
  assert.equal(rec2.runOf, t.id);
  assert.equal(rec2.doneBy, "auto");
  assert.match(rec2.doneNote, /^Run 2 of #\d+ · 1h · .* · /);
  assert.equal(t.work, undefined);
});

test("AC2: a tick while it is not due (armed or paused) records nothing: a retried --todo-done never makes a second run", () => {
  const box = box0();
  const t = add(box), due = L(2026, 12, 19, 7, 0);
  const early = todosAct(box, t.id, "done", due - H);
  assert.deepEqual([early.changed, early.notDue, early.run], [false, true, undefined]);
  assert.equal(served(box, t.id, due - H).actions.includes("done"), false, "no tick box while armed");
  assert.equal(t.notBefore, due);
  todosSettle(box, null, due);
  assert.ok(served(box, t.id, due).actions.includes("done"), "due: it may be ticked");
  const first = todosAct(box, t.id, "done", due + MIN);
  assert.equal(typeof first.run, "number");
  const again = todosAct(box, t.id, "done", due + 2 * MIN); // the CLI resends after a failed fetch
  assert.equal(again.notDue, true);
  assert.equal(runsOf(box, t.id).length, 1);
  assert.equal(t.notBefore, L(2026, 12, 20, 7, 0), "no slot skipped");
  const step = add(box, {detail: undefined, why: "w", steps: ["a"]});
  assert.equal(todosAct(box, step.id, "step", NOW, {step: 1}).notDue, true);
  assert.equal(served(box, step.id, NOW).stepTicks, undefined, "no step boxes while armed");
  // a worker that reports done while the row is not due: its link goes, no run is recorded
  step.work = {agent: "w2", label: "x", at: NOW};
  const s = todosSettle(box, [{id: "w2", label: "x", state: "done", result: {status: "done"}}], NOW + MIN);
  assert.deepEqual(s.closed || [], []);
  assert.equal(step.work, undefined);
  assert.equal(runsOf(box, step.id).length, 0);
});

test("AC3: a run missed while the Mac slept fires once on wake, never once per missed slot; the tick re-arms from its own clock", () => {
  const box = box0();
  const t = add(box);
  const wake = L(2026, 12, 22, 11, 0); // three 07:00 slots passed while asleep
  assert.deepEqual(todosSettle(box, null, wake).ready, [t.id]);
  for (let i = 1; i <= 10; i++) assert.deepEqual(todosSettle(box, null, wake + i * MIN).ready, []);
  assert.equal(t.readyAt, wake);
  todosAct(box, t.id, "done", wake + 30 * MIN);
  assert.equal(runsOf(box, t.id).length, 1, "one run, not one per missed slot");
  assert.equal(t.notBefore, L(2026, 12, 23, 7, 0), "the first 07:00 after the tick");
  const s = add(box, {every: "1h"});
  const late = NOW + 10 * H;
  assert.deepEqual(todosSettle(box, null, late).ready, [s.id]);
  todosAct(box, s.id, "done", late);
  assert.equal(s.notBefore, late + H);
  assert.equal(runsOf(box, s.id).length, 1);
});

test("AC4: pause holds it past its time, resume re-arms from now, drop deletes it and keeps its runs; the served actions follow", () => {
  const box = box0();
  const t = add(box), due = L(2026, 12, 19, 7, 0);
  todosSettle(box, null, due);
  todosAct(box, t.id, "done", due);
  assert.ok(todosAct(box, t.id, "pause", NOW).changed);
  assert.equal(todosAct(box, t.id, "pause", NOW).changed, false);
  const r = served(box, t.id, NOW);
  assert.equal(r.repeat.paused, true);
  assert.equal(r.chips[0].text, "daily 07:00 · paused");
  assert.deepEqual(r.waits, [{notBefore: t.notBefore, label: "paused"}]);
  assert.deepEqual(r.actions.filter(a => ["done", "pause", "resume", "drop"].includes(a)), ["resume", "drop"], "paused: no tick, no pause");
  assert.match(todosText([r]), /repeats daily 07:00 · paused/);
  const far = L(2026, 12, 25, 12, 0);
  assert.deepEqual(todosSettle(box, null, far).ready, [], "a paused row never turns ready");
  assert.equal(todoReady(box, t, null, far), false);
  assert.equal(todoWaits(box, t, null, far).length, 1);
  todosAct(box, t.id, "resume", far);
  assert.equal(t.paused, undefined);
  assert.equal(t.notBefore, L(2026, 12, 26, 7, 0), "from now: what was missed while paused never runs");
  assert.deepEqual(todosSettle(box, null, far + MIN).ready, []);
  const out = todosAct(box, t.id, "drop", far);
  assert.equal(out.todo, null);
  assert.equal(box.todos.some(x => x.id === t.id), false);
  assert.equal(runsOf(box, t.id).length, 1, "its finished runs stay in Done");
  const plain = todosAdd(box, {title: "one-off", detail: "x", kind: "for-claude"}, NOW);
  for (const a of ["pause", "resume", "drop"]) assert.throws(() => todosAct(box, plain.id, a, NOW), /does not repeat/);
});

test("AC4: each finished run is a done row with its time; the newest TODO_RUNS_KEEP are kept; a record cannot be un-ticked", () => {
  const box = box0();
  const t = add(box, {every: "1h"});
  let at = NOW;
  for (let i = 0; i < TODO_RUNS_KEEP + 3; i++) { at += H; todosAct(box, t.id, "done", at); }
  const runs = runsOf(box, t.id);
  assert.equal(runs.length, TODO_RUNS_KEEP);
  assert.equal(Math.min(...runs.map(x => x.run)), 4, "the oldest went");
  assert.equal(t.runs, TODO_RUNS_KEEP + 3);
  const rec = runs[0];
  assert.throws(() => todosAct(box, rec.id, "undo", at), /finished run of #\d+, a record/);
  assert.throws(() => todosAct(box, rec.id, "pause", at), /does not repeat: it is a finished run/);
  assert.equal(todosAct(box, rec.id, "delete", at).todo, null);
});

test("AC4: the board may post pause, resume and drop, and still not delete, every or notbefore", () => {
  for (const action of ["pause", "resume", "drop"]) assert.deepEqual(boardTodoAction("application/json", JSON.stringify({action, every: "1m"})), {action});
  for (const action of ["delete", "every", "notbefore"]) assert.equal(boardTodoAction("application/json", JSON.stringify({action})).error[0], 403, action);
});

test("every: set, change and clear a schedule on an existing row; nothing may wait on a recurring row", () => {
  const box = box0();
  const t = todosAdd(box, {title: "weekly deps", detail: "x", kind: "for-claude"}, NOW);
  todosAct(box, t.id, "every", NOW, {every: "mon 09:00"});
  assert.equal(t.notBefore, L(2026, 12, 21, 9, 0));
  assert.equal(served(box, t.id, NOW).repeat.text, "mon 09:00");
  assert.throws(() => todosAdd(box, {title: "after", detail: "x", kind: "for-claude", blockedBy: [t.id]}, NOW), /repeats, it is never done/);
  assert.throws(() => todosAct(box, t.id, "closes", NOW, {closesOn: ["agent:w1:done"]}, () => ({id: "w1", state: "running"})), /closes-on/);
  todosAct(box, t.id, "every", NOW, {every: "none"});
  assert.equal(t.every, undefined);
  assert.equal(served(box, t.id, NOW).repeat, undefined);
  assert.equal(served(box, t.id, NOW).chips[0].kind, "time", "an ordinary row again, keeping its time");
  todosAct(box, t.id, "done", NOW);
  assert.equal(t.done, true, "and a tick closes it as any row");
  const b = todosAdd(box, {title: "b", detail: "x", kind: "for-claude"}, NOW), a = todosAdd(box, {title: "a", detail: "x", kind: "for-claude", blockedBy: [b.id]}, NOW);
  assert.throws(() => todosAct(box, b.id, "every", NOW, {every: "24h"}), /rows waiting on it/);
  assert.ok(a);
  const q = todosAdd(box, {title: "open q", kind: "open"}, NOW);
  assert.throws(() => todosAct(box, q.id, "every", NOW, {every: "24h"}), /only a for-you or for-claude row/);
});

test("a for-you recurring row gets its Your turn push again at each due time (pushedAt cleared at the re-arm)", () => {
  const box = box0();
  const t = add(box, {kind: "for-you", every: "daily 07:00"});
  todosSettle(box, null, L(2026, 12, 19, 7, 0));
  t.pushedAt = L(2026, 12, 19, 7, 0);
  todosAct(box, t.id, "done", L(2026, 12, 19, 8, 0));
  assert.equal(t.pushedAt, undefined);
  // pushed again after a pause and resume, a new schedule or a moved time (code review 1)
  for (const [action, body] of [["pause", {}], ["resume", {}], ["every", {every: "daily 08:00"}], ["notbefore", {notBefore: "2h"}]]) {
    t.pushedAt = 1;
    todosAct(box, t.id, action, L(2026, 12, 19, 9, 0), body);
    assert.equal(t.pushedAt, undefined, action);
  }
  assert.equal(runsOf(box, t.id)[0].unseen, undefined, "his own tick: seen");
});

test("AC5: a schedule only makes a row ready: the stored schedule is numbers and words, shell text is refused, the settle only answers ready ids, and recur.mjs imports nothing", () => {
  const box = box0();
  for (const spec of ["30m", "24h", "2d", "1w", "daily 07:00", "mon 09:00", "mon,wed,fri 09:00", "weekdays 09:00", "weekends 10:00"]) {
    const t = add(box, {title: "r " + spec, every: spec});
    assert.ok(Object.keys(t.every).every(k => ["kind", "ms", "min", "days", "text"].includes(k)), spec);
    assert.ok(Object.values(t.every).every(v => typeof v === "number" || typeof v === "string" || (Array.isArray(v) && v.every(Number.isInteger))), spec);
  }
  for (const bad of ["daily 07:00; rm -rf x", "check:ls", "$(x)", "24h && curl x", "`x`"]) assert.throws(() => add(box, {every: bad}), e => e.code === 400, bad);
  const b2 = box0(), t = add(b2);
  const s = todosSettle(b2, null, L(2026, 12, 19, 7, 0));
  assert.deepEqual(s, {changed: true, ready: [t.id]});
  const src = fs.readFileSync(path.join(import.meta.dirname, "..", "bridge", "recur.mjs"), "utf8");
  assert.doesNotMatch(src, /^\s*import\b/m, "recur.mjs imports nothing");
  assert.doesNotMatch(src, /child_process|spawn|(?<!\.)exec\(|eval\(|new Function/);
});

// The real bridge: a recurring row made due (its time cleared) wakes Claude once through TODO READY; the CLI's tick
// records the run and re-arms it, and a repeated tick (a retry) records nothing and says so.
const cli = (port, ...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN_BRIDGE, "--port", String(port), ...args], {stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { out += d; });
  c.on("exit", code => resolve({code, out}));
});
test("bridge: one TODO READY per due time; --todo-done records the run and re-arms; a retry records nothing", async t => {
  const jobs = tempDir(t, "rh-recur-");
  const B = await startBridgeProc(t, {args: ["--no-claude", "--jobs-dir", jobs]});
  const base = "http://127.0.0.1:" + B.port, JH = {"content-type": "application/json"};
  const add = await cli(B.port, "--todo-add", "Look at CI", "--kind", "for-claude", "--no-detail", "--every", "daily 07:00");
  assert.equal(add.code, 0, add.out);
  assert.match(add.out, /added: Look at CI · repeats daily 07:00 · next /);
  const id = +/#(\d+) added/.exec(add.out)[1];
  const ready = async () => (await (await fetch(base + "/v1/terminal?since=0&app=chat")).json()).msgs.filter(m => m.kind === "todoready" && m.todo.id === id).length;
  assert.equal(await ready(), 0);
  const now = await fetch(base + "/v1/todos/" + id + "/action", {method: "POST", headers: JH, body: JSON.stringify({action: "notbefore", notBefore: "none"})});
  assert.equal(now.status, 200);
  assert.equal(await ready(), 1, "due: TODO READY once");
  const done = await cli(B.port, "--todo-done", String(id));
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, new RegExp("to-do #" + id + ": run 1 recorded under Done \\(#\\d+\\) · repeats daily 07:00 · next "));
  const again = await cli(B.port, "--todo-done", String(id));
  assert.match(again.out, /not due, nothing recorded/);
  const v = await (await fetch(base + "/v1/todos")).json();
  assert.equal(v.todos.filter(x => x.runOf && x.runOf.todo === id).length, 1);
  assert.equal(await ready(), 1, "the re-armed row waits for its next time");
  assert.match((await cli(B.port, "--todo-pause", String(id))).out, /repeats daily 07:00 · paused/);
  assert.match((await cli(B.port, "--todo-resume", String(id))).out, /repeats daily 07:00 · next /);
});
