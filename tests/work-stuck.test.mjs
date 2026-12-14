// tests/work-stuck.test.mjs — 2026-12-11 ("jobs running for four and five hours … the board is not updating
// properly"): a job far past its usual time shows "may be stuck" under Needs a look; an agent whose own transcript ended
// on an API error, or that Claude Code marked finished and went quiet, ends; jobs end with the agent that started them
// and when their process is gone; a delivered report wins over a later "queued"; a label that says nothing is made again.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, utimesSync, realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsAuto, agentsApply, agentsSweep, agentsView, agentsSeen, agentsReconcile, agentsReconcileNeeds, agentTranscriptEnd, AGENT_QUIET_MS} from "../bridge/agents.mjs";

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-stuck-")));
process.env.BRIDGE_TASKS_BASE = BASE;
const DIR = path.join(BASE, "-proj", "s1", "tasks");
mkdirSync(DIR, {recursive: true});
const outOf = id => path.join(DIR, id + ".output");
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const MIN = 60 * 1000, H = 60 * MIN;
let T = 300_000_000;
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id);
const served = (b, id, now) => { agentsSweep(b, now); return agentsView(b, 0, now).agents.find(a => a.id === id); };
const job = (b, id, now, over = {}) => { writeFileSync(outOf(id), "working\n"); agentsAuto(b, {event: "task", session: "s1", taskId: id, type: "shell", label: "Run " + id, out: outOf(id), ...over}, now); };
const facts = (over = {}) => ({held: () => null, sessionAlive: () => null, agentEnd: () => null, ...over});

test("stuck 1: a job far past its usual time shows 'may be stuck' under Needs a look (tests 30 min, waits 1 h, others 2 h); a service never; Seen puts it back", () => {
  const t0 = (T += 10 * H), b = box();
  job(b, "tst", t0, {label: "Running tests (roundhouse · x)", auto: true});
  job(b, "wt", t0, {label: "Waiting for GitHub CI", auto: true});
  job(b, "oth", t0, {label: "Shipping", auto: true});
  job(b, "svc", t0, {label: "Dev server on port 24555", auto: true, service: true});
  // each job keeps printing new lines (a silent one is stuck after 20 min: tests/agents-stuck.test.mjs, to-do #405)
  const fresh = (id, dt) => { writeFileSync(outOf(id), "working " + dt + "\n"); utimesSync(outOf(id), new Date(t0 + dt), new Date(t0 + dt)); };
  const at = (id, dt) => { fresh(id, dt); return served(b, id, t0 + dt).show; };
  assert.equal(at("tst", 29 * MIN).group, "working");
  const s = at("tst", 31 * MIN);
  assert.deepEqual([s.group, s.kind, s.tone], ["look", "long", "orange"]);
  assert.match(s.line, /^Running \{state\} · may be stuck/);
  assert.equal(at("wt", 59 * MIN).group, "working");
  assert.equal(at("wt", 61 * MIN).kind, "long");
  assert.equal(at("oth", 119 * MIN).group, "working");
  assert.equal(at("oth", 121 * MIN).kind, "long");
  assert.equal(at("svc", 5 * H).group, "working", "a service runs until stopped");
  // the sweep bumps the row's rev when time alone moves it
  const c = box(); job(c, "x1", t0, {label: "Running tests", auto: true});
  fresh("x1", 2 * MIN); agentsSweep(c, t0 + 2 * MIN); fresh("x1", 15 * MIN); agentsSweep(c, t0 + 15 * MIN); fresh("x1", 29 * MIN); agentsSweep(c, t0 + 29 * MIN);
  const rev = find(c, "x1").rev;
  agentsSweep(c, t0 + 31 * MIN);
  assert.ok(find(c, "x1").rev > rev, "crossing its usual time bumps the rev (the board polls ?since)");
  assert.equal(agentsView(c, rev, t0 + 31 * MIN).agents.find(a => a.id === "x1").show.kind, "long");
  agentsSeen(b, "tst", t0 + 32 * MIN);
  assert.equal(at("tst", 33 * MIN).group, "working", "seen: back under Working");
});

test("stuck 2: an agent whose transcript ends on an API error ends 'ended with an error' (two passes), with the error as its step", () => {
  const t0 = (T += 10 * H), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "a1", agentType: "general-purpose"}, t0);
  agentsSweep(b, t0 + 2 * MIN);
  assert.deepEqual(agentsReconcileNeeds(b).agents, [{id: "a1", agentId: "a1", session: "s1"}]);
  const end = {finished: true, error: "Login expired · Please run /login", mtime: t0 + 3 * MIN, metaAt: t0 + 3 * MIN};
  const f = facts({agentEnd: a => a.id === "a1" ? end : null});
  assert.deepEqual(agentsReconcile(b, f, t0 + 4 * MIN).ended, [], "one pass is not enough");
  assert.deepEqual(agentsReconcile(b, f, t0 + 5 * MIN).ended, [{id: "a1", why: "ended with an error"}]);
  const a = served(b, "a1", t0 + 5 * MIN);
  assert.deepEqual([a.state, a.ended, a.show.group, a.status], ["stopped", "ended with an error", "finished", "API error: Login expired · Please run /login"]);
  assert.equal(a.show.line, "Stopped · ended with an error · {when}");
});

test("stuck 3: Claude Code says the agent finished and no hook event came for 30 min: 'no sign of life'; a resumed agent's old meta file ends nothing", () => {
  const t0 = (T += 10 * H), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "a2", agentType: "general-purpose"}, t0);
  agentsAuto(b, {event: "start", session: "s1", agentId: "a3", agentType: "general-purpose"}, t0);
  agentsSweep(b, t0 + 2 * MIN);
  const ends = {a2: {finished: true, error: "", mtime: t0 + MIN, metaAt: t0 + MIN}, a3: {finished: true, error: "", mtime: t0 - H, metaAt: t0 - H}};
  const f = facts({agentEnd: a => ends[a.id] || null});
  assert.deepEqual(agentsReconcile(b, f, t0 + 10 * MIN).ended, [], "not quiet yet");
  agentsReconcile(b, f, t0 + AGENT_QUIET_MS + 2 * MIN);
  const r = agentsReconcile(b, f, t0 + AGENT_QUIET_MS + 3 * MIN);
  assert.deepEqual(r.ended, [{id: "a2", why: "no sign of life"}]);
  assert.equal(find(b, "a3").state, "running", "its meta file is older than its last sign of life");
  assert.equal(find(b, "a2").endedAt <= t0 + MIN, true, "its end is its last sign of life");
});

test("stuck 4: agentTranscriptEnd reads the subagent's last line and meta file, by ids only", () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-cfg-"))), dir = path.join(home, ".claude-x", "projects", "-p", "sess-1", "subagents");
  mkdirSync(dir, {recursive: true});
  const err = {type: "assistant", isApiErrorMessage: true, error: "authentication_failed", message: {model: "<synthetic>", content: [{type: "text", text: "Login expired · Please run /login"}]}};
  writeFileSync(path.join(dir, "agent-ab12.jsonl"), JSON.stringify({type: "user", message: {content: "go"}}) + "\n" + JSON.stringify(err) + "\n");
  writeFileSync(path.join(dir, "agent-ab12.meta.json"), JSON.stringify({agentType: "general-purpose", finished: true}));
  writeFileSync(path.join(dir, "agent-cd34.jsonl"), JSON.stringify({type: "assistant", message: {content: [{type: "text", text: "working"}]}}) + "\n");
  writeFileSync(path.join(dir, "agent-cd34.meta.json"), JSON.stringify({agentType: "general-purpose"}));
  const dirs = [path.join(home, ".claude-x")];
  const e = agentTranscriptEnd(dirs, "sess-1", "ab12");
  assert.deepEqual([e.finished, e.error], [true, "Login expired · Please run /login"]);
  const live = agentTranscriptEnd(dirs, "sess-1", "cd34");
  assert.deepEqual([live.finished, live.error], [false, ""]);
  assert.equal(agentTranscriptEnd(dirs, "sess-1", "nope"), null, "no file: unknown");
  assert.equal(agentTranscriptEnd(dirs, "../x", "ab12"), null, "a bad id finds nothing");
  assert.equal(agentTranscriptEnd(dirs, "sess-1", "../../x"), null);
});

test("stuck 5: when an agent ends (report delivered, stopped, or reconciled dead), every job it started ends 'parent finished'", () => {
  const t0 = (T += 10 * H), b = box();
  for (const id of ["w1", "w2", "w3"]) agentsAuto(b, {event: "start", session: "s1", agentId: id, agentType: "general-purpose"}, t0);
  job(b, "j1", t0, {agentId: "w1", label: "Wait for final loaded proof"});
  job(b, "j2", t0, {agentId: "w2", label: "Wait for proof runs"});
  job(b, "j3", t0, {agentId: "w3", label: "Wait for proof runs"});
  job(b, "j4", t0, {label: "Main session job"});
  job(b, "j5", t0, {agentId: "w1", label: "Dev server on port 24555", service: true});
  agentsSweep(b, t0 + 2 * MIN);
  agentsAuto(b, {event: "handback", agentId: "w1", phase: "post", text: "done"}, t0 + 3 * MIN); // report delivered
  agentsAuto(b, {event: "stop", agentId: "w2", inFlight: []}, t0 + 3 * MIN); // stopped with no work of its own in flight
  const f = facts({agentEnd: a => a.id === "w3" ? {finished: true, error: "Login expired", mtime: t0 + MIN, metaAt: t0 + MIN} : null});
  agentsReconcile(b, f, t0 + 4 * MIN); agentsReconcile(b, f, t0 + 5 * MIN); // reconciled dead
  agentsSweep(b, t0 + 6 * MIN);
  for (const id of ["j1", "j2", "j3"]) assert.deepEqual([find(b, id).state, find(b, id).ended], ["stopped", "parent finished"], id);
  assert.equal(find(b, "j4").state, "running", "a job with no agent is not touched");
  assert.equal(find(b, "j5").state, "running", "a server it left running (its output still open, no exit line) is still a server");
});

test("stuck 6: a shell job never seen held whose output nobody holds and that wrote nothing for 15 min ends 'process gone'", () => {
  const t0 = (T += 10 * H), b = box();
  job(b, "g1", t0); job(b, "g2", t0);
  agentsSweep(b, t0 + 2 * MIN);
  const old = (t0 + MIN) / 1000;
  utimesSync(outOf("g1"), old, old);
  utimesSync(outOf("g2"), (t0 + 19 * MIN) / 1000, (t0 + 19 * MIN) / 1000);
  const f = facts({held: () => false, sessionAlive: () => null});
  agentsReconcile(b, f, t0 + 20 * MIN);
  const r = agentsReconcile(b, f, t0 + 21 * MIN);
  assert.deepEqual(r.ended, [{id: "g1", why: "process gone"}]);
  assert.equal(find(b, "g2").state, "running", "recent output: left alone");
  job(b, "g3", t0 + 25 * MIN); agentsSweep(b, t0 + 27 * MIN);
  utimesSync(outOf("g3"), old, old);
  const alive = facts({held: () => false, sessionAlive: () => true});
  agentsReconcile(b, alive, t0 + 60 * MIN); agentsReconcile(b, alive, t0 + 61 * MIN);
  assert.equal(find(b, "g3").state, "running", "its session is alive: left to the session and the 6 h rule (a Bash moved to the background is never held)");
});

test("stuck 7: a delivered report wins over a later hand-set 'queued'; a row already stored that way shows Done", () => {
  const t0 = (T += 10 * H), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "q1", agentType: "general-purpose"}, t0);
  agentsSweep(b, t0 + 2 * MIN);
  agentsAuto(b, {event: "handback", agentId: "q1", phase: "post", text: "report"}, t0 + 3 * MIN);
  agentsApply(b, {id: "q1", event: "upsert", state: "queued"}, t0 + 4 * MIN);
  const a = served(b, "q1", t0 + 5 * MIN);
  assert.deepEqual([a.state, a.show.group, a.show.kind], ["done", "finished", "done"]);
  // a second Mac's row (queued after its report, from before this rule)
  const c = box();
  c.agents.push({id: "q2", auto: true, label: "Restructure", state: "queued", stateBy: "hand", hb: "post", startedAt: t0, lastAt: t0 + MIN, stateAt: t0 + MIN, act: {text: "Finished: report delivered", at: t0 + MIN}, messages: [], brief: "", rev: 1});
  c.last = 1;
  const q = served(c, "q2", t0 + 2 * MIN);
  assert.deepEqual([q.state, q.show.group], ["done", "finished"]);
  assert.doesNotMatch(q.show.line, /Not started/);
});

test("stuck 8: a live job labelled 'Background command' or after a nameless file gets a label from its command; a wait on another job takes that job's label", () => {
  const t0 = (T += 10 * H), b = box();
  const T2 = DIR;
  job(b, "bv0nwbnyq", t0, {label: "Background command", auto: true, cmd: "for i in $(seq 1 30); do r=$(glab api \"x/merge_requests/69\" | python3 -c \"print(d['head_pipeline'])\"); sleep 60; done"});
  job(b, "b4mqb8ywz", t0, {label: "Waiting for bv0nwbnyq.output", auto: true, cmd: "until tail -1 " + T2 + "/bv0nwbnyq.output | grep -qE \"(success|failed) adada9a1\"; do sleep 20; done"});
  job(b, "bnone", t0, {label: "Background command", auto: true});
  const at = id => served(b, id, t0 + 2 * MIN).label;
  assert.equal(at("bv0nwbnyq"), "Waiting for GitLab CI");
  assert.equal(at("b4mqb8ywz"), "Waiting for GitLab CI", "the job it waits on, by its output file");
  assert.equal(at("bnone"), "Shell job", "no command: never 'Background command'");
  // a Stop list entry with no command never turns a good label into "Shell job"
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bv0nwbnyq", type: "shell", status: "running", label: "Shell job", auto: true}]}, t0 + 2 * MIN + 1000);
  assert.equal(served(b, "bv0nwbnyq", t0 + 2 * MIN + 2000).label, "Waiting for GitLab CI");
  // a "description" that says nothing is not kept as one
  job(b, "bdesc", t0, {label: "Waiting for x9k2m4p7q1.output", cmd: "until [ -s /Users/x/dev/o/repo/proof.log ]; do sleep 5; done"});
  assert.equal(served(b, "bdesc", t0 + 2 * MIN).label, "Waiting for proof.log (repo)");
  // the hook's next copy of the old label never flips it back
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "b4mqb8ywz", type: "shell", status: "running", label: "Waiting for another job", auto: true, cmd: "until tail -1 " + T2 + "/bv0nwbnyq.output | grep -q x; do sleep 20; done"}]}, t0 + 3 * MIN);
  assert.equal(served(b, "b4mqb8ywz", t0 + 3 * MIN).label, "Waiting for GitLab CI");
});

test("stuck 9: a wait on a task output file whose job is not here takes its agent's label; 'This is wrong' closes a live job row", async () => {
  const {agentsWrongClose} = await import("../bridge/agents.mjs");
  const t0 = (T += 10 * H), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "fx", agentType: "general-purpose"}, t0);
  find(b, "fx").label = "Fix !69's CI build break";
  job(b, "wz", t0, {agentId: "fx", label: "Waiting for another job", auto: true, cmd: "until [ -s " + DIR + "/gone123.output ]; do sleep 5; done"});
  assert.equal(served(b, "wz", t0 + 2 * MIN).label, "Waiting for: Fix !69's CI build break");
  assert.equal(agentsWrongClose(b, find(b, "wz"), t0 + 3 * MIN), true);
  assert.deepEqual([find(b, "wz").state, find(b, "wz").ended], ["stopped", "closed by you"]);
});
