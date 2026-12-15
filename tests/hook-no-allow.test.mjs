// tests/hook-no-allow.test.mjs — the hook never grants a permission on the user's behalf. Permission decisions belong to
// the user's settings and his own answers; the hook's only "allow" is the user's own one-time grant from the bridge
// (/v1/grants answered granted: true), and it never rewrites a tool's input (updatedInput needs a decision). Two checks:
// the source (every permissionDecision the hook can write), and its outputs across the PreToolUse cases the hook tests
// use, with no grant. tests/helpers/hook-runner.mjs (noSelfAllow) checks every hook run in every other test as well.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv, fixture, HOOK, noSelfAllow} from "./helpers/hook-runner.mjs";

const SRC = readFileSync(HOOK, "utf8");
const code = SRC.split("\n").filter(l => !/^\s*\/\//.test(l)).join("\n"); // comments may name the words

test("source: no permissionDecision \"allow\" written anywhere; pre() takes \"deny\" literals, and GRANT_MODE only right after the user's grant", () => {
  assert.doesNotMatch(code, /permissionDecision\s*:\s*["'`]allow["'`]/, "a literal allow decision");
  assert.doesNotMatch(code, /\bpre\(\s*["'`]allow["'`]/, "pre(\"allow\", ...)");
  assert.doesNotMatch(code, /updatedInput\s*:/, "the hook rewrites no tool input");
  // permissionDecision is written in exactly one place: the pre() helper
  assert.equal((code.match(/permissionDecision\s*:/g) || []).length, 1, "permissionDecision written only by pre()");
  assert.match(code, /const pre = \(decision, reason\) => emit\(\{hookSpecificOutput: \{hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason\}\}\);/);
  // every pre() call: a "deny" literal, or GRANT_MODE once, on the line that checks the bridge said granted === true
  const calls = [...code.matchAll(/\bpre\(\s*([^,)]+)\s*,/g)].map(m => m[1].trim()).filter(a => a !== "decision");
  assert.ok(calls.length >= 5, "found the pre() calls: " + calls);
  for (const a of calls) assert.ok(a === '"deny"' || a === "GRANT_MODE", "pre(" + a + ", ...)");
  const grantLines = code.split("\n").filter(l => /\bpre\(\s*GRANT_MODE\b/.test(l));
  assert.equal(grantLines.length, 1, "one grant path");
  assert.match(grantLines[0], /g\.json\.granted === true\) return pre\(GRANT_MODE, W\.grant\)/);
  // PermissionRequest answers allow only on the user's own card decision or grant (retry: true on PermissionDenied grants nothing)
  const allows = code.split("\n").filter(l => /behavior:\s*["'`]allow/.test(l));
  assert.ok(allows.length >= 1);
  for (const l of allows) assert.match(l, /granted === true\) return permission\(\{behavior: "allow"\}\)|j\.decision === "allow"\) return permission\(\{behavior: "allow"\}\)/, l);
});

test("noSelfAllow: catches an allow that is not the user's grant, and any updatedInput", () => {
  const out = o => ({hookSpecificOutput: {hookEventName: "PreToolUse", ...o}});
  assert.match(noSelfAllow(out({permissionDecision: "allow", permissionDecisionReason: "Roundhouse added the step-tick command to the brief", updatedInput: {prompt: "x"}})), /updatedInput/);
  assert.match(noSelfAllow(out({permissionDecision: "allow", permissionDecisionReason: "fine"})), /allowed a call on its own/);
  assert.equal(noSelfAllow(out({permissionDecision: "allow", permissionDecisionReason: "The user allowed exactly this call on the iPad (one time)."})), null);
  assert.equal(noSelfAllow(out({permissionDecision: "allow", permissionDecisionReason: "Sam allowed exactly this call in the Roundhouse app (one time)."})), null);
  assert.equal(noSelfAllow(out({permissionDecision: "deny", permissionDecisionReason: "no"})), null);
  assert.equal(noSelfAllow(out({additionalContext: "a note"})), null);
  assert.equal(noSelfAllow(null), null);
});

test("outputs: with no grant, no PreToolUse case the hook tests use ever comes back allow (or with updatedInput)", async t => {
  const sb = sandbox();
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  const cli = "/Users/x/home-bridge/roundhouse/tools/bridge.mjs";
  const steps = "Goal: x.\n1. Do the first thing.\n2. Do the second thing.\n3. Do the third thing.\n";
  const wt = "Worktree: /Users/x/wt/feat Branch: feat\n";
  const agent = (prompt, over = {}) => ({tool_name: "Agent", tool_input: {description: "Build the new feature", prompt, subagent_type: "general-purpose", run_in_background: true, ...over}});
  const bash = (command, over = {}) => ({tool_name: "Bash", tool_input: {command, description: "Do a plain thing", ...over}});
  const cases = [
    agent(steps + wt), agent(steps), agent("Goal: x\n" + wt), agent(steps + wt + "Tick: node /a/bridge.mjs --agent-step /Users/x/wt/feat <n>\n"),
    agent(steps + wt, {description: "task"}), {tool_name: "Task", tool_input: {description: "Build the new feature", prompt: steps + wt}},
    bash("ls -la"), bash("rm -rf build/"), bash("git push -u origin feat"), bash("gh pr merge 12 --squash"), bash("tools/test.sh full"),
    bash("xcodebuild test"), bash("tools/build-ipad.sh --release"), bash("curl -X POST http://127.0.0.1:8788/v1/asks/abc"),
    bash("cat ~/.roundhouse-bridge/phone-relay/pairing.json"), bash("sleep 45", {run_in_background: true, description: "Polling"}),
    {tool_name: "Write", tool_input: {file_path: "/x/phone-relay/pairing.json", content: "{}"}}, {tool_name: "Edit", tool_input: {file_path: "/x/a.js", old_string: "a", new_string: "b"}},
    {tool_name: "AskUserQuestion", tool_input: {questions: [{question: "Which?", options: [{label: "a"}, {label: "b"}]}]}},
    {tool_name: "SubagentHandback", tool_input: {message: "done"}}, {tool_name: "WebFetch", tool_input: {url: "https://example.com", prompt: "x"}},
  ];
  const fixtures = ["pre-tool-use-bash", "agent-handback-pre"].map(n => fixture(n, sb, {}));
  const evs = [];
  for (const mode of ["auto", "default"])
    for (const [i, c] of cases.entries())
      for (const agentId of [undefined, "agent-w1"]) evs.push({...fixture("pre-tool-use-bash", sb), permission_mode: mode, tool_use_id: "toolu_na" + evs.length + "_" + i, ...(agentId ? {agent_id: agentId, agent_type: "general-purpose"} : {}), ...c});
  evs.push(...fixtures);
  let notes = 0;
  for (const env of [hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_CLI: cli})]) { // GRANT_MODE allow: the mode that could say allow
    for (const ev of evs) {
      const r = await run(ev, env); // run() rejects on a self-allow or updatedInput (noSelfAllow)
      const o = r.json && r.json.hookSpecificOutput;
      if (!o) continue;
      assert.notEqual(o.permissionDecision, "allow", JSON.stringify(ev.tool_input) + " → " + r.out);
      assert.equal(o.updatedInput, undefined, r.out);
      if (o.permissionDecision === "deny" && /--agent-step --self/.test(o.permissionDecisionReason)) notes++;
    }
  }
  assert.ok(notes > 0, "the brief without a tick line was refused with its line (a deny, never a rewrite)");
});
