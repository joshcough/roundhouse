// tests/no-idle.test.mjs — #1421: the coordinator sat idle 2 h 25 min with a free slot while ready work waited, and three
// dead rows sat in Now for hours. (1) Ready work wakes it: QUEUE READY names the ready stories too, wakes the classic
// watcher, and fires once per idle stretch; the Stop hook refuses a turn's end with no worker while work waits, once per
// list. (2) Dead rows end themselves: the Work check ends a row whose process is gone or that waits on something ended,
// and an agent whose transcript ends in an interruption is ended by the reconcile.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run} from "./helpers/hook-runner.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {OWNER_ONLY_AC, storyWorkable, queueReadyStories, queueReadyRows, queueText, queueStill, queueStep, queueSig, queueWorkers} from "../bridge/queue.mjs";
import {wakes} from "../tools/ear-core.mjs";
import {workCheckEnd} from "../bridge/workcheck.mjs";
import {agentsAuto, agentsReconcile, agentTranscriptEnd, AGENT_QUIET_MS} from "../bridge/agents.mjs";

const MIN = 60e3, H = 60 * MIN;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ac = (text, done = false) => ({id: null, text, done, dropped: false});
const story = (ref, criteria, over = {}) => ({ref, title: "Story " + ref, open: true, trusted: true, state: "ready", on: [], criteria, ...over});

test("stories: a ready story with an open criterion Claude can meet is work; one whose open criteria need the owner is not", () => {
  for (const t of ["Tried on an iPhone: import two zips", "Checked on a real iPhone", "Each is proved once on the iPad over a real relay", "the owner has said yes to each video", "It is measured on one real Android phone", "Strum timing is measured on a device"])
    assert.ok(OWNER_ONLY_AC.test(t), t);
  assert.deepEqual(queueReadyStories([story("o/r#19", [ac("Sam has run the test list on the build")])], [/\bsam\b/i]), [], "his name (private-words.txt @owner) is his say-so");
  assert.equal(queueReadyStories([story("o/r#19", [ac("Sam has run the test list on the build")])]).length, 1, "no owner name known: plain work");
  for (const t of ["A PS1 song starts playing within 3 seconds of Play", "The merge gate passes against the user's own backup", "Captures stay byte-identical (capture-golden passes)"])
    assert.ok(!OWNER_ONLY_AC.test(t), t);
  const list = [
    story("o/r#29", [ac("A PS1 song starts within 3 s"), ac("Mute works", true)]),
    story("o/r#22", [ac("Capture runs in a worker", true), ac("Tried on an iPhone: import two zips")]),
    story("o/r#31", [ac("the owner has said yes to each video's list")]),
    story("o/r#30", [ac("The branch is merged to main")], {state: "blocked"}),
    story("o/r#32", [ac("Ship it")], {on: [{kind: "todo", id: 4}]}),
    story("o/r#33", [ac("Ship it", true), {id: null, text: "Dropped one", done: false, dropped: true}]),
  ];
  assert.deepEqual(queueReadyStories(list), [{ref: "o/r#29", title: "Story o/r#29"}]);
  assert.equal(storyWorkable(null), false);
});

test("stories: the (owner) marker and the TestFlight/App Store words make a criterion the owner's; a top story waiting on him hides none below (#1539)", () => {
  for (const t of ["Shown in TestFlight build 12", "The App Store listing is live", "Sound is checked on a device", "The notes read well (owner)", "Signed off (you)"])
    assert.ok(storyWorkable(story("o/r#1", [ac(t)])) === false, t);
  assert.ok(storyWorkable(story("o/r#1", [ac("Each row stores its owner field")])), "the word owner alone is not the marker");
  const list = [story("o/r#240", [ac("Built", true), ac("Tried on the iPhone")]), ...[1, 2, 3, 4, 5].map(n => story("o/r#" + n, [ac("Does part " + n)]))];
  const ready = queueReadyStories(list);
  assert.deepEqual(ready.map(s => s.ref), ["o/r#1", "o/r#2", "o/r#3", "o/r#4", "o/r#5"]);
  assert.match(queueText([], {free: 4, limit: 4}, ready), /^SLOTS FREE: 4 of 4; ready stories: o\/r#1 Story o\/r#1; o\/r#2 Story o\/r#2; o\/r#3 Story o\/r#3; o\/r#4 Story o\/r#4 \(\+1 more\); start one per free slot, top first\./, "as many as there are free slots");
  assert.match(queueText([], {free: 1, limit: 3}, ready), /o\/r#3 Story o\/r#3 \(\+2 more\)/, "never fewer than the top three");
});

test("to-dos: during an install hold, rows about installs wait; with no hold they are ready", () => {
  const rows = [{id: 1, kind: "for-claude", title: "Measure strum timing on the iPad when installs resume", created: 1, done: false},
    {id: 2, kind: "for-claude", title: "Fix the import", created: 2, done: false}];
  const hold = {id: 3, kind: "for-claude", title: "Hold: no device installs until 4 AM", created: 0, done: false};
  assert.deepEqual(queueReadyRows({todos: [...rows, hold]}).map(t => t.id), [2]);
  assert.deepEqual(queueReadyRows({todos: [...rows, {...hold, done: true}]}).map(t => t.id), [1, 2], "the hold is over");
});

test("the QUEUE READY line names ready stories after the to-dos; a stored line keeps its stories", () => {
  const ready = [{id: 7, title: "Fix it", priority: "high"}], st = [{ref: "o/r#29", title: "Stream PS1"}];
  assert.equal(queueText(ready, {free: 2, limit: 3}, st), "SLOTS FREE: 2 of 3; next ready: #7 Fix it (high); ready stories: o/r#29 Stream PS1; start one per free slot, top first. A hold stops installs only.");
  assert.equal(queueText([], {free: 1, limit: 3}, st), "SLOTS FREE: 1 of 3; ready stories: o/r#29 Stream PS1; start one per free slot, top first. A hold stops installs only.");
  assert.equal(queueStill({kind: "queueready", queue: [7], stories: st, slots: {free: 1, limit: 3}}, []), "SLOTS FREE: 1 of 3; ready stories: o/r#29 Stream PS1; start one per free slot, top first. A hold stops installs only.", "its to-do was started since: the stories stand");
  assert.equal(queueSig(ready, st), "#7,o/r#29");
});

test("queueStep idle: the coordinator idle 10 min with a free slot is told once per idle stretch; the same list waits QUEUE_REPEAT; a full house or an empty queue says nothing", () => {
  const st = {prev: null, idleSince: null, readySince: null, lastAt: 0};
  const at = (o) => queueStep(st, {running: 1, live: ["w"], limit: 3, ready: 2, remindMs: 99 * H, idleMs: 10 * MIN, repeatMs: 3 * H, sig: "a", ...o});
  assert.equal(at({now: 0, idleSince: null}), "", "working");
  assert.equal(at({now: 5 * MIN, idleSince: 0}), "", "idle 5 min");
  assert.equal(at({now: 10 * MIN, idleSince: 0}), "idle", "idle 10 min, a slot free, work ready");
  assert.equal(at({now: 30 * MIN, idleSince: 0}), "", "once per stretch");
  assert.equal(at({now: 50 * MIN, idleSince: 35 * MIN}), "", "a new stretch, the same list: not news");
  assert.equal(at({now: 50 * MIN, idleSince: 35 * MIN, sig: "b"}), "idle", "a new stretch with a new list");
  assert.equal(at({now: 3 * H + 51 * MIN, idleSince: 3 * H + 40 * MIN, sig: "b"}), "idle", "the same list again after QUEUE_REPEAT");
  assert.equal(at({now: 9 * H, idleSince: 8 * H, sig: "c", running: 3, live: ["w", "x", "y"]}), "", "no free slot");
  assert.equal(at({now: 10 * H, idleSince: 8 * H, sig: "", ready: 0}), "", "an empty queue costs nothing");
});

test("the classic watcher wakes on every notice but the pure FYIs", () => {
  for (const kind of ["queueready", "workcheck", "todoready", "stalled", "todoidle", "peer", "reaction", "qexpired", "grant", "answer", "agent", "report", "something-new"]) assert.equal(wakes({kind}), true, kind);
  for (const kind of ["fyi", "merge"]) assert.equal(wakes({kind}), false, kind);
  assert.equal(wakes({}), true, "his own words");
});

// ---- dead rows
const T0 = 500_000_000;
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id);
const jobRow = id => ({id, auto: true, label: "Wait " + id, model: "", state: "running", startedAt: T0, lastAt: T0, stateAt: T0, session: "s1", rev: 1, act: {text: "Running", at: T0}, task: {type: "shell", cmd: "until x; do sleep 5; done"}});
const agentRow = id => ({id, auto: true, label: "Agent " + id, model: "", state: "running", startedAt: T0, lastAt: T0, stateAt: T0, session: "s1", rev: 1, act: {text: "Running", at: T0}});

test("workCheckEnd: dead and ended-wait rows are ended with the reason; an idle agent whose transcript shows its run over is ended; deadline, hung and a live idle agent stay lines", () => {
  const b = box();
  b.agents.push(jobRow("j1"), jobRow("j2"), jobRow("j3"), agentRow("a1"), agentRow("a2"), agentRow("a3"));
  const rows = [
    {key: "j1", title: "waits on a file nothing writes any more (\"unit1.log\")", detail: "ended-wait"},
    {key: "j2", title: "its process is gone", detail: "dead"},
    {key: "j3", title: "still running 40 min, past its own 15 min limit", detail: "deadline"},
    {key: "a1", title: "has not moved since the last check (nothing for 541 min)", detail: "idle"},
    {key: "a2", title: "has not moved since the last check (nothing for 40 min)", detail: "idle"},
    {key: "a3", title: "has not moved since the last check (nothing for 40 min)", detail: "idle"},
  ];
  const ends = {a1: {finished: false, interrupted: true}, a3: {finished: true}};
  const r = workCheckEnd(b, rows, T0 + 9 * H, {agentEnd: a => ends[a.id] || {finished: false}});
  assert.deepEqual(r.ended.map(x => [x.id, x.reason]), [["j1", "ended-wait"], ["j2", "dead"], ["a1", "idle"], ["a3", "idle"]]);
  assert.deepEqual(r.rows.map(x => x.key), ["j3", "a2"], "judgment calls stay lines");
  assert.equal(r.changed, true);
  assert.deepEqual([find(b, "j1").state, find(b, "j1").ended], ["stopped", 'waits on a file nothing writes any more ("unit1.log")']);
  assert.equal(find(b, "j2").ended, "its process is gone");
  assert.deepEqual([find(b, "a1").state, find(b, "a1").ended], ["stopped", "its run was interrupted, then idle"]);
  assert.equal(find(b, "a3").ended, "its run finished, then idle");
  assert.equal(find(b, "a2").state, "running");
  assert.equal(find(b, "j1").stopBy, "auto");
  assert.equal(workCheckEnd(b, [{key: "j1", title: "x", detail: "dead"}], T0 + 10 * H).ended.length, 0, "an ended row is not ended twice");
});

test("agentTranscriptEnd says interrupted when the run ends on Claude Code's interruption line; the reconcile ends that row after the quiet time", () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-cfg-"))), dir = path.join(home, ".claude-x", "projects", "-p", "s1", "subagents");
  mkdirSync(dir, {recursive: true});
  const tool = {type: "assistant", message: {content: [{type: "tool_use", id: "t1", name: "Bash", input: {command: "gh pr view"}}]}};
  const refused = {type: "user", message: {role: "user", content: [{type: "tool_result", content: "The user doesn't want to proceed", is_error: true, tool_use_id: "t1"}]}};
  const cut = {type: "user", message: {role: "user", content: [{type: "text", text: "[Request interrupted by user for tool use]"}]}};
  writeFileSync(path.join(dir, "agent-ab12.jsonl"), [tool, refused, cut].map(x => JSON.stringify(x)).join("\n") + "\n");
  writeFileSync(path.join(dir, "agent-ab12.meta.json"), JSON.stringify({agentType: "general-purpose"}));
  writeFileSync(path.join(dir, "agent-cd34.jsonl"), [tool, refused].map(x => JSON.stringify(x)).join("\n") + "\n");
  const dirs = [path.join(home, ".claude-x")];
  const e = agentTranscriptEnd(dirs, "s1", "ab12");
  assert.deepEqual([e.finished, e.interrupted], [false, true]);
  assert.equal(agentTranscriptEnd(dirs, "s1", "cd34").interrupted, undefined, "a refused call alone is not the end");

  const b = box();
  agentsAuto(b, {event: "start", session: "s1", agentId: "w1", agentType: "general-purpose"}, T0);
  const facts = {held: () => null, sessionAlive: () => null, agentEnd: a => a.id === "w1" ? {finished: false, interrupted: true, error: "", mtime: T0 + MIN, metaAt: 0} : null};
  assert.deepEqual(agentsReconcile(b, facts, T0 + 10 * MIN).ended, [], "not quiet yet");
  agentsReconcile(b, facts, T0 + AGENT_QUIET_MS + 2 * MIN);
  const r = agentsReconcile(b, facts, T0 + AGENT_QUIET_MS + 3 * MIN);
  assert.deepEqual(r.ended, [{id: "w1", why: "its run was interrupted"}]);
  assert.equal(find(b, "w1").state, "stopped");
});

// ---- through a throwaway bridge
function raw(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, "content-type": "application/json", ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({status: res.statusCode, text, json}); });
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}

test("bridge: the coordinator ends its turn with a free slot and a ready story -> one QUEUE READY line naming it after the idle time, none again; GET /v1/queue-ready lists it", async t => {
  const dir = tempDir(t, "nr-noidle-"), st = path.join(dir, "jobs", "state");
  mkdirSync(st, {recursive: true});
  const old = Date.now() - 10 * MIN;
  writeFileSync(path.join(st, "agents.json"), JSON.stringify({last: 10, agents: [{id: "w0", label: "Old", model: "", state: "done", startedAt: old, finishedAt: old, endedAt: old, brief: "", messages: [], rev: 5}]}));
  writeFileSync(path.join(st, "todos.json"), JSON.stringify({last: 20, next: 21, todos: [{id: 1, title: "Measure on the iPad when installs resume", kind: "for-claude", created: old, done: false, rev: 1, detail: "d"}, {id: 2, title: "Hold: no installs until 4 AM", kind: "for-claude", created: old, done: false, rev: 2, detail: "d"}]}));
  const s = (ref, title, criteria) => ({ref, title, url: "https://example.com/" + ref.replace(/\W/g, ""), open: true, trusted: true, rank: null, createdAt: "2026-12-01T00:00:00Z", why: "", criteria, notes: "", other: [], flags: [], format: true, blockedBy: [], blocks: [], prs: []});
  writeFileSync(path.join(st, "stories.json"), JSON.stringify({last: "1", checkedAt: new Date().toISOString(), repos: [{repo: "o/r"}], order: null, errors: [],
    stories: [s("o/r#29", "Stream PS1 songs", [ac("A PS1 song starts within 3 s")]), s("o/r#22", "Import on iPhone", [ac("Tried on an iPhone: import two zips")])]}));
  writeFileSync(path.join(dir, "coordinator.md"), "# c\n\n## Limits\n\n- workers: 3\n");
  const {port, out} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_COORDINATOR_FILE: path.join(dir, "coordinator.md"), BRIDGE_RECONCILE_MS: "3600000", BRIDGE_QUEUE_IDLE_MS: "600", BRIDGE_QUEUE_TICK_MS: "100", BRIDGE_QUEUE_REMIND_MS: "3600000"}});
  const queue = () => { try { return JSON.parse(readFileSync(path.join(st, "terminal.json"), "utf8")).msgs.filter(m => m.kind === "queueready"); } catch { return []; } };
  const q = await raw(port, "GET", "/v1/queue-ready");
  assert.equal(q.status, 200, q.text);
  assert.deepEqual([q.json.live, q.json.free, q.json.todos, q.json.stories.map(x => x.ref)], [0, 3, [], ["o/r#29"]], "the hold keeps #1 waiting; #22 needs the owner");
  assert.match(q.json.text, /ready stories: o\/r#29 Stream PS1 songs; start one per free slot, top first/);
  await sleep(800);
  assert.equal(queue().length, 0, "no registered session: no idle wake");
  assert.equal((await raw(port, "POST", "/v1/ai-session", {session: "sess-1", terminal: "t1"})).status, 200);
  assert.equal((await raw(port, "POST", "/v1/ai-session/heartbeat", {session: "sess-1", event: "PostToolUse"})).json.ok, true);
  await sleep(1000);
  assert.equal(queue().length, 0, "working: nothing");
  await raw(port, "POST", "/v1/ai-session/heartbeat", {session: "sess-1", event: "Stop"});
  for (let i = 0; i < 40 && !queue().length; i++) await sleep(100);
  assert.equal(queue().length, 1, out());
  assert.match(queue()[0].text, /^SLOTS FREE: 3 of 3; ready stories: o\/r#29 Stream PS1 songs; start one per free slot, top first/);
  assert.match(out(), /queue ready \(idle\): o\/r#29/);
  writeFileSync(path.join(st, "term-seen-ai"), String(queue()[0].id) + "\n"); // the watcher printed it
  await raw(port, "POST", "/v1/ai-session/heartbeat", {session: "sess-1", event: "Stop"}); // a new stretch, the same list
  await sleep(1500);
  assert.equal(queue().length, 1, "the same list is not said again in the next stretch");
});

test("Stop hook: no worker running while work waits -> the turn's end is refused once, naming the work; the same list passes after that; a running worker passes", async t => {
  const s = {q: {live: 0, limit: 3, free: 3, todos: [], stories: [{ref: "o/r#29", title: "Stream"}], sig: "o/r#29", text: "SLOTS FREE: 3 of 3; ready stories: o/r#29 Stream; start one per free slot, top first. A hold stops installs only."}};
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: "sess-ai-1", earParked: true, earAt: Date.now(), owed: 0});
    if (rec.path === "/v1/queue-ready") return sendJson(res, 200, s.q);
    if (rec.path === "/v1/ai-session/heartbeat") return sendJson(res, 200, {ok: true, aiState: "live", pending: 0, earParked: true});
    sendJson(res, 200, {ok: true});
  });
  t.after(() => srv.close());
  const sb = sandbox();
  const env = {NR_HOOK_STATE: sb.state, NR_HOOK_ROOT: sb.root, BRIDGE_URL: srv.url, NR_HOOK_CLI: "/nonexistent"};
  const ev = {session_id: "sess-ai-1", cwd: sb.root + "/guitar-app", hook_event_name: "Stop", stop_hook_active: false};
  const r1 = await run(ev, env);
  assert.equal(r1.json && r1.json.decision, "block", r1.out + r1.err);
  assert.match(r1.json.reason, /^WORK AVAILABLE: no worker is running and ready work waits\. SLOTS FREE: 3 of 3; ready stories: o\/r#29 Stream/);
  const r2 = await run({...ev, stop_hook_active: true}, env);
  assert.equal(r2.out, "", "the stop it caused passes");
  const r3 = await run(ev, env);
  assert.equal(r3.out, "", "the same list is not refused twice");
  s.q = {...s.q, sig: "o/r#29,o/r#30", text: s.q.text.replace("Stream", "Stream; o/r#30 More")};
  const r4 = await run(ev, env);
  assert.equal(r4.json && r4.json.decision, "block", "a new list is refused once");
  s.q = {...s.q, live: 1, sig: "x", text: "SLOTS FREE: 2 of 3; ..."};
  assert.equal((await run(ev, env)).out, "", "a worker running: the turn may end");
  s.q = {live: 0, limit: 3, free: 3, todos: [], stories: [], sig: "", text: ""};
  assert.equal((await run(ev, env)).out, "", "an empty queue: nothing");
});

// Issue #417: a new worker's row waits apart (box.young, 10 s) before the Work tab lists it, and the count read only the
// listed rows, so a turn ended seconds after a spawn was refused with "no worker is running". Real bridge, real hook.
test("Stop hook on a real bridge: a worker started seconds ago, a listed one and a sent-back one count as running; with none, a finished, failed or stopped one, the turn is refused (#417)", async t => {
  const dir = tempDir(t, "nr-count-"), st = path.join(dir, "jobs", "state"), old = Date.now() - 10 * MIN;
  mkdirSync(st, {recursive: true});
  writeFileSync(path.join(st, "todos.json"), JSON.stringify({last: 1, next: 2, todos: [{id: 1, title: "Fix it", kind: "for-claude", created: old, done: false, rev: 1, detail: "d"}]}));
  writeFileSync(path.join(dir, "coordinator.md"), "## Limits\n\n- workers: 1\n");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_COORDINATOR_FILE: path.join(dir, "coordinator.md"), BRIDGE_RECONCILE_MS: "3600000", BRIDGE_AGENT_SHOW_AFTER_S: "60"}});
  const srv = await startServer(async (req, res, rec) => { // the watcher is up (its own guard has its own tests); the count is the real bridge's
    if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: "sess-ai-1", earParked: true, earAt: Date.now(), owed: 0});
    if (rec.path === "/v1/queue-ready") return sendJson(res, 200, (await raw(port, "GET", "/v1/queue-ready")).json);
    sendJson(res, 200, {ok: true});
  });
  t.after(() => srv.close());
  const stop = async () => { // a fresh hook state each time: "not refused twice" never hides an alarm
    const sb = sandbox(), r = await run({session_id: "sess-ai-1", cwd: sb.root + "/guitar-app", hook_event_name: "Stop", stop_hook_active: false}, {NR_HOOK_STATE: sb.state, NR_HOOK_ROOT: sb.root, BRIDGE_URL: srv.url, NR_HOOK_CLI: "/nonexistent"});
    return r.json && r.json.decision === "block" ? r.json.reason : "";
  };
  const auto = async body => assert.equal((await raw(port, "POST", "/v1/agents/auto", body)).status, 200);
  const spawn = async (id, over = {}) => {
    await auto({event: "spawn", session: "sess-ai-1", toolUseId: "tu-" + id, description: "Worker " + id, agentType: "general-purpose", prompt: "Goal: x", ...over});
    await auto({event: "start", session: "sess-ai-1", agentId: id, agentType: "general-purpose", toolUseId: "tu-" + id});
    await auto({event: "launched", agentId: id, toolUseId: "tu-" + id, status: "async_launched"});
  };
  const ALARM = /^WORK AVAILABLE: no worker is running and ready work waits\. SLOTS FREE: 1 of 1; next ready: #1 Fix it/;
  assert.match(await stop(), ALARM, "no worker, ready work: the real alarm");
  await spawn("w1");
  assert.deepEqual((await raw(port, "GET", "/v1/agents")).json.agents.map(a => a.id), [], "started seconds ago: not listed yet");
  assert.equal(await stop(), "", "a worker started seconds ago is running");
  const q = (await raw(port, "GET", "/v1/queue-ready")).json;
  assert.deepEqual([q.live, q.free], [1, 0]);
  await raw(port, "POST", "/v1/agents", {id: "w1", event: "status", text: "x"}); // a hand touch lists it
  assert.equal(await stop(), "", "a listed running worker");
  await auto({event: "handback", agentId: "w1", phase: "post", text: "done", result: {status: "done", proof: "p"}});
  assert.match(await stop(), ALARM, "a finished one is not running");
  assert.equal((await raw(port, "POST", "/v1/agents/send-back", {agentId: "w1", text: "Again.\nSteps:\n1. Fix it.\n2. Push it."})).json.ok, true);
  assert.equal(await stop(), "", "sent back: running at once, before its first tool call");
  await auto({event: "stop", session: "sess-ai-1", agentId: "w1"});
  assert.match(await stop(), ALARM, "a stopped one is not running");
  await spawn("w2");
  await auto({event: "failed", toolUseId: "tu-w2", error: "boom"});
  assert.match(await stop(), ALARM, "one that failed seconds after its start is not running");
  await spawn("w3", {parent: "w1"});
  assert.match(await stop(), ALARM, "a worker's own helper is no worker");
});

test("QUEUE READY counts as the Stop hook does: a worker started seconds ago holds its slot; a short helper that ends unlisted is no drop (#417)", () => {
  const w = (id, state = "running") => ({id, state}), H1 = 99 * H;
  assert.deepEqual(queueWorkers({agents: [w("a"), w("b", "done")], young: [w("c"), w("d", "failed"), {...w("e"), parent: "a"}]}).live, 2);
  const st = {}, at = (box, now, over = {}) => { const {live, ids} = queueWorkers(box); return queueStep(st, {running: live, live: ids, limit: 1, ready: 1, now, remindMs: H1, idleMs: 10 * MIN, sig: "a", ...over}); };
  assert.equal(at({agents: [], young: [w("c")]}, 20 * MIN, {idleSince: 0}), "", "idle long, but a worker just started: no line");
  assert.equal(at({agents: [], young: [w("c", "done")]}, 21 * MIN), "", "it ended before it was listed: no drop");
  assert.equal(at({agents: [w("a")], young: []}, 22 * MIN), "");
  assert.equal(at({agents: [w("a", "done")], young: []}, 23 * MIN), "drop", "a listed worker's end still says it");
});
