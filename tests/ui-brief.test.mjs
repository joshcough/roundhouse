// tests/ui-brief.test.mjs — the UI brief check (to-do #839): with hook.json `uiBrief`, a worker's brief that looks like UI
// work is refused at the spawn unless it names the style guide and a reviewer (tools/ui-brief.mjs, tools/bridge-hook.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import path from "node:path";
import {uiBriefRule, uiBriefMissing, uiBriefRefusal, DEFAULT_MATCH} from "../tools/ui-brief.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";

const GUIDE = "design/style-guide.md";
const TICK = "Tick each step the moment you finish it: `node /x/roundhouse/tools/bridge.mjs --agent-step --self <n>`\n";
const UI = "Goal: tidy the settings screen.\nRepo: /Users/x/app. Edit board/src/Settings.purs.\n";
const GUIDE_LINE = "Style guide: read /Users/x/design/style-guide.md first and follow it.\n";
const HEADLESS = "headless Chromium only, never the Chrome extension";
const REVIEW_LINE = "UI review: before you report, spawn a separate reviewer; 2 rounds, then one confirmation pass of the final fixes. Reviewer browser: " + HEADLESS + ".\n";

test("uiBriefRule: off without a styleGuide; defaults for the rest", () => {
  for (const off of [undefined, null, {}, [], "x", {styleGuide: ""}, {styleGuide: 3}, {reviewer: "UI review:"}]) assert.equal(uiBriefRule(off), null, JSON.stringify(off));
  const r = uiBriefRule({styleGuide: GUIDE});
  assert.deepEqual(r, {styleGuide: GUIDE, reviewer: "UI review:", rewalk: "confirmation pass", headless: HEADLESS, skip: "No UI change:", tiny: "Tiny UI:", match: DEFAULT_MATCH, exemptTypes: ["Explore", "Plan"]});
  assert.deepEqual(uiBriefRule({styleGuide: GUIDE, match: ["x", 3]}).match, DEFAULT_MATCH, "a bad list falls back, it does not switch the rule off");
  assert.equal(uiBriefRule({styleGuide: GUIDE, reviewer: "Reviewer:"}).reviewer, "Reviewer:");
});

test("uiBriefMissing: a Tiny UI line needs only the style guide", () => {
  const rule = uiBriefRule({styleGuide: GUIDE, match: ["board/"]});
  const TINY = "Tiny UI: one CSS rule; Josh reviews on his screen\n";
  assert.equal(uiBriefMissing(rule, UI + GUIDE_LINE + TINY), null, "style guide + Tiny UI line: through");
  assert.deepEqual(uiBriefMissing(rule, UI + TINY), {hit: "board/", styleGuide: true, reviewer: false, rewalk: false, headless: false}, "the style guide stays required");
  assert.ok(uiBriefMissing(rule, UI + GUIDE_LINE + "This is not a Tiny UI: really.\n"), "the line must START with it");
  assert.match(uiBriefRefusal(rule, uiBriefMissing(rule, UI)), /Tiny UI:/, "the refusal names the option");
});

test("uiBriefMissing: only UI work is checked; both lines, the skip line or an exempt type let it through", () => {
  const rule = uiBriefRule({styleGuide: GUIDE, match: ["board/", ".purs", "/\\bSettings\\b/"]});
  assert.equal(uiBriefMissing(null, UI), null, "no rule: off");
  assert.equal(uiBriefMissing(rule, "Goal: speed up the server's poll loop.\n"), null, "not UI work");
  assert.equal(uiBriefMissing(rule, "fix the settings file parser\n"), null, "a regex entry keeps its case");
  assert.deepEqual(uiBriefMissing(rule, UI), {hit: "board/", styleGuide: true, reviewer: true, rewalk: true, headless: true});
  assert.deepEqual(uiBriefMissing(rule, "Edit BOARD/x\n"), {hit: "board/", styleGuide: true, reviewer: true, rewalk: true, headless: true}, "plain entries match in any case");
  assert.deepEqual(uiBriefMissing(rule, UI + GUIDE_LINE), {hit: "board/", styleGuide: false, reviewer: true, rewalk: true, headless: true});
  assert.deepEqual(uiBriefMissing(rule, UI + REVIEW_LINE), {hit: "board/", styleGuide: true, reviewer: false, rewalk: false, headless: false});
  assert.equal(uiBriefMissing(rule, UI + GUIDE_LINE + REVIEW_LINE), null);
  assert.equal(uiBriefMissing(rule, UI + "No UI change: only the build script moves.\n"), null);
  assert.equal(uiBriefMissing(rule, UI, "Explore"), null, "a read-only agent type");
  assert.ok(uiBriefMissing(rule, UI, "general-purpose"));
  assert.ok(uiBriefMissing(uiBriefRule({styleGuide: GUIDE}), "Goal: a UI pass over the page\n"), "the default list knows the word UI");
  assert.equal(uiBriefMissing(uiBriefRule({styleGuide: GUIDE}), "Goal: build the suite\n"), null, "not inside another word");
  assert.equal(uiBriefMissing(uiBriefRule({styleGuide: GUIDE, match: ["/(/"]}), UI), null, "a broken regex matches nothing");
});

test("uiBriefRefusal: names what set it off and exactly the lines to add", () => {
  const rule = uiBriefRule({styleGuide: GUIDE, reviewer: "Reviewer:", skip: "Nothing visible:"});
  const both = uiBriefRefusal(rule, {hit: ".purs", styleGuide: true, reviewer: true});
  assert.match(both, /^Refused: this brief looks like UI work \(it mentions "\.purs"\) but has no style-guide line and no reviewer line\./);
  assert.ok(both.includes("\nStyle guide: read " + GUIDE + " first") && both.includes("\nReviewer: before you report, spawn a separate reviewer"), both);
  assert.ok(both.includes('"Nothing visible: <why>"'), both);
  const one = uiBriefRefusal(rule, {hit: ".purs", styleGuide: false, reviewer: true});
  assert.ok(/has no reviewer line\./.test(one) && !one.includes("\nStyle guide:"), one);
  // adding the lines it names gets the brief through
  assert.equal(uiBriefMissing(rule, "x.purs\nconfirmation pass\n" + HEADLESS + "\n" + both.split("\n").slice(1, 3).join("\n")), null);
});

test("uiBriefMissing: a brief with both lines but no confirmation pass is refused (to-do #1082)", () => {
  const rule = uiBriefRule({styleGuide: GUIDE});
  const m = uiBriefMissing(rule, UI + GUIDE_LINE + "UI review: spawn a reviewer. " + HEADLESS + ".\n");
  assert.deepEqual(m, {hit: "/\\bUI\\b/", styleGuide: false, reviewer: false, rewalk: true, headless: false});
  assert.match(uiBriefRefusal(rule, m), /has no "confirmation pass" line\.[\s\S]*--rewalked/);
});

test("uiBriefRefusal: the reviewer's own brief, written as the refusal says, passes both the UI and the tick check (replay of Dec 10-16)", () => {
  const rule = uiBriefRule({styleGuide: GUIDE});
  const tick = "Tick each step the moment you finish it: `node /x/roundhouse/tools/bridge.mjs --agent-step --self <n>`";
  const msg = uiBriefRefusal(rule, {hit: "/\\bUI\\b/", styleGuide: true, reviewer: true}, tick);
  assert.ok(msg.includes('The reviewer\'s own brief starts "UI review:", names the style guide and, when it has numbered steps, carries this line: ' + tick), msg);
  // the refused reviewer brief from the week: a checklist, no "UI review:" start, no tick line
  const before = "You are a UI reviewer with fresh eyes. Walk the Work panel of a web board/ page as a new user.\n1. Open it\n2. List what confuses you\n";
  assert.ok(uiBriefMissing(rule, before));
  const after = "UI review: you are a first-time user. Walk the Work panel of a web board/ page.\nStyle guide: read /Users/x/design/style-guide.md first. Browser: " + HEADLESS + ".\n" + tick + "\n1. Open it\n2. List what confuses you\n";
  assert.equal(uiBriefMissing(rule, after), null);
  assert.ok(after.includes("--agent-step"), "carries the tick line, so the tick check passes too");
});

test("hook: with hook.json uiBrief a UI brief without the lines is refused and leaves no row; with them, or without uiBrief, it goes through", async t => {
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  const spawned = id => srv.requests.some(r => r.path === "/v1/agents/auto" && r.json && r.json.event === "spawn" && r.json.toolUseId === id);
  const box = cfg => { const sb = sandbox(); if (cfg) writeFileSync(path.join(sb.state, "hook.json"), JSON.stringify({profile: "generic", ...cfg})); return sb; };
  const spawnIt = (sb, prompt, id, type = "general-purpose") => run({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/demo-app", permission_mode: "auto", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: id, tool_input: {description: "Tidy the settings screen", prompt, subagent_type: type, run_in_background: true}}, hookEnv(sb, {BRIDGE_URL: srv.url}));

  const on = box({uiBrief: {styleGuide: GUIDE, match: ["board/", ".purs"]}});
  const r = await spawnIt(on, UI + TICK, "toolu_u1");
  const o = r.json && r.json.hookSpecificOutput;
  assert.ok(o, "an output: " + r.out);
  assert.equal(o.permissionDecision, "deny", r.out);
  assert.equal(o.updatedInput, undefined, "never a rewrite");
  assert.match(o.permissionDecisionReason, /looks like UI work \(it mentions "board\/"\) but has no style-guide line and no reviewer line/);
  assert.ok(o.permissionDecisionReason.includes(GUIDE) && o.permissionDecisionReason.includes("UI review:"), o.permissionDecisionReason);
  assert.equal(spawned("toolu_u1"), false, "a refused spawn makes no row");
  const half = await spawnIt(on, UI + GUIDE_LINE + TICK, "toolu_u2");
  assert.match(half.json.hookSpecificOutput.permissionDecisionReason, /has no reviewer line/);
  const nohl = await spawnIt(on, UI + GUIDE_LINE + REVIEW_LINE.replace(HEADLESS, "a browser") + TICK, "toolu_u2b");
  assert.match(nohl.json.hookSpecificOutput.permissionDecisionReason, /has no "headless Chromium only, never the Chrome extension" line/);
  assert.equal(spawned("toolu_u2b"), false);
  assert.equal(spawned("toolu_u2"), false);

  assert.equal((await spawnIt(on, UI + GUIDE_LINE + REVIEW_LINE + TICK, "toolu_u3")).out, "", "both lines: through");
  assert.ok(spawned("toolu_u3"));
  assert.equal((await spawnIt(on, UI + "No UI change: build script only.\n" + TICK, "toolu_u4")).out, "", "the skip line: through");
  assert.equal((await spawnIt(on, "Goal: speed up the poll loop in server.mjs\n", "toolu_u5")).out, "", "not UI work: through");
  assert.equal((await spawnIt(on, UI, "toolu_u6", "Explore")).out, "", "a read-only agent type: through");

  // off by default: no uiBrief in the generic profile, and no hook.json at all
  assert.equal((await spawnIt(box({}), UI + TICK, "toolu_u7")).out, "", "generic profile without uiBrief: through");
  assert.ok(spawned("toolu_u7"));
  assert.equal((await spawnIt(box(null), UI + TICK, "toolu_u8")).out, "", "no hook.json: through");
  assert.equal((await spawnIt(box({uiBrief: {match: ["board/"]}}), UI + TICK, "toolu_u9")).out, "", "uiBrief without a styleGuide: off");
});

test("headless line (to-do #1149): every UI brief, the reviewer's own too, must say headless Chromium only, never the Chrome extension", () => {
  const rule = uiBriefRule({styleGuide: GUIDE});
  const full = UI + GUIDE_LINE + REVIEW_LINE;
  assert.equal(uiBriefMissing(rule, full), null, "a worker brief with the line passes");
  const noLine = full.replace(HEADLESS, "a headless browser");
  const m = uiBriefMissing(rule, noLine);
  assert.deepEqual(m, {hit: "/\\bUI\\b/", styleGuide: false, reviewer: false, rewalk: false, headless: true}, "a worker brief without it is refused");
  const msg = uiBriefRefusal(rule, m);
  assert.match(msg, /has no "headless Chromium only, never the Chrome extension" line\./);
  assert.ok(msg.includes("\nBrowser: " + HEADLESS + "."), msg);
  assert.ok(msg.includes("Browser: headless Chromium only, never the Chrome extension. The reviewer drives headless Chromium on this Mac (Playwright or similar) and is never given the mcp__claude-in-chrome__* tools: they control the owner's own Chrome, signed in as him."), msg);
  assert.ok(!msg.includes("another machine"), msg);
  assert.equal(uiBriefMissing(rule, noLine + "Browser: " + HEADLESS + ". The reviewer drives headless Chromium on this Mac (Playwright or similar) and is never given the mcp__claude-in-chrome__* tools: they control the owner's real browser on another machine.\n"), null, "the old line is still accepted: the check looks only at the short phrase");
  assert.equal(uiBriefMissing(rule, noLine + "Browser: " + HEADLESS + ".\n"), null, "adding the line the refusal names gets it through");
  const rev = "UI review: walk the board/ page as a new user. Style guide: read /Users/x/design/style-guide.md.\n";
  assert.equal(uiBriefMissing(rule, rev).headless, true, "a reviewer brief without it is refused");
  assert.equal(uiBriefMissing(rule, rev + HEADLESS + ".\n"), null, "a reviewer brief with it passes");
  assert.equal(uiBriefMissing(uiBriefRule({styleGuide: GUIDE, headless: "Chromium headless"}), full).headless, true, "configurable text");
  assert.equal(uiBriefMissing(rule, UI + "No UI change: x.\n"), null, "the skip line still skips");
});
