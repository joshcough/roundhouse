// tests/work-check.test.mjs — the Work check (story #170, docs/plans/2026-12-16-work-check.md): the pure check finds a dead
// process, a wait on a job that already ended and an agent that has not moved (AC6), and nothing when every row is fine;
// the bridge's apply sends one line per stuck row per reason and none when nothing is new (AC1, AC7); the row then says
// what is wrong (AC2).
import test from "node:test";
import assert from "node:assert/strict";
import {workCheck, workCheckApply, workCheckLine, waitedOutputOf, startedBy, WORK_CHECK_GRACE_MS} from "../bridge/workcheck.mjs";
import {agentShow, agentsView, stuckWhat} from "../bridge/agents.mjs";

const NOW = 1_800_000_000_000, MIN = 60000;
const OLD = NOW - 3 * WORK_CHECK_GRACE_MS;
const T = "/private/tmp/claude-501/-proj/s1/tasks";
const job = (id, over = {}) => ({id, auto: true, label: "Job " + id, state: "running", startedAt: OLD, lastAt: OLD, stateAt: OLD, session: "s1", rev: 1, task: {type: "shell", out: `${T}/${id}.output`, ...(over.task || {})}, ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== "task"))});
const agent = (id, over = {}) => ({id, auto: true, label: "Agent " + id, state: "running", startedAt: OLD, lastAt: OLD, stateAt: OLD, session: "s1", rev: 1, ...over});
const box = (rows, extra = {}) => ({last: 10, agents: rows, young: [], ...extra});
const facts = (over = {}) => ({held: () => true, pidAlive: () => true, fileAge: () => 0, commitAt: () => 0, ...over});
const WAIT = id => `until grep -q "BUILD OK" ${T}/${id}.output; do sleep 5; done`;

test("waitedOutputOf: the file a until/while loop tests (a task output first); nothing for other commands", () => {
  assert.equal(waitedOutputOf(WAIT("b1")), `${T}/b1.output`);
  assert.equal(waitedOutputOf(`until [ -s "${T}/b2.output" ]; do sleep 5; done`), `${T}/b2.output`);
  assert.equal(waitedOutputOf(`while ! grep -q done ${T}/b3.output; do sleep 2; done; echo ok`), `${T}/b3.output`);
  assert.equal(waitedOutputOf("until grep -q '^exit=' /private/tmp/s/rh-suite.log; do sleep 5; done"), "/private/tmp/s/rh-suite.log");
  assert.equal(waitedOutputOf("while ! test -f /tmp/x/done.flag; do sleep 5; done"), "/tmp/x/done.flag");
  assert.equal(waitedOutputOf(`tail -n 20 ${T}/b4.output`), "", "no loop");
  assert.equal(waitedOutputOf("until false; do sleep 1; done"), "", "a loop on no file");
  assert.equal(waitedOutputOf('until grep -q ok "$LOG"; do sleep 1; done'), "", "a path in a variable is unknown");
});

test("AC6: a wait on a job that already ended (a finished row 2+ min ago, an archived job, a live row whose writer is gone, no row and a file untouched 20 min)", () => {
  const ended = job("b1", {state: "stopped", finishedAt: NOW - 30 * MIN, label: "Build \"app\""});
  const waiter = job("w1", {task: {cmd: WAIT("b1")}});
  let r = workCheck(box([ended, waiter]), facts(), {}, NOW);
  assert.deepEqual(r.rows, [{key: "w1", title: "waits on a job that already ended (\"Build 'app'\")", detail: "ended-wait"}]);
  // review R1: the waiter he hit is a Monitor (the bridge marks those service: true): judged all the same
  const mon = job("m1", {task: {type: "monitor", service: true, cmd: WAIT("b1")}});
  assert.deepEqual(workCheck(box([ended, mon]), facts(), {}, NOW).rows.map(x => x.key), ["m1"]);
  // the job it waits on ended a minute ago: the line it wrote would end the loop within its sleep, so not yet
  assert.deepEqual(workCheck(box([job("b1", {state: "done", finishedAt: NOW - MIN}), waiter]), facts(), {}, NOW).rows, []);
  // still running and held by its writer: fine
  assert.deepEqual(workCheck(box([job("b1", {task: {held: true}}), waiter]), facts(), {}, NOW).rows, []);
  // still listed running, but the writer it had is gone
  r = workCheck(box([job("b1", {startedAt: NOW - MIN, task: {held: true}}), waiter]), facts({held: f => !f.endsWith("/b1.output")}), {}, NOW);
  assert.deepEqual(r.rows.map(x => x.title), ["waits on a job that already ended (\"Job b1\")"]);
  // archived (box.jobsEnded names it)
  r = workCheck(box([waiter], {jobsEnded: {b1: NOW - 60 * MIN}}), facts(), {}, NOW);
  assert.deepEqual(r.rows.map(x => x.title), ["waits on a job that already ended"]);
  // no row: held by nobody and unchanged for 20 min (review R5: a quiet live job with no row is not "ended" at 2 min)
  r = workCheck(box([waiter]), facts({held: f => !f.endsWith("/b1.output"), fileAge: () => 25 * MIN}), {}, NOW);
  assert.deepEqual(r.rows.map(x => x.title), ["waits on a job that already ended"]);
  assert.deepEqual(workCheck(box([waiter]), facts({held: f => !f.endsWith("/b1.output"), fileAge: () => 3 * MIN}), {}, NOW).rows, []);
  assert.deepEqual(workCheck(box([waiter]), facts({held: () => null, fileAge: () => 60 * MIN}), {}, NOW).rows, [], "unknown (lsof failed) never counts");
  // its own output file never counts
  assert.deepEqual(workCheck(box([job("w2", {task: {cmd: WAIT("w2")}})]), facts({held: () => false, fileAge: () => 60 * MIN}), {}, NOW).rows, []);
  // review R6: a log file nothing writes any more
  const logWait = job("w3", {task: {cmd: "until grep -q '^exit=' /private/tmp/s/rh-suite.log; do sleep 5; done"}});
  r = workCheck(box([logWait]), facts({held: f => !f.endsWith(".log"), fileAge: () => 60 * MIN}), {}, NOW);
  assert.deepEqual(r.rows, [{key: "w3", title: "waits on a file nothing writes any more (\"rh-suite.log\")", detail: "ended-wait"}]);
  assert.deepEqual(workCheck(box([logWait]), facts({held: () => true, fileAge: () => 60 * MIN}), {}, NOW).rows, [], "still written by someone");
  assert.deepEqual(workCheck(box([logWait]), facts({held: f => !f.endsWith(".log"), fileAge: () => null}), {}, NOW).rows, [], "no such file: unknown");
});

test("AC6: a dead process (a job whose writer is gone, a row whose Claude session ended), seen on two passes 2+ min apart; unknown never counts", () => {
  const j = job("b1", {task: {held: true}});
  const one = workCheck(box([j]), facts({held: () => false}), {}, NOW - 10 * MIN);
  assert.deepEqual(one.rows, [], "first sight: the reconcile ends most such rows within a minute (review R4)");
  assert.equal(one.mem.dead.b1, NOW - 10 * MIN);
  assert.deepEqual(workCheck(box([j]), facts({held: () => false}), one.mem, NOW).rows, [{key: "b1", title: "its process is gone", detail: "dead"}]);
  assert.deepEqual(workCheck(box([j]), facts({held: () => null}), one.mem, NOW).rows, []);
  assert.deepEqual(workCheck(box([job("b2")]), facts({held: () => false}), {dead: {b2: OLD}}, NOW).rows, [], "a file no writer was ever seen holding: the reconcile's rule, not this one");
  const s = {sessions: {s1: {pid: 4242, at: OLD}}};
  assert.deepEqual(workCheck(box([agent("a1")], s), facts({pidAlive: () => false}), {dead: {a1: NOW - 10 * MIN}}, NOW).rows, [{key: "a1", title: "its Claude session has ended", detail: "dead"}]);
  assert.deepEqual(workCheck(box([agent("a1")], s), facts({pidAlive: () => null}), {dead: {a1: NOW - 10 * MIN}}, NOW).rows, []);
});

test("AC6: an agent that has not moved since the last check; one that moved, the first pass, one waiting on his OK and one with a live child are fine; a silent stall is named (to-do #1054: no STALLED line of its own any more)", () => {
  const a = agent("a1", {startedAt: NOW - 60 * MIN, lastAt: NOW - 40 * MIN});
  const first = workCheck(box([a]), facts(), {}, NOW - 10 * MIN);
  assert.deepEqual(first.rows, [], "first pass: nothing to compare with");
  assert.deepEqual(first.mem.life.a1, {life: NOW - 40 * MIN, since: NOW - 10 * MIN});
  const second = workCheck(box([a]), facts(), first.mem, NOW);
  assert.deepEqual(second.rows, [{key: "a1", title: "has not moved since the last check (nothing for 40 min)", detail: "idle"}]);
  assert.equal(second.mem.life.a1.since, NOW - 10 * MIN, "the time it was first seen this way is kept");
  // review R3: at a 2-minute cadence it fires once 9 min have passed, not on every 2-minute pass and not never
  let m = {}; const fired = [];
  for (let t = NOW - 10 * MIN; t <= NOW; t += 2 * MIN) { const r = workCheck(box([a]), facts(), m, t); m = r.mem; if (r.rows.length) fired.push((t - (NOW - 10 * MIN)) / MIN); }
  assert.deepEqual(fired, [10]);
  assert.deepEqual(workCheck(box([agent("a1", {startedAt: NOW - 60 * MIN, lastAt: NOW - 2 * MIN})]), facts(), first.mem, NOW).rows, [], "moved");
  const kid = job("k1", {parent: "a1", task: {outAt: NOW - MIN}});
  assert.deepEqual(workCheck(box([a, kid]), facts(), first.mem, NOW).rows.filter(r => r.key === "a1"), [], "its own job printed something");
  assert.deepEqual(workCheck(box([a]), facts({commitAt: () => NOW - MIN}), first.mem, NOW).rows, [], "a commit in its worktree");
  assert.deepEqual(workCheck(box([{...a, prompt: {what: "Bash: rm", at: NOW - 20 * MIN}}]), facts(), first.mem, NOW).rows, [], "waiting on his permission: his move");
  assert.deepEqual(workCheck(box([{...a, stall: {reason: "silent", since: NOW - 40 * MIN}}]), facts(), first.mem, NOW).rows.map(r => r.detail), ["idle"], "stalled silent: the check's line is the one wake (to-do #1054)");
  assert.deepEqual(workCheck(box([a, job("k2", {parent: "a1", task: {outAt: NOW - 40 * MIN}})]), facts(), first.mem, NOW).rows.filter(r => r.key === "a1"), [], "a live child of its own, however quiet: it waits on that (to-do #1054)");
});

test("AC7: every row fine → no rows; system jobs, young rows and finished rows are never judged", () => {
  const rows = [
    job("ok", {task: {held: true}}),
    job("sys", {task: {system: true, held: true, cmd: WAIT("gone")}}),
    job("young", {startedAt: NOW - MIN, task: {held: true, cmd: WAIT("gone")}}),
    job("done", {state: "done", finishedAt: OLD, task: {held: true}}),
    agent("busy", {lastAt: NOW - MIN}),
  ];
  const r = workCheck(box(rows, {jobsEnded: {gone: OLD}}), facts({held: o => o.endsWith("/ok.output")}), {life: {busy: {life: NOW - 20 * MIN, since: NOW - 20 * MIN}}}, NOW);
  assert.deepEqual(r.rows, []);
});

test("AC1/AC7: apply marks each stuck live row once per reason; new words for the same reason send nothing; a fixed row loses its mark", () => {
  const b = box([job("w1", {parent: "a1"}), agent("a1"), job("b9", {state: "done", finishedAt: OLD})]);
  const why = "waits on a job that already ended (\"Build\")";
  let r = workCheckApply(b, [{key: "w1", title: why, detail: "ended-wait"}, {key: "b9", title: "its process is gone", detail: "dead"}, {key: "nope", title: "x", detail: "dead"}], NOW, {mainSession: "s1"});
  assert.deepEqual(r.out, {w1: 1}, "a finished or unknown row is skipped");
  assert.deepEqual(r.fresh, [{id: "w1", work: "job", label: "Job w1", why, reason: "ended-wait", by: "your agent a1 \"Agent a1\""}]);
  assert.deepEqual(b.agents[0].check, {reason: "ended-wait", why, since: NOW, at: NOW});
  assert.equal(workCheckLine(r.fresh[0]), 'WORK CHECK job w1 "Job w1": waits on a job that already ended ("Build") (started by your agent a1 "Agent a1"); action: stop it');
  r = workCheckApply(b, [{key: "w1", title: why, detail: "ended-wait"}], NOW + 10 * MIN);
  assert.deepEqual(r.fresh, [], "the same reason again: no second line");
  assert.deepEqual(b.agents[0].check, {reason: "ended-wait", why, since: NOW, at: NOW + 10 * MIN});
  r = workCheckApply(b, [{key: "a1", title: "has not moved since the last check (nothing for 10 min)", detail: "idle"}], NOW + 10 * MIN);
  r = workCheckApply(b, [{key: "a1", title: "has not moved since the last check (nothing for 20 min)", detail: "idle"}], NOW + 20 * MIN);
  assert.deepEqual(r.fresh, [], "review R2: new minutes, same reason: no line");
  assert.equal(b.agents[1].check.why, "has not moved since the last check (nothing for 20 min)", "the words are kept up to date");
  r = workCheckApply(b, [{key: "a1", title: "its Claude session has ended", detail: "dead"}], NOW + 30 * MIN);
  assert.equal(r.fresh.length, 1, "a new reason: a new line");
  r = workCheckApply(b, [], NOW + 40 * MIN);
  assert.deepEqual([r.fresh, r.out, b.agents[0].check, b.agents[1].check], [[], {}, undefined, undefined], "fixed: the marks go, nothing is sent");
  assert.equal(workCheckApply(box([agent("a2")]), [], NOW).changed, false, "nothing stuck, nothing marked: nothing to save");
});

test("startedBy (review R7): the registered AI session is 'you'; another session says so", () => {
  const b = box([job("j1", {session: "main-1"}), job("j2", {session: "other"}), agent("a1", {session: "main-1"}), job("j3", {parent: "a1"}), job("j4", {parent: "zz"})]);
  assert.equal(startedBy(b, b.agents[0], "main-1"), "you");
  assert.equal(startedBy(b, b.agents[1], "main-1"), "another session");
  assert.equal(startedBy(b, b.agents[0], ""), "another session", "no AI registered: never claimed as yours");
  assert.equal(startedBy(b, b.agents[3], "main-1"), "your agent a1 \"Agent a1\"");
  assert.equal(startedBy(b, b.agents[4], "main-1"), "agent zz \"zz\"");
});

test("workCheckLine: an agent row; a label's double quotes cannot close the quote", () => {
  assert.equal(workCheckLine({id: "a1", work: "agent", label: 'Fix "it"', why: "has not moved since the last check (nothing for 40 min)", by: "you"}),
    'WORK CHECK agent a1 "Fix \'it\'": has not moved since the last check (nothing for 40 min) (started by you); action: answer it');
});

test("AC2: a marked row says plainly what is wrong (to-do #1054: 'Claude was told: <why>', grey under Working: Claude's, not his), and serves the mark; a stale mark is not said", () => {
  const why = "waits on a job that already ended (\"Build\")";
  const w = job("w1", {lastAt: OLD, task: {cmd: WAIT("b1")}});
  assert.equal(agentShow(w, NOW).line, "Waiting on job b1 \u00b7 {state}", "before: a wait, never stuck by itself (to-do #1054)");
  w.check = {reason: "ended-wait", why, since: NOW - 10 * MIN, at: NOW - MIN};
  const s = agentShow(w, NOW);
  assert.deepEqual([s.group, s.kind, s.tone], ["working", "stalled", "grey"]);
  assert.equal(s.line, `Claude was told: ${why} \u00b7 {last}`);
  assert.equal(stuckWhat(w, NOW), why, "the To-do panel's worker line says it too");
  const v = agentsView(box([w]), 0, NOW).agents.find(x => x.id === "w1");
  assert.deepEqual(v.check, {why, since: NOW - 10 * MIN});
  assert.equal(v.lastAt, NOW - 10 * MIN, "{last}: since the check first found it");
  w.check.at = NOW - 60 * MIN;
  assert.equal(agentShow(w, NOW).line, "Waiting on job b1 \u00b7 {state}", "a stale mark (the watcher stopped) is not said");
  w.check.at = NOW - MIN; w.seenAt = NOW - 5 * MIN;
  assert.doesNotMatch(agentShow(w, NOW).line, /already ended/, "review R9: Seen after the mark puts it away");
  delete w.seenAt;
  const mon = job("m1", {task: {type: "monitor", service: true}, check: {reason: "ended-wait", why, since: NOW - 10 * MIN, at: NOW - MIN}});
  assert.equal(agentShow(mon, NOW).line, `Claude was told: ${why} \u00b7 {last}`, "a Monitor waiter says it too");
  const a = agent("a1", {check: {why: "has not moved since the last check (nothing for 40 min)", since: NOW - MIN, at: NOW - MIN}});
  assert.equal(agentShow(a, NOW).line, "Claude was told: has not moved since the last check (nothing for 40 min) \u00b7 {last}");
});
