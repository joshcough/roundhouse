// tests/agents-reconcile.test.mjs — the Work reconcile (docs/plans/2026-12-11-work-reconcile.md): live automatic rows
// checked against the machine (a job's output file held open or not, a session's Claude Code pid alive or not), the
// reason stored and shown, and the board's "This is wrong" helpers.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync, realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsAuto, agentsApply, agentsSweep, agentsView, agentsReconcile, agentsReconcileNeeds, agentsWrongDetail, agentsWrongClose, AGENT_TASK_STALE_MS} from "../bridge/agents.mjs";

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-recon-")));
process.env.BRIDGE_TASKS_BASE = BASE;
const DIR = path.join(BASE, "-proj", "s1", "tasks");
mkdirSync(DIR, {recursive: true});
const outOf = id => path.join(DIR, id + ".output");
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const MIN = 60 * 1000;
let T = 90_000_000;
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id);
const served = (b, id, now) => agentsView(b, 0, now).agents.find(a => a.id === id);
const job = (b, id, now, over = {}) => { writeFileSync(outOf(id), "working\n"); agentsAuto(b, {event: "task", session: "s1", taskId: id, type: "shell", label: "Run " + id, out: outOf(id), pid: 4242, pidSession: "s1", ...over}, now); };
const facts = (held, alive) => ({held: o => typeof held === "function" ? held(o) : held, sessionAlive: s => typeof alive === "function" ? alive(s) : alive});

test("reconcile 1: a job whose output a process still holds stays running; once nobody holds it (two passes in a row) it ends 'process gone', shown on the finished line", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "r1", t0);
  agentsSweep(b, t0 + 2 * MIN); // listed
  assert.deepEqual(agentsReconcile(b, facts(true, true), t0 + 3 * MIN).ended, []);
  assert.equal(find(b, "r1").task.held, true, "a writer was seen");
  assert.deepEqual(agentsReconcile(b, facts(false, true), t0 + 4 * MIN).ended, [], "one miss is not enough");
  assert.equal(find(b, "r1").state, "running");
  assert.deepEqual(agentsReconcile(b, facts(true, true), t0 + 5 * MIN).ended, [], "held again: the miss count resets");
  agentsReconcile(b, facts(false, true), t0 + 6 * MIN);
  const r = agentsReconcile(b, facts(false, true), t0 + 7 * MIN);
  assert.deepEqual(r.ended, [{id: "r1", why: "process gone"}]);
  const a = served(b, "r1", t0 + 7 * MIN);
  assert.deepEqual([a.state, a.ended, a.show.group], ["stopped", "process gone", "finished"]);
  assert.equal(a.show.line, "Stopped · ended: process gone · {when}");
  assert.equal("rc" in a, false, "the miss count is never served");
});

test("reconcile 2: the output's own last line wins over the inference ([exited with code 0] = done, no reason); [killed] says so", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "r2", t0); job(b, "r3", t0);
  agentsSweep(b, t0 + 2 * MIN);
  appendFileSync(outOf("r2"), "[exited with code 0]\n");
  agentsReconcile(b, facts(o => o === outOf("r2") ? true : null, true), t0 + 2 * MIN + 1000); // a writer seen first
  const h = o => o === outOf("r2") ? false : null;
  agentsReconcile(b, facts(h, true), t0 + 3 * MIN);
  agentsReconcile(b, facts(h, true), t0 + 4 * MIN);
  const two = served(b, "r2", t0 + 4 * MIN);
  assert.deepEqual([two.state, two.ended, two.exit], ["done", undefined, 0]);
  appendFileSync(outOf("r3"), "[killed]\n");
  agentsSweep(b, t0 + 5 * MIN); // the output poll ends it
  const three = served(b, "r3", t0 + 5 * MIN);
  assert.deepEqual([three.state, three.ended], ["stopped", "output says killed"]);
  assert.equal(three.show.line, "Stopped · ended: output says killed · {when}");
});

test("reconcile 3: a session whose Claude Code process is gone: its agent rows and jobs end 'session closed'; a job with a live writer (a Service) stays", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose", pid: 4242, pidSession: "s1"}, t0);
  job(b, "r4", t0, {type: "monitor"});
  job(b, "svc1", t0, {label: "dev server on port 24555"});
  agentsSweep(b, t0 + 2 * MIN);
  assert.deepEqual(agentsReconcileNeeds(b).pids, {s1: 4242}, "the pid the hook confirmed");
  assert.deepEqual(agentsReconcileNeeds(b).outs.sort(), [outOf("r4"), outOf("svc1")].sort());
  const held = o => o === outOf("svc1"); // r4 (a Monitor, no writer ever seen): held by nobody, so only its session ends it
  agentsReconcile(b, facts(held, false), t0 + 3 * MIN);
  const r = agentsReconcile(b, facts(held, false), t0 + 4 * MIN);
  assert.deepEqual(r.ended.map(e => e.id + ":" + e.why).sort(), ["ag1:session closed", "r4:session closed"]);
  const ag = served(b, "ag1", t0 + 4 * MIN);
  assert.deepEqual([ag.state, ag.ended, ag.show.group, ag.show.kind], ["stopped", "session closed", "finished", "stopped"], "not 'Waiting on its report'");
  assert.equal(ag.show.line, "Stopped · ended: session closed · {when}");
  assert.equal(served(b, "svc1", t0 + 4 * MIN).state, "running", "a writer still holds the Service's output");
  // a late event from that agent (the session was alive after all) revives it and drops the reason
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "Read x"}, t0 + 5 * MIN);
  assert.deepEqual([find(b, "ag1").state, find(b, "ag1").ended], ["running", undefined]);
  // a late normal finish after a reconcile end keeps no stale reason (code review 2)
  agentsReconcile(b, facts(held, false), t0 + 7 * MIN); agentsReconcile(b, facts(held, false), t0 + 8 * MIN);
  assert.equal(find(b, "ag1").ended, "session closed");
  agentsAuto(b, {event: "handback", agentId: "ag1", phase: "post", text: "done"}, t0 + 9 * MIN);
  assert.deepEqual([find(b, "ag1").state, find(b, "ag1").ended], ["done", undefined]);
});

test("reconcile 4: unknown ends nothing (lsof failed, no pid known), and a young row is never touched", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "r5", t0, {pid: undefined, pidSession: undefined});
  agentsSweep(b, t0 + 2 * MIN);
  for (let i = 3; i < 8; i++) agentsReconcile(b, facts(null, null), t0 + i * MIN);
  assert.equal(find(b, "r5").state, "running");
  job(b, "r6", t0 + 10 * MIN);
  agentsReconcile(b, facts(false, false), t0 + 10 * MIN + 5000);
  agentsReconcile(b, facts(false, false), t0 + 10 * MIN + 20000);
  assert.equal(find(b, "r6").state, "running", "under 60 s old");
});

test("reconcile 5: lsof unavailable: a job ends 'process gone' only when its output is 15 min old AND its session is gone", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "r7", t0);
  agentsSweep(b, t0 + 2 * MIN);
  utimesSync(outOf("r7"), (t0 + MIN) / 1000, (t0 + MIN) / 1000);
  agentsReconcile(b, facts(null, true), t0 + 30 * MIN); agentsReconcile(b, facts(null, true), t0 + 31 * MIN);
  assert.equal(find(b, "r7").state, "running", "session alive");
  agentsReconcile(b, facts(null, false), t0 + 32 * MIN);
  const r = agentsReconcile(b, facts(null, false), t0 + 33 * MIN);
  assert.deepEqual(r.ended, [{id: "r7", why: "process gone"}]);
});

test("reconcile 6: a quiet Service whose writer lives stays running past 6 h and past its session", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "svc2", t0, {label: "watcher", service: true});
  agentsSweep(b, t0 + 2 * MIN);
  utimesSync(outOf("svc2"), t0 / 1000, t0 / 1000);
  const late = t0 + AGENT_TASK_STALE_MS + 10 * MIN;
  agentsSweep(b, late);
  agentsReconcile(b, facts(true, false), late); agentsReconcile(b, facts(true, false), late + MIN);
  const s = served(b, "svc2", late + MIN);
  assert.deepEqual([s.state, s.worker], ["running", "service"]);
});

test("reconcile 7: the other end paths store their reason (session-end event, 6 h, output gone); a normal finish stores none", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "start", session: "s9", agentId: "ag9", agentType: "general-purpose"}, t0);
  agentsSweep(b, t0 + 2 * MIN);
  agentsAuto(b, {event: "session-end", session: "s9", reason: "logout"}, t0 + 3 * MIN);
  assert.equal(find(b, "ag9").ended, "session closed");
  agentsAuto(b, {event: "task", session: "s1", taskId: "r8", type: "shell", label: "x"}, t0); // no output file
  agentsSweep(b, t0 + 2 * MIN);
  agentsSweep(b, t0 + AGENT_TASK_STALE_MS + 3 * MIN);
  assert.equal(find(b, "r8").ended, "no sign of life for 6h");
  agentsAuto(b, {event: "start", session: "s1", agentId: "ag10", agentType: "general-purpose"}, t0);
  agentsAuto(b, {event: "handback", agentId: "ag10", phase: "post", text: "done"}, t0 + MIN);
  assert.equal(find(b, "ag10").ended, undefined);
});

test("reconcile 8: the hook's pid is kept per session (store-only, capped, never served); an event with only a new pid is saved quietly", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "ag11", agentType: "general-purpose", pid: 777, pidSession: "s1"}, t0);
  assert.deepEqual(b.sessions.s1.pid, 777);
  const r = agentsAuto(b, {event: "tasks", session: "s1", tasks: [], pid: 778, pidSession: "s1"}, t0 + 1000);
  assert.equal(r.changed, true, "a new pid is worth a save");
  assert.equal(b.sessions.s1.pid, 778);
  assert.equal(agentsAuto(b, {event: "tasks", session: "s1", tasks: [], pid: "x", pidSession: "../s"}, t0 + 2000).changed, false, "a bad pid is ignored");
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [], pid: 0, pidSession: "s1"}, t0 + 2500);
  assert.equal(b.sessions.s1, undefined, "pid 0: the session runs where the hook could not confirm it; the old pid is forgotten (code review 1)");
  agentsSweep(b, t0 + 2 * MIN);
  assert.equal(JSON.stringify(agentsView(b, 0, t0 + 2 * MIN)).includes("778"), false);
  for (let i = 0; i < 60; i++) agentsAuto(b, {event: "tasks", session: "z" + i, tasks: [], pid: 1000 + i, pidSession: "z" + i}, t0 + 3000 + i);
  assert.equal(Object.keys(b.sessions).length, 50);
});

test("wrong 1: the to-do detail carries only non-sensitive fields; closing a live row stops it for good ('closed by you'), a finished one is left", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  writeFileSync(outOf("w1"), "SECRET-OUTPUT\n");
  agentsAuto(b, {event: "task", session: "s1", taskId: "w1", type: "shell", label: "Run w1", out: outOf("w1")}, t0);
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tu1", description: "Fix it", prompt: "SECRET-BRIEF", agentType: "general-purpose"}, t0);
  agentsAuto(b, {event: "start", session: "s1", agentId: "w2", agentType: "general-purpose"}, t0);
  agentsSweep(b, t0 + 2 * MIN);
  const a = find(b, "w1"), d = agentsWrongDetail(a, t0 + 2 * MIN);
  assert.match(d, /Row: w1/); assert.match(d, /Tag: job/); assert.match(d, /State: running/);
  for (const bad of ["SECRET", BASE, "s1"]) assert.equal(d.includes(bad), false, bad + " is not in the detail");
  assert.equal(agentsWrongDetail(find(b, "w2"), t0).includes("SECRET-BRIEF"), false);
  assert.equal(agentsWrongClose(b, a, t0 + 3 * MIN), true);
  assert.deepEqual([a.state, a.ended], ["stopped", "closed by you"]);
  assert.equal(served(b, "w1", t0 + 3 * MIN).show.line, "Stopped · ended: closed by you · {when}");
  const ag = find(b, "w2");
  agentsWrongClose(b, ag, t0 + 3 * MIN);
  agentsAuto(b, {event: "activity", agentId: "w2", what: "Read y"}, t0 + 4 * MIN);
  assert.equal(ag.state, "stopped", "a late event does not revive a row he closed");
  assert.equal(agentsWrongClose(b, ag, t0 + 5 * MIN), false, "already finished");
});

test("reconcile 9 (review F2): lsof unknown and the session gone, but the output was written just now: the job stays", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "r9", t0);
  agentsSweep(b, t0 + 2 * MIN);
  writeFileSync(outOf("r9"), "still going\n");
  utimesSync(outOf("r9"), (t0 + 3 * MIN) / 1000, (t0 + 3 * MIN) / 1000);
  agentsReconcile(b, facts(null, false), t0 + 4 * MIN); agentsReconcile(b, facts(null, false), t0 + 5 * MIN);
  assert.equal(find(b, "r9").state, "running");
});

test("reconcile 10 (review F3): a quiet job (not a Service) the reconcile just saw held is not ended by the 6 h rule", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "r10", t0);
  agentsSweep(b, t0 + 2 * MIN);
  utimesSync(outOf("r10"), t0 / 1000, t0 / 1000);
  const late = t0 + AGENT_TASK_STALE_MS + 10 * MIN;
  agentsReconcile(b, facts(true, true), late);
  agentsSweep(b, late + 1000);
  assert.equal(find(b, "r10").state, "running");
  agentsSweep(b, late + 10 * MIN);
  assert.equal(find(b, "r10").ended, "no sign of life for 6h", "unseen for 10 min: the 6 h rule applies again");
});

test("reconcile 11: a job whose output no process was ever seen holding (Claude Code writes it itself) is not ended 'process gone'", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  job(b, "r11", t0);
  agentsSweep(b, t0 + 2 * MIN);
  for (let i = 3; i < 8; i++) agentsReconcile(b, facts(false, true), t0 + i * MIN);
  assert.equal(find(b, "r11").state, "running");
});

// Helpers (sub-agents of a worker) whose parent finished: the user's 4.5 h "quiet" card (2026-12-11).
const helper = (b, id, parent, now) => {
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tu-" + id, agentType: "general-purpose", description: "Help " + id, parent}, now);
  agentsAuto(b, {event: "start", session: "s1", agentId: id, agentType: "general-purpose"}, now);
};
const worker = (b, id, now) => agentsAuto(b, {event: "start", session: "s1", agentId: id, agentType: "worker"}, now);
const handBack = (b, id, now) => agentsAuto(b, {event: "handback", agentId: id, phase: "post", text: "done"}, now);

test("reconcile 12: a helper whose parent handed back and that went quiet ends 'parent finished', its duration its own", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  worker(b, "w12", t0); helper(b, "h12", "w12", t0 + MIN);
  agentsAuto(b, {event: "activity", agentId: "h12", what: "Read a file"}, t0 + 5 * MIN);
  handBack(b, "w12", t0 + 10 * MIN);
  agentsSweep(b, t0 + 12 * MIN);
  for (let i = 13; i < 20; i++) agentsReconcile(b, facts(null, true), t0 + i * MIN);
  assert.equal(find(b, "h12").state, "running", "not quiet yet: stays");
  agentsSweep(b, t0 + 40 * MIN); // quiet now
  agentsReconcile(b, facts(null, true), t0 + 41 * MIN);
  const r = agentsReconcile(b, facts(null, true), t0 + 42 * MIN);
  assert.deepEqual(r.ended, [{id: "h12", why: "parent finished"}]);
  const a = served(b, "h12", t0 + 42 * MIN);
  assert.deepEqual([a.state, a.ended, a.show.group, a.show.kind], ["stopped", "parent finished", "finished", "stopped"], "not 'Waiting on its report'");
  assert.equal(a.show.line, "Stopped · ended: parent finished · {when}");
  assert.equal(a.endedAt, t0 + 5 * MIN, "ended at its last sign of life");
  assert.equal(a.finishedAt, t0 + 42 * MIN);
  agentsAuto(b, {event: "activity", agentId: "h12", what: "Still here"}, t0 + 43 * MIN);
  assert.deepEqual([find(b, "h12").state, find(b, "h12").ended], ["running", undefined], "a late sign of life revives it");
});

test("reconcile 13: a quiet helper whose parent is live stays (just quiet), however long", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  worker(b, "w13", t0); helper(b, "h13", "w13", t0 + MIN);
  agentsSweep(b, t0 + 2 * MIN);
  const late = t0 + 5 * 3600e3;
  agentsSweep(b, late);
  for (let i = 0; i < 4; i++) agentsReconcile(b, facts(null, true), late + i * MIN);
  const a = served(b, "h13", late + 4 * MIN);
  assert.deepEqual([a.state, a.show.kind], ["running", "quiet"]);
});

test("reconcile 14: a helper that showed life after its parent finished ends only after 2 h quiet ('no sign of life')", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  worker(b, "w14", t0); helper(b, "h14", "w14", t0 + MIN);
  handBack(b, "w14", t0 + 3 * MIN);
  agentsAuto(b, {event: "activity", agentId: "h14", what: "Still working"}, t0 + 10 * MIN);
  agentsSweep(b, t0 + 11 * MIN); // listed
  agentsSweep(b, t0 + 50 * MIN); // quiet
  for (let i = 0; i < 3; i++) agentsReconcile(b, facts(null, true), t0 + (51 + i) * MIN);
  assert.equal(find(b, "h14").state, "running", "life after the parent: under 2 h quiet stays");
  agentsReconcile(b, facts(null, true), t0 + 131 * MIN);
  const r = agentsReconcile(b, facts(null, true), t0 + 132 * MIN);
  assert.deepEqual(r.ended, [{id: "h14", why: "no sign of life"}]);
  assert.equal(served(b, "h14", t0 + 132 * MIN).show.line, "Stopped · ended: no sign of life · {when}");
});

test("reconcile 15: a quiet helper with a live helper of its own is not ended; a job row's parent rule never applies", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  worker(b, "w15", t0); helper(b, "h15", "w15", t0 + MIN); helper(b, "g15", "h15", t0 + 2 * MIN);
  handBack(b, "w15", t0 + 3 * MIN);
  agentsSweep(b, t0 + 5 * MIN); // listed
  agentsAuto(b, {event: "activity", agentId: "g15", what: "Busy"}, t0 + 39 * MIN);
  agentsSweep(b, t0 + 40 * MIN);
  assert.ok(find(b, "h15").quietAt, "the helper itself is quiet");
  for (let i = 0; i < 3; i++) agentsReconcile(b, facts(null, true), t0 + (41 + i) * MIN);
  assert.equal(find(b, "h15").state, "running", "its own helper still runs");
});

test("served stepAt: the hand-set status carries when it was said; an automatic step does not", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  worker(b, "w16", t0);
  agentsSweep(b, t0 + 2 * MIN);
  assert.equal(served(b, "w16", t0 + 2 * MIN).stepAt, undefined);
  agentsApply(b, {id: "w16", event: "status", text: "On the last thing"}, t0 + 3 * MIN);
  const a = served(b, "w16", t0 + 4 * MIN);
  assert.deepEqual([a.status, a.stepAt], ["On the last thing", t0 + 3 * MIN]);
});

test("reconcile 16 (code review): a late hand-back after a 'parent finished' end takes its real end; a helper whose parent row is gone ends only after 2 h quiet", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  worker(b, "w17", t0); helper(b, "h17", "w17", t0 + MIN);
  handBack(b, "w17", t0 + 3 * MIN);
  agentsSweep(b, t0 + 5 * MIN); agentsSweep(b, t0 + 40 * MIN);
  agentsReconcile(b, facts(null, true), t0 + 41 * MIN); agentsReconcile(b, facts(null, true), t0 + 42 * MIN);
  assert.equal(find(b, "h17").endedAt, t0 + MIN);
  handBack(b, "h17", t0 + 50 * MIN);
  assert.deepEqual([find(b, "h17").state, find(b, "h17").endedAt], ["done", t0 + 50 * MIN]);
  helper(b, "h18", "nobody", t0 + 60 * MIN);
  agentsSweep(b, t0 + 62 * MIN); agentsSweep(b, t0 + 100 * MIN);
  agentsReconcile(b, facts(null, true), t0 + 101 * MIN); agentsReconcile(b, facts(null, true), t0 + 102 * MIN);
  assert.equal(find(b, "h18").state, "running", "under 2 h quiet");
  agentsReconcile(b, facts(null, true), t0 + 181 * MIN);
  assert.deepEqual(agentsReconcile(b, facts(null, true), t0 + 182 * MIN).ended, [{id: "h18", why: "no sign of life"}]);
});
