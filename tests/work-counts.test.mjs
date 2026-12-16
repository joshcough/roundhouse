// The Work tab's counts (docs/plans/2026-12-15-lanes-and-counts.md, part 2). "Now 20" was every unfinished row: 4 agents,
// the 13 test runs those agents started, 3 services. The bridge now serves the numbers (`counts.now` on GET /v1/agents) so
// the board and the app print the same ones: agents are the live top-level workers (the worker limit's own count), a job
// under its agent is not a headline number, and "needs you" is every row that needs his own move (group "look": a card, a
// prompt, a refusal; to-do #1054: never a long or stuck job, which is Claude's).
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {agentsCounts, agentsView, agentsFinishedPage, liveWorkerRows, AGENT_LOOK_MS} from "../bridge/agents.mjs";
import {queueLiveWorkers, queueLiveIds} from "../bridge/queue.mjs";

const NOW = new Date(2026, 11, 15, 15, 0, 0).getTime(), MIN = 60 * 1000, HOUR = 60 * MIN;
const a = (id, more) => ({id, label: "Row " + id, model: "", state: "running", startedAt: NOW - 5 * MIN, lastAt: NOW - MIN, rev: 1, ...more});
const job = (id, more) => a(id, {label: "Running the tests", task: {type: "shell", mtime: NOW - MIN}, ...more});
const done = at => ({finishedAt: at, endedAt: at, stateAt: at});
const box = agents => ({last: 9, archived: 1600, agents, young: []});
const now = agents => agentsCounts(box(agents), NOW).now;

test("the day he asked: 4 agents, 13 jobs (11 of them their agents' own), 3 services is \"4 agents\", not 20", () => {
  const rows = [
    a("w1"), a("w2"), a("w3", {state: "waiting"}), a("w4", {state: "paused"}),
    ...Array.from({length: 11}, (_, i) => job("t" + i, {parent: "w" + (1 + i % 3)})),
    job("launchd"), job("mine", {session: "main"}),
    ...["s1", "s2", "s3"].map(id => a(id, {label: "Dev server", task: {type: "shell", service: true}})),
  ];
  assert.deepEqual(now(rows), {agents: 4, queued: 0, needsYou: 0, jobsOwn: 2, jobsUnder: 11, services: 3, servicesDown: 0});
  assert.equal(agentsView(box(rows), 0, NOW).agents.filter(r => r.show.group !== "finished").length, 20, "what the old headline counted");
});

test("agents is the worker limit's own count: no helper an agent started, no queued row, no job", () => {
  const rows = [a("w1"), a("helper", {parent: "w1"}), a("q", {state: "queued"}), a("p", {state: "paused"}), a("d", {state: "done", ...done(NOW - MIN)}), job("j")];
  assert.equal(now(rows).agents, 2);
  assert.equal(now(rows).agents, queueLiveWorkers(rows));
  assert.deepEqual(queueLiveIds(rows), liveWorkerRows(rows).map(r => r.id));
  assert.equal(now(rows).queued, 1);
});

test("needs you: a row that needs his own move (card, prompt, refusal); a long job is Claude's and sits under its agent (to-do #1054)", () => {
  const rows = [
    a("card", {ask: {id: "k", kind: "permission", what: "Run it", expiresAt: NOW + 10 * MIN}}),
    a("prompt", {prompt: {what: "Bash: npm test", at: NOW - MIN}}),
    a("refused", {refused: {what: "Bash: rm -rf x", at: NOW - MIN}}),
    job("long", {parent: "card", startedAt: NOW - 3 * HOUR, task: {type: "shell", outAt: NOW - MIN}}), // past its usual time
    job("fine", {parent: "card"}),
  ];
  const c = now(rows);
  assert.equal(c.needsYou, agentsView(box(rows), 0, NOW).agents.filter(r => r.show.group === "look").length);
  assert.equal(c.needsYou, 3);
  assert.deepEqual([c.jobsUnder, c.jobsOwn], [2, 0]);
});

test("a job whose agent has finished is its own; the Roundhouse's own plumbing is never counted", () => {
  const rows = [a("gone", {state: "done", report: "r", ...done(NOW - MIN)}), job("orphan", {parent: "gone"}), a("live"), job("aka", {parent: "x9"}), a("named", {aka: "x9"}),
    job("sys", {task: {type: "shell", system: true}}), a("syssvc", {task: {type: "monitor", system: true, service: true}})];
  assert.deepEqual(now(rows), {agents: 2, queued: 0, needsYou: 0, jobsOwn: 1, jobsUnder: 1, services: 0, servicesDown: 0});
});

test("services down: one that failed in the last day with no newer run of its label", () => {
  const svc = (id, more) => a(id, {label: "Dev server", task: {type: "shell", service: true}, ...more});

test("a service an agent started is that agent's work: counted with its jobs, never as a service, up or down", () => {
  const svc = (id, more) => a(id, {label: "Throwaway bridge", task: {type: "shell", service: true}, ...more});
  // two agents' dev servers failed (each retry had another label, so no newer run of the same label ever cleared them)
  const failed = [a("w1"), svc("s1", {parent: "w1", label: "Start a throwaway bridge", state: "failed", ...done(NOW - HOUR)}), svc("s2", {parent: "gone", label: "Start a throwaway bridge on another port", state: "failed", ...done(NOW - 2 * HOUR)})];
  assert.deepEqual([now(failed).services, now(failed).servicesDown], [0, 0]);
  // a running one sits under its agent like a job; the top-level ones alone are Services
  const live = [a("w1"), svc("s3", {parent: "w1"}), svc("s4", {parent: "gone"}), svc("relay", {label: "Relay"}), svc("mine", {label: "Dev server", session: "main"})];
  assert.deepEqual(now(live), {agents: 1, queued: 0, needsYou: 0, jobsOwn: 1, jobsUnder: 1, services: 2, servicesDown: 0});
  // and a top-level one that fails still says so
  assert.equal(now([...failed, svc("relay", {label: "Relay", state: "failed", ...done(NOW - MIN)})]).servicesDown, 1);
});
  assert.equal(now([svc("up"), svc("other", {label: "Relay", state: "failed", ...done(NOW - HOUR)})]).servicesDown, 1);
  assert.equal(now([svc("old", {state: "failed", startedAt: NOW - 2 * HOUR, ...done(NOW - HOUR)}), svc("again")]).servicesDown, 0, "started again since");
  assert.equal(now([svc("stale", {state: "failed", ...done(NOW - AGENT_LOOK_MS - MIN)})]).servicesDown, 0, "a day on it is history");
  assert.equal(now([svc("stopped", {state: "stopped", ...done(NOW - MIN)})]).servicesDown, 0, "stopped on purpose");
});

test("finishedToday: top-level agents that finished since midnight; jobs, helpers and yesterday's are left out", () => {
  const rows = [a("t1", {state: "done", report: "r", ...done(NOW - HOUR)}), a("t2", {state: "failed", ...done(NOW - 2 * HOUR)}),
    a("y", {state: "done", report: "r", ...done(NOW - 20 * HOUR)}), a("h", {parent: "t1", state: "done", report: "r", ...done(NOW - HOUR)}), job("j", {state: "done", ...done(NOW - HOUR)})];
  const c = agentsCounts(box(rows), NOW);
  assert.equal(c.finishedToday, 2);
  assert.equal(c.finished, 1605, "the Finished count is unchanged: every finished row and the archive");
});

test("both routes serve the same counts", () => {
  const b = box([a("w1"), job("j", {parent: "w1"})]);
  assert.deepEqual(agentsView(b, 9, NOW).counts, agentsCounts(b, NOW));
  assert.deepEqual(agentsFinishedPage(b, [], 0, 50, NOW).counts, agentsCounts(b, NOW));
  assert.deepEqual(agentsView(b, 9, NOW).counts.now, {agents: 1, queued: 0, needsYou: 0, jobsOwn: 0, jobsUnder: 1, services: 0, servicesDown: 0});
});

test("the notify chip is a line under the board at every width, never floating over a card or a lane's end (to-do #958/#960)", () => {
  const css = readFileSync(new URL("../board/static/board.css", import.meta.url), "utf8");
  const top = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, ""); // the rules outside any @media
  const rules = [...top.matchAll(/(^|\n)\.nr-notify \{([^}]*)\}/g)].map(m => m[2]);
  assert.ok(rules.length, "a .nr-notify rule outside any @media");
  assert.match(rules[rules.length - 1], /position: static/, "the last one wins: static, in the body's column");
});
