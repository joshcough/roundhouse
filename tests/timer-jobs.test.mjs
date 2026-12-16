// tests/timer-jobs.test.mjs: a job that is only a timer (`sleep 1700; echo waited`) shows as "Timer · N min left", quiet and
// grey under Working, never under Needs a look, and the Work check never judges it (to-do #994).
import test from "node:test";
import assert from "node:assert/strict";
import {agentsShown, agentShow, timerEndOf} from "../bridge/agents.mjs";
import {workCheck, WORK_CHECK_GRACE_MS} from "../bridge/workcheck.mjs";

const NOW = 1_800_000_000_000, MIN = 60000;
const job = (id, cmd, over = {}) => ({id, auto: true, label: "Wait for reviewer", state: "running", startedAt: NOW - 5 * MIN, lastAt: NOW - 5 * MIN, stateAt: NOW - 5 * MIN, session: "s1", rev: 1, task: {type: "shell", out: `/tmp/t/${id}.output`, cmd}, ...over});
const box = rows => ({last: 10, agents: rows, young: []});

test("a sleep job is a timer with its minutes left, grey under Working", () => {
  const a = job("t1", "sleep 1700; echo waited");
  assert.equal(timerEndOf(a), NOW - 5 * MIN + 1700000);
  const v = agentsShown(box([a]), a, NOW);
  assert.equal(v.label, "Timer");
  assert.equal(v.timerEnd, NOW - 5 * MIN + 1700000);
  assert.deepEqual([v.show.group, v.show.kind, v.show.tone, v.show.line], ["working", "working", "grey", "Timer · {timer} left"]);
  assert.equal(v.show.rank, 2);
});

test("a timer is never stuck, long or flagged, however long it runs", () => {
  const a = job("t2", "sleep 1500", {startedAt: NOW - 5 * 3600000, check: {why: "has not moved", since: NOW - MIN, at: NOW - MIN}});
  assert.equal(agentShow(a, NOW).group, "working");
  const old = job("t3", "sleep 1500", {startedAt: NOW - 3 * 3600000, lastAt: NOW - 3 * 3600000});
  assert.equal(agentShow(old, NOW).group, "working");
});

test("real jobs and finished timers are unchanged", () => {
  const real = job("r1", "npm test");
  assert.equal(timerEndOf(real), 0);
  assert.equal(agentsShown(box([real]), real, NOW).label, "Wait for reviewer");
  assert.equal(timerEndOf(job("t4", "sleep 60", {state: "done"})), 0);
});

test("the Work check never judges a timer, even one whose process is gone", () => {
  const old = NOW - 3 * WORK_CHECK_GRACE_MS;
  const t = job("t5", "sleep 1700", {startedAt: old, lastAt: old, stateAt: old, task: {type: "shell", out: "/tmp/t/t5.output", held: true, cmd: "sleep 1700"}});
  const r = workCheck(box([t]), {held: () => false, pidAlive: () => false, fileAge: () => 60 * MIN, commitAt: () => 0}, {dead: {t5: old}}, NOW);
  assert.deepEqual(r.rows, []);
  const real = {...t, id: "r2", task: {...t.task, cmd: "npm test", out: "/tmp/t/r2.output"}};
  assert.equal(workCheck(box([real]), {held: () => false, pidAlive: () => false, fileAge: () => 0, commitAt: () => 0}, {dead: {r2: old}}, NOW).rows.length, 1);
});
