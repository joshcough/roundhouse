// Thin bridge M1 (docs/plans/2026-12-22-thin-m1-agent-rows.md): the board makes each Work row's sentence, tone, step flag,
// bar, taps and request line from the SERVED row with views/agents.mjs (its `say`, worker, state and show kind). These check
// that what it makes is exactly what the bridge serves for the same rows, in every case the bridge picks.
import {test} from "node:test";
import assert from "node:assert/strict";
import {agentsView, WHY} from "../bridge/agents.mjs";
import {agentWords, agentActionsOf, requestLine, lockLine} from "../views/agents.mjs";
import {agentSeed, NOW} from "../tools/served-contract.mjs";

const MIN = 60 * 1000;
// Rows for the cases the contract seed has none of (a Work check mark, a timer, a busy or hung job, a worker waiting on
// its own job or helper, an agent waiting on a lock, a hand step, requests, reasons and the stopped words).
function caseBox() {
  const a = (id, more) => ({id, label: "Row " + id, model: "", state: "running", startedAt: NOW - 5 * MIN, lastAt: NOW - MIN, rev: 1, ...more});
  const done = {finishedAt: NOW - 2 * MIN, endedAt: NOW - 2 * MIN, stateAt: NOW - 2 * MIN};
  return {last: 9, agents: [
    a("check", {check: {why: "Looping on the same test", since: NOW - 30 * MIN, at: NOW - MIN}}),
    a("timer", {label: "Wait a bit", task: {type: "shell", cmd: "sleep 1700; echo waited"}}),
    a("job-out", {task: {type: "shell", mtime: NOW - 2 * MIN, outAt: NOW - 2 * MIN}}),
    a("job-stuck", {startedAt: NOW - 60 * MIN, task: {type: "shell", outAt: NOW - 40 * MIN, tail: ["compiling module 7"]}}),
    a("job-quiet", {startedAt: NOW - 60 * MIN, task: {type: "shell", outAt: NOW - 40 * MIN, busyAt: NOW - 10 * 1000}}),
    a("steps-quiet", {auto: true, lastAt: NOW - 25 * MIN, steps: [{text: "One", at: NOW - 30 * MIN}, {text: "Two"}]}),
    a("steps-kid", {auto: true, lastAt: NOW - 25 * MIN, steps: [{text: "One", at: NOW - 30 * MIN}, {text: "Two"}]}),
    a("kid-job", {label: "Kid tests", parent: "steps-kid", task: {type: "shell", mtime: NOW - MIN}}),
    a("work-kid", {auto: true, lastAt: NOW - 25 * MIN}),
    a("kid-helper", {label: "Reviewer helper", parent: "work-kid"}),
    a("working-quiet", {auto: true, lastAt: NOW - 25 * MIN}),
    a("agent-lock", {state: "waiting", steps: [{text: "One", at: NOW - 2 * MIN}, {text: "Two"}], lockWait: {name: "test slot", by: "Other worker", since: NOW - 6 * MIN, at: NOW - 10 * 1000}}),
    a("progress-open", {progress: {done: 4, total: 0, unit: "files", at: NOW - MIN}}),
    a("hand-step", {status: "signing the build", statusAt: NOW - MIN, stateAt: NOW - 3 * MIN, state: "waiting"}),
    a("paused-pending", {state: "paused", pending: "resume", pendingAt: NOW - MIN}),
    a("lapsed", {lapsed: "pause", lapsedAt: NOW - MIN}),
    a("stop-asked", {pending: "stop", pendingAt: NOW - MIN}),
    a("failed-why", {state: "failed", status: "build broke", statusAt: NOW - MIN, ended: "process gone", ...done}),
    a("stopped-asked", {state: "stopped", ended: WHY.asked, report: "r", ...done}),
    a("stopped-ended", {state: "stopped", ended: WHY.gone, report: "r", ...done}),
    a("stopped-early", {state: "stopped", stopBy: "auto", ...done, finishedAt: NOW - 30 * 60 * MIN, endedAt: NOW - 30 * 60 * MIN}),
    a("gone-quiet", {quietAt: NOW - 25 * 60 * MIN, lastAt: NOW - 25 * 60 * MIN}),
    a("prompt-why", {prompt: {what: "Bash: git push", at: NOW - MIN, why: "no-path"}}),
    a("refused-why", {refused: {what: "Bash: rm build", at: NOW - MIN, why: "again"}}),
    a("installed-bare", {state: "done", report: "r", ship: {state: "installed", at: NOW - MIN}, ...done}),
  ]};
}
const served = () => [["the contract seed", agentSeed()], ["the other cases", caseBox()]].map(([name, box]) => [name, agentsView(box, 0, NOW).agents]);

test("the board's words from a served row's say are the bridge's served show, in every case", () => {
  const cases = new Set();
  for (const [name, rows] of served()) for (const r of rows) {
    const {group, kind, rank, ...words} = r.show;
    assert.deepEqual(agentWords(r.say), words, `${name}: ${r.id} (${JSON.stringify(r.say)})`);
    cases.add(r.say.w);
  }
  assert.deepEqual([...cases].sort(), ["card", "check", "done", "early", "failed", "gone-quiet", "installed", "job-quiet", "job-running", "job-stuck", "job-wait", "kid-wait", "lock", "orphaned", "paused", "progress", "prompt", "queued", "quiet", "refused", "stall-prompt", "stall-silent", "steps", "steps-done", "stopped", "stopped-asked", "timer", "to-install", "waiting", "working"].sort(), "every case the bridge picks is checked");
});

test("the board's taps and request line from a served row are the bridge's served ones", () => {
  let requests = 0;
  for (const [name, rows] of served()) for (const r of rows) {
    assert.deepEqual(agentActionsOf({job: r.worker !== "agent", state: r.state, kind: r.show.kind, group: r.show.group}), r.actions, `${name}: ${r.id} actions`);
    if (r.request) { requests++; assert.equal(requestLine(r.request.action, r.request.lapsed), r.request.line, `${name}: ${r.id} request`); }
  }
  assert.ok(requests >= 3, "open and lapsed requests are checked");
});

test("say holds only the case and the facts in its words; an unknown case is left to the served words", () => {
  const rows = served().flatMap(([, rs]) => rs), by = id => rows.find(r => r.id === id);
  assert.deepEqual(by("agent-lock").say, {w: "lock", name: "test slot", by: "Other worker", bar: {done: 1, total: 2}}, "an agent on a lock keeps its own bar");
  assert.equal(by("agent-lock").show.line, lockLine("test slot", "Other worker"));
  assert.deepEqual(by("steps-kid").say, {w: "steps", k: 1, n: 2, ticked: true, kid: "Kid tests", last: true});
  assert.deepEqual(by("stopped-asked").say.w, "stopped-asked");
  assert.equal(agentWords({w: "a newer bridge's case"}), null);
  assert.equal(agentWords(null), null);
  assert.equal(requestLine("bogus", false), "");
});
