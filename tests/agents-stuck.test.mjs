// tests/agents-stuck.test.mjs — to-do #405 (msgs 578-581: ten "Wait/Block until main CI done" rows from three workers on one
// GitHub run; one worker sat 3 h waiting after its PR had merged). bridge/agents.mjs: 20 minutes with no sign of life shows
// an agent or a job (not a wait) grey under Working as "Quiet for {last} · <the last thing it did>" ({last} counting from
// that sign of life; to-do #1054: no Needs a look, the Work check wakes Claude); output that only repeats its last lines is no sign of life; a service never is stuck; Seen quiets a stuck job until
// new output; a wait job is served `wait: {key, on}` so the board folds identical waits into one row.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync, realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsAuto, agentsSweep, agentsView, agentsStalls, agentsSeen, agentStuck, waitKeyOf, AGENT_STUCK_MS, AGENT_STALL_SILENT_MS} from "../bridge/agents.mjs";

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "rh-stuck-")));
process.env.BRIDGE_TASKS_BASE = BASE;
const DIR = path.join(BASE, "-proj", "s1", "tasks");
mkdirSync(DIR, {recursive: true});
const outOf = id => path.join(DIR, id + ".output");
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const MIN = 60 * 1000;
let T = 90_000_000;
const row = (b, id, now) => { agentsSweep(b, now); return agentsView(b, 0, now).agents.find(a => a.id === id); };
const touch = (id, t) => utimesSync(outOf(id), new Date(t), new Date(t));

test("20 minutes is the rule for agents and jobs alike", () => {
  assert.equal(AGENT_STUCK_MS, 20 * MIN);
  assert.equal(AGENT_STALL_SILENT_MS, 20 * MIN);
});

test("a job whose output only repeats itself is stuck after 20 min: grey under Working, 'Quiet for {last} · last output …', {last} from its last new line; a wait never is", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  writeFileSync(outOf("bw1"), "in_progress\n");
  touch("bw1", t0);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bw1", type: "shell", label: "Deploy the site", out: outOf("bw1")}, t0);
  writeFileSync(outOf("bw2"), "in_progress\n"); touch("bw2", t0);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bw2", type: "shell", label: "Wait for main CI run", out: outOf("bw2")}, t0);
  assert.equal(row(b, "bw1", t0 + 2 * MIN).show.kind, "working");
  // the loop prints the same line every few minutes: the file changes, its last lines do not
  for (const m of [5, 10, 15, 21]) { writeFileSync(outOf("bw1"), "in_progress\n"); touch("bw1", t0 + m * MIN); row(b, "bw1", t0 + m * MIN + 1); }
  const r = row(b, "bw1", t0 + 25 * MIN);
  assert.deepEqual([r.show.group, r.show.kind, r.show.tone], ["working", "stalled", "grey"]);
  assert.equal(r.show.line, 'Quiet for {last} \u00b7 last output "in_progress"');
  assert.deepEqual([row(b, "bw2", t0 + 25 * MIN).show.kind, row(b, "bw2", t0 + 25 * MIN).show.line], ["waiting", "Waiting on main CI run \u00b7 {state}"], "the same quiet as a wait: a wait, not stuck (to-do #1054)");
  assert.ok(Math.abs(r.lastAt - (t0 + 2 * MIN)) <= 2 * MIN, "{last} counts from the first time it said in_progress, not the latest repeat");
  // a new line is a sign of life
  appendFileSync(outOf("bw1"), "completed\n");
  touch("bw1", t0 + 26 * MIN);
  const r2 = row(b, "bw1", t0 + 26 * MIN + 20000);
  assert.equal(r2.show.group, "working");
});

test("a service or a Monitor is quiet by design: never stuck; Seen quiets a stuck job until it shows new output", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  for (const id of ["bs1", "bm1", "bj1"]) { writeFileSync(outOf(id), "up\n"); touch(id, t0); }
  agentsAuto(b, {event: "task", session: "s1", taskId: "bs1", type: "shell", label: "Dev bridge on port 24555", out: outOf("bs1")}, t0);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bm1", type: "monitor", label: "Watch the log", out: outOf("bm1")}, t0);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bj1", type: "shell", label: "Build the app", out: outOf("bj1")}, t0);
  const now = t0 + 45 * MIN;
  agentsSweep(b, t0 + 2 * MIN);
  assert.equal(row(b, "bs1", now).show.kind, "working");
  assert.equal(row(b, "bm1", now).show.kind, "working");
  assert.equal(row(b, "bj1", now).show.kind, "stalled");
  agentsSeen(b, "bj1", now + 1);
  assert.notEqual(row(b, "bj1", now + 2).show.kind, "stalled", "Seen: no longer said stuck");
  appendFileSync(outOf("bj1"), "linking\n"); touch("bj1", now + MIN);
  row(b, "bj1", now + MIN + 20000);
  assert.equal(row(b, "bj1", now + 25 * MIN).show.kind, "stalled", "silent 20 min again after new output: stuck again");
});

test("an agent silent 20 min: grey under Working, 'Quiet for {last} · last: <its last step>'; agentStuck gives the to-do the same facts", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "w1", agentType: "general-purpose"}, t0);
  agentsAuto(b, {event: "activity", session: "s1", agentId: "w1", what: "Wait for the PR's GitHub checks"}, t0 + MIN);
  agentsSweep(b, t0 + 2 * MIN);
  agentsStalls(b, t0 + 20 * MIN);
  assert.equal(row(b, "w1", t0 + 20 * MIN).show.group, "working", "19 min: not yet");
  agentsStalls(b, t0 + 21 * MIN);
  const r = row(b, "w1", t0 + 21 * MIN);
  assert.deepEqual([r.show.group, r.show.kind, r.show.line], ["working", "stalled", "Quiet for {last} \u00b7 last: Wait for the PR's GitHub checks"]);
  assert.equal(r.lastAt, t0 + MIN);
  const a = b.agents.find(x => x.id === "w1");
  assert.deepEqual(agentStuck(a, t0 + 21 * MIN), {what: "Wait for the PR's GitHub checks", since: t0 + MIN});
  // its own background job's new output keeps it alive
  writeFileSync(outOf("bk1"), "1\n"); touch("bk1", t0 + 22 * MIN);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bk1", agentId: "w1", type: "shell", label: "Run the tests", out: outOf("bk1")}, t0 + 22 * MIN);
  agentsSweep(b, t0 + 22 * MIN + 20000);
  agentsStalls(b, t0 + 23 * MIN);
  assert.equal(agentStuck(a, t0 + 23 * MIN), null);
});

test("identical waits: one key per GitHub run or PR's checks (repo included), and a wait on another job's output takes that job's key", () => {
  assert.deepEqual(waitKeyOf('until [ "$(gh run view 49247582925 -R joshcough/roundhouse --json status -q .status)" = completed ]; do sleep 30; done'), {key: "run:joshcough/roundhouse:49247582925", on: "GitHub run 49247582925 (joshcough/roundhouse)"});
  assert.deepEqual(waitKeyOf("until s=$(gh -R owner/app run view 49260497742 --json status)"), {key: "run:owner/app:49260497742", on: "GitHub run 49260497742 (owner/app)"});
  assert.deepEqual(waitKeyOf("gh run watch 4924758 --exit-status"), {key: "run::4924758", on: "GitHub run 4924758"});
  assert.deepEqual(waitKeyOf("gh pr checks 40 -R joshcough/roundhouse --watch --interval 30"), {key: "pr:joshcough/roundhouse:40", on: "GitHub checks for PR #40 (joshcough/roundhouse)"});
  assert.equal(waitKeyOf("npm test"), null);
  const t0 = (T += 10 * 3600e3), b = box();
  const runCmd = 'until [ "$(gh run view 49247582925 -R joshcough/roundhouse --json status -q .status)" = completed ]; do sleep 30; done';
  agentsAuto(b, {event: "task", session: "s1", taskId: "bwa", agentId: "w1", type: "shell", label: "Wait for main CI run", cmd: runCmd}, t0);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bwb", agentId: "w1", type: "shell", label: "Block until main CI done", cmd: `until grep -q "^done" ${outOf("bwa")} 2>/dev/null; do sleep 5; done`}, t0);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bwc", agentId: "w2", type: "shell", label: "Wait for main rerun", cmd: "sleep 60; " + runCmd}, t0);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bwd", agentId: "w2", type: "shell", label: "Run the tests", cmd: "npm test"}, t0);
  agentsSweep(b, t0 + 2 * MIN);
  const v = agentsView(b, 0, t0 + 2 * MIN).agents;
  const w = id => (v.find(a => a.id === id) || {}).wait;
  assert.deepEqual([w("bwa"), w("bwb"), w("bwc")].map(x => x && x.key), ["run:joshcough/roundhouse:49247582925", "run:joshcough/roundhouse:49247582925", "run:joshcough/roundhouse:49247582925"]);
  assert.equal(w("bwd"), undefined, "not a wait");
});
