// tests/slow-foreground.test.mjs — a slow command in the registered main AI's FOREGROUND is refused by the hook
// (tools/bridge-hook.mjs PreToolUse, tools/slow-command.mjs), because it holds the person's chat message until it ends
// (msgs #682-#683: `brew install tmux` held a reply for 2 min 20 s). Workers, background runs and quick reads pass.
// Run as Claude Code runs the hook, against a fake bridge that names the registered AI session.
import test from "node:test";
import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import path from "node:path";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, fixture, run, hookEnv} from "./helpers/hook-runner.mjs";
import {slowForeground, SLOW_FG_TEXT} from "../tools/slow-command.mjs";

const out = r => r.json && r.json.hookSpecificOutput;
async function fakeBridge(t) {
  const srv = await startServer((req, res, rec) => {
    if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: "sess-ai-1"});
    if (rec.path === "/v1/grants") return sendJson(res, 200, {granted: false});
    sendJson(res, 404, {});
  });
  t.after(() => srv.close());
  return srv;
}
const call = (sb, srv, input, over = {}, env = {}) => run(fixture("pre-tool-use-bash", sb, {tool_input: {description: "Install the tmux package", ...input}, ...over}), hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_NOW: "2026-12-15T03:00:00", ...env}));
const SLOW = ["nice -n 15 brew install tmux 2>&1 | tail -3; tmux -V", "npm ci", "cd /x && pnpm install", "xcodebuild -scheme App build", "swift test", "nice -n 15 tools/test-clean-home.sh", "~/bin/update-bridges.sh", "tools/live.sh /r --build", "git clone https://github.com/a/b", "docker build .", "sleep 30", "gh run watch 123", "curl -LO https://github.com/a/b/releases/download/v1/x.zip"];
const QUICK = ["ls -la", "cat tools/test.sh", "git status", "curl -s 127.0.0.1:8788/health", "grep -rn 'brew install' docs", "git commit -m \"npm ci; sleep 30\"", "git commit -F - <<'EOF'\nbrew install tmux\nEOF", "sleep 2", "xcodebuild -version", "tools/live.sh /r --passed b abc123"];

test("main AI: a slow command in the foreground is refused with the rerun text; the same command with run_in_background passes", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  for (const command of SLOW) {
    const r = await call(sb, srv, {command});
    assert.equal(out(r) && out(r).permissionDecision, "deny", command);
    assert.equal(out(r).permissionDecisionReason, SLOW_FG_TEXT);
    assert.match(out(r).permissionDecisionReason, /Rerun it with run_in_background: true \(or hand it to a worker\)/);
    assert.equal((await call(sb, srv, {command, run_in_background: true})).out, "", "background: " + command);
  }
});

test("main AI: an explicit Bash timeout over 30 s is refused in the foreground; 30 s or less passes", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  assert.equal(out(await call(sb, srv, {command: "ls", timeout: 60000})).permissionDecision, "deny");
  assert.equal((await call(sb, srv, {command: "ls", timeout: 30000})).out, "");
  assert.equal((await call(sb, srv, {command: "ls", timeout: 600000, run_in_background: true})).out, "");
});

test("a worker or subagent (agent_id), another session, a bridge that is down and ear.off are never refused", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  const command = "brew install tmux";
  assert.equal((await call(sb, srv, {command}, {agent_id: "a123", agent_type: "general-purpose"})).out, "", "worker");
  assert.equal((await call(sb, srv, {command}, {session_id: "someone-else"})).out, "", "not the registered AI");
  assert.equal((await run(fixture("pre-tool-use-bash", sb, {tool_input: {command, description: "Install the tmux package"}}), hookEnv(sb))).out, "", "bridge down: fail open");
  writeFileSync(path.join(sb.state, "ear.off"), "");
  assert.equal((await call(sb, srv, {command})).out, "", "ear off: the person is at the terminal");
});

test("main AI: quick commands pass without asking the bridge who the AI is", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  for (const command of QUICK) assert.equal((await call(sb, srv, {command})).out, "", command);
  assert.equal(srv.requests.filter(x => x.path === "/v1/ai-session").length, 0, "an ordinary call costs no who-is-the-AI request");
});

test("a profile can turn the guard off (guards.slowForeground: false)", async t => {
  const sb = sandbox(), srv = await fakeBridge(t);
  writeFileSync(path.join(sb.state, "hook.json"), JSON.stringify({profile: "home", guards: {slowForeground: false}}));
  assert.equal((await call(sb, srv, {command: "brew install tmux"})).out, "");
});

test("slowForeground: labels why a call is slow; quick reads and background runs are fine", () => {
  for (const command of SLOW) assert.ok(slowForeground({command}), command);
  for (const command of QUICK) assert.equal(slowForeground({command}), "", command);
  assert.equal(slowForeground({command: "brew install x", run_in_background: true}), "");
  assert.equal(slowForeground({command: "ls", timeout: 31000}), "a timeout over 30 s");
  assert.equal(slowForeground({command: "brew upgrade"}), "brew install");
});
