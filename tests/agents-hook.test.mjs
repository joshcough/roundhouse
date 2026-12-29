// tests/agents-hook.test.mjs — tools/bridge-hook.mjs's automatic Agents panel rows (#1610, review R9) and the step-0a
// capture switch, run as a child process against a fake bridge. Inputs are SYNTHETIC (the documented shapes) until the
// step-0 captures replace them.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {writeFileSync, readdirSync, readFileSync, existsSync, utimesSync, mkdtempSync, mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv, fixture} from "./helpers/hook-runner.mjs";
import {jobCommand} from "../tools/job-label.mjs";

async function fakeBridge(t) {
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/grants") return sendJson(res, 200, {granted: false});
    if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: "sess-ai-1"});
    sendJson(res, 200, {ok: true});
  });
  t.after(() => srv.close());
  return srv;
}
const autosRaw = srv => srv.requests.filter(r => r.path === "/v1/agents/auto").map(r => r.json);
const autos = srv => autosRaw(srv).map(({pid, pidSession, ...b}) => b); // the Work reconcile's pid fields: their own test below
const paths = srv => srv.requests.map(r => r.method + " " + r.path);
const base = (sb, over) => ({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/guitar-app", permission_mode: "auto", ...over});
const SUB = "agent-a1";

// one input per automatic event, and the body each must post
const CASES = sb => [
  [base(sb, {hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "toolu_01", tool_input: {description: "Fix the scroll bug", prompt: "Do the thing", subagent_type: "general-purpose", model: "opus"}}),
    {event: "spawn", session: "sess-1", toolUseId: "toolu_01", description: "Fix the scroll bug", model: "opus", agentType: "general-purpose", prompt: "Do the thing"}],
  [base(sb, {hook_event_name: "SubagentStart", agent_id: SUB, agent_type: "general-purpose"}),
    {event: "start", session: "sess-1", agentId: SUB, agentType: "general-purpose", app: "guitar", cwd: sb.root + "/guitar-app"}],
  [base(sb, {hook_event_name: "PostToolUse", tool_name: "Agent", tool_use_id: "toolu_01", tool_input: {description: "Fix the scroll bug"}, tool_response: {agentId: SUB, status: "async_launched", resolvedModel: "claude-opus-5-5"}}),
    {event: "launched", agentId: SUB, toolUseId: "toolu_01", status: "async_launched", resolvedModel: "claude-opus-5-5"}],
  [base(sb, {hook_event_name: "PreToolUse", agent_id: SUB, agent_type: "general-purpose", tool_name: "Read", tool_input: {file_path: sb.root + "/guitar-app/src/a.swift"}}),
    {event: "activity", agentId: SUB, what: "Read guitar-app/src/a.swift"}],
  [base(sb, {hook_event_name: "PostToolUse", agent_id: SUB, tool_name: "SendMessage", tool_input: {to: "main", message: "halfway"}, tool_response: {}}),
    {event: "message", agentId: SUB, from: "agent", text: "halfway"}],
  [base(sb, {hook_event_name: "PostToolUse", tool_name: "SendMessage", tool_input: {to: SUB, message: "carry on"}, tool_response: {}}),
    {event: "message", agentId: SUB, from: "main", text: "carry on"}],
  [base(sb, {hook_event_name: "PreToolUse", agent_id: SUB, tool_name: "SubagentHandback", tool_input: {message: "Pushed abc"}}),
    {event: "handback", agentId: SUB, phase: "pre", text: "Pushed abc"}],
  [base(sb, {hook_event_name: "PostToolUse", agent_id: SUB, tool_name: "Bash", tool_input: {command: "sleep 45", run_in_background: true}, tool_response: {backgroundTaskId: "bash_7"}}),
    {event: "task", session: "sess-1", taskId: "bash_7", type: "shell", label: "Waiting 45 s", auto: true, cmd: "sleep 45", agentId: SUB}],
  [base(sb, {hook_event_name: "SubagentStop", agent_id: SUB, agent_type: "general-purpose", last_assistant_message: "x", background_tasks: [{id: "bash_7", type: "bash", status: "running"}, {id: "bash_1", status: "completed"}]}),
    {event: "stop", agentId: SUB, inFlight: ["bash_7"], cwd: sb.root + "/guitar-app", session: "sess-1", tasks: [{id: "bash_7", type: "shell", status: "running", label: "Shell job", auto: true}, {id: "bash_1", type: "shell", status: "completed", label: "Shell job", auto: true}]}],
  [base(sb, {hook_event_name: "SessionEnd", reason: "logout"}),
    {event: "session-end", session: "sess-1", reason: "logout"}],
  [base(sb, {hook_event_name: "PostToolUseFailure", tool_name: "Agent", tool_use_id: "toolu_09", tool_input: {}, error: "Model not found\nmore"}),
    {event: "failed", toolUseId: "toolu_09", error: "Model not found\nmore"}],
];

test("hook 17, 18: each automatic event posts its body to /v1/agents/auto; stdout empty, exit 0, every time", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  for (const [input, want] of CASES(sb)) {
    const before = autos(srv).length;
    const r = await run(input, hookEnv(sb, {BRIDGE_URL: srv.url}));
    assert.deepEqual([r.code, r.out], [0, ""], input.hook_event_name + " " + (input.tool_name || ""));
    const got = autos(srv).slice(before);
    assert.deepEqual(got, [want], input.hook_event_name + " " + (input.tool_name || ""));
  }
});

test("hook, real captures (step 0a fixtures): launch, background Bash, message, hand-back attempt and delivery post what the bridge expects; a failed delivery posts no done", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  for (const name of ["agent-launched", "agent-bg-bash", "agent-send-message", "agent-handback-pre", "agent-handback-post"]) {
    const r = await run(fixture(name, sb), env);
    assert.deepEqual([r.code, r.out], [0, ""], name);
  }
  assert.deepEqual(autos(srv), [
    {event: "launched", agentId: "agent-cap-1", toolUseId: "toolu_cap_01", status: "async_launched", resolvedModel: "claude-haiku-5-5"},
    {event: "task", session: "sess-ai-1", taskId: "bzw3twjxt", type: "shell", label: "Capture test sleep", cmd: "sleep 45", agentId: "agent-cap-1"},
    {event: "message", agentId: "agent-cap-1", from: "agent", text: "capture test: background sleep finished"},
    {event: "handback", agentId: "agent-cap-1", phase: "pre", text: "capture test done"},
    {event: "handback", agentId: "agent-cap-1", phase: "post", text: "capture test done"},
  ]);
  srv.requests.length = 0;
  await run(fixture("agent-handback-post", sb, {tool_response: {success: false, message: "refused"}}), env);
  assert.deepEqual(autos(srv), [], "an undelivered hand-back is not a delivery");
});

test("hook 22: SubagentStop still posts /v1/asks-gone; SessionEnd passes its reason", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  await run(base(sb, {hook_event_name: "SubagentStop", agent_id: SUB}), hookEnv(sb, {BRIDGE_URL: srv.url}));
  await run(base(sb, {hook_event_name: "SessionEnd", reason: "clear"}), hookEnv(sb, {BRIDGE_URL: srv.url}));
  assert.deepEqual(srv.requests.filter(r => r.path === "/v1/asks-gone").map(r => r.json), [{session: "sess-1", agent_id: SUB}, {session: "sess-1", reason: "clear"}]);
});

// What "fast" and "inside the caps" stand for, read from the hook's own trace (NR_HOOK_TRACE), not from a stopwatch: a
// node start alone can take seconds on a loaded runner. Down: every request fails at once (refused, not timed out), none
// is retried, nothing sleeps, and after a failed heartbeat no agent-row post is even tried. Stuck: each request is cut
// off at its own cap (1 s for SubagentStart; 0.8 s heartbeat then the 2 s grant check for a subagent's PreToolUse),
// nothing retries or sleeps. A generous wall-clock check stays: the hook never hangs on a bridge that never answers.
const traced = async (input, env) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "nr-hook-trace-")), "trace.jsonl");
  const t0 = Date.now(), r = await run(input, {...env, NR_HOOK_TRACE: file});
  return {...r, took: Date.now() - t0, trace: existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []};
};
const GENEROUS_MS = 15000; // far under "hangs", far over any node start

test("hook 18 (R9): bridge down = exit 0, no output, every request refused once, no retry, no sleep", async t => {
  const sb = sandbox();
  const closed = http.createServer(); await new Promise(r => closed.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + closed.address().port; await new Promise(r => closed.close(r)); // a port nobody holds: ECONNREFUSED
  for (const env of [hookEnv(sb), hookEnv(sb, {BRIDGE_URL: url})]) { // hookEnv's own default (port 9, refused by fetch itself) and a real closed port
    for (const [input] of CASES(sb)) {
      const name = input.hook_event_name + " " + (input.tool_name || "") + " " + env.BRIDGE_URL, r = await traced(input, env);
      assert.deepEqual([r.code, r.out], [0, ""], name);
      assert.ok(r.trace.length >= 1, name + ": it tried the bridge");
      assert.deepEqual(r.trace.filter(e => "sleep" in e), [], name + ": never sleeps");
      assert.deepEqual(r.trace.filter(e => e.end === "timeout" || typeof e.end === "number"), [], name + ": every request failed at once: " + JSON.stringify(r.trace));
      const reqs = r.trace.map(e => e.req);
      assert.equal(new Set(reqs).size, reqs.length, name + ": no request retried: " + reqs);
      if (reqs[0] === "POST /v1/ai-session/heartbeat") assert.ok(!reqs.includes("POST /v1/agents/auto"), name + ": a failed heartbeat costs nothing more");
      assert.ok(r.took < GENEROUS_MS, name + ": " + r.took + " ms");
    }
  }
});

test("hook 18 (R9): a stuck bridge = exit 0, no output; each request cut off at its own cap, no retry, no sleep", async t => {
  const sb = sandbox();
  const stuck = http.createServer(() => {}); // accepts, never answers
  await new Promise(r => stuck.listen(0, "127.0.0.1", r));
  t.after(() => { stuck.closeAllConnections(); stuck.close(); });
  const env = hookEnv(sb, {BRIDGE_URL: "http://127.0.0.1:" + stuck.address().port, NR_HOOK_NET_MS: ""}); // the real caps
  for (const [input, want] of [
    [CASES(sb)[1][0], [{req: "POST /v1/agents/auto", ms: 1000, end: "timeout"}]], // SubagentStart: 1 s
    [CASES(sb)[3][0], [{req: "POST /v1/ai-session/heartbeat", ms: 800, end: "timeout"}, {req: "GET /v1/grants", ms: 2000, end: "timeout"}]], // a subagent's PreToolUse: no auto post after a failed heartbeat
  ]) {
    const r = await traced(input, env);
    assert.deepEqual([r.code, r.out], [0, ""], input.hook_event_name);
    assert.deepEqual(r.trace, want, input.hook_event_name);
    assert.ok(r.took < GENEROUS_MS, input.hook_event_name + ": " + r.took + " ms");
  }
});

test("hook 18 (R9): an ordinary main-session tool call makes exactly today's requests", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  await run(base(sb, {hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {file_path: "/x"}, tool_response: {}}), hookEnv(sb, {BRIDGE_URL: srv.url}));
  assert.deepEqual(paths(srv), ["POST /v1/ai-session/heartbeat"]);
  srv.requests.length = 0;
  await run(base(sb, {hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {file_path: "/x"}}), hookEnv(sb, {BRIDGE_URL: srv.url}));
  assert.deepEqual(paths(srv), ["POST /v1/ai-session/heartbeat", "GET /v1/grants"]);
  assert.equal(existsSync(path.join(sb.state, "agent-act")), false, "no stamp written");
});

test("hook 19: PreToolUse(Agent) still runs the grant check; a guard's deny is still printed and the step still posts", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  await run(CASES(sb)[0][0], hookEnv(sb, {BRIDGE_URL: srv.url}));
  assert.ok(paths(srv).includes("GET /v1/grants"));
  const r = await run(base(sb, {hook_event_name: "PreToolUse", agent_id: SUB, tool_name: "Bash", tool_input: {command: "tools/test.sh full", description: "Run all tests"}}), hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_NOW: "2026-12-03T12:00:00"}));
  assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny");
  assert.deepEqual(autos(srv).at(-1), {event: "activity", agentId: SUB, what: "Run all tests"});
});

test("hook 20: a subagent's steps post once per 20 s per agent; Bash always posts", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const step = (tool, input, id = SUB) => run(base(sb, {hook_event_name: "PreToolUse", agent_id: id, tool_name: tool, tool_input: input}), env);
  await step("Read", {file_path: "/a"}); await step("Grep", {pattern: "x"}); await step("Read", {file_path: "/b"}, "agent-b2");
  await step("Bash", {command: "make", description: "Build the new thing"}); await step("Bash", {command: "make", description: "Build again"});
  assert.deepEqual(autos(srv).map(b => [b.agentId, b.what]), [[SUB, "Read a"], ["agent-b2", "Read b"], [SUB, "Build the new thing"], [SUB, "Build again"]]);
});

test("hook 21: out of scope, a bridge child, the off-switch file, a bad id: no automatic request at all", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  const start = over => base(sb, {hook_event_name: "SubagentStart", agent_id: SUB, ...over});
  await run(start({cwd: "/tmp/elsewhere"}), hookEnv(sb, {BRIDGE_URL: srv.url}));
  await run(start(), hookEnv(sb, {BRIDGE_URL: srv.url, NR_BRIDGE_CHILD: "1"}));
  await run(start({agent_id: "bad id/../x"}), hookEnv(sb, {BRIDGE_URL: srv.url}));
  writeFileSync(path.join(sb.state, "auto-agents.off"), "");
  for (const [input] of CASES(sb)) await run(input, hookEnv(sb, {BRIDGE_URL: srv.url}));
  assert.deepEqual(autos(srv), []);
});

test("hook 26 (R5): a step never carries the tool's input: Bash without a description, a URL's path and query, an MCP tool, a file outside the tree", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const step = (tool, input, id) => run(base(sb, {hook_event_name: "PreToolUse", agent_id: id, tool_name: tool, tool_input: input}), env);
  await step("Bash", {command: "curl -H 'Authorization: Bearer SECRET1' x"}, "s1");
  await step("WebFetch", {url: "https://api.example.com/v1/x?token=SECRET2", prompt: "SECRET3"}, "s2");
  await step("mcp__mail__send", {to: "a@b", body: "SECRET4"}, "s3");
  await step("Read", {file_path: "/Users/someone/.ssh/SECRET5/id_rsa"}, "s4");
  const all = autos(srv);
  assert.deepEqual(all.map(b => b.what), ["Run a shell command", "Look up api.example.com", "Use mcp__mail__send", "Read id_rsa"]);
  assert.ok(!JSON.stringify(all).includes("SECRET"));
});

test("capture (step 0a): the flag file copies each input (strings cut to 200) to hook-capture.d, before the scope check; silent; stale flag = off", async t => {
  const sb = sandbox();
  const flag = path.join(sb.state, "hook-capture"), dir = path.join(sb.state, "hook-capture.d");
  const r0 = await run(base(sb, {hook_event_name: "PostToolUse", tool_name: "Read"}), hookEnv(sb));
  assert.equal(existsSync(dir), false, "off by default");
  writeFileSync(flag, "");
  const r = await run(base(sb, {cwd: "/tmp/elsewhere", hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: {prompt: "p".repeat(500)}}), hookEnv(sb));
  assert.deepEqual([r0.out, r.out, r.code], ["", "", 0]);
  const files = readdirSync(dir);
  assert.equal(files.length, 1); assert.match(files[0], /^001-\d+-\d+-PreToolUse-Agent\.json$/);
  assert.equal(JSON.parse(readFileSync(path.join(dir, files[0]), "utf8")).tool_input.prompt.length, 200);
  const old = (Date.now() - 31 * 60 * 1000) / 1000; utimesSync(flag, old, old);
  await run(base(sb, {hook_event_name: "PostToolUse", tool_name: "Read"}), hookEnv(sb));
  assert.equal(readdirSync(dir).length, 1, "stops by itself after 30 minutes");
});

test("hook, unsaved files (#1702): start and stop carry the folder; an edit carries its file only when it is under the tree; out of scope posts nothing", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  await run(base(sb, {hook_event_name: "SubagentStart", agent_id: SUB, agent_type: "general-purpose", cwd: sb.root + "/chat-app/sub"}), env);
  await run(base(sb, {hook_event_name: "SubagentStop", agent_id: SUB, cwd: sb.root + "/chat-app/sub"}), env);
  await run(base(sb, {hook_event_name: "PreToolUse", agent_id: SUB, tool_name: "Edit", tool_input: {file_path: sb.root + "/roundhouse-states/bridge/agents.mjs"}}), env);
  await run(base(sb, {hook_event_name: "PreToolUse", agent_id: "agent-b2", tool_name: "Write", tool_input: {file_path: "/etc/elsewhere.txt"}}), env);
  await run(base(sb, {hook_event_name: "PreToolUse", agent_id: "agent-c3", tool_name: "Read", tool_input: {file_path: sb.root + "/chat-app/a.swift"}}), env);
  const got = autos(srv);
  assert.deepEqual(got.map(g => [g.event, g.cwd, g.file]), [["start", sb.root + "/chat-app/sub", undefined], ["stop", sb.root + "/chat-app/sub", undefined],
    ["activity", undefined, sb.root + "/roundhouse-states/bridge/agents.mjs"], ["activity", undefined, undefined], ["activity", undefined, undefined]]);
  const n = got.length;
  await run(base(sb, {hook_event_name: "SubagentStart", agent_id: "agent-d4", cwd: "/tmp/outside"}), env);
  assert.equal(autos(srv).length, n, "a session outside the tree posts nothing, so no folder leaves it");
});

test("hook: a while-loop Bash with a description takes that description as the job title, never the guessed label", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const cmd = "while ! grep -q DONE /tmp/x/build.log; do sleep 5; done";
  await run(base(sb, {hook_event_name: "PostToolUse", agent_id: SUB, tool_name: "Bash", tool_input: {command: cmd, description: "Wait for the iPad build to finish", run_in_background: true}, tool_response: {backgroundTaskId: "bloop0001"}}), env);
  const [e] = autos(srv);
  assert.equal(e.label, "Wait for the iPad build to finish");
  assert.equal("auto" in e, false, "a description is kept, not marked as made up");
});

test("hook #1784: a stop while it waits on a Bash Claude Code moved to the background, a Monitor and a background agent names them as its own (read from its transcript)", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const transcript = new URL("./fixtures/hooks/agent-bg-transcript.jsonl", import.meta.url).pathname;
  const r = await run(fixture("agent-stop-bg", sb, {agent_transcript_path: transcript}), env);
  assert.deepEqual([r.code, r.out], [0, ""]);
  assert.deepEqual(autos(srv), [{event: "stop", agentId: "agent-cap-2", inFlight: ["bvcm266ky", "bn3ets7nr", "bu33j8kzc", "a1a41b649c7f10802", "ac7776a31522a8973"],
    own: ["byhneh8dt", "b5288r8jx", "bvcm266ky", "bn3ets7nr", "a1a41b649c7f10802"], cwd: sb.root + "/guitar-app",
    session: "sess-ai-1", tasks: [{id: "byhneh8dt", type: "shell", status: "completed", label: "Run baseline frame-log UI test on simulator"}, {id: "bvcm266ky", type: "shell", status: "running", label: "Run frame-log UI test on the fix"}, {id: "bn3ets7nr", type: "monitor", status: "running", label: "after-fix frame-log run finishes"}]}], "the session's tasks ride along: no subagents, no watcher");
  srv.requests.length = 0;
  await run(fixture("agent-stop-bg", sb, {agent_transcript_path: "/nonexistent/x.jsonl"}), env);
  assert.equal("own" in autos(srv)[0], false, "no transcript: no own list, the stop still posts");
});

test("hook #1784: a Bash moved to the background after its timeout, and a Monitor, post their task ids as task events", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  await run(base(sb, {hook_event_name: "PostToolUse", agent_id: SUB, tool_name: "Bash", tool_input: {command: "nr-test x"}, tool_response: {stdout: "waiting\nCommand was moved to the background (ID: bvcm266ky) after running for 180s. Output is being written to: /tmp/tasks/bvcm266ky.output."}}), env);
  await run(base(sb, {hook_event_name: "PostToolUse", agent_id: SUB, tool_name: "Monitor", tool_input: {command: "until x; do sleep 5; done"}, tool_response: "Monitor started (task bn3ets7nr, expires in 15m unless the source ends first)"}), env);
  await run(base(sb, {hook_event_name: "PostToolUse", agent_id: SUB, tool_name: "Bash", tool_input: {command: "ls"}, tool_response: {stdout: "a b", id: "zz"}}), env);
  assert.deepEqual(autos(srv), [{event: "task", session: "sess-1", taskId: "bvcm266ky", type: "shell", label: "Running tests", auto: true, cmd: "nr-test x", agentId: SUB}, {event: "task", session: "sess-1", taskId: "bn3ets7nr", type: "monitor", label: "Waiting until x", auto: true, cmd: "until x; do sleep 5; done", agentId: SUB}]);
});

test("hook #2009: the spawn carries the brief's Worktree/Branch line (repo from a linked worktree's .git), checked, first 8 KB; no git runs", async t => {
  const {execFileSync} = await import("node:child_process");
  const {mkdirSync, chmodSync} = await import("node:fs");
  const sb = sandbox(), srv = await fakeBridge(t);
  const main = path.join(sb.root, "roundhouse"), wt = path.join(sb.root, "wt", "cb-2009");
  const git = (...a) => execFileSync("git", a, {stdio: "ignore", env: {...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t"}});
  git("init", "-q", "-b", "main", main);
  writeFileSync(path.join(main, "a.txt"), "a"); git("-C", main, "add", "."); git("-C", main, "commit", "-qm", "a");
  git("-C", main, "worktree", "add", "-q", "-b", "auto-place", wt);
  const spy = path.join(sb.state, "spybin"), mark = path.join(sb.state, "git-ran"); mkdirSync(spy);
  writeFileSync(path.join(spy, "git"), "#!/bin/sh\necho x >> " + mark + "\nexit 1\n"); chmodSync(path.join(spy, "git"), 0o755);
  const env = hookEnv(sb, {BRIDGE_URL: srv.url, PATH: spy + ":/usr/bin:/bin:" + path.dirname(process.execPath)});
  const spawnOf = async (prompt, description = "Build the new thing") => {
    const before = autos(srv).length;
    const r = await run(base(sb, {hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "toolu_2009", tool_input: {description, prompt, subagent_type: "general-purpose"}}), env);
    assert.deepEqual([r.code, r.out], [0, ""]);
    return autos(srv).slice(before)[0];
  };
  const placeOf = e => ({repo: e.repo, branch: e.branch, worktree: e.worktree});
  const SECRET = "SENTINEL-2009-not-a-field";
  assert.deepEqual(placeOf(await spawnOf("Fix it.\n" + SECRET + "\nWorktree: " + wt + " Branch: auto-place\nmore " + SECRET)), {repo: "roundhouse", branch: "auto-place", worktree: wt});
  assert.deepEqual(placeOf(await spawnOf("Branch: `feat/x`.\nWorktree: `/Users/x/wt/later`.")), {repo: undefined, branch: "feat/x", worktree: "/Users/x/wt/later"}, "either order, adjacent lines, quoted; not made yet: no repo");
  assert.deepEqual(placeOf(await spawnOf("Worktree: /Users/x/wt/only")), {repo: undefined, branch: undefined, worktree: "/Users/x/wt/only"});
  for (const bad of ["Worktree: relative/wt Branch: b", "Worktree: /a/../etc Branch: b", "Worktree: /a//b Branch: b", "x".repeat(8200) + "\nWorktree: /Users/x/wt/late Branch: b", "no place here", "Worktree: /a$(rm)/b Branch: b"])
    assert.deepEqual(placeOf(await spawnOf(bad)), {repo: undefined, branch: undefined, worktree: undefined}, bad.slice(0, 40));
  const odd = await spawnOf("Worktree: /Users/x/wt/ok Branch: a;b");
  assert.deepEqual(placeOf(odd), {repo: undefined, branch: undefined, worktree: "/Users/x/wt/ok"}, "a bad branch is dropped, the worktree kept");
  const keys = Object.keys(await spawnOf("Worktree: " + wt + " Branch: auto-place", "  Two\n words here  "));
  assert.deepEqual(keys.sort(), ["agentType", "branch", "description", "event", "model", "prompt", "repo", "session", "toolUseId", "worktree"], "only the parsed fields are added");
  assert.equal(autos(srv).at(-1).description, "Two words here", "the label is the description, on one line");
  assert.equal(existsSync(mark), false, "no git call on PreToolUse");
});

test("hook #2009, code review: <worktree>/.git that is a pipe, a device link, a big file or a folder is never read (no hang, no repo)", async t => {
  const {execFileSync} = await import("node:child_process");
  const {mkdirSync, symlinkSync} = await import("node:fs");
  const sb = sandbox(), srv = await fakeBridge(t);
  const dir = name => { const d = path.join(sb.root, "wt", name); mkdirSync(d, {recursive: true}); return d; };
  const line = "gitdir: " + sb.root + "/roundhouse/.git/worktrees/x\n";
  const pipe = dir("pipe"); execFileSync("mkfifo", [path.join(pipe, ".git")]);
  const dev = dir("dev"); symlinkSync("/dev/zero", path.join(dev, ".git"));
  const big = dir("big"); writeFileSync(path.join(big, ".git"), line + "x".repeat(8000));
  const folder = dir("folder"); mkdirSync(path.join(folder, ".git"));
  const ok = dir("ok"); writeFileSync(path.join(ok, ".git"), line);
  for (const [wt, repo] of [[pipe], [dev], [big], [folder], [ok, "roundhouse"]]) {
    const before = autos(srv).length, started = Date.now();
    const r = await run(base(sb, {hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "toolu_2009b", tool_input: {description: "Build the new thing", prompt: "Worktree: " + wt + " Branch: b"}}), hookEnv(sb, {BRIDGE_URL: srv.url}));
    assert.deepEqual([r.code, r.out], [0, ""], wt);
    assert.ok(Date.now() - started < 15000, "no wait on " + wt); // a blocking read of a fifo or /dev/zero never returns: generous, only a hang fails it
    const e = autos(srv).slice(before)[0];
    assert.deepEqual([e.worktree, e.branch, e.repo], [wt, "b", repo], wt);
  }
  const before = autos(srv).length;
  await run(base(sb, {hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "toolu_2009c", tool_input: {description: "Build the new thing", prompt: "Goal: put it in a worktree: see below\nWorktree: /a/../etc\nWorktree: " + ok + " Branch: b"}}), hookEnv(sb, {BRIDGE_URL: srv.url}));
  assert.equal(autos(srv).slice(before)[0].worktree, ok, "a line that is not a place is passed over, never used; the real line after it counts");
});

// ---- background work as rows (the Work panel, docs/plans/2026-12-11-session-bg-tasks.md)
test("hook, Work panel: the MAIN session's background Bash, moved Bash, Monitor and Workflow post task events with the output path; the watcher is an ignore; an ordinary Bash posts nothing", async t => {
  const {mkdirSync} = await import("node:fs");
  const sb = sandbox(), srv = await fakeBridge(t), base_ = path.join(sb.state, "tmpclaude");
  const tasks = path.join(base_, "-proj", "sess-1", "tasks"); mkdirSync(tasks, {recursive: true});
  writeFileSync(path.join(tasks, "bmoved01.output"), "x\n");
  const env = hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_TASKS_BASE: base_});
  const main = over => base(sb, {hook_event_name: "PostToolUse", transcript_path: "/x/projects/-proj/sess-1.jsonl", ...over});
  await run(main({tool_name: "Bash", tool_input: {command: "npm test", description: "Dry run: Collaterals", run_in_background: true}, tool_response: {stdout: "", backgroundTaskId: "bdry0001", backgroundOutputPath: path.join(tasks, "bdry0001.output")}}), env);
  await run(main({tool_name: "Bash", tool_input: {command: "make all"}, tool_response: {stdout: "Command was moved to the background (ID: bmoved01) after running for 120s."}}), env);
  await run(main({tool_name: "Monitor", tool_input: {description: "deploy finishes", command: "until x; do sleep 5; done"}, tool_response: "Monitor started (task bmon0001, expires in 15m)"}), env);
  await run(main({tool_name: "Workflow", tool_input: {name: "nightly-review"}, tool_response: {taskId: "wflow0001"}}), env);
  await run(main({tool_name: "Bash", tool_input: {command: "zsh ~/x/tools/term-watch.sh", description: "Start the bridge watcher", run_in_background: true}, tool_response: {backgroundTaskId: "bwatch01"}}), env);
  await run(main({tool_name: "Bash", tool_input: {command: "ls"}, tool_response: {stdout: "a b", id: "zz"}}), env);
  await run(main({tool_name: "Bash", tool_input: {command: "x", run_in_background: true}, tool_response: {backgroundTaskId: "bout0001", backgroundOutputPath: "/etc/passwd"}}), env);
  assert.deepEqual(autos(srv), [
    {event: "task", session: "sess-1", taskId: "bdry0001", type: "shell", label: "Dry run: Collaterals", cmd: "npm test", out: path.join(tasks, "bdry0001.output")},
    {event: "task", session: "sess-1", taskId: "bmoved01", type: "shell", label: "Building", auto: true, cmd: "make all", out: path.join(tasks, "bmoved01.output")},
    {event: "task", session: "sess-1", taskId: "bmon0001", type: "monitor", label: "deploy finishes", cmd: "until x; do sleep 5; done"}, // to-do #958: a wait, not a Service
    {event: "task", session: "sess-1", taskId: "wflow0001", type: "workflow", label: "nightly-review"},
    {event: "task", session: "sess-1", taskId: "bwatch01", ignore: true},
    {event: "task", session: "sess-1", taskId: "bout0001", type: "shell", label: "Running x", auto: true, cmd: "x"},
  ], "the moved Bash's path is found from the transcript's project; a path outside the tasks folder is dropped");
});

test("hook, Work panel: a Stop sends the session's background_tasks (no subagents, no watcher); an empty list only from a session that started work", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_TASKS_BASE: path.join(sb.state, "none")});
  const stop = list => base(sb, {hook_event_name: "Stop", stop_hook_active: false, session_id: "sess-9", background_tasks: list});
  await run(stop([]), env);
  assert.deepEqual(autos(srv), [], "a session that never started work sends no empty list");
  await run(stop([{id: "bdry0001", type: "shell", status: "running", description: "Dry run: Cases"}, {id: "bdry0002", type: "shell", status: "failed", command: "npm run x"},
    {id: "bw", type: "shell", status: "running", description: "Start the home bridge watcher", command: "zsh tools/term-watch.sh"}, {id: "a123", type: "subagent", status: "running", description: "Fable review"}, {id: "bad id!", status: "running"}]), env);
  assert.deepEqual(autos(srv), [{event: "tasks", session: "sess-9", tasks: [{id: "bdry0001", type: "shell", status: "running", label: "Dry run: Cases"}, {id: "bdry0002", type: "shell", status: "failed", label: "Running npm", auto: true, cmd: "npm run x"}]}]);
  srv.requests.length = 0;
  await run(base(sb, {hook_event_name: "PostToolUse", session_id: "sess-9", tool_name: "Bash", tool_input: {command: "x", run_in_background: true}, tool_response: {backgroundTaskId: "bdry0003"}}), env);
  await run(stop([]), env);
  assert.deepEqual(autos(srv).map(b => [b.event, b.tasks]), [["task", undefined], ["tasks", []]], "after a task, an empty list is sent (it ends rows)");
  srv.requests.length = 0;
  await run(stop(Array.from({length: 60}, (_, i) => ({id: "b" + i, type: "shell", status: "running"}))), env);
  const got = autos(srv)[0];
  assert.deepEqual([got.tasks.length, got.capped], [50, true], "a long list is cut at 50 and says so");
});

test("hook, Work panel: a \"description\" that is only the command's text is none: the job gets a plain label, auto", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_TASKS_BASE: path.join(sb.state, "none")});
  const cmd = "cd /home/me/dev/me/roundhouse-wt/cistop; (time npm test) > /private/tmp/x/cistop-full2.log 2>&1; tail -3 /private/tmp/x/cistop-full2.log";
  await run(base(sb, {hook_event_name: "Stop", stop_hook_active: false, session_id: "sess-c", background_tasks: [
    {id: "bc1", type: "shell", status: "running", description: cmd.slice(0, 80), command: cmd},
    {id: "bc2", type: "shell", status: "running", description: "npm test", command: "npm test"},
    {id: "bc3", type: "shell", status: "running", description: "Commit and ship the follow-up", command: "for r in a b; do cd ~/dev/o/$r && git commit -qm x; done"}]}), env);
  assert.deepEqual(autos(srv)[0].tasks.map(x => [x.label, !!x.auto]), [["Running tests (roundhouse · cistop)", true], ["Running tests", true], ["Commit and ship the follow-up", false]]);
  srv.requests.length = 0;
  await run(base(sb, {hook_event_name: "PostToolUse", session_id: "sess-c", tool_name: "Bash", tool_input: {command: cmd, description: cmd, run_in_background: true}, tool_response: {backgroundTaskId: "bc4"}}), env);
  assert.deepEqual(autos(srv).map(b => [b.label, !!b.auto]), [["Running tests (roundhouse · cistop)", true]]);
});

test("hook, Work panel: system and service jobs (tests/fixtures/job-kinds.json): flags only, never the command; a Monitor by its command (a wait is a Job, a tail -f a Service), a Workflow never", async t => {
  const {readFileSync} = await import("node:fs");
  const {cases} = JSON.parse(readFileSync(new URL("./fixtures/job-kinds.json", import.meta.url), "utf8"));
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_TASKS_BASE: path.join(sb.state, "none")});
  // the Stop list: every case at once
  await run(base(sb, {hook_event_name: "Stop", stop_hook_active: false, session_id: "sess-k", background_tasks: cases.map((c, i) => ({id: "bk" + i, type: "shell", status: "running", command: c.command, description: c.description}))}), env);
  const [stop] = autos(srv), byId = Object.fromEntries(stop.tasks.map(x => [x.id, x]));
  cases.forEach((c, i) => {
    const x = byId["bk" + i];
    if (!x) { assert.ok(/term-watch\.sh/.test(c.command), "only the watcher is left out: " + c.command); return; }
    assert.deepEqual([!!x.system, !!x.service], [c.system, c.service], c.command);
    assert.equal(x.label.includes(c.command), false, "the label never carries the raw command");
    assert.equal(x.cmd, jobCommand(c.command), "the command rides along masked");
  });
  // the PostToolUse path: the screenshot's changes poll, an ordinary server, a one-off, a Monitor, a Workflow
  srv.requests.length = 0;
  const post = (tool, input, id) => run(base(sb, {hook_event_name: "PostToolUse", session_id: "sess-k", tool_name: tool, tool_input: input, tool_response: tool === "Bash" ? {backgroundTaskId: id} : tool === "Monitor" ? "Monitor started (task " + id + ", expires in 15m)" : {taskId: id}}), env);
  await post("Bash", {command: "node ~/.claude-home/changes-poll.mjs", description: "Start the MR changes poll", run_in_background: true}, "bp1");
  await post("Bash", {command: "python3 -m http.server 8765", run_in_background: true}, "bp2");
  await post("Bash", {command: "npm test", description: "Run the tests", run_in_background: true}, "bp3");
  await post("Monitor", {description: "deploy finishes", command: "until x; do sleep 5; done"}, "bp4");
  await post("Workflow", {name: "watch-and-serve"}, "bp5");
  await post("Monitor", {command: "tail -f /var/log/app.log"}, "bp6");
  assert.deepEqual(autos(srv).map(b => [b.taskId, b.label, !!b.system, !!b.service]), [
    ["bp1", "Start the MR changes poll", true, true], ["bp2", "Dev server on port 8765", false, true], ["bp3", "Run the tests", false, false], ["bp4", "deploy finishes", false, false], ["bp5", "watch-and-serve", false, false], ["bp6", autos(srv)[5].label, false, true]]);
});

test("hook, Work reconcile: the Claude Code pid goes with an event only when <config dir>/sessions/<ppid>.json names the session; never with activity", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), cfg = mkdtempSync(path.join(tmpdir(), "nr-hook-cfg-"));
  mkdirSync(path.join(cfg, "sessions"));
  const env = hookEnv(sb, {BRIDGE_URL: srv.url, CLAUDE_CONFIG_DIR: cfg});
  const [start, , , activity] = CASES(sb);
  await run(start[0], env);
  assert.deepEqual((({pid, pidSession}) => ({pid, pidSession}))(autosRaw(srv).pop()), {pid: 0, pidSession: "sess-1"}, "no sessions file: pid 0 (the bridge forgets an old one)");
  writeFileSync(path.join(cfg, "sessions", process.pid + ".json"), JSON.stringify({pid: process.pid, sessionId: "another"}));
  await run(start[0], env);
  assert.equal(autosRaw(srv).pop().pid, 0, "another session's file");
  writeFileSync(path.join(cfg, "sessions", process.pid + ".json"), JSON.stringify({pid: process.pid, sessionId: "sess-1"}));
  await run(start[0], env);
  assert.deepEqual((({pid, pidSession}) => ({pid, pidSession}))(autosRaw(srv).pop()), {pid: process.pid, pidSession: "sess-1"});
  await run(activity[0], env);
  assert.equal("pid" in autosRaw(srv).pop(), false, "activity: no file read");
});

test("description required: a background Bash or an agent spawn with a missing, short, generic or command-copy description is denied; good ones and foreground Bash pass", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const pre = (tool, tool_input) => run(base(sb, {hook_event_name: "PreToolUse", tool_name: tool, tool_use_id: "toolu_d1", tool_input}), env);
  const GOOD = "Wait for the roundhouse CI run to finish";
  const bad = [
    ["Bash", {command: "sleep 30", run_in_background: true}],
    ["Bash", {command: "sleep 30", run_in_background: true, description: "Wait CI"}],
    ["Bash", {command: "sleep 30", run_in_background: true, description: "Run a shell command"}],
    ["Bash", {command: "sleep 30", run_in_background: true, description: "Polling"}],
    ["Bash", {command: "gh run watch 123 --exit-status", run_in_background: true, description: "gh run watch 123 --exit-status"}],
    ["Agent", {prompt: "x"}],
    ["Agent", {prompt: "x", description: "Fix it"}],
    ["Task", {prompt: "x", description: "Run command"}],
  ];
  for (const [tool, input] of bad) {
    const r = await pre(tool, input);
    assert.equal(r.json?.hookSpecificOutput?.permissionDecision, "deny", tool + " " + JSON.stringify(input));
    assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /Add a plain description/);
  }
  assert.deepEqual(autos(srv).filter(a => a.event === "spawn"), [], "a refused spawn leaves no board row");
  const good = [["Bash", {command: "sleep 30", run_in_background: true, description: GOOD}], ["Agent", {prompt: "x", description: GOOD}], ["Bash", {command: "sleep 30"}], ["Bash", {command: "ls", description: "ls"}]];
  for (const [tool, input] of good) {
    const r = await pre(tool, input);
    assert.deepEqual([r.code, r.out], [0, ""], tool + " " + JSON.stringify(input));
  }
});
