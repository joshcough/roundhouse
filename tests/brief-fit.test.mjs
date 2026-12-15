// tests/brief-fit.test.mjs — the SessionStart brief arrives WHOLE, in both profiles (to-do #539). The hook cuts brief +
// role note at 9,500 characters (Claude Code files away a hook's context past 10,000); the home brief once ran past
// that and lost its last section (docs/token-overhead.md). Here the worst case: a compaction with the watcher running
// and a pile of long owed rows. The owed rows get only the room the brief leaves; the brief's last lines must be there.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, writeFileSync} from "node:fs";
import path from "node:path";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, fixture, run, hookEnv} from "./helpers/hook-runner.mjs";

const BRIEFS = {home: "../docs/one-ai-brief.md", generic: "../docs/ai-brief-generic.md"};
const tailOf = file => readFileSync(new URL(file, import.meta.url), "utf8").trimEnd().slice(-300); // no placeholder or bridge address in either tail
const OWED = Array.from({length: 40}, (_, i) => ({id: 100 + i, app: "chat", text: "a long owed message ".repeat(30), acked: true}));

async function bridge(t, {register = 200, owed = OWED} = {}) {
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/ai-session" && req.method === "POST") return sendJson(res, register, register === 409 ? {error: {message: "another AI session is live"}} : {ok: true});
    if (rec.path === "/v1/ai-session/owed") return sendJson(res, 200, {msgs: owed});
    if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: "sess-ai-1", earParked: true, earAt: Date.now(), owed: owed.length});
    sendJson(res, 404, {});
  });
  t.after(() => srv.close());
  return srv;
}
const envFor = (profile, sb, url) => profile === "home" ? hookEnv(sb, {BRIDGE_URL: url})
  : (writeFileSync(path.join(sb.state, "hook.json"), JSON.stringify({profile: "generic", roots: [sb.root]})), {NR_HOOK_STATE: sb.state, BRIDGE_URL: url, NR_HOOK_CLI: "/nonexistent"});

for (const profile of Object.keys(BRIEFS)) {
  test(profile + ": the brief arrives whole at start, after a compaction with many owed rows, on a 409 and with the bridge down", async t => {
    const tail = tailOf(BRIEFS[profile]), cases = [];
    const ok = await bridge(t), busy = await bridge(t, {register: 409});
    cases.push(["startup", {}, ok.url], ["compact + owed rows", {source: "compact"}, ok.url], ["409", {}, busy.url], ["bridge down", {}, "http://127.0.0.1:9"]);
    for (const [name, over, url] of cases) {
      const sb = sandbox(), r = await run(fixture("session-start", sb, over), envFor(profile, sb, url));
      const ctx = r.json && r.json.hookSpecificOutput && r.json.hookSpecificOutput.additionalContext;
      assert.ok(ctx, profile + " " + name + ": no context");
      assert.ok(ctx.length <= 9500, `${profile} ${name}: ${ctx.length} characters, past the hook's 9,500`);
      assert.ok(ctx.includes(tail), `${profile} ${name}: the brief was cut (its last lines are missing). Shorten the brief.`);
      if (name.startsWith("compact")) assert.match(ctx, /These messages are still owed/, "owed rows still ride along in the room left");
    }
  });
}
