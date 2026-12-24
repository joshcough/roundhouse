// tests/tokens-report.test.mjs — the token report (story #194, to-do #1041, bridge/tokens.mjs): where this profile's
// tokens go, call by call, by part and item, overhead (low, best, high) apart from baseline, from made-up projects
// folders (tests/helpers/token-fixture.mjs, and tests/helpers/token-audit-fixture.mjs for the audit's figures). Never a
// real transcript: every test here reads fixture files in a temp folder.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {buildReport, projectsDirOf, transcriptFiles, newAccount, wakeOfLine, wakeOfNotification, callKind, toolKind, PARTS, ITEMS, priceOf} from "../bridge/tokens.mjs";
import {helperKind} from "../tools/helper-kind.mjs";
import {itemLabel, itemIds, partLabel, partHelp, wordedReport} from "../views/tokens.mjs";
import {writeTokenFixture, CHAT_HELPER} from "./helpers/token-fixture.mjs";
import {writeAuditFixture, AUDIT} from "./helpers/token-audit-fixture.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {addonsBridge, until} from "./helpers/addons-bridge.mjs";

const NOW = new Date(2026, 11, 15, 20, 0, 0).getTime();
async function fixtureReport(t) {
  const dir = tempDir(t, "rh-tokens-"), projects = writeTokenFixture(dir);
  const {report} = await buildReport({dir: projects, from: "env", now: NOW, helperSessions: new Set([CHAT_HELPER])});
  return {report, projects, dir};
}
const item = (r, id) => r.parts.flatMap(p => p.items).find(i => i.id === id);

test("AC1: tokens and cost per day and per week, split into the main session, workers, reviewers and watchers", async t => {
  const {report: r} = await fixtureReport(t);
  assert.deepEqual(r.parts.map(p => p.id), ["main", "workers", "reviewers", "watchers"]);
  assert.deepEqual(r.parts.map(p => partLabel(p.id)), ["Main session", "Workers", "Reviewers", "Watchers"]);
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

test("AC2: each part lists its top items (which watcher, which kind of job) with tokens, cost, calls and share; the method says what is measured and what is estimated", async t => {
  const {report: r} = await fixtureReport(t);
  for (const p of r.parts) {
    assert.ok(p.items.length > 0, p.id + " lists items");
    for (const i of p.items) { assert.ok(i.week.tokens >= 0 && typeof i.week.usd === "number" && typeof i.share === "number" && typeof i.costShare === "number" && i.calls >= 0, i.id); assert.ok(itemLabel(i.id) && !/^\w+\.\w/.test(itemLabel(i.id)), "a label in words: " + itemLabel(i.id)); }
    for (let k = 1; k < p.items.length; k++) assert.ok(p.items[k - 1].week.usd >= p.items[k].week.usd, p.id + ": costliest first");
  }
  // which watcher, with its wakes (2 days x: TODO READY + QUEUE READY, STALLED + TODO IDLE, two WORK CHECKs)
  assert.deepEqual(["watchers.ready", "watchers.idle", "watchers.workcheck"].map(id => item(r, id).wakes), [4, 4, 4]);
  for (const id of ["watchers.ready", "watchers.idle", "watchers.workcheck"]) assert.ok(item(r, id).perWake.tokens > 0 && item(r, id).perWake.usd > 0, id + " per wake");
  // which kind of job
  for (const id of ["workers.build", "workers.fix", "workers.plan", "workers.extra", "workers.chat", "workers.cli", "reviewers.code", "reviewers.rounds", "reviewers.ui", "reviewers.plan", "main.answer", "main.relay", "main.reports"]) assert.ok(item(r, id) && item(r, id).week.tokens > 0, id);
  assert.ok(r.parts.find(p => p.id === "reviewers").fable.week.usd > 0, "the reviewers' Fable cost is named");
  const m = wordedReport(r).method; // the method's words are the board's (views/tokens.mjs, thin bridge M11)
  assert.ok(m.measured.length >= 2 && m.estimated.length >= 2);
  assert.match(m.measured.join(" "), /usage/); assert.match(m.estimated.join(" "), /split|description/);
});

test("AC6: the headline is the overhead beyond plain terminal work; coding agents, plan writers and every review are baseline", async t => {
  const {report: r} = await fixtureReport(t);
  for (const id of ["workers.build", "workers.fix", "workers.plan", "reviewers.code", "reviewers.rounds", "reviewers.ui", "reviewers.plan"]) assert.deepEqual(item(r, id).weight, {low: 0, best: 0, high: 0}, id + " is baseline");
  for (const id of ["watchers.ready", "watchers.idle", "watchers.workcheck", "watchers.upkeep", "main.reports", "main.relay", "workers.cli", "workers.chat"]) assert.deepEqual(item(r, id).weight, {low: 1, best: 1, high: 1}, id + " is overhead in every estimate");
  assert.deepEqual(item(r, "main.answer").weight, {low: 0, best: 1, high: 1}, "answering him: plain Claude Code would do it in its own session");
  assert.deepEqual(item(r, "workers.extra").weight, {low: 0, best: 0.5, high: 1}, "helpers a worker started: half in the best estimate");
  for (const i of r.parts.flatMap(p => p.items)) assert.equal(i.overhead, i.weight.best > 0, i.id);
  const ov = r.parts.flatMap(p => p.items).reduce((s, i) => s + i.week.tokens * i.weight.best, 0);
  assert.ok(Math.abs(ov - r.overhead.week.tokens) <= 40, "overhead = the items, weighed for the best estimate");
  assert.equal(r.overhead.week.usd, r.overhead.range.best.week.usd);
  assert.ok(r.overhead.range.low.week.usd <= r.overhead.range.best.week.usd && r.overhead.range.best.week.usd <= r.overhead.range.high.week.usd);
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
  assert.ok(d["watchers.upkeep"].tokens > 0 && d["main.relay"].tokens > d["watchers.upkeep"].tokens, "after the watcher's lines, the turn is his (and these calls only wait: relaying)");
  assert.equal(d["watchers.upkeep"].calls, 1); assert.equal(d["main.relay"].calls, 2);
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
  // two whole past local days (fixture calls sit at 09:00-13:00 local; a call later than now is left out on purpose, so "today" would fail before ~11:00)
  const nowD = new Date();
  writeTokenFixture(cfg, {days: [new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - 2), new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - 1)].map(d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)});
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

test("every fixed item names a part of the four", () => {
  const ids = new Set(PARTS.map(p => p.id));
  for (const [id, it] of Object.entries(ITEMS)) assert.ok(ids.has(it.part) && id.startsWith(it.part + "."), id);
});

test("thin bridge M11: the report serves ids, not words; views/tokens.mjs names every part, item and the method", async t => {
  const {report: r} = await fixtureReport(t);
  for (const p of r.parts) { assert.equal(p.label, undefined, p.id); assert.equal(p.help, undefined, p.id); for (const i of p.items) assert.equal(i.label, undefined, i.id); }
  assert.deepEqual(r.method, {}, "the key stays (an older app board needs it), its sentences do not");
  assert.deepEqual(itemIds().sort(), Object.keys(ITEMS).sort(), "a name for every fixed item, and no other");
  for (const p of PARTS) assert.ok(partLabel(p.id) !== p.id && partHelp(p.id).length > 20, p.id);
  assert.equal(itemLabel("workers.someday"), "workers.someday", "an id with no words shows as the id");
  assert.equal(itemLabel("toString"), "toString");
  const w = wordedReport(r);
  assert.ok(w.parts.every(p => p.label && p.help && p.items.every(i => i.label)));
  const older = {...w, parts: [{...w.parts[0], label: "Old", items: [{...w.parts[0].items[0], label: "Old item"}]}]};
  assert.deepEqual([wordedReport(older).parts[0].label, wordedReport(older).parts[0].items[0].label], ["Old", "Old item"], "a served word (an older bridge) wins");
});

// ---- the overhead audit of 2026-12-16 (to-do #1041): a call is booked in full by why it happened, not by text length
const AUDIT_NOW = new Date(2026, 11, 15, 20, 0, 0).getTime();
async function auditReport(t) {
  const dir = tempDir(t, "rh-tokens-audit-"), projects = writeAuditFixture(dir);
  return (await buildReport({dir: projects, from: "env", now: AUDIT_NOW})).report;
}
const near = (got, want, what) => assert.ok(Math.abs(got - want) <= want * 0.05, `${what}: ${got} is not within 5% of the audit's ${want}`);

test("audit: the report matches the audit's figures, a day, within 5%", async t => {
  const r = await auditReport(t), S = r.sources;
  assert.equal(r.daysUsed, 7);
  near(r.total.perDay.usd, AUDIT.total, "all Claude cost");
  near(S.coordinator.perDay.usd, AUDIT.coordinator, "the coordinator session, all of it");
  assert.ok(S.coordinator.answering.perDay.usd <= AUDIT.answeringAtMost * 1.05, "real answering is at most $14");
  near(S.coordinator.answering.perDay.usd + S.coordinator.relay.perDay.usd, S.coordinator.perDay.usd, "answering + relaying = the coordinator");
  near(S.bridgeOnly.perDay.usd, AUDIT.bridgeOnly, "bridge-only calls in workers and reviewers");
  near(S.rebuilds.perDay.usd, AUDIT.rebuilds, "cache rebuilds after a 5+ minute pause");
  near(S.rebuilds.idle.perDay.usd, AUDIT.rebuildsIdle, "of them, after going idle");
  near(S.extraHelpers.perDay.usd, AUDIT.extraHelpers, "helpers a worker started");
  const R = r.overhead.range;
  near(R.low.perDay.usd, AUDIT.low, "low"); near(R.best.perDay.usd, AUDIT.best, "best"); near(R.high.perDay.usd, AUDIT.high, "high");
  assert.ok(Math.abs(R.low.costShare - AUDIT.lowShare) <= 0.01 && Math.abs(R.best.costShare - AUDIT.bestShare) <= 0.01 && Math.abs(R.high.costShare - AUDIT.highShare) <= 0.01, "13%, 28%, 38% of cost");
  assert.equal(r.overhead.perDay.usd, R.best.perDay.usd, "the headline is the best estimate");
  near(r.baseline.perDay.usd + r.overhead.perDay.usd, r.total.perDay.usd, "baseline + overhead = all");
});

test("audit: a call that exists only because of the bridge counts in full; reviews are baseline", async t => {
  const r = await auditReport(t);
  const perDay = id => (item(r, id) || {perDay: {usd: 0}}).perDay.usd, calls = id => (item(r, id) || {calls: 0}).calls;
  // step ticks: 11 a day, each $1.00, though their text is a few dozen characters
  assert.equal(calls("workers.cli"), 77); near(perDay("workers.cli"), 11, "ticks in full");
  // his turns split: real work, and calls that only ran bridge commands or re-armed the watcher
  assert.equal(calls("main.answer"), 98); assert.equal(calls("main.relay"), 70);
  assert.equal(item(r, "watchers.upkeep").wakes, 70); assert.equal(item(r, "watchers.ready").wakes, 49);
  near(item(r, "watchers.upkeep").perWake.usd, 1, "a watcher restart: one whole call");
  // the rebuilds: their cache write, not the job's
  assert.equal(r.sources.rebuilds.calls, 525);
  near(perDay("workers.rebuild-idle"), 42, "after going idle"); near(perDay("workers.rebuild-wait"), 33, "after a slow command");
  near(perDay("workers.build"), 237, "the work itself stays with the job");
  near(perDay("reviewers.code"), 30, "a review is work he would do anyway");
  assert.equal(item(r, "reviewers.code").overhead, false);
});

test("call kinds: bridge-only, relaying, spawn, work", () => {
  assert.equal(callKind([toolKind("Bash", {command: "node tools/bridge.mjs --agent-step --self 2"})]), "bridge-only");
  assert.equal(callKind([toolKind("Bash", {command: "node /x/roundhouse/tools/bridge.mjs --done 3 ok"}), toolKind("Bash", {command: "node tools/bridge.mjs --say hi"})]), "bridge-only");
  assert.equal(callKind([toolKind("Monitor", {command: "zsh tools/term-watch.sh --stream"})]), "relay");
  assert.equal(callKind([toolKind("Bash", {command: "zsh tools/term-watch.sh"}), toolKind("TaskOutput", {})]), "relay");
  assert.equal(callKind([toolKind("Agent", {}), toolKind("Bash", {command: "node tools/bridge.mjs --say x"})]), "spawn");
  assert.equal(callKind([toolKind("Bash", {command: "npm test"}), toolKind("Bash", {command: "node tools/bridge.mjs --say x"})]), "work");
  assert.equal(callKind([]), "text-only");
});

test("cache rebuilds: only a helper's, only after 5+ minutes, only when it rewrites most of a large context", () => {
  const T = AUDIT_NOW - 6 * 3600000, use = (cw, cr) => ({input_tokens: 0, cache_creation_input_tokens: cw, cache_read_input_tokens: cr, output_tokens: 0});
  const run = (owner, steps) => {
    const a = newAccount(owner ? {owner, role: "workers"} : {});
    let t = T; steps.forEach(([gapMin, u], i) => { t += gapMin * 60000; a.onAssistant({message: {id: "m" + i, model: "claude-opus-5-5", content: [], usage: u}}, t); });
    return Object.values(a.result().days)[0];
  };
  const d = run("workers.build", [[0, use(1000, 100000)], [6, use(150000, 0)], [1, use(1000, 150000)], [4, use(150000, 0)], [10, use(20000, 10000)]]);
  assert.equal(d["workers.rebuild-idle"].calls, 1, "the 6-minute pause after a turn ended; not the 4-minute one, not a small context");
  assert.ok(Math.abs(d["workers.rebuild-idle"].usd - 150000 * 5 / 1e6) < 1e-9, "its cache write");
  assert.equal(run(null, [[0, use(1000, 100000)], [30, use(150000, 0)]])["main.plain"].calls, 2, "the main session's cache lasts an hour: not counted (and a session that never ran Roundhouse is plain)");
});

test("a main session that never ran Roundhouse is plain Claude Code: baseline", () => {
  const a = newAccount();
  a.onUser({message: {content: "fix the bug"}, promptSource: "typed"}, AUDIT_NOW - 1000);
  a.onAssistant({message: {id: "p1", model: "claude-opus-5-5", content: [{type: "tool_use", id: "t1", name: "Bash", input: {command: "npm test"}}], usage: {input_tokens: 10, output_tokens: 10}}}, AUDIT_NOW);
  const d = Object.values(a.result().days)[0];
  assert.deepEqual(Object.keys(d), ["main.plain"]);
  assert.deepEqual(ITEMS["main.plain"].weight, [0, 0, 0]);
});

// ---- to-do #1350: warm-wait check-ins are overhead; a cached account cut for an earlier --now is not reused later
test("warm-wait check-ins: a call that only waits again is a poll, booked to <role>.poll as overhead; starting the command is the job's work", () => {
  const ww = "node /x/tools/warm-wait.mjs --log /tmp/s.log";
  assert.equal(toolKind("Bash", {command: ww}), "poll");
  assert.equal(toolKind("Bash", {command: ww + " --until-done"}), "poll");
  assert.equal(toolKind("Bash", {command: "node /x/tools/bridge.mjs --wait-agent w1 --max 240"}), "poll");
  assert.equal(toolKind("Bash", {command: ww + " -- nice -n 15 tools/test-clean-home.sh"}), "work", "the start runs the job");
  assert.equal(callKind([toolKind("Bash", {command: ww + " && node /x/tools/bridge.mjs --agent-step --self 2"})]), "poll");
  assert.equal(callKind([toolKind("Bash", {command: ww}), toolKind("Edit", {})]), "work");
  for (const id of ["workers.poll", "reviewers.poll"]) { assert.deepEqual(ITEMS[id].weight, [1, 1, 1]); assert.equal(ITEMS[id].overhead, true); }
  const a = newAccount({owner: "workers.build", role: "workers"}), u = {input_tokens: 5, cache_read_input_tokens: 100000, output_tokens: 50};
  const cmds = [ww + " -- npm test", ww, ww, "node /x/tools/bridge.mjs --wait-agent r1", "git commit -m x"];
  cmds.forEach((command, i) => a.onAssistant({message: {id: "w" + i, model: "claude-opus-5-5", content: [{type: "tool_use", id: "t" + i, name: "Bash", input: {command}}], usage: u}}, AUDIT_NOW - 3600000 + i * 240000));
  const d = Object.values(a.result().days)[0];
  assert.equal(d["workers.poll"].calls, 3); assert.equal(d["workers.build"].calls, 2);
});

test("the report's sources and text show the check-ins", async t => {
  const {report: r} = await fixtureReport(t);
  assert.ok(r.sources.polls && typeof r.sources.polls.calls === "number");
});

test("--cache: an account cut short for an earlier --now is read again for a later one; a whole one is reused", async t => {
  const dir = tempDir(t, "rh-tok-cache-"), proj = path.join(dir, "projects", "-p"); fs.mkdirSync(proj, {recursive: true});
  const f = path.join(proj, "11111111-0000-4000-8000-000000000000.jsonl"), day = new Date(2026, 11, 16, 0, 0, 0).getTime(), H = 3600000;
  const line = (n, t) => JSON.stringify({type: "assistant", timestamp: new Date(t).toISOString(), message: {id: "c" + n, model: "claude-opus-5-5", content: [], usage: {input_tokens: 1000, output_tokens: 10}}});
  fs.writeFileSync(f, [line(1, day + 10 * H), line(2, day + 14 * H)].join("\n") + "\n");
  fs.utimesSync(f, new Date(day + 14 * H + 1000), new Date(day + 14 * H + 1000));
  const run = (now, cache) => buildReport({dir: path.join(dir, "projects"), from: "flag", now, days: 1, cache});
  const early = await run(day + 12 * H, {});
  assert.equal(early.report.calls, 1, "the 14:00 call is after --now 12:00");
  const late = await run(day + 15 * H, early.cache);
  assert.equal(late.report.calls, 2, "not the 12:00 account, cut short, again");
  assert.equal(late.cache[f].until, day + 15 * H);
  const again = await run(day + 14.5 * H, late.cache); // whole (cut after the file's last change): good for any --now after that change
  assert.equal(again.report.calls, 2); assert.equal(again.cache[f].r, late.cache[f].r, "reused, not read again");
  const before = await run(day + 11 * H, late.cache);
  assert.equal(before.report.calls, 1, "an earlier --now than the file's last change reads it again");
});

test("prices: Opus and Sonnet 5.6 have their own rows, and the 5.5 rows stay for older records (#2499)", () => {
  assert.deepEqual(priceOf("claude-opus-5-6"), {input: 4, output: 20, cache_read: 0.2});
  assert.deepEqual(priceOf("claude-sonnet-5-6"), {input: 2, output: 10, cache_read: 0.1});
  assert.deepEqual(priceOf("claude-opus-5-5"), {input: 4, output: 20, cache_read: 0.2});
  assert.deepEqual(priceOf("claude-sonnet-5-5"), {input: 2, output: 10, cache_read: 0.1});
});
