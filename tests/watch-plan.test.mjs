// tests/watch-plan.test.mjs: the Plan usage watcher (tools/watch-plan.mjs, docs/plans/2026-12-21-usage-watcher.md)
// against a fake claude that answers get_usage and writes down what it was started with and sent. Made-up numbers only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {request as httpRequest} from "./helpers/http-request.mjs";
import {spawn, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {CLAUDE_ARGS, REQUEST, askUsage, planPass} from "../tools/watch-plan.mjs";
import {DAY_MS, fromGetUsage, fromRateLimitEvent, mergeUsage, readUsage, recordUsage, usageView, writeUsage} from "../bridge/plan-usage.mjs";
import {WATCHER_TABLE, watcherConfigCheck, watcherResultParse, watcherSettingsView, watchersConfigLoad, watchersConfigPatch} from "../bridge/watchers.mjs";
import {watcherAbout} from "../views/watchers.mjs"; // the board's words (thin bridge M8), from the settings as served
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.UTC(2026, 11, 21, 12), JAN = Date.UTC(2027, 0, 1);
const money = (amount_minor, currency = "USD") => ({amount_minor, currency, exponent: 2});
const spend = (extra = {}) => ({used: money(40000), limit: money(100000), percent: 40, enabled: true, severity: "normal", ...extra});
const answer = (rate_limits, extra = {}) => ({session: {total_cost_usd: 0, model_usage: {}}, subscription_type: "fake-plan", rate_limits_available: true, rate_limits, ...extra});
const month = (extra = {}) => answer({five_hour: null, seven_day: null, spend: spend(), member_dashboard_available: true, ...extra});
const week = (extra = {}) => ({utilization: 12, utilization_precise: 12.34, resets_at: "2026-12-27T09:20:00+00:00", ...extra});

test("fromGetUsage: a monthly allotment is one window with its dollars, resetting on the first of next month UTC", () => {
  assert.deepEqual(fromGetUsage(month(), NOW), {windows: {spend_limit: {used: 40, resetsAt: JAN, at: NOW, from: "watcher", usedUsd: 400, limitUsd: 1000, period: "monthly"}}});
  const one = a => (fromGetUsage(a, NOW) || {windows: {}}).windows.spend_limit;
  assert.equal(one(month({spend: spend({percent: undefined})})).used, 40, "no percent: from the dollars");
  const eur = one(month({spend: spend({used: money(1, "EUR"), limit: money(2, "EUR")})}));
  assert.deepEqual([eur.used, eur.usedUsd, eur.limitUsd], [40, undefined, undefined], "not dollars: the percent alone");
  assert.equal(one(month({spend: spend({enabled: false})})).used, 40, "at the limit it reads disabled: still his month");
  assert.equal(one(month({spend: spend({enabled: false, used: money(0), percent: 0})})), undefined, "off and unused: no window");
  assert.equal(one(month({spend: spend({limit: null})})), undefined, "no limit: nothing to be a share of");
  const x = one(month({spend: undefined, extra_usage: {is_enabled: true, utilization: 25, used_credits: 25000, monthly_limit: 100000, currency: "USD", decimal_places: 2}}));
  assert.deepEqual([x.used, x.usedUsd, x.limitUsd], [25, 250, 1000], "extra_usage when spend is absent");
  assert.deepEqual(Object.keys(usageView(fromGetUsage(month(), NOW), NOW).windows[0]).sort(), ["at", "from", "key", "left", "limitUsd", "period", "resetsAt", "used", "usedUsd"]);
});

test("fromGetUsage: with a week, extra spend is a top-up and left out; unknown windows, past resets and no figures too", () => {
  const r = fromGetUsage(answer({five_hour: null, seven_day: week(), seven_day_omelette: week(), spend: spend()}), NOW);
  assert.deepEqual(r, {windows: {seven_day: {used: 12.3, resetsAt: Date.UTC(2026, 11, 27, 9, 20), at: NOW, from: "watcher"}}});
  assert.equal(fromGetUsage(answer({seven_day: week({resets_at: "2026-12-20T00:00:00Z"})}), NOW), null);
  assert.equal(fromGetUsage(answer({seven_day: week({resets_at: null})}), NOW), null);
  for (const a of [answer(null), null, undefined, "x", {}]) assert.equal(fromGetUsage(a, NOW), null);
});

test("the month from the bridge and from the watcher: the newer wins; the dollars stay only while the percent is the same", () => {
  const w = fromGetUsage(month(), NOW);
  const ev = (utilization, at) => fromRateLimitEvent({rateLimitType: "overage", utilization, resetsAt: JAN / 1000}, at);
  const at = (cur, next) => mergeUsage(cur, next).windows.spend_limit;
  assert.deepEqual([at(w, ev(0.4, NOW + 1000)).at, at(w, ev(0.4, NOW + 1000)).usedUsd, at(w, ev(0.4, NOW + 1000)).limitUsd], [NOW + 1000, 400, 1000]);
  assert.deepEqual([at(w, ev(0.5, NOW + 1000)).used, at(w, ev(0.5, NOW + 1000)).usedUsd], [50, undefined], "no stale dollars beside a new percent");
  assert.deepEqual([at(ev(0.6, NOW - 1000), w).used, at(ev(0.6, NOW - 1000), w).usedUsd], [40, 400], "lower and newer: a raised allotment");
  assert.equal(at(w, ev(0.6, NOW - 1000)).used, 40, "older: ignored");
});

// A fake claude: writes its args, environment names and stdin to <dir>/got.json, answers per MODE.
function fakeClaude(t, mode, rate = null) {
  const dir = tempDir(t, "rh-watch-plan-"), bin = path.join(dir, "claude"), got = path.join(dir, "got.json"), state = path.join(dir, "state");
  fs.mkdirSync(state);
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require("node:fs"); let b = "";
const say = j => process.stdout.write(JSON.stringify(j) + "\\n");
const note = () => fs.writeFileSync(${JSON.stringify(got)}, JSON.stringify({args: process.argv.slice(2), env: Object.keys(process.env), child: process.env.NR_BRIDGE_CHILD, cfg: process.env.CLAUDE_CONFIG_DIR || "", stdin: b}));
process.stdin.on("data", d => { b += d; note(); if (!b.includes("\\n")) return; const id = JSON.parse(b.split("\\n")[0]).request_id;
  const mode = ${JSON.stringify(mode)};
  say({type: "system", subtype: "init", email: "person@example.com"});
  if (mode === "silent") return;
  if (mode === "exit") process.exit(3);
  if (mode === "error") return say({type: "control_response", response: {subtype: "error", request_id: id, error: "person@example.com: unknown subtype"}});
  if (mode === "turn") return say({type: "assistant", message: {content: []}});
  say({type: "control_response", response: {subtype: "success", request_id: "someone-else", response: {}}});
  say({type: "control_response", response: {subtype: "success", request_id: id, response: ${JSON.stringify(rate)}}});
});
process.stdin.on("end", () => { if (${JSON.stringify(mode)} !== "stays") process.exit(0); });
setInterval(() => {}, 1000);
`, {mode: 0o755});
  return {dir, bin, state, got: () => JSON.parse(fs.readFileSync(got, "utf8")), ran: () => fs.existsSync(got)};
}
const env = (f, more = {}) => ({...process.env, CLAUDE_BIN: f.bin, NR_HOOK_STATE: f.state, BRIDGE_TOKEN: "t", WATCHER_CONFIG: "{}", ...more});
const run = (f, more) => spawnSync(process.execPath, [path.join(ROOT, "tools", "watch-plan.mjs"), "--once"], {encoding: "utf8", env: env(f, more)});

test("a pass sends the one control request and nothing else, keeps the numbers only, and says the percent", t => {
  const f = fakeClaude(t, "ok", month());
  const r = run(f);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(watcherResultParse(r.stdout), {rows: [], note: "This month 40%"});
  const g = f.got();
  assert.deepEqual(g.stdin.split("\n").filter(Boolean).map(l => JSON.parse(l)), [REQUEST], "one line: no user message, so no turn");
  assert.deepEqual(REQUEST.request, {subtype: "get_usage", skip_behaviors: true});
  assert.deepEqual(g.args, CLAUDE_ARGS);
  assert.ok(!g.env.includes("BRIDGE_TOKEN") && !g.env.includes("WATCHER_CONFIG")); assert.equal(g.child, "1", "our hooks skip it");
  const raw = fs.readFileSync(path.join(f.state, "plan-usage.json"), "utf8"), w = JSON.parse(raw).windows.spend_limit;
  assert.deepEqual([w.used, w.usedUsd, w.limitUsd, w.from], [40, 400, 1000, "watcher"]);
  for (const s of [raw, r.stdout, r.stderr]) for (const leak of ["person@", "fake-plan", "session"]) assert.ok(!s.includes(leak), leak);
});

// to-do #2228 (#2088): on a Mac with two Claude profiles, a bridge with none set showed the default profile's (work) spend
test("the pass asks with the bridge's own profile; with two on the Mac and none set it fails out loud and starts no claude", t => {
  const f = fakeClaude(t, "ok", month()), home = path.join(f.dir, "home");
  fs.mkdirSync(path.join(home, ".claude"), {recursive: true}); fs.mkdirSync(path.join(home, ".claude-home", "projects"), {recursive: true});
  const {CLAUDE_CONFIG_DIR: _drop, ...noProfile} = env(f, {HOME: home});
  const bare = spawnSync(process.execPath, [path.join(ROOT, "tools", "watch-plan.mjs"), "--once"], {encoding: "utf8", env: noProfile});
  assert.notEqual(bare.status, 0, "a refused profile is a failed pass (the board's watcher error)");
  assert.match(bare.stdout + bare.stderr, /more than one Claude profile \(~\/\.claude, ~\/\.claude-home\)/);
  assert.ok(!f.ran(), "no claude started");
  assert.ok(!fs.existsSync(path.join(f.state, "plan-usage.json")), "nothing recorded");
  fs.writeFileSync(path.join(f.state, "claude-profile.json"), JSON.stringify({configDir: path.join(home, ".claude-home")}));
  const ok = spawnSync(process.execPath, [path.join(ROOT, "tools", "watch-plan.mjs"), "--once"], {encoding: "utf8", env: noProfile});
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(f.got().cfg, path.join(home, ".claude-home"), "claude ran under the bridge's profile");
});

test("skipped while every figure is under 5 minutes old; asked when one is older", async t => {
  const f = fakeClaude(t, "ok", month()), now = Date.now();
  const w = (at, key = "seven_day") => ({[key]: {used: 20, resetsAt: now + DAY_MS, at, from: "statusline"}});
  writeUsage(f.state, {windows: w(now - 60000)}, now);
  const r = run(f);
  assert.match(watcherResultParse(r.stdout).note, /^This week 20% \(read moments ago, not asked again\)$/); assert.ok(!f.ran(), "claude not started");
  writeUsage(f.state, {windows: {...w(now), ...w(now - 6 * 60000, "five_hour")}}, now);
  await planPass({dir: f.state, env: env(f)});
  assert.ok(f.ran());
  const g = fakeClaude(t, "ok", month()); // half the week used by the status line's word alone: a reset would not show there
  writeUsage(g.state, {windows: {seven_day: {...w(now).seven_day, used: 90}}}, now);
  await planPass({dir: g.state, env: env(g)});
  assert.ok(g.ran());
});

test("no figures is a quiet pass that says why, in our own words; the last reading stays", async t => {
  const note = async (mode, rate, opts) => { const f = fakeClaude(t, mode, rate); recordUsage(f.state, {windows: {seven_day: {used: 20, resetsAt: Date.now() + DAY_MS, at: Date.now() - DAY_MS / 24, from: "statusline"}}}, Date.now()); const r = await planPass({dir: f.state, env: env(f)}, opts); assert.deepEqual(r.rows, []); assert.equal(readUsage(f.state).windows.seven_day.used, 20); return r.note; };
  const head = "Plan usage not available for now: "; // the board reads "not available for" as Can't read
  assert.equal(await note("error"), head + "this version of Claude Code does not answer the usage question");
  assert.equal(await note("exit"), head + "Claude Code stopped before it answered");
  assert.equal(await note("ok", answer(null)), head + "Claude Code gave no usage figures for this login");
  assert.equal(await note("silent", null, {ask: o => askUsage({...o, timeoutMs: 1000})}), head + "Claude Code did not answer in 1 s");
  const f = fakeClaude(t, "ok", month());
  assert.equal((await planPass({dir: f.state, env: env(f, {CLAUDE_BIN: path.join(f.dir, "none")})})).note, head + "Claude Code was not found on this Mac");
  assert.equal((await planPass({dir: f.state, env: env(f, {PLAN_CLAUDE: "off"})})).note, head + "this bridge runs without Claude, and Plan usage is not switched on in Settings > Watchers"); assert.ok(!f.ran());
});

test("a claude that stays after its answer is ended; a model turn or a cost fails the pass out loud", async t => {
  const f = fakeClaude(t, "stays", month()), t0 = Date.now();
  const r = await askUsage({bin: f.bin, cwd: f.state, env: env(f), graceMs: 200});
  assert.ok(r.answer); assert.ok(Date.now() - t0 < 20000, "not left to the time limit");
  const turn = run(fakeClaude(t, "turn"));
  assert.equal(turn.status, 1); assert.match(turn.stderr, /ran a model turn/);
  const paid = run(fakeClaude(t, "ok", {...month(), session: {total_cost_usd: 0.01}}));
  assert.equal(paid.status, 1); assert.match(paid.stderr, /ran a model turn/);
});

test("the table: on by default every 10 minutes, on and every only; its card says no tokens", () => {
  const w = WATCHER_TABLE.find(x => x.id === "plan");
  assert.deepEqual([w.label, w.script, w.everySec, w.defaultOn], ["Plan usage", "watch-plan.mjs", 600, true]);
  assert.ok(fs.existsSync(path.join(ROOT, "tools", w.script)));
  assert.deepEqual(watcherConfigCheck("plan", {}), {on: true, everySec: 600, auto: true});
  assert.equal(watcherConfigCheck("plan", {on: false}).on, false);
  assert.match(watcherAbout("plan", {}).about, /no tokens/);
});

// ---------------------------------------------------------------- a bridge started without Claude (to-do #2087)
const OFF = {claudeOff: true}, OWNER = {claudeOff: true, byOwner: true};
const cfgFile = (t, j) => { const dir = tempDir(t, "nr-planoff-"); if (j) fs.writeFileSync(path.join(dir, "watchers.json"), JSON.stringify(j)); return {dir, saved: () => JSON.parse(fs.readFileSync(path.join(dir, "watchers.json"), "utf8")).plan, on: ctx => watchersConfigLoad(dir, ctx).plan.on}; };

test("without Claude: off by default, and a saved on from before does not count; only the owner's own switch does", t => {
  const none = cfgFile(t); assert.equal(none.on(OFF), false); assert.equal(none.on({}), true, "a normal bridge: on, as before");
  const old = cfgFile(t, {plan: {on: true, everySec: 600}, changes: {}});
  assert.equal(old.on(OFF), false); assert.equal(old.on({}), true);
  watchersConfigPatch(old.dir, "plan", {everySec: 1200}, OWNER);
  assert.deepEqual(old.saved(), {on: true, everySec: 1200}, "another setting saved there: the old on is kept as it was and still does not count"); assert.equal(old.on(OFF), false);
  assert.throws(() => watchersConfigPatch(old.dir, "plan", {on: true}, OFF), e => e.code === 403 && /only its owner switches it on/.test(e.message));
  assert.throws(() => watchersConfigPatch(old.dir, "plan", {withoutClaude: true}, OWNER), /not a setting here/);
  watchersConfigPatch(none.dir, "disk", {on: false}, OFF); assert.equal(none.saved().on, undefined, "another watcher's change writes no choice for this one");
  watchersConfigPatch(old.dir, "plan", {on: true}, OWNER); assert.equal(old.on(OFF), true);
  watchersConfigPatch(old.dir, "disk", {on: false}, OFF); assert.equal(old.on(OFF), true, "his choice stays");
  assert.deepEqual(watcherSettingsView(watchersConfigLoad(old.dir, OFF)).plan, {on: true, everySec: 1200, claudeOff: true});
  watchersConfigPatch(old.dir, "plan", {on: false}, OFF); assert.equal(old.on(OFF), false); assert.equal(old.on({}), false);
  watchersConfigPatch(old.dir, "plan", {on: true}, {}); assert.equal(old.on({}), true); assert.equal(old.on(OFF), false, "switched on where Claude runs: no word about a bridge without it");
  assert.equal(watchersConfigLoad(none.dir, OFF).work.on, true, "the other watchers follow their own defaults");
  assert.match(watcherAbout("plan", watcherSettingsView(watchersConfigLoad(old.dir, OFF)).plan).about, /runs without Claude, so it is off until you switch it on.*never runs a model/);
});

async function bridge(t, f, ...args) {
  const port = testPort(), jobs = path.join(f.dir, "jobs"), st = path.join(jobs, "state");
  fs.mkdirSync(st, {recursive: true});
  const off = {on: false}; fs.writeFileSync(path.join(st, "watchers.json"), JSON.stringify({disk: off, worktrees: off, work: off, merge: off, decisions: off, changes: off, plan: {on: true}}));
  const child = spawn(process.execPath, [path.join(ROOT, "tools", "bridge.mjs"), "--port", String(port), "--jobs-dir", jobs, ...args],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TICK_MS: "200", CLAUDE_BIN: f.bin}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const raw = (method, p, headers = {}, body = null) => new Promise((resolve, reject) => {
    const data = body && JSON.stringify(body);
    const r = httpRequest({host: "127.0.0.1", port, method, path: p, headers: {...(data ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {}), ...headers}}, res => { let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* a page */ } resolve({status: res.statusCode, text, json}); }); });
    r.on("error", reject); r.end(data || undefined);
  });
  const key = (/name="board-key" content="([^"]*)"/.exec((await raw("GET", "/board/")).text) || [])[1];
  const plan = async () => (await raw("GET", "/v1/watchers")).json.watchers.find(w => w.id === "plan");
  const until = async (f2, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await f2(); if (v) return v; if (Date.now() > end) throw new Error("timed out:\n" + out); await new Promise(r => setTimeout(r, 100)); } };
  return {st, raw, plan, until, board: {"x-board-key": key, "sec-fetch-site": "same-origin"}};
}

test("bridge without Claude: Plan usage never starts claude until switched on from the board; then it reads the figures, and the rest stays blocked", async t => {
  const f = fakeClaude(t, "ok", month()), B = await bridge(t, f, "--no-claude");
  assert.equal((await B.plan()).on, false, "the saved on does not count");
  const no = await B.raw("POST", "/v1/watchers/plan", {}, {on: true});
  assert.equal(no.status, 403, "a script cannot switch it on"); assert.equal((await B.plan()).on, false);
  assert.equal((await B.raw("POST", "/v1/watchers/plan/run", B.board, {})).status, 200);
  await B.until(async () => (await B.plan()).at);
  assert.ok(!f.ran(), "off: even Run now starts no claude"); assert.ok(!fs.existsSync(path.join(B.st, "plan-usage.json")));
  const yes = await B.raw("POST", "/v1/watchers/plan", B.board, {on: true});
  assert.equal(yes.status, 200, yes.text); assert.equal(yes.json.settings.claudeOff, true);
  assert.equal((await B.until(async () => { const w = await B.plan(); return w.note && w; })).note, "This month 40%");
  assert.deepEqual(f.got().stdin.split("\n").filter(Boolean).map(l => JSON.parse(l)), [REQUEST], "the usage question only");
  assert.equal(readUsage(B.st).windows.spend_limit.used, 40);
  fs.rmSync(path.join(f.dir, "got.json"), {force: true});
  const chat = await B.raw("POST", "/v1/chat/completions", {}, {model: "claude-code", messages: [{role: "user", content: "hi"}]});
  assert.equal(chat.status, 503); assert.match(chat.text, /the Claude helper is off on this bridge/); assert.ok(!f.ran(), "a chat starts no claude");
  assert.ok(!/"claude-code/.test((await B.raw("GET", "/v1/models")).text));
});
