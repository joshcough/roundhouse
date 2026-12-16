// tests/needs-look-off.test.mjs: Needs a look leaves the board (to-do #1054). His words (#1162-#1165): a wait inside a job
// always popped up under Needs a look as stalled; nothing there ever turned out wrong; all he could do was tell Claude to
// look, so the column was Claude's, not his; the Work check watcher should watch instead.
//   1. A healthy wait (gh run watch, a CI wait, warm-wait, an until loop, --wait-agent, a Wait/Poll job) is never Stuck or
//      "may be stuck": it reads "Waiting on <thing> · {state}" in grey under Working, however long it waits.
//   2. Only rows that need his own move (an open card, a permission prompt, a refusal) are group "look" (the board draws
//      them first under Working; "needs you" counts them). A stuck agent or job, an orphaned wait and a Work check mark
//      are Claude's: grey, under Working.
//   3. An agent with a live child (a job or a helper still running) is never silent-stalled.
//   4. The Work check wakes Claude only for real problems: a wait on something that ended, a job past its own deadline, a
//      process gone, a job hung for hours, an agent that has not moved and has no live child; each line names the action.
//   5. Wakes are counted per week (real and false) in the watcher's own state.
import test from "node:test";
import assert from "node:assert/strict";
import {agentShow, agentStuck, agentStallOf, agentsCounts, agentsView, jobWaitOn} from "../bridge/agents.mjs";
import {workCheck, workCheckApply, workCheckLine, workCheckWakes, deadlineOf, WORK_CHECK_HUNG_MS} from "../bridge/workcheck.mjs";

const NOW = 1_800_000_000_000, MIN = 60000, HOUR = 60 * MIN;
const T = "/private/tmp/claude-501/-proj/s1/tasks";
const job = (id, cmd, over = {}) => ({id, auto: true, label: over.label || "Job " + id, state: "running", startedAt: NOW - 3 * HOUR, stateAt: NOW - 3 * HOUR, lastAt: NOW - 3 * HOUR, session: "s1", rev: 1, ...over, task: {type: "shell", out: `${T}/${id}.output`, cmd, ...(over.task || {})}});
const agent = (id, over = {}) => ({id, auto: true, label: "Agent " + id, state: "running", startedAt: NOW - 2 * HOUR, stateAt: NOW - 2 * HOUR, lastAt: NOW - HOUR, session: "s1", rev: 1, ...over});
const box = (rows, extra = {}) => ({last: 10, agents: rows, young: [], ...extra});
const facts = (over = {}) => ({held: () => true, pidAlive: () => true, fileAge: () => 0, commitAt: () => 0, ...over});

const WAITS = [
  ["gh run watch", "gh run watch 4924123456 --exit-status", "GitHub run 4924123456"],
  ["gh pr checks", "gh pr checks 211 --watch -R joshcough/roundhouse", "GitHub checks for PR #211 (joshcough/roundhouse)"],
  ["a CI wait script", "node tools/ci-wait.mjs --pr 211", "CI"],
  ["warm-wait", "node tools/warm-wait.mjs --log /private/tmp/s/suite.log --max 240", "suite.log"],
  ["--wait-agent", "node tools/bridge.mjs --wait-agent w42", "agent w42"],
  ["an until loop on a file", "until grep -q '^exit=' /private/tmp/s/rh-suite.log; do sleep 5; done", "rh-suite.log"],
  ["an until loop on a command", "until curl -sf http://127.0.0.1:24555/v1/status; do sleep 10; done", "curl -sf http://127.0.0.1:24555/v1/status"],
];

test("1: a healthy wait reads 'Waiting on <thing> · {state}', grey, under Working; never Stuck, never 'may be stuck', after 3 h with no output", () => {
  for (const [what, cmd, on] of WAITS) {
    const a = job("w1", cmd);
    assert.equal(jobWaitOn(box([a]), a), on, what);
    const s = agentShow(a, NOW);
    assert.deepEqual([s.group, s.kind, s.tone, s.line], ["working", "waiting", "grey", `Waiting on ${on} · {state}`], what);
    assert.equal(agentStuck(a, NOW), null, what + ": not stuck at the source");
  }
  // a Wait/Poll job named so by its label
  const l = job("w2", "sh -c 'while :; do x; done'", {label: "Wait for main CI done"});
  assert.equal(agentShow(l, NOW).line, "Waiting on main CI done · {state}");
  // a loop on another job's output names that job
  const b = job("b1", "npm test", {label: "Running the tests", startedAt: NOW - 20 * MIN, task: {outAt: NOW - MIN}});
  const w = job("w3", `until grep -q DONE ${T}/b1.output; do sleep 5; done`);
  assert.equal(jobWaitOn(box([b, w]), w), "Running the tests");
  // a plain job is no wait
  assert.equal(jobWaitOn(box([b]), b), "");
});

test("2: rows that are Claude's (a quiet job, a silent agent, a long job, a Work check mark, an orphaned wait) are grey under Working, never 'look'", () => {
  const quiet = job("q1", "npm run build", {label: "Building"});
  const silent = agent("a1", {stall: {reason: "silent", since: NOW - HOUR}});
  const marked = job("m1", "npm run build", {check: {reason: "hung", why: "no output for 3 h", since: NOW - 10 * MIN, at: NOW - MIN}});
  const orphan = job("o1", `until [ -s ${T}/gone.output ]; do sleep 5; done`, {task: {orphan: {on: "Build", since: NOW - HOUR, at: NOW - MIN, n: 5}}});
  for (const a of [quiet, silent, marked, orphan]) {
    const s = agentShow(a, NOW);
    assert.equal(s.group, "working", a.id + ": " + JSON.stringify(s));
    assert.notEqual(s.tone, "orange", a.id);
    assert.doesNotMatch(s.line, /Stuck|may be stuck|Orphaned/, a.id);
  }
  assert.match(agentShow(marked, NOW).line, /^Claude was told: no output for 3 h/);
  // his own move stays "look" (drawn first under Working on the board) and is the only thing "needs you" counts
  const card = agent("c1", {ask: {id: "k", kind: "permission", what: "Run it", at: NOW - MIN, expiresAt: NOW + 10 * MIN}});
  const prompt = agent("p1", {prompt: {what: "Bash: npm test", at: NOW - MIN}});
  assert.equal(agentShow(card, NOW).group, "look");
  assert.equal(agentShow(prompt, NOW).group, "look");
  assert.equal(agentsCounts(box([quiet, silent, marked, orphan, card, prompt]), NOW).now.needsYou, 2);
});

test("3: an agent with a live child (a job, a helper) is never silent-stalled; with none it is", () => {
  const a = agent("a1", {lastAt: NOW - HOUR});
  const kid = job("k1", "gh run watch 4924123456", {parent: "a1"});
  assert.equal(agentStallOf(a, NOW, {box: box([a, kid])}), null, "its wait job is alive");
  assert.equal(agentStallOf(a, NOW, {box: box([a, agent("h1", {parent: "a1", lastAt: NOW - HOUR})])}), null, "its helper is alive");
  assert.deepEqual(agentStallOf(a, NOW, {box: box([a, {...kid, state: "done", finishedAt: NOW - HOUR}])}), {reason: "silent", since: NOW - HOUR});
  // its row says what it waits on, grey, never orange "quiet for"
  const v = agentsView(box([a, kid]), 0, NOW).agents.find(x => x.id === "a1").show;
  assert.deepEqual([v.kind, v.tone, v.line], ["waiting", "grey", "Waiting on GitHub run 4924123456 \u00b7 {last}"]);
  const st = agentsView(box([{...a, steps: [{text: "a", at: NOW - 2 * HOUR}, {text: "b"}]}, kid]), 0, NOW).agents.find(x => x.id === "a1").show;
  assert.deepEqual([st.tone, st.line.startsWith("Waiting on GitHub run 4924123456 \u00b7 step 1 of 2")], ["grey", true]);
  assert.equal(agentsView(box([a]), 0, NOW).agents[0].show.tone, "orange", "no child: quiet is still said");
});

test("4: the Work check: healthy waits and an agent with a live child are never named; a job past its own deadline is; a job hung for hours is", () => {
  const a = agent("a1", {lastAt: NOW - HOUR});
  const kid = job("k1", "gh run watch 4924123456", {parent: "a1"});
  const first = workCheck(box([a, kid]), facts(), {}, NOW - 10 * MIN);
  assert.deepEqual(workCheck(box([a, kid]), facts(), first.mem, NOW).rows, [], "waiting on its own wait job: fine");
  // with no live child, the same agent is named (idle)
  const lone = workCheck(box([a]), facts(), workCheck(box([a]), facts(), {}, NOW - 10 * MIN).mem, NOW).rows;
  assert.deepEqual(lone.map(r => r.detail), ["idle"]);
  // a silent stall no longer hides it from the check (the check is the one that wakes Claude)
  assert.deepEqual(workCheck(box([{...a, stall: {reason: "silent", since: NOW - HOUR}}]), facts(), workCheck(box([a]), facts(), {}, NOW - 10 * MIN).mem, NOW).rows.map(r => r.detail), ["idle"]);
  // deadlines from the command
  assert.equal(deadlineOf("timeout 600 npm test"), 600e3);
  assert.equal(deadlineOf("gtimeout 2m make"), 120e3);
  assert.equal(deadlineOf("node tools/ci-watch.mjs --timeout 1800"), 1800e3);
  assert.equal(deadlineOf("for i in $(seq 1 60); do gh run view 1 && break; sleep 30; done"), 1800e3);
  assert.equal(deadlineOf("npm test"), 0);
  const late = job("d1", "timeout 600 npm test", {startedAt: NOW - 20 * MIN, task: {outAt: NOW - MIN}});
  assert.deepEqual(workCheck(box([late]), facts(), {}, NOW).rows, [{key: "d1", title: "still running 20 min, past its own 10 min limit", detail: "deadline"}]);
  assert.deepEqual(workCheck(box([{...late, startedAt: NOW - 11 * MIN}]), facts(), {}, NOW).rows, [], "inside the 2 min slack");
  // hung: a plain job with no output and no work for hours; a wait job that is quiet for hours is not hung
  const hung = job("h1", "npm run build", {label: "Building"});
  assert.deepEqual(workCheck(box([hung]), facts(), {}, NOW).rows, [{key: "h1", title: "no output and no work for 3 h", detail: "hung"}]);
  assert.deepEqual(workCheck(box([{...hung, task: {...hung.task, busyAt: NOW - MIN}}]), facts(), {}, NOW).rows, [], "busy: at work");
  assert.deepEqual(workCheck(box([job("h2", "npm run build", {startedAt: NOW - WORK_CHECK_HUNG_MS + MIN})]), facts(), {}, NOW).rows, [], "not yet hours");
  assert.deepEqual(workCheck(box([job("w1", "gh run watch 4924123456")]), facts(), {}, NOW).rows, [], "a wait: quiet by design");
});

test("4: each WORK CHECK line names the action: stop it, retry it or answer it", () => {
  const b = box([job("w1", "x"), agent("a1"), job("d1", "timeout 60 x"), job("g1", "y")]);
  const r = workCheckApply(b, [
    {key: "w1", title: "waits on a job that already ended", detail: "ended-wait"},
    {key: "a1", title: "has not moved since the last check (nothing for 40 min)", detail: "idle"},
    {key: "d1", title: "still running 20 min, past its own 10 min limit", detail: "deadline"},
    {key: "g1", title: "its process is gone", detail: "dead"},
  ], NOW, {mainSession: "s1"});
  assert.deepEqual(r.fresh.map(n => workCheckLine(n).replace(/^.*\); /, "")), ["action: stop it", "action: answer it", "action: stop it", "action: retry it"]);
  assert.equal(workCheckLine(r.fresh[0]), 'WORK CHECK job w1 "Job w1": waits on a job that already ended (started by you); action: stop it');
});

test("5: wakes per week in the watcher's state: a mark that ends with its row ended is real; one whose row went on by itself is false", () => {
  const w = job("w1", "x"), a = agent("a1");
  // pass 1 names both: two wakes this week, both open
  let mem = workCheckWakes({}, box([w, a]), [{key: "w1", detail: "ended-wait"}, {key: "a1", detail: "idle"}], NOW);
  const wk = Object.keys(mem.weeks)[0];
  assert.match(wk, /^\d{4}-W\d\d$/);
  assert.deepEqual(mem.weeks[wk], {wakes: 2, real: 0, false: 0});
  // pass 2 names them again with the same reason: no new wake
  mem = workCheckWakes(mem, box([w, a]), [{key: "w1", detail: "ended-wait"}, {key: "a1", detail: "idle"}], NOW + 10 * MIN);
  assert.deepEqual(mem.weeks[wk], {wakes: 2, real: 0, false: 0});
  // pass 3: the waiter was stopped (real); the agent moved on by itself, still running (false)
  mem = workCheckWakes(mem, box([{...w, state: "stopped", finishedAt: NOW + 15 * MIN}, a]), [], NOW + 20 * MIN);
  assert.deepEqual(mem.weeks[wk], {wakes: 2, real: 1, false: 1});
  assert.deepEqual(mem.woke, {});
  // a row gone from the box entirely counts as ended (real); a new reason is a new wake
  mem = workCheckWakes(mem, box([a]), [{key: "a1", detail: "idle"}], NOW + 30 * MIN);
  mem = workCheckWakes(mem, box([a]), [{key: "a1", detail: "dead"}], NOW + 40 * MIN);
  mem = workCheckWakes(mem, box([]), [], NOW + 50 * MIN);
  assert.deepEqual(mem.weeks[wk], {wakes: 4, real: 2, false: 1}, "idle→dead: the first counted neither (it became a new wake), the second real");
  // only the last 12 weeks are kept
  const many = {weeks: Object.fromEntries(Array.from({length: 20}, (_, i) => [`2026-W${String(i + 10).padStart(2, "0")}`, {wakes: 1, real: 1, false: 0}])), woke: {}};
  assert.equal(Object.keys(workCheckWakes(many, box([]), [], NOW).weeks).length, 12);
});
