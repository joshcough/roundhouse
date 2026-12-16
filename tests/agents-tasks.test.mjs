// tests/agents-tasks.test.mjs — background work as rows (the Work panel, docs/plans/2026-12-11-session-bg-tasks.md):
// bridge/agents.mjs task / tasks events, the output tail (agentsTasksPoll inside agentsSweep), staleness, what is served.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, symlinkSync, utimesSync, realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsAuto, agentsSweep, agentsView, agentsRequest, agentsDupHint, taskTail, taskOutOk, AGENT_YOUNG_MS, AGENT_TASK_STALE_MS, AGENT_TASK_GONE_MS, AGENT_TASKS_MAX} from "../bridge/agents.mjs";

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-tasks-")));
process.env.BRIDGE_TASKS_BASE = BASE;
const DIR = path.join(BASE, "-proj", "s1", "tasks");
mkdirSync(DIR, {recursive: true});
const outOf = id => path.join(DIR, id + ".output");
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const MIN = 60 * 1000;
let T = 50_000_000; // each test its own clock (the poll's per-row clock lives in the module)
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id);
const listed = (b, now) => { agentsSweep(b, now); return agentsView(b, 0, now).agents; };
const task = (id, over = {}) => ({event: "task", session: "s1", taskId: id, type: "shell", label: "Dry run: " + id, ...over});

test("task 1: a main-session background Bash is a row of its own: worker job, young for 60 s, then listed with its output's last lines; never served its path", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  writeFileSync(outOf("bt1"), "\u001b[32mstarting\u001b[0m\nrow 1\nrow 2\r50%\r100%\n");
  agentsAuto(b, task("bt1", {out: outOf("bt1")}), t0);
  assert.deepEqual(listed(b, t0 + 1000), [], "young");
  const [a] = listed(b, t0 + AGENT_YOUNG_MS + 1000);
  assert.deepEqual([a.id, a.label, a.worker, a.state, a.show.group, a.show.kind, a.show.tone], ["bt1", "Dry run: bt1", "job", "running", "working", "working", "green"]);
  assert.deepEqual(a.tail, ["starting", "row 1", "100%"], "ANSI gone, a carriage-return line keeps its last part");
  assert.match(a.show.line, /^Running in the background/);
  assert.equal(JSON.stringify(a).includes(BASE), false, "the output path is never served");
  assert.equal("task" in a || "session" in a, false);
});

test("task 2: the exit line ends it: 0 done, else failed with the code; a short job (ended inside its young time, 10 s by default) is never listed", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  writeFileSync(outOf("bt2"), "ok\n");
  writeFileSync(outOf("bt3"), "boom\n");
  agentsAuto(b, task("bt2", {out: outOf("bt2")}), t0);
  agentsAuto(b, task("bt3", {out: outOf("bt3")}), t0);
  agentsSweep(b, t0 + 2 * MIN); // listed (both running)
  appendFileSync(outOf("bt2"), "all good\n\n[exited with code 0]\n");
  appendFileSync(outOf("bt3"), "Error: no\n[exited with code 3]\n");
  const rows = listed(b, t0 + 3 * MIN);
  const two = rows.find(a => a.id === "bt2"), three = rows.find(a => a.id === "bt3");
  assert.deepEqual([two.state, two.exit, two.tail], ["done", 0, ["ok", "all good"]]);
  assert.deepEqual([three.state, three.exit, three.show.tone, three.show.line], ["failed", 3, "red", "Failed: exit code 3 · {when}"]);
  // short: started and done before the 10 s listing, found by a sweep 20 s in (its end is its output's last change)
  const t1 = t0 + 10 * MIN;
  writeFileSync(outOf("bt4"), "quick\n[exited with code 0]\n");
  utimesSync(outOf("bt4"), (t1 + 5000) / 1000, (t1 + 5000) / 1000); // seconds: its last change 5 s after the start
  agentsAuto(b, task("bt4", {out: outOf("bt4")}), t1);
  agentsSweep(b, t1 + 20000);
  assert.equal(listed(b, t1 + 2 * MIN).some(a => a.id === "bt4"), false, "a 5 s job never shows");
});

test("task 3: the Stop list makes unseen rows, ends listed ones (completed, failed, killed), and a row off the list once it has no new output for 10 min; capped ends nothing", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bl1", type: "shell", status: "running", label: "Cases"}, {id: "bl2", type: "monitor", status: "running", label: "watch deploy"}, {id: "bl3", status: "running"}, {id: "bl9", status: "completed", label: "old"}]}, t0);
  assert.deepEqual([find(b, "bl1").label, find(b, "bl2").task.type, find(b, "bl3").label, find(b, "bl9")], ["Cases", "monitor", "Shell job", undefined], "a task first seen finished is not news");
  agentsSweep(b, t0 + 2 * MIN);
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bl1", status: "completed"}, {id: "bl2", status: "killed"}]}, t0 + 3 * MIN);
  assert.deepEqual([find(b, "bl1").state, find(b, "bl2").state, find(b, "bl3").state], ["done", "stopped", "stopped"], "bl3 is off the list and has no output file: ended");
  assert.equal(find(b, "bl3").act.text, "No longer listed");
  // a row with output still being written stays until it goes still for 10 min
  writeFileSync(outOf("bl5"), "x\n");
  const t1 = t0 + 10 * MIN;
  agentsAuto(b, task("bl5", {out: outOf("bl5")}), t1);
  utimesSync(outOf("bl5"), new Date(t1 / 1000), new Date(t1 / 1000));
  agentsAuto(b, {event: "tasks", session: "s1", tasks: []}, t1 + MIN);
  assert.equal(find(b, "bl5").state, "running");
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [], capped: true}, t1 + MIN + AGENT_TASK_GONE_MS);
  assert.equal(find(b, "bl5").state, "running", "a capped list ends nothing");
  agentsAuto(b, {event: "tasks", session: "s1", tasks: []}, t1 + MIN + AGENT_TASK_GONE_MS);
  assert.equal(find(b, "bl5").state, "stopped");
  // a SubagentStop carries the same list, even for an agent the bridge does not know
  agentsAuto(b, {event: "stop", agentId: "agent-unknown", inFlight: [], session: "s1", tasks: [{id: "bl6", status: "running", label: "from a stop"}]}, t1 + 20 * MIN);
  assert.equal(find(b, "bl6").label, "from a stop");
  // another session's list never touches s1's rows
  agentsAuto(b, {event: "tasks", session: "s2", tasks: []}, t1 + 60 * MIN);
  assert.equal(find(b, "bl6").state, "running");
});

test("task 4: a subagent's task keeps its bg bookkeeping on the agent row and gets parent; never over an agent row, a finished row or another session's; the watcher is ignored for good", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, t0);
  agentsAuto(b, task("bs1", {agentId: "ag1"}), t0 + 1000);
  assert.deepEqual([find(b, "ag1").bg, find(b, "bs1").parent], [["bs1"], "ag1"]);
  assert.equal(agentsAuto(b, task("ag1"), t0 + 2000).changed, false, "an agent's id never becomes a task row");
  assert.equal(find(b, "ag1").task, undefined);
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bs1", status: "completed"}]}, t0 + 3000);
  agentsAuto(b, task("bs1"), t0 + 4000);
  assert.equal(find(b, "bs1").state, "done", "a finished id is never revived");
  assert.equal(agentsAuto(b, task("bs1", {session: "s2"}), t0 + 5000).agent, undefined);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bw1", ignore: true}, t0);
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bw1", status: "running", label: "watcher"}]}, t0 + 1000);
  assert.equal(find(b, "bw1"), undefined);
  assert.equal(agentsDupHint(b, "new-worker", "s1", t0 + 6000)?.id === "bs1", false, "a task row is never a --agent-start dup hint");
});

test("task 5: no sign of life for 6 h ends it; no quiet state for jobs; pause refused; session end stops them", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, task("bq1"), t0);
  agentsSweep(b, t0 + 2 * MIN);
  assert.equal(listed(b, t0 + 19 * MIN).find(a => a.id === "bq1").show.kind, "working");
  const q = listed(b, t0 + 40 * MIN).find(a => a.id === "bq1");
  assert.deepEqual([q.state, q.show.kind, q.show.group, q.quietAt], ["running", "stalled", "working", undefined], "no quiet state; 20 min with no output is stuck (to-do #405), grey under Working (to-do #1054)");
  assert.equal(q.show.line, "Quiet for {last} \u00b7 no output since it started");
  assert.equal(q.lastAt, t0, "{last} counts from its start");
  assert.throws(() => agentsRequest(b, "bq1", "pause", t0 + 41 * MIN), e => e.code === 409);
  agentsSweep(b, t0 + AGENT_TASK_STALE_MS + 1000);
  assert.deepEqual([find(b, "bq1").state, find(b, "bq1").act.text], ["stopped", "No sign of life for 6h"]);
  const s = agentsView(b, 0, t0 + AGENT_TASK_STALE_MS + 2000).agents.find(a => a.id === "bq1").show;
  assert.deepEqual([s.group, s.kind], ["finished", "stopped"], "never 'Waiting on its report'");
  agentsAuto(b, task("bq2"), t0 + 7 * 3600e3);
  agentsAuto(b, {event: "session-end", session: "s1", reason: "logout"}, t0 + 7 * 3600e3 + 1000);
  assert.equal(find(b, "bq2").state, "stopped");
});

test("task 6: the output file is read safely: only <base>/<project>/<session>/tasks/<id>.output, no links, 4 KB from the end, a gone file stops the row", () => {
  assert.equal(taskOutOk(outOf("bz1"), "bz1", "s1"), true);
  assert.equal(taskOutOk(outOf("bz1"), "other", "s1"), false, "another id");
  assert.equal(taskOutOk(outOf("bz1"), "bz1", "s2"), false, "another session");
  assert.equal(taskOutOk("/etc/passwd", "passwd", "s1"), false);
  assert.equal(taskOutOk(path.join(BASE, "-proj", "s1", "tasks", "..", "x.output"), "x", "s1"), false);
  const secret = path.join(mkdtempSync(path.join(tmpdir(), "nr-secret-")), "s.txt"); writeFileSync(secret, "secret\n");
  symlinkSync(secret, outOf("blink1"));
  assert.equal(taskTail(outOf("blink1")), null, "a link is refused (a subagent's .output links to its transcript)");
  writeFileSync(outOf("bbig1"), "first line that will be cut\n" + "y".repeat(10000) + "\nlast\n");
  const t = taskTail(outOf("bbig1"));
  assert.deepEqual([t.lines, t.exit], [["last"], null], "the cut first line is dropped");
  assert.deepEqual(taskTail(outOf("bnone")), {gone: true});
  const t0 = (T += 10 * 3600e3), b = box();
  writeFileSync(outOf("bgone"), "x\n");
  agentsAuto(b, task("bgone", {out: outOf("bgone")}), t0);
  agentsSweep(b, t0 + 2 * MIN);
  rmSync(outOf("bgone"));
  agentsSweep(b, t0 + 3 * MIN);
  assert.deepEqual([find(b, "bgone").state, find(b, "bgone").act.text], ["stopped", "Output gone"]);
});

test("task 7: jobs have their own cap (20 live) and never crowd out agents; every row says its worker", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  for (let i = 0; i < 15; i++) agentsAuto(b, task("bc" + i), t0);
  agentsSweep(b, t0 + 2 * MIN);
  for (let i = 15; i < 25; i++) agentsAuto(b, task("bc" + i), t0 + 2 * MIN);
  agentsAuto(b, {event: "start", session: "s1", agentId: "agc", agentType: "general-purpose"}, t0 + 2 * MIN);
  const rows = listed(b, t0 + 5 * MIN);
  assert.equal(rows.filter(a => a.worker === "job").length, AGENT_TASKS_MAX);
  assert.equal(rows.find(a => a.id === "agc").worker, "agent");
  agentsAuto(b, task("bwf", {type: "workflow", label: "nightly"}), t0 + 6 * MIN);
  b.young.find(a => a.id === "bwf").startedAt = 0; // listed now if there were room; it shows as unlisted instead
  assert.equal(agentsView(b, 0, t0).agents.some(a => a.id === "bwf"), false);
});

test("task 8 (code review): a job every Stop lists as running stays alive past 6 h; jobs never use up the agents' new rows; session end keeps the exit code", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, task("bk1"), t0);
  for (let h = 1; h <= 8; h++) agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bk1", status: "running"}]}, t0 + h * 3600e3);
  agentsSweep(b, t0 + 8 * 3600e3 + 1000);
  assert.equal(find(b, "bk1").state, "running");
  for (let i = 0; i < 20; i++) agentsAuto(b, task("bn" + i), t0 + 9 * 3600e3);
  agentsAuto(b, {event: "start", session: "s1", agentId: "agN", agentType: "general-purpose"}, t0 + 9 * 3600e3);
  assert.equal(find(b, "agN").state, "running", "a subagent still gets its row after 20 new jobs in a minute");
  writeFileSync(outOf("bse1"), "done\n[exited with code 2]\n");
  agentsAuto(b, task("bse1", {session: "s3", out: undefined}), t0 + 10 * 3600e3);
  const a = find(b, "bse1"); a.task.out = outOf("bse1"); // (s3's path would not pass taskOutOk; the end reads what the row holds)
  agentsAuto(b, {event: "session-end", session: "s3", reason: "logout"}, t0 + 10 * 3600e3 + 1000);
  assert.deepEqual([a.state, a.task.exit], ["failed", 2]);
});

test("task 9: a background job finishing never fires an agent-done notification (bridge/notify.mjs)", async () => {
  const {notifyChanges} = await import("../bridge/notify.mjs");
  const now = Date.now(), job = {id: "bjn1", state: "running", task: {type: "shell"}};
  const first = notifyChanges(null, [job, {id: "agn", state: "running"}], now);
  const r = notifyChanges(first.seen, [{...job, state: "failed", finishedAt: now}, {id: "agn", state: "done", finishedAt: now}], now);
  assert.deepEqual(r.fire.map(a => a.id), ["agn"]);
});

test("task 10: system and service flags (the hook's, else the label's words): served as `system: true` and worker service; a Workflow is never a service; never the command", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, task("bsy1", {label: "Run node", system: true, service: true}), t0);
  agentsAuto(b, task("bsy2", {label: "Start the MR changes poll"}), t0); // an older hook: the label decides
  agentsAuto(b, task("bsy3", {label: "Run python3", service: true}), t0);
  agentsAuto(b, task("bsy4", {label: "Run the tests"}), t0);
  agentsAuto(b, task("bsy5", {type: "monitor", label: "deploy finishes"}), t0);
  agentsAuto(b, task("bsy6", {type: "workflow", label: "watch-and-serve", service: true}), t0);
  agentsAuto(b, task("bsy7", {label: "Serve the docs site"}), t0);
  agentsAuto(b, task("bsy8", {type: "monitor", label: "app log", service: true}), t0); // the hook's flag (a tail -f)
  const rows = Object.fromEntries(listed(b, t0 + AGENT_YOUNG_MS + 1000).map(a => [a.id, [a.worker, !!a.system]]));
  assert.deepEqual(rows, {bsy1: ["service", true], bsy2: ["service", true], bsy3: ["service", false], bsy4: ["job", false], bsy5: ["job", false], bsy6: ["workflow", false], bsy7: ["service", false], bsy8: ["service", false]}, "to-do #958: a Monitor is a Service only when the hook or its label says so");
});

test("task 11: a service whose output file lives with no exit line is never ended by the 6 h staleness rule; its exit still ends it; a quiet one-off job still goes", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  writeFileSync(outOf("bsv1"), "listening on 8765\n");
  writeFileSync(outOf("bsv2"), "working\n");
  agentsAuto(b, task("bsv1", {label: "Run python3", service: true, out: outOf("bsv1")}), t0);
  agentsAuto(b, task("bsv2", {label: "Run make", out: outOf("bsv2")}), t0);
  utimesSync(outOf("bsv1"), new Date(t0 / 1000), new Date(t0 / 1000));
  utimesSync(outOf("bsv2"), new Date(t0 / 1000), new Date(t0 / 1000));
  agentsSweep(b, t0 + 2 * MIN);
  agentsSweep(b, t0 + AGENT_TASK_STALE_MS + 5 * MIN);
  assert.deepEqual([find(b, "bsv1").state, find(b, "bsv2").state], ["running", "stopped"]);
  appendFileSync(outOf("bsv1"), "[exited with code 0]\n");
  agentsSweep(b, t0 + AGENT_TASK_STALE_MS + 10 * MIN);
  assert.equal(find(b, "bsv1").state, "done");
});

test("task 12: a final [killed] / [stopped] / [timed out] / [exited with code N] line ends the row: stopped, stopped, failed, per code", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  const cases = [["bk1", "[killed]", "stopped"], ["bk2", "[stopped]", "stopped"], ["bk3", "[timed out]", "failed"], ["bk4", "[exited with code 2]", "failed"]];
  for (const [id] of cases) { writeFileSync(outOf(id), "working\n"); agentsAuto(b, task(id, {out: outOf(id)}), t0); }
  agentsSweep(b, t0 + 2 * MIN);
  for (const [id, marker] of cases) appendFileSync(outOf(id), marker + "\n");
  agentsSweep(b, t0 + 3 * MIN);
  for (const [id, , state] of cases) { const a = find(b, id); assert.equal(a.state, state, id); assert.equal(a.task.tail.includes("[killed]") || a.task.tail.some(l => /^\[(stopped|timed out)\]$/.test(l)), false, "marker is not in the tail"); }
});

test("task 13: a service row from before the rule gets the Service tag from its label on the next sweep", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, task("bpt1", {label: "Run throwaway dev bridge on port 24561"}), t0);
  agentsSweep(b, t0 + 2 * MIN);
  assert.equal(find(b, "bpt1").task.service, true);
});

test("task labels and command (the Work filter): the command is served masked again, an old 'Run gh' label gives way to a better one, a described one never; who started it is a word, never the session id", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "task", session: "s1", taskId: "bw9", ignore: true}, t0); // s1 runs the watcher: the main session
  agentsAuto(b, task("bci1", {label: "Run gh", cmd: "GH_TOKEN=ghp_abcdefghijklmnopqrstu gh run watch 42"}), t0);
  delete find(b, "bci1").task.named; // a row from before the hook said `auto`: no marker either way
  agentsAuto(b, task("bci2", {session: "s2", label: "Run the CI check", cmd: "gh run list"}), t0);
  const [a1, a2] = ["bci1", "bci2"].map(id => listed(b, t0 + AGENT_YOUNG_MS + 1000).find(a => a.id === id));
  assert.equal(a1.cmd, "GH_TOKEN=••• gh run watch 42", "masked on receipt too");
  assert.deepEqual([a1.by, a2.by], ["main", "session"]);
  assert.equal(JSON.stringify([a1, a2]).includes("s2"), false, "never the session id");
  const t1 = t0 + AGENT_YOUNG_MS + 2000;
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bci1", type: "shell", status: "running", label: "Waiting for GitHub CI", auto: true, cmd: "gh run watch 42"}]}, t1);
  agentsAuto(b, {event: "tasks", session: "s2", tasks: [{id: "bci2", type: "shell", status: "running", label: "Checking GitHub CI"}]}, t1);
  const rows = listed(b, t1 + 1000);
  assert.equal(rows.find(a => a.id === "bci1").label, "Waiting for GitHub CI", "a made-up label gives way");
  assert.equal(rows.find(a => a.id === "bci2").label, "Run the CI check", "a description stays");
  assert.equal(rows.find(a => a.id === "bci1").cmd, "gh run watch 42");
});

test("task labels: a description that looks made up (\"Run tests\") is never replaced; a row the hook marked auto takes a better label; the main session is remembered once seen", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, task("bd1", {label: "Run tests"}), t0);
  agentsAuto(b, task("bd2", {label: "Run gh", auto: true}), t0);
  agentsAuto(b, task("bd3", {label: "Checking GitHub CI", auto: true}), t0);
  const t1 = t0 + AGENT_YOUNG_MS + 2000;
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bd1", type: "shell", status: "running", label: "Running tests", auto: true}, {id: "bd2", type: "shell", status: "running", label: "Waiting for GitHub CI", auto: true}, {id: "bd3", type: "shell", status: "running", label: "Poll CI until green"}]}, t1);
  agentsAuto(b, {event: "task", session: "s1", taskId: "bw7", ignore: true}, t1);
  const rows = listed(b, t1 + 1000), by = id => rows.find(a => a.id === id);
  assert.deepEqual(["bd1", "bd2", "bd3"].map(id => by(id).label), ["Run tests", "Waiting for GitHub CI", "Poll CI until green"]);
  assert.equal(b.mainSession, "s1");
  b.taskIgnore = [];
  assert.equal(agentsView(b, 0, t1 + 2000).agents.find(a => a.id === "bd1").by, "main", "kept past the ignore list's cap");
});

test("task labels: a \"description\" that is only the command's text is none: a live row takes a plain label at its next update, a new one at once", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  const cmd = "cd /home/me/dev/me/roundhouse-wt/cistop; (time npm test) > /private/tmp/x/cistop-full2.log 2>&1; tail -3 /private/tmp/x/cistop-full2.log";
  agentsAuto(b, task("bct1", {label: cmd.slice(0, 80), cmd}), t0); // what the user saw: the description was the command, cut at 80
  assert.equal(find(b, "bct1").label, "Running tests (roundhouse · cistop)", "a new row: relabelled on receipt");
  agentsAuto(b, task("bct2", {label: "Run the CI check", cmd: "gh run list"}), t0);
  // a live row from before this check: named, its label the command's text
  agentsAuto(b, task("bct3", {label: "Commit and ship", cmd}), t0);
  Object.assign(find(b, "bct3"), {label: cmd.slice(0, 80)});
  const t1 = t0 + AGENT_YOUNG_MS + 2000;
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bct3", type: "shell", status: "running", label: cmd.slice(0, 80), cmd}, {id: "bct2", type: "shell", status: "running", label: "Checking GitHub CI", auto: true, cmd: "gh run list"}]}, t1);
  const rows = listed(b, t1 + 1000), by = id => rows.find(a => a.id === id);
  assert.equal(by("bct3").label, "Running tests (roundhouse · cistop)", "a live row: relabelled at its next update");
  assert.equal(by("bct2").label, "Run the CI check", "a real description stays");
  agentsAuto(b, {event: "tasks", session: "s1", tasks: [{id: "bct3", type: "shell", status: "running", label: "Waiting for something better", auto: true, cmd}]}, t1 + 2000);
  assert.equal(listed(b, t1 + 3000).find(a => a.id === "bct3").label, "Waiting for something better", "and it stays made up: a later label replaces it");
});

test("task labels: a subagent's job is served its parent (the board's Started by), with no `by`", () => {
  const t0 = (T += 10 * 3600e3), b = box();
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tu-p1", description: "Fable review", agentType: "general-purpose"}, t0);
  agentsAuto(b, {event: "start", session: "s1", agentId: "agent-p1", agentType: "general-purpose"}, t0);
  agentsAuto(b, task("bpj1", {agentId: "agent-p1", label: "Running tests", cmd: "npm test"}), t0 + 1000);
  const a = listed(b, t0 + AGENT_YOUNG_MS + 5000).find(x => x.id === "bpj1");
  assert.equal(a.parent, "agent-p1");
  assert.equal("by" in a, false);
});
