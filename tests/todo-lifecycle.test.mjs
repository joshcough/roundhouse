// tests/todo-lifecycle.test.mjs — claude-skills docs/plans/2026-12-12-instructions-to-code.md items 1, 2 and 4, in code:
// a to-do is started when a worker whose brief says "To-do: #n" starts, and done only on evidence (its report's result
// block says done, its change merged); the bridge reads the report's result block itself (the hook takes it from the
// WHOLE hand-back, so a report over 8 KB keeps it) and writes the Agents links, the result row and the handoff rows; the
// CLI retries while the bridge restarts, and a second --todo-add of the same row answers the first.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {reportResult, resultHashes, resultBranch, handoffWho} from "../tools/report-result.mjs";
import {todosAdd, todosAct, todosSettle, todosView, todosStart, agentOk, TODO_DUP_MS} from "../bridge/todos.mjs";
import {agentsAuto, agentReportLinks, resultChange} from "../bridge/agents.mjs";
import {cliFetch, todoReminder} from "../bridge/server.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const block = (o = {}) => JSON.stringify({status: "done", question: "", default: "", proof: "tests/x.test.mjs 12/12 pass", commits: ["abc1234 roundhouse"], branch: "roundhouse:todo-lifecycle", change: "", not_done: "", handoff: [], ...o});
const T0 = 1_700_000_000_000;

// ---------------------------------------------------------------- the result block
test("reportResult: the LAST block with a known status, in prose, in a fence, with braces inside strings; none → null", () => {
  assert.equal(reportResult("no json here"), null);
  assert.equal(reportResult('{"status":"maybe"}'), null, "an unknown status is no block");
  assert.equal(reportResult(""), null);
  const two = 'First try: {"status":"failed","proof":"x"}\nThen fixed it.\n```json\n' + block({proof: "a {weird} \"quoted\" proof }"}) + "\n```\n";
  const r = reportResult(two);
  assert.equal(r.status, "done");
  assert.equal(r.proof, 'a {weird} "quoted" proof }');
  assert.deepEqual(r.commits, ["abc1234 roundhouse"]);
  assert.equal(r.question, undefined, "empty fields are left out");
  assert.equal(reportResult(block() + "\nThanks, bye.").status, "done", "words after the block");
  assert.equal(reportResult('{"a": {"status": "blocked"}}').status, "blocked", "an inner object counts when the outer one has no status");
  assert.equal(reportResult({status: "Needs-Decision", question: "q?"}).status, "needs-decision", "an object is cleaned as is");
  const big = "x".repeat(12000) + "\n" + block({status: "needs-decision", question: "Which colour?", default: "blue"});
  assert.equal(reportResult(big).question, "Which colour?", "a report over 8 KB keeps its block (the end of the text)");
});

test("reportResult: fields cut and typed; handoffs need who and what, at most 5; hashes and branch parsed", () => {
  const r = reportResult(block({proof: "p".repeat(5000), handoff: [{who: "Ann", what: "re-review"}, {who: "", what: "x"}, {what: "no who"}, "junk", ...Array.from({length: 8}, (_, i) => ({who: "B" + i, what: "w", draft: "hi\nthere"}))], commits: ["ABC1234 repo", "zzz", "abc1234 other"]}));
  assert.equal(r.proof.length, 2000);
  assert.equal(r.handoff.length, 5);
  assert.deepEqual(r.handoff[0], {who: "Ann", what: "re-review"});
  assert.equal(r.handoff[1].draft, "hi\nthere");
  assert.deepEqual(resultHashes(r), ["abc1234"]);
  assert.deepEqual(resultBranch(r), {repo: "roundhouse", branch: "todo-lifecycle"});
  assert.deepEqual(resultBranch({branch: "main"}), {branch: "main"});
});

test("handoffWho: the coordinator / Claude / a worker is the AI, the user is the user, anyone else a person", () => {
  for (const w of ["coordinator", "Coordinator", "the coordinator", "Claude", "me", "main session", "the main Claude", "AI", "worker", "@coordinator", "coordinator (main session)", "Claude / coordinator"]) assert.equal(handoffWho(w), "ai", w);
  for (const w of ["user", "the user", "you", "You"]) assert.equal(handoffWho(w), "user", w);
  for (const w of ["Ann", "the reviewer", "Sam (design)", "#ops channel", "Mel", "Claudette"]) assert.equal(handoffWho(w), "person", w);
});

// ---------------------------------------------------------------- the to-do lifecycle (pure)
const box0 = () => ({last: 0, next: 0, todos: []});
const agent = (over = {}) => ({id: "ag1", label: "Build it", state: "running", ...over});
function started(over = {}) {
  const box = box0();
  const t = todosAdd(box, {title: "Build the thing", kind: "for-claude", detail: "why"}, T0);
  const w = todosAdd(box, {title: "Try it on iPad", kind: "for-you", detail: "steps", blockedBy: [String(t.id)]}, T0);
  assert.deepEqual(todosStart(box, [t.id, w.id, 999], agent(over), T0 + 1), [t.id], "only the for-claude row: a for-you row is his");
  return {box, t, w};
}
const row = (box, id) => todosView(box).todos.find(x => x.id === id);

test("lifecycle: a linked row is started, not done; the row waiting on it stays blocked; the CLI cannot tick it without --force", () => {
  const {box, t, w} = started();
  const s = todosSettle(box, [agent()], T0 + 2);
  assert.equal(t.done, false);
  assert.equal(row(box, t.id).stage, "started");
  assert.deepEqual(row(box, t.id).work, {agent: "ag1", label: "Build it"});
  assert.ok(row(box, w.id).waits.length, "his test row still waits");
  assert.deepEqual(s.ready, []);
  assert.throws(() => todosAct(box, t.id, "done", T0 + 3, {}, () => null, () => null, false), e => e.code === 409 && /is started/.test(e.message));
  assert.equal(todosAct(box, t.id, "done", T0 + 3, {force: true}, () => null, () => null, false).changed, true, "--force ticks");
  assert.equal(todosAct(box, t.id, "undo", T0 + 4).todo.work, undefined, "an un-tick drops the worker");
});

test("lifecycle: its worker stuck (no sign of life 20 min) → the row says so, still started; a sign of life clears it (to-do #405)", () => {
  const {box, t} = started();
  const stuckAgent = agent({auto: true, act: {text: "Wait for main CI run", at: T0}, stall: {reason: "silent", since: T0 + 2, at: T0 + 20 * 60000}});
  const s = todosSettle(box, [stuckAgent], T0 + 21 * 60000);
  assert.equal(s.changed, true);
  assert.equal(row(box, t.id).stage, "started", "stuck is still started: never back in the ready queue");
  assert.deepEqual(row(box, t.id).work, {agent: "ag1", label: "Build it", st: "stuck", stuck: {what: "Wait for main CI run", since: T0 + 2}});
  assert.equal(todosSettle(box, [stuckAgent], T0 + 22 * 60000).changed, false, "the same stuck: no change");
  todosSettle(box, [agent()], T0 + 23 * 60000);
  assert.deepEqual(row(box, t.id).work, {agent: "ag1", label: "Build it"});
});

test("lifecycle: report done with no change → ticked (auto, Catch up), and the waiting row turns ready", () => {
  const {box, t, w} = started();
  const s = todosSettle(box, [agent({state: "done", result: {status: "done"}})], T0 + 5);
  assert.deepEqual(s.closed, [t.id]);
  assert.equal(t.doneBy, "auto");
  assert.match(t.doneNote, /closed by agent Build it: done/);
  assert.equal(t.unseen, undefined, "Claude's own work row closing is routine (to-do #150): recorded, born seen");
  assert.deepEqual(s.ready, [w.id]);
});

test("lifecycle: report done with an open change → started, waiting for merge; ticks when the change merges", () => {
  const {box, t} = started();
  const ag = agent({state: "done", result: {status: "done"}, change: "o/r#7"});
  todosSettle(box, [ag], T0 + 5, [{id: "o/r#7", state: "open"}]);
  assert.equal(t.done, false);
  assert.equal(row(box, t.id).work.st, "merge");
  assert.equal(row(box, t.id).stage, "started");
  todosSettle(box, [], T0 + 6, [{id: "o/r#7", state: "open"}]);
  assert.equal(t.done, false, "its agent row archived since: the change still decides");
  const s = todosSettle(box, [], T0 + 7, [{id: "o/r#7", state: "merged"}]);
  assert.deepEqual(s.closed, [t.id]);
  assert.match(t.doneNote, /closed by change #7 merged/);
});

test("lifecycle: needs-decision stays started (chip), blocked / failed / no result block go back to open; a later done report ticks", () => {
  for (const [a, st, stage] of [
    [agent({state: "done", result: {status: "needs-decision"}}), "decision", "started"],
    [agent({state: "done", result: {status: "blocked"}}), "blocked", undefined],
    [agent({state: "done", result: {status: "failed"}}), "failed", undefined],
    [agent({state: "done", noResult: true}), "no result", undefined],
    [agent({state: "failed"}), "failed", undefined],
  ]) {
    const {box, t, w} = started();
    const s = todosSettle(box, [a], T0 + 5);
    assert.equal(t.done, false, st);
    assert.equal(row(box, t.id).work.st, st);
    assert.equal(row(box, t.id).stage, stage, st);
    assert.deepEqual(s.ready, [], st + ": nothing waiting on it turns ready");
    assert.ok(row(box, w.id).waits.length);
    if (stage) assert.throws(() => todosAct(box, t.id, "done", T0 + 6, {}, () => null, () => null, false), /is started/, st + ": still started");
    else { assert.equal(todosAct(box, t.id, "done", T0 + 6, {}, () => null, () => null, false).changed, true, st + ": a row back to open may be ticked by hand"); todosAct(box, t.id, "undo", T0 + 7); }
  }
  const {box, t} = started();
  todosSettle(box, [agent({state: "done", result: {status: "needs-decision"}})], T0 + 5);
  todosSettle(box, [agent({state: "done", result: {status: "done"}})], T0 + 9);
  assert.equal(t.done, true, "the same worker, resumed, reports done: ticked");
});

test("agentOk gates closes-on agent:<id>:done and waits-on agent:<id>: a needs-decision report ends neither; a hand --agent-done does", () => {
  const box = box0(), find = id => id === "ag1" ? agent() : null;
  const c = todosAdd(box, {title: "Closes on it", kind: "for-claude", detail: "d", closesOn: "agent:ag1:done"}, T0, find);
  const w = todosAdd(box, {title: "Waits on it", kind: "for-you", detail: "d", blockedBy: ["agent:ag1"]}, T0, find);
  todosSettle(box, [agent({state: "done", result: {status: "needs-decision"}})], T0 + 1);
  assert.equal(c.done, false, "closes-on: not on a needs-decision report");
  assert.equal(row(box, w.id).waits[0].problem, "needs decision");
  todosSettle(box, [agent({state: "done", result: {status: "needs-decision"}, okBy: "hand"})], T0 + 2);
  assert.equal(c.done, true, "the coordinator's --agent-done --state done vouches for it");
  assert.equal(row(box, w.id).waits, undefined, "and the wait ends");
  assert.equal(agentOk({state: "done"}), true, "a row from before result blocks counts as before");
  assert.equal(agentOk({state: "done", noResult: true}), false);
});

test("todoReminder leaves out a started row (it ends by itself)", () => {
  assert.equal(todoReminder([{id: 1, kind: "for-claude", title: "On it", work: {agent: "a"}}]), "");
});

// ---------------------------------------------------------------- idempotent add (item 4)
test("--todo-add twice: the same kind + title + from-msg inside the window answers the first row; another msg, kind or a later add makes a new one", () => {
  const box = box0(), add = (b, at = T0) => { const o = {posted: true}; const t = todosAdd(box, {kind: "for-claude", detail: "d", ...b}, at, () => null, () => null, o); return {t, dup: o.dup}; };
  const a = add({title: "Ship X", from: {msg: 41}});
  const b = add({title: "  ship   x ", from: {msg: "#41"}}, T0 + 1000);
  assert.equal(b.t.id, a.t.id); assert.equal(b.dup, a.t.id);
  assert.notEqual(add({title: "Ship X", from: {msg: 42}}).t.id, a.t.id, "another message");
  assert.notEqual(add({title: "Ship X", kind: "open", from: {msg: 41}}).t.id, a.t.id, "another kind");
  assert.notEqual(add({title: "Ship X", from: {msg: 41}}, T0 + TODO_DUP_MS + 1).t.id, a.t.id, "after the window");
  const n1 = add({title: "No source"}), n2 = add({title: "No source"});
  assert.equal(n2.t.id, n1.t.id, "neither has a msg or agent: the same row");
  const r1 = add({title: "Result", kind: "result", from: {}}), r2 = add({title: "Result", kind: "result", from: {}});
  assert.equal(r2.t.id, r1.t.id, "a result row (born done) is matched too");
  todosAct(box, a.t.id, "done", T0 + 2000);
  assert.notEqual(add({title: "Ship X", from: {msg: 41}}, T0 + 3000).t.id, a.t.id, "a ticked for-claude row is not reopened by a new add");
});

// ---------------------------------------------------------------- agents: the report's block on the row
test("agentsAuto: a hand-back stores its result block (the hook's field, else read from the text), or noResult; a spawn's To-do line reaches the row", () => {
  const box = {last: 0, agents: [], young: [], spawns: [], made: []};
  agentsAuto(box, {event: "spawn", session: "s1", toolUseId: "tu1", description: "Build it", agentType: "general-purpose", prompt: "Goal...", todos: [41, 42, 41, -1]}, T0);
  const st = agentsAuto(box, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, T0 + 1);
  assert.deepEqual(st.agent.todoIds, [41, 42]);
  const r = agentsAuto(box, {event: "handback", agentId: "ag1", phase: "post", text: "x".repeat(8000) + "...", result: {status: "done", proof: "p"}}, T0 + 2);
  assert.equal(r.reported, true);
  assert.equal(r.agent.state, "done");
  assert.equal(r.agent.result.status, "done");
  assert.equal(r.agent.resultNew, true);
  agentsAuto(box, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, T0 + 3);
  const r2 = agentsAuto(box, {event: "handback", agentId: "ag1", phase: "post", text: "Sorry.\n" + block({status: "blocked"})}, T0 + 4);
  assert.equal(r2.agent.result.status, "blocked", "read from the text when the hook sent none");
  agentsAuto(box, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, T0 + 5);
  const r3 = agentsAuto(box, {event: "handback", agentId: "ag1", phase: "post", text: "all done, trust me"}, T0 + 6);
  assert.equal(r3.agent.result, undefined); assert.equal(r3.agent.noResult, true);
  assert.equal(agentOk(r3.agent), false);
});

test("agentReportLinks: commits added, branch and repo only on a row with none, a change only when the Changes list holds it", () => {
  const a = {id: "ag1", commits: ["1111111"]};
  const res = reportResult(block({commits: ["abc1234 roundhouse", "bad!"], change: "https://github.com/o/roundhouse/pull/12"}));
  assert.equal(agentReportLinks(a, res, [{id: "o/roundhouse#12", repo: "o/roundhouse", url: "https://github.com/o/roundhouse/pull/12", state: "open"}]), true);
  assert.deepEqual(a.commits, ["1111111", "abc1234"]);
  assert.equal(a.branch, "todo-lifecycle"); assert.equal(a.repo, "roundhouse");
  assert.equal(a.change, "o/roundhouse#12");
  const b = {id: "ag2", branch: "mine", changeOff: true};
  agentReportLinks(b, res, [{id: "o/roundhouse#12", url: "https://github.com/o/roundhouse/pull/12"}]);
  assert.equal(b.branch, "mine", "a branch set already stays"); assert.equal(b.change, undefined, "a hand 'none' stays");
  assert.equal(resultChange("#12", [{id: "a/x#12"}, {id: "a/y#12"}]), null, "two candidates: none");
});

// ---------------------------------------------------------------- the hook (process)
async function fakeBridge(t) {
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/grants") return sendJson(res, 200, {granted: false});
    sendJson(res, 200, {ok: true});
  });
  t.after(() => srv.close());
  return srv;
}
const autos = srv => srv.requests.filter(r => r.path === "/v1/agents/auto").map(r => r.json);

const TICK = "\nTick each step the moment you finish it: `node /a/bridge.mjs --agent-step --self <n>`\n"; // a brief with steps and no tick line is refused (msgs #761-#762)
test("hook: the spawn carries the brief's To-do line (numbers only; prose is no line); a hand-back over 8 KB keeps its result block (bug 3)", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const base = over => ({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/guitar-app", permission_mode: "auto", ...over});
  const spawnIt = async (prompt, id) => { await run(base({hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: id, tool_input: {description: "Build the new feature", prompt: prompt + TICK, subagent_type: "general-purpose"}}), env); return autos(srv).find(b => b.toolUseId === id); };
  assert.deepEqual((await spawnIt("Goal: x\nTo-do: #41, #42\nTests: y", "toolu_a")).todos, [41, 42]);
  assert.deepEqual((await spawnIt("Goal: x\n- todo: 7\n", "toolu_b")).todos, [7]);
  assert.deepEqual((await spawnIt("To-do: #66\nGoal: the line first, as the coordinator writes it\n", "toolu_d")).todos, [66], "#89: the first line");
  assert.equal((await spawnIt("Goal: x\nTo-do: see the list below, #41 maybe\n", "toolu_c")).todos, undefined, "prose is not the line");
  const long = "Report.\n" + "line of proof text\n".repeat(700) + block({status: "needs-decision", question: "Ship it?", default: "yes"});
  assert.ok(Buffer.byteLength(long) > 12000);
  await run(base({hook_event_name: "PostToolUse", agent_id: "agent-a1", tool_name: "SubagentHandback", tool_input: {message: long}, tool_response: {success: true}}), env);
  const hb = autos(srv).find(b => b.event === "handback");
  assert.ok(Buffer.byteLength(hb.text) <= 8192, "the text is still clipped");
  assert.ok(!hb.text.includes("Ship it?"), "the clip lost the block");
  assert.equal(hb.result.status, "needs-decision");
  assert.equal(hb.result.question, "Ship it?");
  await run(base({hook_event_name: "PostToolUse", agent_id: "agent-a2", tool_name: "SubagentHandback", tool_input: {message: "no block"}, tool_response: {success: true}}), env);
  assert.equal(autos(srv).find(b => b.agentId === "agent-a2").result, undefined);
});

// ---------------------------------------------------------------- CLI retry (item 4)
test("cliFetch: a bridge that comes up late is reached; a broken POST is not repeated unless marked safe; it gives up after retryMs", async () => {
  const port = testPort(), url = "http://127.0.0.1:" + port + "/x";
  let hits = 0;
  const srv = http.createServer((req, res) => { hits++; res.end("ok"); });
  setTimeout(() => srv.listen(port, "127.0.0.1"), 1500);
  const logs = [];
  const t0 = Date.now();
  const r = await cliFetch(url, {method: "POST", body: "{}"}, {retryMs: 10000, log: m => logs.push(m)});
  assert.equal(await r.text(), "ok");
  assert.ok(Date.now() - t0 >= 1400, "it waited for the late bridge");
  assert.equal(hits, 1);
  assert.equal(logs.length, 1); assert.match(logs[0], /not answering \(ECONNREFUSED\)/);
  await new Promise(r => srv.close(r));
  const reset = () => { const e = new TypeError("fetch failed"); e.cause = {code: "ECONNRESET"}; throw e; };
  let n = 0; const counting = async () => { n++; reset(); };
  await assert.rejects(cliFetch(url, {method: "POST"}, {retryMs: 800, fetchImpl: counting, log: () => {}}));
  assert.equal(n, 1, "a POST that may have landed is not sent twice");
  n = 0;
  await assert.rejects(cliFetch(url, {method: "POST", retry: "safe"}, {retryMs: 800, fetchImpl: counting, log: () => {}}));
  assert.ok(n > 1, "an idempotent add is");
  n = 0;
  await assert.rejects(cliFetch(url, {method: "POST"}, {retryMs: 800, fetchImpl: async () => { n++; throw new Error("HTTP 500"); }, log: () => {}}));
  assert.equal(n, 1, "an answer that is an error is never retried");
});

// When it gives up, on node:test's fake clock (mock.timers: Date and setTimeout), not a stopwatch: a refused connection
// is tried at 0 and after the first 250 ms back-off; the next (500 ms) would pass retryMs 600, so it gives up there.
// retryMs 0 (--deploy-in, --deploy-wait) tries exactly once.
test("cliFetch: gives up after retryMs, backing off 250 ms then doubling; retryMs 0 tries once", async t => {
  t.mock.timers.enable({apis: ["setTimeout", "Date"], now: 0});
  const flush = () => new Promise(r => setImmediate(r));
  const refusedAt = async tries => { const e = new TypeError("fetch failed"); e.cause = {code: "ECONNREFUSED"}; tries.push(Date.now()); throw e; };
  for (const [retryMs, want] of [[600, [0, 250]], [10000, [0, 250, 750, 1750, 3750, 5750, 7750, 9750]], [0, [0]]]) {
    const tries = [], start = Date.now();
    let err = null, done = false;
    cliFetch("http://127.0.0.1:9/x", {}, {retryMs, fetchImpl: () => refusedAt(tries), log: () => {}}).catch(e => { err = e; }).finally(() => { done = true; });
    for (let i = 0; i < 1000 && !done; i++) { await flush(); t.mock.timers.tick(50); }
    assert.equal(done, true, "gave up (retryMs " + retryMs + ")");
    assert.equal(err && err.cause && err.cause.code, "ECONNREFUSED", "the last error is thrown");
    assert.deepEqual(tries.map(x => x - start), want, "tries on the fake clock (retryMs " + retryMs + ")");
  }
});

// ---------------------------------------------------------------- end to end on a throwaway bridge
function startBridge(t) {
  const jobs = tempDir(t, "nr-life-"), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"]});
    let out = "";
    stopFirst(t, child);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port, log: () => out, state: path.join(jobs, "state")}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
}
const cli = (port, ...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: tmpdir(), stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_CLI_RETRY_MS: "3000"}});
  let out = "", err = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
  c.on("exit", code => resolve({code, out, err}));
});

test("bridge: To-do line → started; done report → links, result row, handoff row, row ticked; needs-decision → open; --todo-add twice → one row", async t => {
  const B = await startBridge(t);
  const post = async (p, body) => { const r = await fetch(B.base + p, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)}); return {status: r.status, j: await r.json()}; };
  const todos = async () => (await (await fetch(B.base + "/v1/todos")).json()).todos;
  const agents = async () => { const j = JSON.parse(readFileSync(path.join(B.state, "agents.json"), "utf8")); return [...j.agents, ...j.young]; }; // young rows (under 60 s) are not listed by GET
  const add = async (title, ...more) => { const r = await cli(B.port, "--todo-add", title, "--kind", "for-claude", "--detail", "why", ...more); assert.equal(r.code, 0, r.err); return +/#(\d+)/.exec(r.out)[1]; };

  // item 4: the same add twice is one row
  const a = await add("Build the lifecycle", "--from-msg", "196");
  const again = await cli(B.port, "--todo-add", "Build the lifecycle", "--kind", "for-claude", "--detail", "why", "--from-msg", "196");
  assert.equal(again.code, 0, again.err); assert.match(again.out, new RegExp("already #" + a));
  assert.equal((await todos()).filter(x => x.title === "Build the lifecycle").length, 1);
  const b = await add("Second job");

  // a worker for row a (spawn with the brief's line, then its start): started, not done
  const spawnEv = (tu, todo) => post("/v1/agents/auto", {event: "spawn", session: "sess-e2e", toolUseId: tu, description: "Build lifecycle", agentType: "general-purpose", prompt: "Goal", todos: [todo]});
  await spawnEv("tu-1", a);
  await post("/v1/agents/auto", {event: "start", session: "sess-e2e", agentId: "ag-e2e-1", agentType: "general-purpose"});
  let ra = (await todos()).find(x => x.id === a);
  assert.equal(ra.done, false); assert.equal(ra.stage, "started"); assert.equal(ra.work.agent, "ag-e2e-1");
  // #89: --todo-list --ready leaves a started row out (the coordinator read #66 as free there); the plain list says started
  const ready = await cli(B.port, "--todo-list", "--ready", "--kind", "for-claude");
  assert.equal(ready.code, 0, ready.err);
  assert.doesNotMatch(ready.out, new RegExp("#" + a + " "), "a started row is not ready");
  assert.match(ready.out, new RegExp("#" + b + " "), "the free row still is");
  assert.match((await cli(B.port, "--todo-list")).out, new RegExp("#" + a + " .*· started \\(agent \"Build lifecycle\"\\)"));
  const tick = await cli(B.port, "--todo-done", String(a));
  assert.equal(tick.code, 1); assert.match(tick.err, /is started/);

  // its done report: Agents links, a result row, one handoff row, and row a ticked
  const report = "Done.\n" + "proof line\n".repeat(900) + block({handoff: [{who: "Ann", what: "re-review PR 33", link: "https://github.com/o/r/pull/33", draft: "Could you look again?"},
    {who: "coordinator", what: "run the update script", draft: "run it"}, {who: "Claude", what: "restart the helper"}, {who: "the user", what: "try it on the tablet"}, {who: "the user", what: "Ask the user to pick a colour"}]});
  await post("/v1/agents/auto", {event: "handback", agentId: "ag-e2e-1", phase: "post", text: report.slice(0, 8000), result: reportResult(report)});
  const ag = (await agents()).find(x => x.id === "ag-e2e-1");
  assert.deepEqual(ag.commits, ["abc1234"]); assert.equal(ag.branch, "todo-lifecycle");
  assert.equal(ag.result.status, "done");
  const rows = await todos();
  ra = rows.find(x => x.id === a);
  assert.equal(ra.done, true, JSON.stringify(ra)); assert.equal(ra.doneBy, "auto"); assert.match(ra.doneNote, /closed by agent Build lifecycle: done/);
  const res = rows.find(x => x.kind === "result" && x.from && x.from.agent === "ag-e2e-1");
  assert.ok(res, "a result row"); assert.match(res.detail, /Proved by: tests\/x\.test\.mjs 12\/12 pass/); assert.deepEqual(res.from.commits, ["abc1234"]);
  const hand = rows.find(x => x.title === "Tell Ann: re-review PR 33");
  assert.match(hand.detail, /```draft to=Ann\nCould you look again\?\n```/); assert.match(hand.detail, /^https:\/\/github\.com\/o\/r\/pull\/33$/m); assert.match(hand.detail, /^The worker left this for Ann\./);
  // to-do #2625: whoever a handoff is for, its row is the coordinator's: none lands on the user's own list by itself
  assert.equal(rows.some(x => /^Tell (coordinator|Claude|the user)/.test(x.title)), false, rows.map(x => x.title).join(" | "));
  const forAi = rows.filter(x => x.from && x.from.agent === "ag-e2e-1" && x.kind === "for-claude");
  assert.deepEqual(forAi.map(x => x.title).sort(), ["A handoff from Build lifecycle", "Tell Ann: re-review PR 33", "restart the helper", "run the update script", "try it on the tablet"].sort());
  assert.match(forAi.find(x => x.title === "run the update script").detail, /```draft\nrun it\n```/);
  const mine = rows.find(x => x.title === "try it on the tablet");
  assert.match(mine.detail, /^The worker left this for the user\. Do it yourself if you can\./); assert.doesNotMatch(mine.detail, /```|no draft/, "no message to pass on, no copy block");
  assert.match(rows.find(x => x.title === "A handoff from Build lifecycle").detail, /^Ask the user to pick a colour$/m, "words the door refuses still arrive");
  assert.equal(rows.filter(x => x.from && x.from.agent === "ag-e2e-1" && x.kind === "for-you").length, 0, "nothing on the user's list");

  // a second worker on row b asks a question: b stays open (started, "decision"); a failure sends it back to open
  await spawnEv("tu-2", b);
  await post("/v1/agents/auto", {event: "start", session: "sess-e2e", agentId: "ag-e2e-2", agentType: "general-purpose"});
  await post("/v1/agents/auto", {event: "handback", agentId: "ag-e2e-2", phase: "post", text: block({status: "needs-decision", question: "Blue?", default: "blue"})});
  let rb = (await todos()).find(x => x.id === b);
  assert.equal(rb.done, false); assert.equal(rb.stage, "started"); assert.equal(rb.work.st, "decision");
  assert.equal((await todos()).some(x => x.kind === "result" && x.from && x.from.agent === "ag-e2e-2"), false, "no result row for a question");
  await post("/v1/agents/auto", {event: "start", session: "sess-e2e", agentId: "ag-e2e-2", agentType: "general-purpose"});
  await post("/v1/agents/auto", {event: "handback", agentId: "ag-e2e-2", phase: "post", text: "I could not do it, no block"});
  rb = (await todos()).find(x => x.id === b);
  assert.equal(rb.done, false); assert.equal(rb.stage, undefined); assert.equal(rb.work.st, "no result");
  assert.match(B.log(), /report had no result block/);

  // --todo-start by hand, and --closes on a note still ticks a started row (the coordinator vouches)
  const c = await add("Hand started");
  assert.equal((await cli(B.port, "--agent-start", "w-hand", "--label", "Hand worker")).code, 0);
  const s = await cli(B.port, "--todo-start", String(c), "--agent", "w-hand");
  assert.equal(s.code, 0, s.err); assert.match(s.out, /started \(agent Hand worker\)/);
  const note = await cli(B.port, "--say", "it landed", "--app", "chat", "--closes", String(c));
  assert.equal(note.code, 0, note.err);
  assert.equal((await todos()).find(x => x.id === c).done, true);
});
