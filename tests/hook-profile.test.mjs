// tests/hook-profile.test.mjs — tools/bridge-hook.mjs under <state>/hook.json (work-ready plan B3a): the generic profile
// a second Mac uses, ear.off, an unreadable hook.json, and tools/hook-install.mjs (print-only). The home profile (no
// hook.json) is tests/hooks.test.mjs, which runs unchanged. Inputs are the same synthetic fixtures.
import test from "node:test";
import assert from "node:assert/strict";
import {writeFileSync, readFileSync, existsSync, mkdtempSync, mkdirSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, fixture, run, HOOK, WATCH_CMD} from "./helpers/hook-runner.mjs";
import {profileFree} from "./helpers/profile-free.mjs";

const GENERIC_BRIEF = new URL("../docs/ai-brief-generic.md", import.meta.url).pathname;
const INSTALL = new URL("../tools/hook-install.mjs", import.meta.url).pathname;
const HOME_WORDS = /\bJosh\b|iPad|\bFable\b|TestFlight|ff1-ost|Night Roll/; // done test 7: none of these reach a generic session
const NOON = "2026-12-08T12:00:00"; // the daytime test guard's hours

// A scriptable fake bridge: the registered AI, the ear's fields, grants and what an ask GET answers.
async function fakeBridge(t, state = {}) {
  const s = {ai: "sess-ai-1", ear: {earParked: false, earAt: 0, owed: 0}, granted: false, register: 200, askGet: () => ({status: "open", decision: null}), ...state};
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/ai-session" && req.method === "POST") return sendJson(res, s.register, {ok: true});
    if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: s.ai, ...s.ear});
    if (rec.path === "/v1/grants") return sendJson(res, 200, {granted: s.granted});
    if (rec.path === "/v1/asks" && req.method === "POST") return sendJson(res, 200, {id: rec.json.id, status: "open", decidable: true});
    if (rec.path.startsWith("/v1/asks/")) return sendJson(res, 200, s.askGet(rec));
    if (rec.path === "/v1/ai-session/heartbeat") return sendJson(res, 200, {ok: true, aiState: "busy", pending: 0});
    sendJson(res, 404, {});
  });
  t.after(() => srv.close());
  return {srv, s};
}
// roots come from hook.json here (no NR_HOOK_ROOT): the env knob would win over the file
const genv = (sb, url, extra = {}) => ({NR_HOOK_STATE: sb.state, BRIDGE_URL: url, NR_HOOK_CLI: "/nonexistent", NR_HOOK_NOW: NOON, ...extra});
function generic(sb, over = {}) { writeFileSync(path.join(sb.state, "hook.json"), JSON.stringify({profile: "generic", roots: [sb.root], ...over})); return sb; }
const stopEv = sb => ({session_id: "sess-ai-1", cwd: sb.root + "/guitar-app", hook_event_name: "Stop", stop_hook_active: false});
const bash = (sb, command) => fixture("pre-tool-use-bash", sb, {tool_input: {command, description: "x"}});
const texts = r => r.out ? JSON.stringify(r.json) : "";

test("generic: the daytime full test run and a --release install are allowed (no home guards); the main entry stays out of AskUserQuestion (cards: the --wait entry takes it, tests/asks.test.mjs)", async t => {
  const sb = generic(sandbox()), b = await fakeBridge(t);
  for (const cmd of ["tools/test.sh full", "sh tools/test.sh quick", "xcodebuild test -scheme X", "tools/build-ipad.sh --release"]) {
    // in the background: in the AI's foreground a slow command is refused under any profile (tests/slow-foreground.test.mjs)
    const r = await run(fixture("pre-tool-use-bash", sb, {tool_input: {command: cmd, description: "Run the slow job", run_in_background: true}}), genv(sb, b.srv.url));
    assert.equal(r.code, 0); assert.equal(r.out, "", cmd + " is allowed under generic");
  }
  const q = await run(fixture("pre-tool-use-bash", sb, {tool_name: "AskUserQuestion", tool_input: {questions: [{question: "Which branch?"}]}}), genv(sb, b.srv.url));
  assert.equal(q.out, "", "AskUserQuestion: the main entry stays out (card mode; without the --wait entry the question shows at the terminal)");
  // the same commands under the home profile (no hook.json) are still refused: the switch is the file
  const home = sandbox(), h = await run(bash(home, "tools/test.sh full"), {...genv(home, b.srv.url), NR_HOOK_ROOT: home.root});
  assert.equal(h.json.hookSpecificOutput.permissionDecision, "deny");
});

test("generic: guards and askUserQuestion can be set in hook.json (deny names the device, never a person or home device)", async t => {
  const sb = generic(sandbox(), {guards: {daytimeTests: true}, askUserQuestion: "deny"}), b = await fakeBridge(t);
  const r = await run(bash(sb, "tools/test.sh full"), genv(sb, b.srv.url));
  assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny");
  const q = await run(fixture("pre-tool-use-bash", sb, {tool_name: "AskUserQuestion", tool_input: {}}), genv(sb, b.srv.url));
  assert.equal(q.json.hookSpecificOutput.permissionDecision, "deny"); assert.match(q.json.hookSpecificOutput.permissionDecisionReason, /Roundhouse/);
  assert.doesNotMatch(texts(q), HOME_WORDS);
});

test("generic: SessionStart injects the generic brief with the watcher beside this hook and the CLI filled in; nothing names a home rule", async t => {
  const sb = generic(sandbox(), {cli: "/opt/chat/tools/bridge.mjs"}), b = await fakeBridge(t);
  const brief = readFileSync(GENERIC_BRIEF, "utf8");
  assert.ok(brief.length < 4000, "generic brief under 4000 characters: " + brief.length);
  const r = await run(fixture("session-start", sb), genv(sb, b.srv.url, {NR_HOOK_CLI: ""}));
  const ctx = r.json.hookSpecificOutput.additionalContext;
  assert.match(ctx, /# The chat AI/); assert.match(ctx, /YOU ARE THE ONE AI/);
  const watcher = path.join(path.dirname(HOOK), "term-watch.sh");
  assert.ok(ctx.includes(watcher.replace(process.env.HOME + "/", "~/")) || ctx.includes(watcher), "the watcher beside this hook");
  assert.match(ctx, /node \/opt\/chat\/tools\/bridge\.mjs --done/);
  assert.doesNotMatch(ctx, /\{\{\w+\}\}/, "every placeholder filled");
  assert.doesNotMatch(ctx, /<!-- \/?watch -->/, "the watch block is swapped for the hook's own words, markers gone");
  assert.match(ctx, /A turn cannot end without it/, "the Stop hook refuses while no watcher is alive (to-do #277)");
  assert.match(ctx, /run_in_background: true, alone in its own response: `[^`]*term-watch\.sh`/, "the classic watcher as a background Bash, from watch-usage.mjs (to-do #1038)");
  assert.doesNotMatch(ctx, /Monitor\(\{/, "no Monitor call: each 30-min expiry is a paid wake");
  assert.doesNotMatch(ctx, HOME_WORDS);
});

test("generic: no message the session can receive names the user, the iPad, Fable, TestFlight or a Night Roll path", async t => {
  const sb = generic(sandbox()), down = await run(fixture("session-start", sb), genv(sb, "http://127.0.0.1:9"));
  const b = await fakeBridge(t, {granted: true});
  const outs = [down,
    await run(bash(sb, "curl -X POST http://127.0.0.1:8787/v1/asks/abc12345"), genv(sb, b.srv.url)), // the self-approval guard
    await run(bash(sb, "ls"), genv(sb, b.srv.url))]; // a grant
  b.s.granted = false;
  for (const answer of [{status: "denied", decision: "deny"}, {status: "expired", decision: null}, "junk"]) {
    b.s.askGet = () => answer === "junk" ? null : answer;
    outs.push(await run(fixture("permission-request", sb), genv(sb, b.srv.url, {NR_ASK_WAIT: "0", NR_ASK_RETRY_MS: "50", NR_ASK_DEADLINE_MS: "1500"})));
  }
  outs.push(await run(stopEv(sb), genv(sb, b.srv.url)));
  for (const r of outs) { assert.ok(r.out, "each case says something"); assert.doesNotMatch(texts(r), HOME_WORDS, texts(r)); }
  assert.match(texts(outs[1]), /Approvals come only from the user, in Roundhouse/);
  assert.match(texts(outs[2]), /The user allowed exactly this call in Roundhouse/);
  // the generic brief file itself
  assert.doesNotMatch(readFileSync(GENERIC_BRIEF, "utf8"), HOME_WORDS);
});

test("generic: a cwd outside the roots is ignored (no traffic, no output), even for a command the guards would refuse at home", async t => {
  const sb = generic(sandbox()), b = await fakeBridge(t), other = mkdtempSync(path.join(tmpdir(), "nr-hook-other-"));
  for (const ev of [fixture("session-start", sb, {cwd: other}), {...bash(sb, "tools/test.sh full"), cwd: other}, {...stopEv(sb), cwd: other}, fixture("permission-request", sb, {cwd: other})]) {
    const r = await run(ev, genv(sb, b.srv.url));
    assert.equal(r.out, "");
  }
  assert.equal(b.srv.requests.length, 0);
  rmSync(other, {recursive: true, force: true, maxRetries: 10});
});

test("Stop guard: generic blocks while no watcher is alive (to-do #277); stopGuard remind makes it a systemMessage; off is silent; ear.off silences it in every profile and SessionStart says the ear is off on purpose", async t => {
  const sb = generic(sandbox()), b = await fakeBridge(t);
  const dflt = await run(stopEv(sb), genv(sb, b.srv.url));
  assert.equal(dflt.json.decision, "block"); assert.match(dflt.json.reason, /The ear is off/); assert.match(dflt.json.reason, /Roundhouse/);
  generic(sb, {stopGuard: "remind"});
  const remind = await run(stopEv(sb), genv(sb, b.srv.url));
  assert.equal(remind.json.decision, undefined); assert.match(remind.json.systemMessage, /The ear is off/);
  generic(sb, {stopGuard: "off"});
  assert.equal((await run(stopEv(sb), genv(sb, b.srv.url))).out, "");
  generic(sb, {stopGuard: "block"});
  assert.equal((await run(stopEv(sb), genv(sb, b.srv.url))).json.decision, "block", "block can be chosen");
  writeFileSync(path.join(sb.state, "ear.off"), "");
  assert.equal((await run(stopEv(sb), genv(sb, b.srv.url))).out, "", "ear.off beats block");
  const ss = (await run(fixture("session-start", sb), genv(sb, b.srv.url))).json.hookSpecificOutput.additionalContext;
  assert.match(ss, /The ear is off on purpose/); assert.doesNotMatch(ss, /YOU ARE THE ONE AI[^\n]*Start the watcher with/);
  // home (no hook.json): blocks as always, and ear.off silences it too
  const home = sandbox(), henv = {...genv(home, b.srv.url), NR_HOOK_ROOT: home.root};
  assert.equal((await run(stopEv(home), henv)).json.decision, "block");
  writeFileSync(path.join(home.state, "ear.off"), "");
  assert.equal((await run(stopEv(home), henv)).out, "");
});

test("Stop guard block (plan item 6): refuses only the registered AI's main thread with no ear; another session, a subagent, a live ear and a down bridge pass; a stop caused by the block is refused again (to-do #277); a bad value keeps the default (block)", async t => {
  const sb = generic(sandbox(), {stopGuard: "block"}), b = await fakeBridge(t);
  const blocked = (await run(stopEv(sb), genv(sb, b.srv.url))).json;
  assert.equal(blocked.decision, "block"); assert.match(blocked.reason, /The ear is off/);
  assert.equal((await run({...stopEv(sb), session_id: "sess-other"}, genv(sb, b.srv.url))).out, "", "not the registered AI: silent");
  assert.equal((await run({...stopEv(sb), agent_id: "a1"}, genv(sb, b.srv.url))).out, "", "a subagent: silent");
  assert.equal((await run({...stopEv(sb), stop_hook_active: true}, genv(sb, b.srv.url))).json.decision, "block", "still no watcher: refused again (the loop guard allows it after 3)");
  b.s.ear = {earParked: true, earAt: 0, owed: 0};
  assert.equal((await run(stopEv(sb), genv(sb, b.srv.url))).out, "", "the watcher is parked on the bridge: silent");
  assert.equal((await run(stopEv(sb), genv(sb, "http://127.0.0.1:9"))).out, "", "bridge down: silent, never a block");
  b.s.ear = {earParked: false, earAt: 0, owed: 0};
  generic(sb, {stopGuard: "always"});
  const bad = (await run(stopEv(sb), genv(sb, b.srv.url))).json;
  assert.equal(bad.decision, "block"); assert.match(bad.reason, /The ear is off/);
});

test("hook-install --stop-guard writes the setting into hook.json; a bad value is refused and nothing is written", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-hook-install-sg-")), state = path.join(dir, "state"), root = path.join(dir, "work"), cli = path.join(dir, "bridge.mjs");
  mkdirSync(root); writeFileSync(cli, "");
  const go = (...a) => spawnSync(process.execPath, [INSTALL, "--profile", "generic", "--root", root, "--cli", cli, "--state", state, ...a], {encoding: "utf8", env: profileFree({HOME: dir})});
  const bad = go("--stop-guard", "always");
  assert.notEqual(bad.status, 0); assert.match(bad.stderr, /block, remind or off/);
  assert.equal(existsSync(path.join(state, "hook.json")), false);
  assert.equal(go("--stop-guard", "block").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(path.join(state, "hook.json"), "utf8")), {profile: "generic", roots: [root], cli, stopGuard: "block"});
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

test("an unreadable hook.json makes the hook do nothing at all (never the home rules by accident)", async t => {
  const b = await fakeBridge(t);
  for (const bad of ["{not json", "[]", JSON.stringify({profile: "work"}), JSON.stringify({profile: "generic", roots: "~/work"})]) {
    const sb = sandbox(); writeFileSync(path.join(sb.state, "hook.json"), bad);
    for (const ev of [bash(sb, "tools/test.sh full"), fixture("session-start", sb), stopEv(sb)]) {
      const r = await run(ev, {...genv(sb, b.srv.url), NR_HOOK_ROOT: sb.root});
      assert.equal(r.code, 0); assert.equal(r.out, "", bad);
    }
  }
  assert.equal(b.srv.requests.length, 0, "not even a heartbeat");
});

test("generic: apps maps a root's folders (\"*\" for the rest); default is chat", async t => {
  const sb = generic(sandbox(), {apps: {"guitar-app": "guitar"}}), b = await fakeBridge(t, {askGet: () => ({status: "allowed", decision: "allow"})});
  await run(fixture("permission-request", sb), genv(sb, b.srv.url, {NR_ASK_WAIT: "0"}));
  assert.equal(b.srv.requests.find(r => r.path === "/v1/asks").json.app, "guitar");
  generic(sb);
  await run(fixture("permission-request", sb), genv(sb, b.srv.url, {NR_ASK_WAIT: "0"}));
  assert.equal(b.srv.requests.filter(r => r.path === "/v1/asks").pop().json.app, "chat");
});

test("a Mac's own folders, CLI and watcher come from its hook.json under either profile: apps (a /regex/ key too), cli, watch; with none of them the app is chat and the brief names the CLI and watcher beside the hook", async t => {
  const b = await fakeBridge(t, {askGet: () => ({status: "allowed", decision: "allow"})});
  const appOf = async (sb, dir) => { await run(fixture("permission-request", sb, {cwd: path.join(sb.root, dir)}), genv(sb, b.srv.url, {NR_ASK_WAIT: "0"})); return b.srv.requests.filter(r => r.path === "/v1/asks").pop().json.app; };
  const TOOLS = new URL("../tools/", import.meta.url).pathname;
  for (const profile of ["home", "generic"]) {
    const sb = sandbox(), write = over => writeFileSync(path.join(sb.state, "hook.json"), JSON.stringify({profile, roots: [sb.root], ...over}));
    write({apps: {"guitar-app": "guitar", "/^g[a-z]+$/": "guitar", "/(/": "broken", "tuner-app": "tuner", "*": "piano"}, cli: "/opt/x/cli.mjs", watch: "zsh /opt/x/watch.sh"});
    assert.deepEqual([await appOf(sb, "guitar-app"), await appOf(sb, "gwt/sub"), await appOf(sb, "tuner-app"), await appOf(sb, "other")], ["guitar", "guitar", "tuner", "piano"], profile);
    const env = genv(sb, b.srv.url); delete env.NR_HOOK_CLI;
    const mine = (await run(fixture("session-start", sb), env)).json.hookSpecificOutput.additionalContext;
    assert.match(mine, /run_in_background: true, alone in its own response: `zsh \/opt\/x\/watch\.sh`/, profile); assert.match(mine, /node \/opt\/x\/cli\.mjs --done/, profile);
    write({});
    assert.deepEqual([await appOf(sb, "guitar-app"), await appOf(sb, "gwt")], ["chat", "chat"], profile + ": no apps named");
    const plain = (await run(fixture("session-start", sb), env)).json.hookSpecificOutput.additionalContext;
    assert.ok(plain.includes("`" + WATCH_CMD + "`") && plain.includes("node " + TOOLS + "bridge.mjs --done"), profile + ": " + plain.slice(0, 300));
    assert.doesNotMatch(plain, /\{\{(WATCH|CLI)\}\}/, profile);
  }
});

test("hook-install: writes hook.json into the given state dir, keeps an existing one without --force, prints the block, never touches a settings file", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-hook-install-")), state = path.join(dir, "state"), root = path.join(dir, "work"), cli = path.join(dir, "bridge.mjs");
  mkdirSync(root); writeFileSync(cli, "");
  const go = (...a) => spawnSync(process.execPath, [INSTALL, ...a], {encoding: "utf8", env: profileFree({HOME: dir})});
  const r = go("--profile", "generic", "--root", root, "--cli", cli, "--state", state);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(state, "hook.json"), "utf8")), {profile: "generic", roots: [root], cli});
  const block = JSON.parse(r.stdout.slice(r.stdout.indexOf("{\n  \"hooks\""), r.stdout.lastIndexOf("}") + 1));
  assert.deepEqual(Object.keys(block.hooks).sort(), ["PermissionDenied", "PermissionRequest", "PostToolUse", "PostToolUseFailure", "PreToolUse", "SessionEnd", "SessionStart", "Stop", "StopFailure", "SubagentStart", "SubagentStop", "UserPromptSubmit"]);
  assert.equal(block.hooks.PermissionRequest[0].hooks[0].timeout, 660);
  assert.equal(block.hooks.PreToolUse[0].hooks[0].command, `node "${HOOK}"`);
  writeFileSync(path.join(state, "hook.json"), "{\"profile\":\"generic\",\"roots\":[\"/x\"]}");
  assert.match(go("--profile", "generic", "--root", root, "--cli", cli, "--state", state).stdout, /already exists and was kept/);
  assert.equal(readFileSync(path.join(state, "hook.json"), "utf8"), "{\"profile\":\"generic\",\"roots\":[\"/x\"]}");
  assert.equal(go("--profile", "generic", "--root", root, "--cli", cli, "--state", state, "--force").status, 0);
  assert.equal(JSON.parse(readFileSync(path.join(state, "hook.json"), "utf8")).roots[0], root);
  assert.notEqual(go("--profile", "generic", "--cli", cli, "--state", state).status, 0, "--root is required");
  assert.notEqual(go("--profile", "nope").status, 0);
  assert.equal(existsSync(path.join(dir, ".claude")), false, "no settings file was created or touched");
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

test("hook-install: on a Mac with the home bridge's launch agent a generic profile is refused for the default state folder (--force too) and nothing is written; --state elsewhere still works", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-hook-install-home-")), root = path.join(dir, "work"), cli = path.join(dir, "bridge.mjs"), state = path.join(dir, ".roundhouse-bridge");
  mkdirSync(root); writeFileSync(cli, ""); mkdirSync(path.join(dir, "Library/LaunchAgents"), {recursive: true}); writeFileSync(path.join(dir, "Library/LaunchAgents/com.roundhouse.bridge.home.plist"), "<plist/>");
  const go = (...a) => spawnSync(process.execPath, [INSTALL, "--profile", "generic", "--root", root, "--cli", cli, ...a], {encoding: "utf8", env: profileFree({HOME: dir, NR_HOOK_STATE: state})});
  for (const extra of [[], ["--force"], ["--state", state]]) {
    const r = go(...extra);
    assert.equal(r.status, 3, extra.join(" ") + ": " + r.stderr);
    assert.match(r.stderr, /home bridge \(com\.roundhouse\.bridge\.home\)/);
    assert.doesNotMatch(r.stdout, /"hooks"/, "no block is printed for a refused install");
  }
  assert.equal(existsSync(state), false, "the home state folder was not created, let alone given a hook.json");
  const other = path.join(dir, "other-state");
  assert.equal(go("--state", other).status, 0);
  assert.equal(JSON.parse(readFileSync(path.join(other, "hook.json"), "utf8")).profile, "generic");
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});
