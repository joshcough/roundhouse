// tests/tokens-report.test.mjs — the token report (story #194, bridge/tokens.mjs): where this profile's tokens go, by
// part and item, overhead apart from baseline, from a made-up projects folder (tests/helpers/token-fixture.mjs). Never
// a real transcript: every test here reads fixture files in a temp folder.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {buildReport, projectsDirOf, transcriptFiles, newAccount, wakeOfLine, wakeOfNotification, PARTS, ITEMS} from "../bridge/tokens.mjs";
import {helperKind} from "../tools/helper-kind.mjs";
import {writeTokenFixture, CHAT_HELPER} from "./helpers/token-fixture.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {addonsBridge, until} from "./helpers/addons-bridge.mjs";

const NOW = new Date(2026, 11, 15, 20, 0, 0).getTime();
async function fixtureReport(t) {
  const dir = tempDir(t, "rh-tokens-"), projects = writeTokenFixture(dir);
  const {report} = await buildReport({dir: projects, from: "env", now: NOW, helperSessions: new Set([CHAT_HELPER])});
  return {report, projects, dir};
}
const item = (r, id) => r.parts.flatMap(p => p.items).find(i => i.id === id);

test("AC1: tokens and cost per day and per week, split into the main session, workers, reviewers, watchers, hooks and briefs, and skills", async t => {
  const {report: r} = await fixtureReport(t);
  assert.deepEqual(r.parts.map(p => p.id), ["main", "workers", "reviewers", "watchers", "hooks", "skills"]);
  assert.deepEqual(r.parts.map(p => p.label), ["Main session", "Workers", "Reviewers", "Watchers", "Hooks and briefs", "Skills"]);
  for (const p of r.parts) assert.ok(p.week.tokens > 0 && p.week.usd > 0, p.id + " has tokens and cost");
  const sum = r.parts.reduce((s, p) => s + p.week.tokens, 0);
  assert.ok(Math.abs(sum - r.total.week.tokens) <= r.parts.length * 2, `the parts add up to the total (${sum} vs ${r.total.week.tokens})`);
  const usd = r.parts.reduce((s, p) => s + p.week.usd, 0);
  assert.ok(Math.abs(usd - r.total.week.usd) < 0.05, "and so does the cost");
  assert.equal(r.days, 7, "a week"); assert.equal(r.byDay.length, 7); assert.equal(r.daysUsed, 2, "two days of the fixture in it");
  assert.ok(Math.abs(r.total.perDay.tokens - r.total.week.tokens / 2) <= 1, "per day: averaged over the days with use");
  assert.deepEqual(r.byDay.slice(-2).map(d => d.day), ["2026-12-14", "2026-12-15"]);
  assert.ok(r.byDay.slice(-2).every(d => d.tokens > 0 && d.usd > 0));
  assert.equal(r.total.today.tokens, r.byDay[6].tokens);
});

test("AC2: each part lists its top items (which watcher, which skill, which kind of job) with tokens, cost and share; the method says what is measured and what is estimated", async t => {
  const {report: r} = await fixtureReport(t);
  for (const p of r.parts) {
    assert.ok(p.items.length > 0, p.id + " lists items");
    for (const i of p.items) { assert.ok(i.week.tokens >= 0 && typeof i.week.usd === "number" && typeof i.share === "number" && typeof i.costShare === "number", i.id); assert.ok(i.label && !/^\w+\.\w/.test(i.label), "a label in words: " + i.label); }
    for (let k = 1; k < p.items.length; k++) assert.ok(p.items[k - 1].week.usd >= p.items[k].week.usd, p.id + ": costliest first");
  }
  // which watcher, with its wakes (2 days x: TODO READY + QUEUE READY, STALLED + TODO IDLE, two WORK CHECKs)
  assert.deepEqual(["watchers.ready", "watchers.idle", "watchers.workcheck"].map(id => item(r, id).wakes), [4, 4, 4]);
  for (const id of ["watchers.ready", "watchers.idle", "watchers.workcheck"]) assert.ok(item(r, id).perWake.tokens > 0 && item(r, id).perWake.usd > 0, id + " per wake");
  // which skill
  assert.equal(item(r, "skills.skill:coordinator").label, "coordinator"); assert.ok(item(r, "skills.skill:deploy-notes"));
  // which kind of job
  for (const id of ["workers.build", "workers.fix", "workers.plan", "workers.extra", "workers.chat", "reviewers.code", "reviewers.rounds", "reviewers.ui", "reviewers.plan"]) assert.ok(item(r, id) && item(r, id).week.tokens > 0, id);
  assert.ok(r.parts.find(p => p.id === "reviewers").fable.week.usd > 0, "the reviewers' Fable cost is named");
  assert.ok(r.method.measured.length >= 2 && r.method.estimated.length >= 2);
  assert.match(r.method.measured.join(" "), /usage/); assert.match(r.method.estimated.join(" "), /split|description/);
});

test("AC6: the headline is the overhead beyond plain terminal work; coding agents and every review are baseline", async t => {
  const {report: r} = await fixtureReport(t);
  for (const id of ["workers.build", "workers.fix", "reviewers.code", "reviewers.rounds", "reviewers.ui", "reviewers.plan", "main.asks"]) assert.equal(item(r, id).overhead, false, id + " is baseline");
  for (const id of ["watchers.ready", "watchers.idle", "watchers.workcheck", "watchers.upkeep", "main.reports", "main.cli-done", "main.cli-say", "hooks.brief", "hooks.briefs", "workers.extra", "skills.skill:coordinator"]) assert.equal(item(r, id).overhead, true, id + " is overhead");
  assert.equal(item(r, "skills.skill:deploy-notes").overhead, false, "his own skill is his");
  const ov = r.parts.flatMap(p => p.items).filter(i => i.overhead).reduce((s, i) => s + i.week.tokens, 0);
  assert.ok(Math.abs(ov - r.overhead.week.tokens) <= 40, "overhead = the overhead items");
  assert.ok(Math.abs(r.overhead.week.tokens + r.baseline.week.tokens - r.total.week.tokens) <= 2);
  assert.ok(r.overhead.costShare > 0 && r.overhead.costShare < 1);
  for (const p of r.parts) assert.ok(p.overhead.tokens <= p.week.tokens);
});

test("extra review rounds: a review after the worker edited is round 2; a triage started with the first review is not", async t => {
  const {report: r} = await fixtureReport(t);
  const dir = tempDir(t, "rh-tokens-nr-"), projects = writeTokenFixture(dir);
  // without the worker's edit between them, both reviews are one round
  for (const f of fs.readdirSync(projects, {recursive: true})) if (/agent-aw1\d\.jsonl$/.test(f)) { const p = path.join(projects, f); fs.writeFileSync(p, fs.readFileSync(p, "utf8").split("\n").filter(l => !l.includes('"name":"Edit","input":{"file_path":"/opt/project/src/fix.js"')).join("\n")); }
  const {report: r2} = await buildReport({dir: projects, now: NOW});
  assert.ok(item(r, "reviewers.rounds").week.tokens > 0);
  assert.equal(item(r2, "reviewers.rounds"), undefined, "no edit between them: one round");
  assert.ok(Math.abs(item(r2, "reviewers.code").week.tokens - item(r, "reviewers.code").week.tokens - item(r, "reviewers.rounds").week.tokens) < 5);
});

test("a call is counted once: a forked session that repeats lines adds nothing for them", async t => {
  const {report: r, projects} = await fixtureReport(t);
  const ids = new Set();
  for (const f of transcriptFiles(projects)) for (const l of fs.readFileSync(f.file, "utf8").split("\n")) if (l.includes('"usage"')) ids.add(JSON.parse(l).message.id);
  assert.equal(r.calls, ids.size);
});

test("wakes: his words through any road are his asks; watcher lines, reports and the watcher's own upkeep are named", () => {
  assert.equal(wakeOfLine("TERMINAL MSG #3 [chat]: hi"), "main.asks");
  assert.equal(wakeOfLine("TODO READY #4 [claude] go"), "watchers.ready");
  assert.equal(wakeOfLine("QUEUE READY: 2 rows"), "watchers.ready");
  assert.equal(wakeOfLine("STALLED agent a1 \"x\": quiet"), "watchers.idle");
  assert.equal(wakeOfLine("WORK CHECK job b1 \"x\": ended"), "watchers.workcheck");
  assert.equal(wakeOfLine("[Monitor expired after 30 minutes]"), "watchers.upkeep");
  assert.equal(wakeOfNotification('<summary>Agent "Build x" finished</summary><result>{}</result>'), "main.reports");
  assert.equal(wakeOfNotification('<summary>Agent "Build x" is waiting on its own background work</summary>'), "main.reports");
  assert.equal(wakeOfNotification('<summary>Background command "Wait for CI" completed (exit code 0)</summary>'), "main.jobs");
  assert.equal(wakeOfNotification('<summary>Background command "Start the bridge message watcher" completed</summary>'), "watchers.upkeep");
  // the classic watcher: an exit notice wakes, then his message comes back as a tool result: the turn is his
  const a = newAccount(), t0 = NOW;
  const call = (n, t) => a.onAssistant({message: {id: "m" + n, model: "claude-opus-5-5", content: [{type: "tool_use", id: "tu" + n, name: "TaskOutput", input: {}}], usage: {input_tokens: 10, cache_creation_input_tokens: 1000 * n, cache_read_input_tokens: 5000 * n, output_tokens: 50}}}, t);
  a.onUser({message: {content: '<task-notification>\n<summary>Background command "Start the bridge message watcher" completed</summary>\n</task-notification>'}}, t0);
  call(1, t0 + 1);
  a.onUser({message: {content: [{type: "tool_result", tool_use_id: "tu1", content: "TERMINAL MSG #9 [chat]: hello\nLAST 9"}]}}, t0 + 2);
  call(2, t0 + 3);
  a.onAttachment({attachment: {type: "hook_additional_context"}, rendered: [{content: "the hook hands over:\nTODO READY #5 [claude] x\nTERMINAL MSG #10 [chat]: and this\nLAST 10"}]}, t0 + 4);
  call(3, t0 + 5);
  const d = Object.values(a.result().days)[0];
  assert.ok(d["watchers.upkeep"].tokens > 0 && d["main.asks"].tokens > d["watchers.upkeep"].tokens, "after the watcher's lines, the turn is his");
  assert.equal(a.result().wakes[Object.keys(a.result().days)[0]]["watchers.ready"], 1, "a watcher line handed over with his message is counted, his words still own the turn");
});

test("helperKind: the shipped agent types, and a UI builder whose brief names a UI reviewer is not a reviewer", () => {
  assert.equal(helperKind({description: "find issues", agentType: "rh-verifier"}).role, "reviewer");
  assert.equal(helperKind({description: "Build it", agentType: "rh-builder"}).role, "worker");
  assert.equal(helperKind({description: "Build the settings screen", prompt: "Style guide: x\nUI review: before you report, spawn a reviewer"}).role, "worker");
  assert.equal(helperKind({description: "Walk the screen", prompt: "UI review: walk it"}).review, "ui");
  assert.equal(helperKind({description: "Plan review of the sync plan"}).review, "plan");
  assert.equal(helperKind({description: "Code review round 2"}).round, 2);
  assert.equal(helperKind({description: "Plan the sync rewrite"}).role, "planner");
});

test("AC5: only this profile's own projects folder; never ~/.claude by guess; nothing else in the profile is opened", t => {
  const home = tempDir(t, "rh-tokens-home-"), prof = path.join(home, ".claude-x"), other = path.join(home, ".claude");
  writeTokenFixture(prof); writeTokenFixture(other);
  fs.writeFileSync(path.join(prof, ".credentials.json"), "{\"secret\":1}"); fs.writeFileSync(path.join(home, ".claude.json"), "{}");
  fs.mkdirSync(path.join(prof, "projects", "-opt-project", "notes"), {recursive: true}); fs.writeFileSync(path.join(prof, "projects", "-opt-project", "notes", "x.jsonl"), "{}");
  fs.writeFileSync(path.join(prof, "projects", "-opt-project", "readme.txt"), "x");
  assert.deepEqual(projectsDirOf({env: {CLAUDE_CONFIG_DIR: prof, HOME: home}}), {dir: path.join(prof, "projects"), from: "env"});
  assert.deepEqual(projectsDirOf({env: {HOME: home}}), {dir: null, from: "none"}, "no CLAUDE_CONFIG_DIR and no report: nothing, never ~/.claude");
  assert.deepEqual(projectsDirOf({env: {HOME: home}, reported: path.join(prof, "projects")}), {dir: path.join(prof, "projects"), from: "hook"});
  assert.deepEqual(projectsDirOf({env: {HOME: home}, reported: prof}), {dir: null, from: "none"}, "a reported folder not named projects is refused");
  const files = transcriptFiles(path.join(prof, "projects")).map(f => path.relative(prof, f.file));
  assert.ok(files.length > 0);
  for (const f of files) assert.match(f, /^projects\/-opt-project\/([\w-]+\.jsonl|[\w-]+\/subagents\/agent-[\w-]+\.jsonl)$/, f);
  // the reader opens only those (and their .meta.json)
  const opened = [], orig = fs.createReadStream, origRead = fs.readFileSync;
  fs.createReadStream = (p, o) => { opened.push(String(p)); return orig(p, o); };
  fs.readFileSync = (p, o) => { opened.push(String(p)); return origRead(p, o); };
  t.after(() => { fs.createReadStream = orig; fs.readFileSync = origRead; });
  return buildReport({dir: path.join(prof, "projects"), now: NOW}).then(({report}) => {
    fs.createReadStream = orig; fs.readFileSync = origRead;
    assert.ok(report.calls > 0);
    for (const p of opened) assert.ok(p.startsWith(path.join(prof, "projects") + "/") && /\.(jsonl|meta\.json)$/.test(p), "opened only a transcript or its meta: " + p);
    assert.ok(!opened.some(p => p.startsWith(other + "/")), "never the other profile");
  });
});

test("AC5 bridge: the report comes from the bridge's own CLAUDE_CONFIG_DIR; with none it reads nothing until its own hook names the folder, and only a program on this Mac may", async t => {
  const dir = tempDir(t, "rh-tokens-br-"), cfg = path.join(dir, "cfg");
  writeTokenFixture(cfg, {days: [new Date(Date.now() - 86400000), new Date()].map(d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)});
  // the bridge's own chat helper ran under CHAT_HELPER (its sessions.json): booked to workers.chat, not the main session
  const before = st => { fs.mkdirSync(st, {recursive: true}); fs.writeFileSync(path.join(st, "sessions.json"), JSON.stringify({chat: {id: CHAT_HELPER, turns: 3}})); };
  const b = await addonsBridge(t, {env: {CLAUDE_CONFIG_DIR: cfg}, before});
  assert.equal((await b.req("GET", "/v1/tokens")).status, 403, "read by the board only");
  const first = await b.keyed("GET", "/v1/tokens");
  assert.equal(first.status, 200, first.text);
  let v = first.json;
  assert.equal(v.profile.from, "env");
  v = await until(async () => { const j = (await b.keyed("GET", "/v1/tokens")).json; return j.report ? j : null; }, 30000);
  assert.deepEqual(v.report.parts.map(p => p.id), PARTS.map(p => p.id));
  assert.ok(v.report.overhead.week.tokens > 0 && v.report.baseline.week.tokens > 0);
  assert.ok(!JSON.stringify(v).includes("lorem"), "no transcript text is served");
  const chat = v.report.parts.find(p => p.id === "workers").items.find(i => i.id === "workers.chat");
  assert.ok(chat && chat.week.tokens > 0 && chat.overhead, "the bridge's chat helper is its own overhead item");

  const b2 = await addonsBridge(t, {env: {CLAUDE_CONFIG_DIR: ""}});
  v = (await b2.keyed("GET", "/v1/tokens")).json;
  assert.deepEqual([v.profile.from, v.report, v.scanning], ["none", null, false], "no profile named: nothing read");
  // a web page cannot name a folder; the hook (a program on this Mac) can
  await b2.keyed("POST", "/v1/ai-session", {session: "s1", projects: path.join(cfg, "projects")});
  assert.equal((await b2.keyed("GET", "/v1/tokens")).json.profile.from, "none", "not from a page");
  assert.equal((await b2.local("POST", "/v1/ai-session", {session: "s1", projects: path.join(cfg, "projects"), takeover: true})).status, 200);
  v = (await b2.keyed("GET", "/v1/tokens")).json;
  assert.equal(v.profile.from, "hook");
  v = await until(async () => { const j = (await b2.keyed("GET", "/v1/tokens")).json; return j.report ? j : null; }, 30000);
  assert.ok(v.report.calls > 0);
});

test("every fixed item names a part of the six", () => {
  const ids = new Set(PARTS.map(p => p.id));
  for (const [id, it] of Object.entries(ITEMS)) assert.ok(ids.has(it.part) && id.startsWith(it.part + "."), id);
});
