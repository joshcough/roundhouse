// tests/hooks.test.mjs — tools/bridge-hook.mjs (and the status-hook.mjs import of it), run as a child process
// the way Claude Code runs a hook, against a fake bridge. Inputs come from tests/fixtures/hooks/*.json, which are
// SYNTHETIC until Phase 0 capture: built from the documented hook input shapes, not recorded from a real session.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, writeFileSync, existsSync, readdirSync} from "node:fs";
import path from "node:path";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, fixture, run, hookEnv, STATUS_HOOK} from "./helpers/hook-runner.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const BRIEF_FILE = new URL("../docs/one-ai-brief.md", import.meta.url).pathname;
const hookOut = r => r.json && r.json.hookSpecificOutput;

// A scriptable fake bridge: `state` says who the registered AI is and what each ask GET answers.
async function fakeBridge(t, state = {}) {
  const s = {ai: "sess-ai-1", register: 200, granted: false, askGet: () => ({status: "open", decision: null}), ...state};
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/ai-session" && req.method === "POST") return sendJson(res, s.register, s.register === 409 ? {error: {message: "another AI session is live (started 9:00 AM)"}} : {ok: true});
    if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: s.ai});
    if (rec.path === "/v1/grants") return sendJson(res, 200, {granted: typeof s.granted === "function" ? s.granted(rec) : s.granted});
    if (rec.path === "/v1/asks" && req.method === "POST") { if (s.post) return s.post(res, rec); return sendJson(res, 200, {id: rec.json.id, status: "open"}); }
    if (rec.path.startsWith("/v1/asks/")) { const a = s.askGet(rec); if (typeof a === "number") return sendJson(res, a, {error: {message: "x"}}); if (typeof a === "string") { res.writeHead(200, {"content-type": "application/json"}); return res.end(a); } return sendJson(res, 200, a); }
    sendJson(res, 404, {});
  });
  t.after(() => srv.close());
  return {srv, s, posts: () => srv.requests.filter(r => r.method === "POST" && r.path === "/v1/asks")};
}
const noTraffic = b => b.srv.requests.length === 0;

// ---------------------------------------------------------------- SessionStart
test("SessionStart: registers the session, injects the brief (real one < 10,000 chars), tells the AI what to do", async t => {
  const sb = sandbox(), b = await fakeBridge(t);
  assert.ok(readFileSync(BRIEF_FILE, "utf8").length < 10000, "the brief file alone is under 10,000 characters");
  const r = await run(fixture("session-start", sb), hookEnv(sb, {BRIDGE_URL: b.srv.url, TMUX_PANE: "%7", TMUX: "/private/tmp/tmux-501/default,4242,0"}));
  assert.equal(r.code, 0);
  const o = hookOut(r);
  assert.equal(o.hookEventName, "SessionStart");
  assert.ok(o.additionalContext.length < 10000, "brief + role note stay under the 10,000-character file-away limit: " + o.additionalContext.length);
  assert.match(o.additionalContext, /The one AI/);
  assert.match(o.additionalContext, /YOU ARE THE ONE AI/);
  assert.match(o.additionalContext, /term-watch\.sh/);
  const reg = b.srv.requests.find(x => x.path === "/v1/ai-session");
  assert.equal(reg.json.pid, process.pid, "the hook's parent (this test) is the pid the bridge checks for busy"); assert.match(reg.json.projects, /\/projects$/, "story #194: the profile's own projects folder, for the token report"); assert.deepEqual({...reg.json, pid: undefined, source: undefined, projects: undefined}, {session: "sess-ai-1", terminal: "%7", pid: undefined, source: undefined, projects: undefined, tmux: {socket: "/private/tmp/tmux-501/default", pane: "%7"}}, "the tab id goes with the registration (and the tmux pane, for Compact: to-do #516); never a takeover");
});

test("SessionStart: clear and compact register the same way (the tab id, no takeover: the bridge decides); a 409 says do NOT start a watcher", async t => {
  const sb = sandbox(), b = await fakeBridge(t);
  const tab = {TMUX_PANE: "", ITERM_SESSION_ID: "w0t1p0:ABC", TERM_SESSION_ID: "w0t1p0:ABC"};
  await run(fixture("session-start", sb, {source: "clear", session_id: "sess-new"}), hookEnv(sb, {BRIDGE_URL: b.srv.url, ...tab}));
  await run(fixture("session-start", sb, {source: "compact"}), hookEnv(sb, {BRIDGE_URL: b.srv.url, ...tab, ITERM_SESSION_ID: "", TERM_SESSION_ID: ""}));
  assert.deepEqual(b.srv.requests.filter(x => x.method === "POST").map(x => ({...x.json, pid: undefined, projects: undefined})), [{session: "sess-new", terminal: "w0t1p0:ABC", pid: undefined, projects: undefined, source: "clear"}, {session: "sess-ai-1", terminal: "", pid: undefined, projects: undefined, source: "compact"}], "the source tells the bridge a compaction happened (to-do #516); no tmux, no pane");
  b.s.register = 409;
  const r = await run(fixture("session-start", sb), hookEnv(sb, {BRIDGE_URL: b.srv.url}));
  assert.match(hookOut(r).additionalContext, /ANOTHER AI SESSION IS LIVE \(another AI session is live \(started 9:00 AM\)\)/);
  assert.match(hookOut(r).additionalContext, /Do NOT start a watcher/);
});

test("SessionStart: bridge down = a brief that says do not start the watcher; a huge brief is cut so the total stays under 10,000", async t => {
  const sb = sandbox();
  const r = await run(fixture("session-start", sb), hookEnv(sb));
  assert.match(hookOut(r).additionalContext, /THE BRIDGE IS NOT ANSWERING/);
  const big = path.join(sb.state, "big.md"); writeFileSync(big, "x".repeat(50000));
  const r2 = await run(fixture("session-start", sb), hookEnv(sb, {NR_HOOK_BRIEF: big}));
  assert.ok(hookOut(r2).additionalContext.length < 10000);
  assert.match(hookOut(r2).additionalContext, /THE BRIDGE IS NOT ANSWERING/, "the role note survives the cut");
});

test("SessionStart: bridge down names the bridge in BRIDGE_URL (a second bridge on :8788), never a fixed 8787", async t => {
  const sb = sandbox();
  const r = await run(fixture("session-start", sb), hookEnv(sb, {BRIDGE_URL: "http://127.0.0.1:1"}));
  const ctx = hookOut(r).additionalContext;
  assert.match(ctx, /NOT ANSWERING on 127\.0\.0\.1:1,/);
  assert.match(ctx, /curl -s 127\.0\.0\.1:1\/health/);
  assert.doesNotMatch(ctx, /8787/);
});

test("SessionStart: outside the profile's root, and under NR_BRIDGE_CHILD, it prints nothing and never calls the bridge", async t => {
  const sb = sandbox(), b = await fakeBridge(t);
  const out = await run(fixture("session-start", sb, {cwd: "/Users/someone/other-repo"}), hookEnv(sb, {BRIDGE_URL: b.srv.url}));
  assert.equal(out.out, "");
  const child = await run(fixture("session-start", sb), hookEnv(sb, {BRIDGE_URL: b.srv.url, NR_BRIDGE_CHILD: "1"}));
  assert.equal(child.out, "");
  assert.ok(noTraffic(b));
});

// ---------------------------------------------------------------- PreToolUse guards
const bash = (sb, command, env = {}, over = {}) => run(fixture("pre-tool-use-bash", sb, {tool_input: {command}, ...over}), hookEnv(sb, env));
const DAY = "2026-10-20T14:00:00", NIGHT = "2026-10-21T02:00:00";

test("test guard: tools/test.sh full|quick and a bare xcodebuild test are denied by day, allowed at night; targeted runs always pass", async () => {
  const sb = sandbox();
  for (const cmd of ["tools/test.sh full", "./tools/test.sh quick", "cd x && zsh tools/test.sh full 2>&1 | tail", "xcodebuild test -scheme App", "xcodebuild -scheme App -destination 'x' test"]) {
    const r = await bash(sb, cmd, {NR_HOOK_NOW: DAY});
    assert.equal(hookOut(r).permissionDecision, "deny", cmd);
    assert.match(hookOut(r).permissionDecisionReason, /Use tools\/test\.sh one <Target\/Class>; full\/quick runs are nightly only \(#641\)/);
    assert.equal((await bash(sb, cmd, {NR_HOOK_NOW: NIGHT})).out, "", cmd + " at 02:00");
  }
  for (const cmd of ["tools/test.sh one GuitarTests/ChatHostTests", "xcodebuild test -only-testing:GuitarTests/ChatHostTests -scheme App", "ls", "grep -n 'test.sh full' docs/plan.md", "git commit -m 'hook: deny xcodebuild test by day'", "tools/test.sh quickly"]) assert.equal((await bash(sb, cmd, {NR_HOOK_NOW: DAY})).out, "", cmd);
  assert.equal(hookOut(await bash(sb, "tools/test.sh full", {NR_HOOK_NOW: "2026-10-20T22:59:00"})).permissionDecision, "deny", "22:59 is still day");
  assert.equal((await bash(sb, "tools/test.sh full", {NR_HOOK_NOW: "2026-10-20T06:59:00"})).out, "", "06:59 is night");
});

test("release guard: --release needs a fresh --user-asked <n> row", async () => {
  const sb = sandbox(), now = Date.parse(DAY);
  writeFileSync(path.join(sb.state, "terminal.json"), JSON.stringify({last: 9, msgs: [{id: 7, t: now - 3600000}, {id: 8, t: now - 49 * 3600000}]}));
  const env = {NR_HOOK_NOW: DAY};
  for (const cmd of ["tools/build-ipad.sh --release", "tools/build-ipad.sh --release --user-asked 8", "tools/build-ipad.sh --release --user-asked 99", "tools/build-ipad.sh --release --user-asked"]) {
    const r = await bash(sb, cmd, env);
    assert.equal(hookOut(r).permissionDecision, "deny", cmd);
    assert.match(hookOut(r).permissionDecisionReason, /--user-asked <n>/);
  }
  assert.equal((await bash(sb, "tools/build-ipad.sh --release --user-asked 7", env)).out, "", "fresh row 7 passes");
  assert.equal((await bash(sb, "tools/build-ipad.sh --release --josh-asked 7", env)).out, "", "the old flag name still passes");
  assert.equal((await bash(sb, "tools/build-ipad.sh", env)).out, "", "a dev install is untouched");
  assert.equal((await bash(sb, "git commit -m 'build-ipad.sh: --release needs --user-asked'", env)).out, "", "a commit message is not an install");
  assert.equal((await bash(sb, "grep -- --release tools/build-ipad.sh", env)).out, "", "a grep is not an install");
});

test("self-approval guard: a command calling a card's /v1/asks/<id> URL is denied; mentioning the paths (commits, greps, the bridge's own tests) is not", async () => {
  const sb = sandbox();
  for (const cmd of ["curl -X POST 127.0.0.1:8787/v1/asks/abc -d '{}'", "curl -s -X POST http://100.64.0.7:8788/v1/asks/f00-bar -d '{\"decision\":\"allow\"}'", "curl https://my-mac.tail1234.ts.net/claude/v1/asks/abc", "wget -qO- localhost:8787/v1/asks/abc", "node -e \"fetch('http://127.0.0.1:8787/v1/asks/abc',{method:'POST'})\""]) {
    const r = await bash(sb, cmd);
    assert.equal(hookOut(r).permissionDecision, "deny", cmd);
    assert.match(hookOut(r).permissionDecisionReason, /alone, from the iPad/);
  }
  for (const cmd of ["git commit -m 'asks: POST /v1/asks/:id takes the decision'", "grep -rn '/v1/asks/' bridge/server.mjs tests/", "node --test tests/asks.test.mjs", "curl -s 127.0.0.1:8787/v1/asks", "curl -s 127.0.0.1:8787/v1/status", "curl -s 127.0.0.1:8787/v1/grants?hash=1", "cat ~/.roundhouse-bridge/asks.jsonl", "curl https://my-mac.tail1234.ts.net/claude/health"]) {
    assert.equal((await bash(sb, cmd)).out, "", cmd);
  }
});

test("phone-relay guard: a command or an edit naming the paired phone's pairing file is denied (an accident catcher)", async () => {
  const sb = sandbox();
  for (const cmd of ["cat ~/.roundhouse-bridge/phone-relay/pairing.json", "echo '{}' > ~/.roundhouse-bridge/phone-relay/pairing.json"]) assert.equal(hookOut(await bash(sb, cmd)).permissionDecision, "deny", cmd);
  assert.equal((await bash(sb, "node --test tests/phone-relay.test.mjs")).out, "");
});

test("AskUserQuestion: denied in the AI session only; another session, wrong cwd or a bridge child get nothing", async t => {
  const sb = sandbox(), b = await fakeBridge(t);
  const ask = (over, env = {}) => run(fixture("pre-tool-use-bash", sb, {tool_name: "AskUserQuestion", tool_input: {questions: []}, ...over}), hookEnv(sb, {BRIDGE_URL: b.srv.url, ...env}));
  const r = await ask({});
  assert.equal(hookOut(r).permissionDecision, "deny");
  assert.match(hookOut(r).permissionDecisionReason, /--say/);
  assert.equal((await ask({session_id: "someone-else"})).out, "");
  assert.equal((await ask({cwd: "/elsewhere"})).out, "");
  assert.equal((await ask({}, {NR_BRIDGE_CHILD: "1"})).out, "");
  assert.equal((await run(fixture("pre-tool-use-bash", sb, {tool_name: "AskUserQuestion"}), hookEnv(sb))).out, "", "bridge down: fail open");
});

test("PreToolUse: wrong cwd and NR_BRIDGE_CHILD are no-ops even for a denied command", async () => {
  const sb = sandbox();
  assert.equal((await bash(sb, "tools/test.sh full", {NR_HOOK_NOW: DAY}, {cwd: "/Users/x/elsewhere"})).out, "");
  assert.equal((await bash(sb, "tools/test.sh full", {NR_HOOK_NOW: DAY, NR_BRIDGE_CHILD: "1"})).out, "");
});

test("grant check: a live grant allows the exact call once (ask mode peeks and forces the prompt); no grant or no bridge = nothing", async t => {
  const sb = sandbox(), b = await fakeBridge(t, {granted: true});
  const r = await bash(sb, "rm -rf build/", {BRIDGE_URL: b.srv.url});
  assert.equal(hookOut(r).permissionDecision, "allow");
  const g = b.srv.requests.find(x => x.path === "/v1/grants");
  assert.equal(g.query.get("session"), "sess-ai-1"); assert.equal(g.query.get("tool"), "Bash"); assert.match(g.query.get("hash"), /^[0-9a-f]{64}$/); assert.equal(g.query.get("peek"), null);
  const ask = await bash(sb, "rm -rf build/", {BRIDGE_URL: b.srv.url, NR_GRANT_MODE: "ask"});
  assert.equal(hookOut(ask).permissionDecision, "ask");
  assert.equal(b.srv.requests.filter(x => x.path === "/v1/grants").pop().query.get("peek"), "1");
  b.s.granted = false;
  assert.equal((await bash(sb, "rm -rf build/", {BRIDGE_URL: b.srv.url})).out, "");
  assert.equal((await bash(sb, "rm -rf build/")).out, "", "bridge down");
});

test("grant hash does not depend on key order", async t => {
  const sb = sandbox(), b = await fakeBridge(t);
  await run(fixture("pre-tool-use-bash", sb, {tool_input: {command: "x", description: "d"}}), hookEnv(sb, {BRIDGE_URL: b.srv.url}));
  await run(fixture("pre-tool-use-bash", sb, {tool_input: {description: "d", command: "x"}}), hookEnv(sb, {BRIDGE_URL: b.srv.url}));
  const [h1, h2] = b.srv.requests.filter(x => x.path === "/v1/grants").map(x => x.query.get("hash"));
  assert.equal(h1, h2);
  // rtk's hook rewrites `git push` to `rtk git push` before PermissionDenied sees it; the retry's PreToolUse sees `git push`
  await run(fixture("pre-tool-use-bash", sb, {tool_input: {command: "rtk git push", description: "d"}}), hookEnv(sb, {BRIDGE_URL: b.srv.url}));
  await run(fixture("pre-tool-use-bash", sb, {tool_input: {command: "git push", description: "d"}}), hookEnv(sb, {BRIDGE_URL: b.srv.url}));
  const [, , h3, h4] = b.srv.requests.filter(x => x.path === "/v1/grants").map(x => x.query.get("hash"));
  assert.equal(h3, h4, "the rtk prefix does not change the hash"); assert.notEqual(h1, h3);
});

// ---------------------------------------------------------------- failure paths
test("catch-all: malformed or non-object stdin, an unknown event, and an empty input all exit 0 with no output", async () => {
  const sb = sandbox();
  for (const input of ["", "not json", "null", "42", '"str"', "[1]", "{}", JSON.stringify({hook_event_name: "Whatever"}), JSON.stringify({hook_event_name: "PreToolUse"})]) {
    const r = await run(input, hookEnv(sb));
    assert.equal(r.code, 0, JSON.stringify(input)); assert.equal(r.out, "", JSON.stringify(input));
  }
});

// ---------------------------------------------------------------- no status refresh
function statusSandbox() {
  const sb = sandbox(), log = path.join(sb.state, "cli.log"), cli = path.join(sb.state, "fake-cli.mjs");
  writeFileSync(cli, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");`);
  writeFileSync(path.join(sb.state, "status.json"), JSON.stringify({now: {text: "feature NR: tests", t: 1}, recent: [], apps: {guitar: {now: {text: "chat: build", t: 1}, recent: []}, tuner: {now: {text: "Idle (done)", t: 1}, recent: []}, front: {now: null, recent: []}}}));
  return {sb, log, env: hookEnv(sb, {NR_HOOK_CLI: cli})};
}
const lines = log => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];

test("no status line: PostToolUse, UserPromptSubmit and Stop never post --status (the status line is gone); status-hook.mjs is just an import of bridge-hook.mjs", async () => {
  const {sb, log, env} = statusSandbox();
  assert.match(readFileSync(STATUS_HOOK, "utf8").trim(), /^import "\.\/bridge-hook\.mjs";/);
  assert.equal(readFileSync(STATUS_HOOK, "utf8").trim().split("\n").length, 1);
  for (const ev of ["PostToolUse", "UserPromptSubmit", "Stop"]) {
    const r = await run(fixture("post-tool-use", sb, {hook_event_name: ev}), env);
    assert.equal(r.code, 0, ev);
  }
  await run(fixture("post-tool-use", sb, {hook_event_name: "UserPromptSubmit"}), env, STATUS_HOOK);
  await sleep(400);
  assert.deepEqual(lines(log), [], "nothing spawned the CLI");
});

// ---------------------------------------------------------------- PermissionRequest
const SHORT = {NR_ASK_WAIT: "1", NR_ASK_RETRY_MS: "100", NR_ASK_DEADLINE_MS: "2500"};
const permReq = (sb, b, env = {}, over = {}) => run(fixture("permission-request", sb, over), hookEnv(sb, {...(b ? {BRIDGE_URL: b.srv.url} : {}), ...SHORT, ...env}));
const decisionOf = r => hookOut(r).decision;

test("PermissionRequest: posts the card, prints allow JSON only for an exact allow", async t => {
  const sb = sandbox(), b = await fakeBridge(t, {askGet: () => ({status: "allowed", decision: "allow"})});
  const r = await permReq(sb, b);
  assert.equal(r.code, 0);
  assert.deepEqual(r.json, {hookSpecificOutput: {hookEventName: "PermissionRequest", decision: {behavior: "allow"}}});
  const card = b.posts()[0].json;
  assert.equal(card.kind, "permission"); assert.equal(card.tool, "Bash"); assert.equal(card.summary, "gh pr merge 12"); assert.equal(card.detail, "merge the PR");
  assert.equal(card.session, "sess-ai-1"); assert.equal(card.repo, "guitar-app"); assert.equal(card.app, "guitar");
  assert.match(card.id, /^[0-9a-f-]{36}$/); assert.ok(card.expiresAt > Date.now() && card.expiresAt <= Date.now() + 3000, "the card's expiry is the hook's deadline");
  assert.equal(b.srv.requests.find(x => x.path === "/v1/asks/" + card.id).query.get("wait"), "1");
});

test("PermissionRequest: deny, expiry, 'maybe', a missing decision and an unreadable body are all denies (never allow)", async t => {
  const sb = sandbox();
  const cases = [
    [{status: "denied", decision: "deny"}, /The user denied this on the iPad/],
    [{status: "expired", decision: null}, /didn't answer on the iPad within 10 min/],
    [{status: "allowed", decision: "maybe"}, /The user denied/],
    [{status: "allowed", decision: "ALLOW"}, /The user denied/],
    [{status: "allowed", decision: true}, /The user denied/],
    [{status: "denied"}, /The user denied/],
    ["this is not json", /unreadable/],
    ["null", /unreadable/],
  ];
  for (const [body, re] of cases) {
    const b = await fakeBridge(t, {askGet: () => body});
    const d = decisionOf(await permReq(sb, b));
    assert.equal(d.behavior, "deny", JSON.stringify(body)); assert.equal(d.interrupt, false); assert.match(d.message, re);
  }
});

test("PermissionRequest: nobody answers = deny at its own deadline; a bridge 5xx the whole wait = deny, never allow", async t => {
  const sb = sandbox();
  const open = await fakeBridge(t), t0 = Date.now();
  const d = decisionOf(await permReq(sb, open, {NR_ASK_DEADLINE_MS: "1500"}));
  assert.equal(d.behavior, "deny"); assert.match(d.message, /within 10 min/);
  assert.ok(Date.now() - t0 >= 1400 && Date.now() - t0 < 60000, "waited for its 1.5 s deadline, not the 10 min default: " + (Date.now() - t0)); // generous: only load can push it up
  const down = await fakeBridge(t, {askGet: () => 503});
  const d2 = decisionOf(await permReq(sb, down, {NR_ASK_DEADLINE_MS: "1500"}));
  assert.equal(d2.behavior, "deny");
  assert.ok(down.srv.requests.filter(x => x.path.startsWith("/v1/asks/")).length >= 3, "kept retrying through the 5xx");
});

test("PermissionRequest: a 5xx mid-wait that recovers still reaches the real decision; a 404 (bridge restarted) re-POSTs the same id", async t => {
  const sb = sandbox(); let n = 0;
  const b = await fakeBridge(t, {askGet: () => (++n === 1 ? 500 : n === 2 ? 404 : n === 3 ? {status: "open", decision: null} : {status: "allowed", decision: "allow"})});
  const r = await permReq(sb, b);
  assert.equal(decisionOf(r).behavior, "allow");
  const ids = b.posts().map(p => p.json.id);
  assert.equal(ids.length, 2, "re-POSTed once"); assert.equal(ids[0], ids[1]);
});

test("PermissionRequest: bridge down at the first POST, or refusing it, prints nothing (the normal Mac prompt)", async t => {
  const sb = sandbox();
  assert.equal((await permReq(sb, null)).out, "");
  const b = await fakeBridge(t, {post: res => sendJson(res, 500, {})});
  assert.equal((await permReq(sb, b)).out, "");
});

test("PermissionRequest: prints nothing for AskUserQuestion, NR_BRIDGE_CHILD, a wrong cwd, an unregistered session or a non-AI session -- and never posts", async t => {
  const sb = sandbox(), b = await fakeBridge(t, {askGet: () => ({status: "allowed", decision: "allow"})});
  assert.equal((await permReq(sb, b, {}, {tool_name: "AskUserQuestion", tool_input: {}})).out, "");
  assert.equal((await permReq(sb, b, {NR_BRIDGE_CHILD: "1"})).out, "");
  assert.equal((await permReq(sb, b, {}, {cwd: "/Users/x/other"})).out, "");
  assert.equal((await permReq(sb, b, {}, {session_id: "not-the-ai"})).out, "");
  b.s.ai = null;
  assert.equal((await permReq(sb, b)).out, "");
  assert.equal(b.posts().length, 0);
});

test("PermissionRequest: a live grant for the same call is allowed without a card", async t => {
  const sb = sandbox(), b = await fakeBridge(t, {granted: true});
  const r = await permReq(sb, b);
  assert.equal(decisionOf(r).behavior, "allow");
  assert.equal(b.posts().length, 0);
});

// ---------------------------------------------------------------- PermissionDenied
test("PermissionDenied: posts a blocked card (hash of the exact input, the reason, 30 min) and exits 0 at once with no output", async t => {
  const sb = sandbox(), b = await fakeBridge(t), t0 = Date.now();
  const r = await run(fixture("permission-denied", sb), hookEnv(sb, {BRIDGE_URL: b.srv.url}));
  assert.equal(r.code, 0); assert.equal(r.out, ""); assert.ok(Date.now() - t0 < 15000, "did not wait on the card (its deadline is 10 min): " + (Date.now() - t0)); // generous: only a wait fails it
  const c = b.posts()[0].json;
  assert.equal(c.kind, "blocked"); assert.equal(c.summary, "rm -rf build/"); assert.equal(c.detail, "[Destructive] auto mode blocked rm -rf"); assert.equal(c.session, "sess-ai-1");
  assert.match(c.hash, /^[0-9a-f]{64}$/); assert.ok(c.expiresAt > Date.now() + 25 * 60000);
  // the PreToolUse retry computes the same hash
  await run(fixture("pre-tool-use-bash", sb, {tool_input: {command: "rm -rf build/", description: "clean"}}), hookEnv(sb, {BRIDGE_URL: b.srv.url}));
  assert.equal(b.srv.requests.filter(x => x.path === "/v1/grants").pop().query.get("hash"), c.hash);
});

test("PermissionDenied: nothing for a non-AI session, a bridge child, a wrong cwd or a down bridge", async t => {
  const sb = sandbox(), b = await fakeBridge(t);
  for (const [over, env] of [[{session_id: "other"}, {}], [{}, {NR_BRIDGE_CHILD: "1"}], [{cwd: "/x"}, {}]]) {
    const r = await run(fixture("permission-denied", sb, over), hookEnv(sb, {BRIDGE_URL: b.srv.url, ...env}));
    assert.equal(r.code, 0); assert.equal(r.out, "");
  }
  assert.equal(b.posts().length, 0);
  assert.equal((await run(fixture("permission-denied", sb), hookEnv(sb))).code, 0);
});

test("fixtures are labelled: synthetic until Phase 0 capture, or trimmed from a real capture", () => {
  const dir = new URL("./fixtures/hooks/", import.meta.url).pathname, files = readdirSync(dir).filter(f => f.endsWith(".json"));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const j = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
    if (j._captured) { assert.match(j._captured, /trimmed from a real capture/, f); assert.ok(!("transcript_path" in j) && !/Users\//.test(JSON.stringify(j)), f + ": no personal paths"); }
    else assert.match(j._synthetic, /synthetic until Phase 0 capture/, f);
  }
});

test("heartbeat: Pre/PostToolUse, UserPromptSubmit and Stop tell the bridge the session is alive (with the hook's parent pid); out of scope or a bridge child do not", async t => {
  const sb = sandbox(), b = await fakeBridge(t);
  await run(fixture("pre-tool-use-bash", sb, {tool_input: {command: "ls"}}), hookEnv(sb, {BRIDGE_URL: b.srv.url}));
  const beats = () => b.srv.requests.filter(x => x.path === "/v1/ai-session/heartbeat").map(x => [x.json.session, x.json.event, x.json.pid]);
  assert.deepEqual(beats(), [["sess-ai-1", "PreToolUse", process.pid]]);
  await run(fixture("pre-tool-use-bash", sb, {tool_input: {command: "ls"}}), hookEnv(sb, {BRIDGE_URL: b.srv.url, NR_BRIDGE_CHILD: "1"}));
  assert.equal(beats().length, 1, "a bridge child never heartbeats");
});
