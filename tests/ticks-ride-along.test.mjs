// tests/ticks-ride-along.test.mjs — to-do #1043: cut the calls and the text Roundhouse makes Claude pay for.
// (a) A worker's step tick rides on the command that finishes the step (`<cmd> && node <cli> --agent-step --self <n>`),
//     never a model call of its own: the spawn hook's tick line says so, a brief that asks for a tick "alone" is refused,
//     and warm-wait's "still running" exits non-zero, so a tick chained after it with && waits for the real finish.
// (b) Noise the coordinator reads: done to-dos print no detail in --todo-list, --short prints one line a row, and the
//     SessionStart hook gives the session's Bash a gh that leaves out gh's agent hint (the "gh event listen" block).
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync, writeFileSync, chmodSync, mkdirSync} from "node:fs";
import path from "node:path";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {todosText} from "../bridge/todos.mjs";
import {cliParse} from "../bridge/cli.mjs";

const TOOLS = new URL("../tools/", import.meta.url).pathname;
const CLI = "/Users/x/home-bridge/roundhouse/tools/bridge.mjs";
const RIDE = "Tick each step in the command that finishes it: `<cmd> && node " + CLI + " --agent-step --self <n>`.";
const STEPS = "Goal: x\nSteps:\n1. Write the failing test\n2. Make it pass\n3. Push\n";

async function spawnHook(t) {
  const sb = sandbox();
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  const env = hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_CLI: CLI});
  return (prompt, id) => run({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/guitar-app", permission_mode: "auto", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: id, tool_input: {description: "Build the new feature", prompt, subagent_type: "general-purpose"}}, env);
}

test("spawn hook: a brief with steps and no tick is refused with the ride-along line; that line goes through", async t => {
  const spawnIt = await spawnHook(t);
  const r = await spawnIt(STEPS, "toolu_r1");
  assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny");
  assert.ok(r.json.hookSpecificOutput.permissionDecisionReason.includes(RIDE), r.json.hookSpecificOutput.permissionDecisionReason);
  assert.equal((await spawnIt(STEPS + RIDE + "\n", "toolu_r2")).out, "", "the ride-along line: through");
});

test("spawn hook: a brief that asks for each tick as a call of its own is refused, naming the ride-along line", async t => {
  const spawnIt = await spawnHook(t);
  for (const [i, line] of [
    "Tick each step the moment you finish it (as its own Bash command, alone): `node " + CLI + " --agent-step --self <n>`",
    "Tick each step in a separate Bash call: node " + CLI + " --agent-step --self <n>",
    "Tick each step the moment you finish it: `node " + CLI + " --agent-step --self <n>`, alone in its own call",
  ].entries()) {
    const r = await spawnIt(STEPS + line + "\n", "toolu_a" + i);
    const o = r.json && r.json.hookSpecificOutput;
    assert.ok(o, "refused: " + line);
    assert.equal(o.permissionDecision, "deny");
    assert.match(o.permissionDecisionReason, /own model call/);
    assert.ok(o.permissionDecisionReason.includes(RIDE), o.permissionDecisionReason);
  }
  // the old plain line (no "alone") is not refused: it does not ask for a call of its own
  assert.equal((await spawnIt(STEPS + "Tick each step the moment you finish it: `node " + CLI + " --agent-step --self <n>`\n", "toolu_a9")).out, "");
});

test("warm-wait: 'still running' exits 75, so `warm-wait ... && <tick>` ticks only once the command really finished", t => {
  const d = tempDir(t, "rh-ride-"), log = path.join(d, "run.log"), ww = path.join(TOOLS, "warm-wait.mjs");
  let r = spawnSync("sh", ["-c", `"${process.execPath}" "${ww}" --log "${log}" --max 1 -- sh -c "sleep 3" && echo TICKED`], {encoding: "utf8"});
  assert.equal(r.status, 75); assert.match(r.stdout, /still running after/); assert.doesNotMatch(r.stdout, /TICKED/);
  r = spawnSync("sh", ["-c", `"${process.execPath}" "${ww}" --log "${log}" --max 10 && echo TICKED`], {encoding: "utf8"});
  assert.equal(r.status, 0); assert.match(r.stdout, /finished: exit 0/); assert.match(r.stdout, /TICKED/);
});

const ROWS = [
  {id: 7, kind: "for-claude", title: "Open job", detail: "Why: because\n\nSteps:\n1. do it"},
  {id: 6, kind: "for-claude", title: "Old job", done: true, doneNote: "merged", detail: "Why: long ago\n\nSteps:\n1. did it"},
];

test("--todo-list: a done row prints no detail (its title and outcome only); open rows keep theirs", () => {
  const out = todosText(ROWS, {all: true});
  assert.match(out, /^#7 \[for Claude\] Open job\n    Why: because/);
  assert.match(out, /#6 \[done\] \[for Claude\] Old job · merged$/);
  assert.doesNotMatch(out, /long ago/);
});

test("--todo-list --short: one line a row, no detail", () => {
  const out = todosText(ROWS, {all: true, short: true});
  assert.deepEqual(out.split("\n"), ["#7 [for Claude] Open job", "#6 [done] [for Claude] Old job · merged"]);
  assert.doesNotThrow(() => cliParse(["--todo-list", "--short", "--ready"]));
});

test("SessionStart: the session's Bash gets a gh without gh's agent hint (its agent env cleared for gh only)", async t => {
  const sb = sandbox(), d = tempDir(t, "rh-gh-"), envFile = path.join(d, "sessionstart-hook-0.sh"), bin = path.join(d, "bin");
  writeFileSync(envFile, "export KEEP_ME=1\n");
  await run({session_id: "sess-gh", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/guitar-app", hook_event_name: "SessionStart", source: "startup"}, hookEnv(sb, {CLAUDE_ENV_FILE: envFile}));
  const text = readFileSync(envFile, "utf8");
  assert.match(text, /^export KEEP_ME=1\n/, "what was there stays");
  // a stand-in gh that prints the two variables gh reads to decide it runs under an agent
  mkdirSync(bin); writeFileSync(path.join(bin, "gh"), "#!/bin/sh\necho \"agent=[$AI_AGENT] cc=[$CLAUDECODE] args=$*\"\n"); chmodSync(path.join(bin, "gh"), 0o755);
  for (const sh of ["sh", "zsh", "bash"]) {
    const r = spawnSync(sh, ["-c", `. "${envFile}"; gh pr view 1; echo "after=[$AI_AGENT][$CLAUDECODE]"`], {encoding: "utf8", env: {...process.env, PATH: bin + ":" + process.env.PATH, AI_AGENT: "claude-code", CLAUDECODE: "1"}});
    if (r.error) continue; // that shell is not installed here
    assert.equal(r.stdout, "agent=[] cc=[] args=pr view 1\nafter=[claude-code][1]\n", sh + ": " + r.stderr);
  }
  // a second SessionStart (a resume, a compaction) adds no second copy
  await run({session_id: "sess-gh", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/guitar-app", hook_event_name: "SessionStart", source: "resume"}, hookEnv(sb, {CLAUDE_ENV_FILE: envFile}));
  assert.equal(readFileSync(envFile, "utf8"), text);
  // outside the profile's roots: nothing written
  const other = path.join(d, "other.sh");
  await run({session_id: "sess-x", transcript_path: "/tmp/t.jsonl", cwd: "/", hook_event_name: "SessionStart", source: "startup"}, hookEnv(sb, {CLAUDE_ENV_FILE: other}));
  assert.throws(() => readFileSync(other, "utf8"));
});
