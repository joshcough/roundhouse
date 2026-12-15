// tests/agent-tick-place.test.mjs — to-dos #400 and #371. A worker's --agent-step by worktree path failed on #309, #349 and
// #366 ("no live agent row has the worktree"): the briefs' Worktree lines were not read ("Worktree: an old worktree X ...
// then create Z", "Worktrees: X (branch Y) and ... Z", a template path), and the hook never saw where the worker really
// made its worktree. And started to-do rows came back in QUEUE READY while their agent still ran (#333, #352): the
// reconcile's "no sign of life" guess stopped the row, and the settle read that as an end.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsApply, agentsAuto, agentsView, agentsLoad, agentsSave} from "../bridge/agents.mjs";
import {agentArgs} from "../bridge/server.mjs";
import {todosSettle, todoStarted, todosStart, WORK_GUESS_MS} from "../bridge/todos.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, stopProc, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const T0 = 1_700_000_000_000;
const STEPS = ["Reproduce", "Fix", "Tests"];
const box = () => ({last: 0, agents: []});
const row = (b, id) => [...b.agents, ...(b.young || [])].find(a => a.id === id); // young rows are listed after 60 s
const served = (b, id, now = T0) => agentsView(b, 0, now).agents.find(a => a.id === id);
const ticks = (b, id) => row(b, id).steps.map(s => !!s.at);

async function fakeBridge(t) {
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  return srv;
}
const autos = srv => srv.requests.filter(r => r.path === "/v1/agents/auto").map(r => r.json);

// A row made the way the hook makes it: the spawn (with what the hook parsed), then the agent's start.
function spawned(b, place, agentId = "ag1", tu = "tu1", now = T0) {
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: tu, description: "Build it", agentType: "general-purpose", prompt: "x", steps: STEPS, ...place}, now);
  agentsAuto(b, {event: "start", session: "s1", agentId, agentType: "general-purpose"}, now + 1);
  return agentId;
}

test("hook: every Worktree line seen in this session's briefs gives the place (and the other paths it names)", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const R = sb.root;
  const spawnOf = async (prompt, id) => {
    await run({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: R + "/demo-app", permission_mode: "auto", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: id, tool_input: {description: "Build the new thing", prompt: prompt + "\nTick each step: `node /a/bridge.mjs --agent-step --self <n>`", subagent_type: "general-purpose"}}, env); // a brief with steps carries its tick line (msgs #761-#762)
    const e = autos(srv).find(x => x.toolUseId === id) || {};
    return {worktree: e.worktree, branch: e.branch, worktrees: e.worktrees, todos: e.todos};
  };
  assert.deepEqual(await spawnOf(`To-dos: #400 (and #371)\nWorktree: ${R}/rh-wt/tick-fix Branch: tick-fix from origin/main.`, "toolu_p1"),
    {worktree: R + "/rh-wt/tick-fix", branch: "tick-fix", worktrees: undefined, todos: [400, 371]}, "the plain line; a closing (and #n) adds the row");
  assert.deepEqual(await spawnOf(`To-do: #309\nWorktree: an old worktree ${R}/rh-wt/notices exists, clean and far behind (no work in it): remove it with git -C ${R}/rh worktree remove ${R}/rh-wt/notices, then create ${R}/rh-wt/notices2 on branch notices from origin/main.`, "toolu_p2"),
    {worktree: R + "/rh-wt/notices2", branch: "notices", worktrees: [R + "/rh-wt/notices", R + "/rh-wt/notices2"], todos: [309]}, "#309: the one to create, never the main checkout after -C");
  assert.deepEqual(await spawnOf(`To-do: #395\nWorktrees: ${R}/web-wt/listen (branch listen from origin/main) and, only if needed, ${R}/player-wt/listen. Never touch main checkouts.`, "toolu_p3"),
    {worktree: R + "/web-wt/listen", branch: "listen", worktrees: [R + "/web-wt/listen", R + "/player-wt/listen"], todos: [395]}, "#395: Worktrees:, (branch y)");
  assert.deepEqual(await spawnOf(`To-do: #352 (also covers #350 and #351)\nWorktree: \`${R}/rh-wt/settings\`.`, "toolu_p4"),
    {worktree: R + "/rh-wt/settings", branch: undefined, worktrees: undefined, todos: [352, 350, 351]});
  assert.deepEqual(await spawnOf(`To-do: #349\nRepos: app-one. Work only in git worktrees under ${R}/<repo>-wt/nr-relay, branch nr-relay.`, "toolu_p5"),
    {worktree: undefined, branch: undefined, worktrees: undefined, todos: [349]}, "#349: a template is no place (its git worktree add gives it)");
  for (const bad of ["Worktree: /a$(rm)/b Branch: b", "Worktree: relative/wt", "Worktree: /a/../etc", "To-do: #41 (see below)\nWorktree: see below"])
    assert.equal((await spawnOf(bad, "toolu_b" + bad.length)).worktree, undefined, bad);
});

test("hook: a worker's git worktree add and --agent-step ride its Bash activity", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const R = sb.root, cwd = R + "/demo-app";
  const bash = async command => {
    const before = autos(srv).length;
    await run({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd, permission_mode: "auto", agent_id: "agent-a1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command, description: "x"}}, env);
    const e = autos(srv).slice(before).find(x => x.event === "activity") || {};
    return {place: e.place, step: e.step};
  };
  assert.deepEqual(await bash(`git -C ${R}/app-one worktree add -b nr-relay ${R}/app-one-wt/nr-relay origin/main`), {place: {worktree: R + "/app-one-wt/nr-relay", branch: "nr-relay"}, step: undefined});
  assert.deepEqual(await bash(`cd ${R}/repo && git worktree add -q ../repo-wt/x`), {place: {worktree: R + "/repo-wt/x"}, step: undefined}, "relative to the cd");
  assert.deepEqual(await bash(`node /x/tools/bridge.mjs --agent-step ${R}/rh-wt/tick-fix 2`), {place: undefined, step: {n: 2, path: R + "/rh-wt/tick-fix"}});
  assert.deepEqual(await bash(`node /x/tools/bridge.mjs --agent-step --self 3 --undo`), {place: undefined, step: {n: 3, undo: true, path: cwd, self: true}});
  assert.deepEqual(await bash(`node /x/tools/bridge.mjs --agent-step 2 --self`), {place: undefined, step: {n: 2, path: cwd, self: true}}, "the flag after the number (to-do #737)");
  assert.deepEqual(await bash("cat > t.mjs <<'EOF'\nrun('node bridge.mjs --agent-step --self 2')\nEOF"), {place: undefined, step: undefined}, "a heredoc's text is data (to-do #439)");
  assert.deepEqual(await bash(`node /x/tools/bridge.mjs --agent-step a5ee6b 3`), {place: undefined, step: undefined}, "a row id is the CLI's alone");
  assert.deepEqual(await bash(`git worktree add "$HOME/wt"`), {place: undefined, step: undefined}, "a path with $ is never guessed");
});

test("store: a tick from any path the brief named, from inside it, and through a symlink finds the row", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-tick-")), real = realpathSync(dir);
  const wt = path.join(real, "rh-wt", "notices2"), link = path.join(real, "link");
  mkdirSync(path.join(wt, "sub"), {recursive: true}); symlinkSync(wt, link);
  try {
    const b = box();
    spawned(b, {worktree: wt, worktrees: [path.join(real, "rh-wt", "notices"), wt]});
    agentsApply(b, {worktree: path.join(real, "rh-wt", "notices"), event: "step", n: 1}, T0 + 5);
    agentsApply(b, {worktree: path.join(wt, "sub"), event: "step", n: 2}, T0 + 6);
    assert.deepEqual(ticks(b, "ag1"), [true, true, false]);
    agentsApply(b, {worktree: link + "/sub", event: "step", n: 3}, T0 + 7);
    assert.deepEqual(ticks(b, "ag1"), [true, true, true], "a symlinked path is compared by realpath");
    assert.equal(served(b, "ag1").wtAlt, undefined, "the extra paths are not served");
    assert.throws(() => agentsApply(b, {worktree: path.join(real, "elsewhere"), event: "step", n: 1}, T0 + 8), e => e.code === 404 && /--agent-step <id>/.test(e.message));
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test("store: the worker's own git worktree add places a row with none; a second one is one more path", () => {
  const b = box();
  spawned(b, {});
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "Run", place: {worktree: "/Users/x/ipad-wt/nr-relay", branch: "nr-relay"}}, T0 + 5);
  assert.equal(row(b, "ag1").worktree, "/Users/x/ipad-wt/nr-relay");
  assert.equal(row(b, "ag1").branch, "nr-relay");
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "Run", place: {worktree: "/Users/x/guitar-wt/nr-relay"}}, T0 + 6);
  assert.equal(row(b, "ag1").worktree, "/Users/x/ipad-wt/nr-relay", "the first stays the row's place");
  agentsApply(b, {worktree: "/Users/x/guitar-wt/nr-relay", event: "step", n: 2}, T0 + 7);
  assert.deepEqual(ticks(b, "ag1"), [false, true, false]);
});

test("store: the hook ticks the agent's own row whatever path it named; the CLI's same request then succeeds", () => {
  const b = box();
  spawned(b, {});                                    // #349: no place at all
  spawned(b, {worktree: "/Users/x/wt/other"}, "ag2", "tu2");
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "Run", step: {n: 1, path: "/Users/x/wt/typo"}}, T0 + 5);
  assert.deepEqual(ticks(b, "ag1"), [true, false, false]);
  const r = agentsApply(b, {worktree: "/Users/x/wt/typo", session: "s1", event: "step", n: 1}, T0 + 6);
  assert.equal(r.id, "ag1", "the CLI request of the same session finds the row whose hook noted this call");
  assert.throws(() => agentsApply(b, {worktree: "/Users/x/wt/typo", session: "s1", event: "step", n: 1}, T0 + 7), e => e.code === 404, "once (to-do #737)");
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "Run", step: {n: 2, path: "/Users/x/wt/other"}}, T0 + 7);
  assert.deepEqual(ticks(b, "ag1"), [true, false, false], "another live row's worktree: left to the CLI");
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "Run", step: {n: 1, undo: true}}, T0 + 8);
  assert.deepEqual(ticks(b, "ag1"), [false, false, false], "--undo");
});

test("store: a hook tick from a plain folder (the session's cwd) is never learned as the row's worktree", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-tick-"));
  try {
    const b = box();
    spawned(b, {worktree: "/Users/x/wt/one"});
    agentsAuto(b, {event: "activity", agentId: "ag1", what: "Run", step: {n: 1, path: dir}}, T0 + 5);
    assert.deepEqual(ticks(b, "ag1"), [true, false, false]);
    assert.deepEqual(row(b, "ag1").wtAlt, undefined);
    const wt = path.join(dir, "wt"); mkdirSync(wt); writeFileSync(path.join(wt, ".git"), "gitdir: /x/.git/worktrees/wt\n");
    agentsAuto(b, {event: "activity", agentId: "ag1", what: "Run", step: {n: 2, path: wt}}, T0 + 6);
    agentsApply(b, {worktree: wt, event: "step", n: 3}, T0 + 10 * 60 * 1000);
    assert.deepEqual(ticks(b, "ag1"), [true, true, true], "a linked worktree's top is learned: later CLI ticks match it");
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test("CLI: --agent-step . <n> is the current folder (realpath); --self is never a folder (tests/agent-self.test.mjs)", t => {
  const keep = process.env.CLAUDE_CODE_SESSION_ID;
  t.after(() => { if (keep == null) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = keep; });
  delete process.env.CLAUDE_CODE_SESSION_ID;
  assert.deepEqual(agentArgs(["--agent-step", ".", "2"], "--agent-step"), {worktree: realpathSync(process.cwd()), event: "step", n: 2});
  assert.deepEqual(agentArgs(["--agent-step", ".", "2", "--undo"], "--agent-step"), {worktree: realpathSync(process.cwd()), event: "step", n: 2, undo: true});
  assert.equal(agentArgs(["--agent-step", "--self", "2"], "--agent-step").worktree, undefined);
  assert.throws(() => agentArgs(["--agent-step", "--self", "wk", "2"], "--agent-step"));
});

test("restart: places, extra paths and steps survive a save and load", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-tick-")), file = path.join(dir, "agents.json");
  try {
    const b = box();
    spawned(b, {worktree: "/Users/x/wt/notices2", worktrees: ["/Users/x/wt/notices", "/Users/x/wt/notices2"]});
    agentsSave(file, b);
    const c = agentsLoad(file);
    agentsApply(c, {worktree: "/Users/x/wt/notices", event: "step", n: 1}, T0 + 5);
    agentsApply(c, {worktree: "/Users/x/wt/notices2", event: "step", n: 2}, T0 + 6);
    assert.deepEqual(ticks(c, "ag1"), [true, true, false]);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test("#371: a started row stays started while its agent was only guessed quiet, and across a restart; a real end frees it", () => {
  const b = box();
  spawned(b, {});
  const a = b.agents.concat(b.young).find(x => x.id === "ag1");
  const tb = {last: 0, next: 1, todos: [{id: 1, title: "Fix it", kind: "for-claude", created: T0, done: false}]};
  todosStart(tb, [1], a, T0);
  assert.equal(todoStarted(tb.todos[0]), true);
  // the reconcile's "no sign of life" (its transcript said finished while it waited on a background job)
  Object.assign(a, {state: "stopped", stopBy: "auto", ended: "no sign of life", lastAt: T0 + 1000});
  const rows = JSON.parse(JSON.stringify(b.agents.concat(b.young))); // what a restarted bridge reads back
  todosSettle(tb, rows, T0 + 40 * 60 * 1000);
  assert.equal(todoStarted(tb.todos[0]), true, "still started: the agent is revived by its next tool call");
  todosSettle(tb, rows, T0 + 1000 + WORK_GUESS_MS + 1);
  assert.equal(todoStarted(tb.todos[0]), false, "hours of silence: free again");
  const tb2 = {last: 0, next: 1, todos: [{id: 1, title: "Fix it", kind: "for-claude", created: T0, done: false}]};
  todosStart(tb2, [1], a, T0);
  todosSettle(tb2, [{...rows[0], ended: "session closed"}], T0 + 40 * 60 * 1000);
  assert.equal(todoStarted(tb2.todos[0]), false, "its session closed: a real end");
});

test("bridge: a tick by worktree path still lands after the bridge restarts", async t => {
  const jobs = tempDir(t, "nr-tick-jobs-"), state = tempDir(t, "nr-tick-state-"), port = testPort();
  const kids = [];
  stopFirst(t, () => Promise.all(kids.map(stopProc)));
  const start = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs, "--state-dir", state], {stdio: ["ignore", "pipe", "pipe"]});
    kids.push(child);
    let out = "";
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve(child); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
  const cli = (...args) => new Promise(resolve => {
    const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: tmpdir(), stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_CLI_RETRY_MS: "3000"}});
    let out = "", err = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
    c.on("exit", code => resolve({code, out, err}));
  });
  const wt = "/tmp/nr-tick-wt-" + port + "-" + process.pid; // a name no other run (another worktree's suite) can share
  let child = await start();
  let r = await cli("--agent-start", "wk", "--label", "Worker", "--worktree", wt);
  assert.equal(r.code, 0, r.err);
  r = await cli("--agent-steps", "wk", "Parse", "Tick", "Draw");
  assert.equal(r.code, 0, r.err);
  child.removeAllListeners("exit"); child.kill("SIGTERM");
  await new Promise(res => child.on("exit", res));
  child = await start();
  r = await cli("--agent-step", wt + "/sub", "2");
  assert.equal(r.code, 0, r.err); assert.match(r.out, /1 of 3 steps done/);
});
