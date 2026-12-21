// tests/plan-usage.test.mjs — how much of the Claude plan is used, read for free (story #364, bridge/plan-usage.mjs,
// tools/statusline-usage.mjs, the pace's use of it in bridge/pace.mjs). Every input is a recorded sample in
// tests/fixtures/plan-usage: the status line JSON of a Max account and of a Claude apps gateway with a spend limit (the
// documented contract), one with no rate_limits, one with extra keys, and a real stream-json rate_limit_event
// (2026-12-20, ids zeroed). Nothing here fetches anything.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {shortLine, windowLabel} from "../views/plan-usage.mjs";
import {fromStatusLine, fromRateLimitEvent, mergeUsage, recordUsage, readUsage, writeUsage, usageView, usageLimit, quotaCompat, USAGE_FILE, HOUR_MS, DAY_MS} from "../bridge/plan-usage.mjs";
import {pacePlan, pacedLimit} from "../bridge/pace.mjs";
import {queuePaceOf} from "../bridge/queue.mjs";
import {tempDir} from "./helpers/temp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIX = path.join(ROOT, "tests", "fixtures", "plan-usage");
const fix = f => fs.readFileSync(path.join(FIX, f), "utf8");
const json = f => JSON.parse(fix(f));
const event = () => JSON.parse(fix("rate-limit-event.jsonl").trim()).rate_limit_info;
// the samples' resets: five_hour 1798300800 (2026-12-26 19:20 UTC), seven_day 1798351200 (2026-12-27 09:20 UTC)
const WEEK_RESET = 1798351200 * 1000, FIVE_RESET = 1798300800 * 1000;
const NOW = FIVE_RESET - 2 * HOUR_MS; // 3 h into the 5-hour window, ~5.6 days into the week
const win = (used, resetIn, key = "seven_day", at = NOW, extra = {}) => ({windows: {[key]: {used, resetsAt: NOW + resetIn, at, from: "statusline", ...extra}}});

test("AC2/AC4: the status line's rate_limits become windows in percent with reset times in ms; nothing else is kept", () => {
  const r = fromStatusLine(json("statusline-max.json"), NOW);
  assert.deepEqual(r, {windows: {
    five_hour: {used: 23.5, resetsAt: FIVE_RESET, at: NOW, from: "statusline"},
    seven_day: {used: 41.2, resetsAt: WEEK_RESET, at: NOW, from: "statusline"},
  }});
  assert.equal(fromStatusLine(json("statusline-none.json"), NOW), null, "no rate_limits (an API key account): no reading");
  assert.equal(fromStatusLine(null, NOW), null);
  assert.equal(fromStatusLine({rate_limits: {five_hour: {used_percentage: "40", resets_at: 1798300800}}}, NOW), null, "a number, or nothing");
  const extra = fromStatusLine(json("statusline-extra-keys.json"), NOW);
  assert.deepEqual(Object.keys(extra.windows).sort(), ["seven_day", "seven_day_opus"], "only known window names; odd keys dropped");
});

test("AC5: a gateway's spend limit keeps its dollars and period (the work allotment)", () => {
  const r = fromStatusLine(json("statusline-gateway.json"), NOW);
  assert.deepEqual(r.windows.spend_limit, {used: 62.8, resetsAt: 1798761600000, at: NOW, from: "statusline", usedUsd: 314.12, limitUsd: 500, period: "monthly"});
  const v = usageView(r, NOW);
  assert.equal(v.windows[0].label, undefined, "the bridge serves facts: the board makes the label");
  assert.equal(windowLabel("spend_limit"), "Spend limit");
  assert.equal(v.windows[0].left, 37.2);
  assert.equal(shortLine(v), "plan: spend 63%");
  assert.equal(shortLine({windows: [{key: "five_hour", used: 12}, {key: "seven_day_opus", used: 7}, {key: "seven_day", used: 41.2}]}), "plan: week 41% · 5h 12% · this week, opus 7%", "the line sorts its own windows");
  assert.equal(shortLine({windows: []}), "");
  const over = usageView(win(112, DAY_MS, "spend_limit", NOW, {period: "monthly"}), NOW);
  assert.equal(over.windows[0].left, 0, "past 100%: nothing left");
});

test("AC2: the recorded rate_limit_event (utilization 0-1, only the week sent) gives the same reading; usageScopes never kept", () => {
  const r = fromRateLimitEvent(event(), NOW);
  assert.deepEqual(r, {windows: {seven_day: {used: 1, resetsAt: WEEK_RESET, at: NOW, from: "bridge"}}});
  assert.equal(fromRateLimitEvent({status: "allowed"}, NOW), null);
});

// made-up numbers in the shape an Enterprise login with a monthly allotment sends: no unifiedWindows
const MONTH_RESET = 1798761600; // 2027-01-01 00:00 UTC
const monthly = (extra = {}) => ({rateLimitType: "overage", status: "allowed_warning", utilization: 0.4, surpassedThreshold: 0.25, resetsAt: MONTH_RESET, overageStatus: "allowed_warning", overageResetsAt: MONTH_RESET, isUsingOverage: false, overageInUse: true, usageScopes: {others: {"000000000000": {utilization: 0.4}}}, ...extra});

test("month: a rate_limit_info with only a top-level overage figure is one monthly spend window; other types ignored", t => {
  const r = fromRateLimitEvent(monthly(), NOW);
  assert.deepEqual(r, {windows: {spend_limit: {used: 40, resetsAt: MONTH_RESET * 1000, at: NOW, from: "bridge", period: "monthly"}}}, "no dollars, no scopes");
  for (const rateLimitType of ["five_hour", "seven_day", "seven_day_opus", "something_new", undefined]) assert.equal(fromRateLimitEvent(monthly({rateLimitType}), NOW), null, String(rateLimitType));
  assert.equal(fromRateLimitEvent(monthly({utilization: undefined}), NOW), null, "no figure");
  assert.equal(fromRateLimitEvent(monthly({resetsAt: undefined}), NOW), null, "no reset");
  assert.equal(fromRateLimitEvent(monthly({resetsAt: NOW / 1000 + 40 * 86400}), NOW), null, "resets over a month away: not a month");
  assert.equal(fromRateLimitEvent(monthly({resetsAt: NOW / 1000 - 60}), NOW), null, "already reset");
  assert.deepEqual(Object.keys(fromRateLimitEvent(monthly({unifiedWindows: event().unifiedWindows}), NOW).windows), ["seven_day"], "unifiedWindows win");
  assert.equal(fromRateLimitEvent(monthly({unifiedWindows: {}}), NOW), null, "sent but empty: still theirs");
  assert.equal(windowLabel("spend_limit", "monthly"), "This month"); assert.equal(windowLabel("spend_limit", "daily"), "Spend limit");
  const dir = tempDir(t, "rh-plan-usage-month-");
  recordUsage(dir, r, NOW);
  assert.deepEqual(readUsage(dir), r);
  recordUsage(dir, fromRateLimitEvent(monthly({utilization: 0.3}), NOW + 5000), NOW + 5000);
  assert.equal(readUsage(dir).windows.spend_limit.used, 30, "a raised allotment lowers the percent at once");
  assert.equal(mergeUsage(readUsage(dir), r).windows.spend_limit.used, 30, "an older reading does not come back");
  assert.equal(quotaCompat(r, NOW), null, "no week or 5-hour window for older clients");
});

test("month: pacing on, the month alone sets the worker limit; no weekly form is asked for", () => {
  const at = u => pacePlan({pace: {on: true, reading: null}, base: 3, now: NOW, auto: fromRateLimitEvent(monthly({utilization: u}), NOW)});
  const p = at(0.95); // about 5 days left, 5% left: 1 of 3
  assert.equal(p.limit, 1); assert.equal(p.by, "spend_limit"); assert.equal(p.source, "auto");
  assert.match(p.line, /^This month: 5% left, resets in 5d\. Limit now: 1 worker at once \(normally 3\)\.$/);
  assert.equal(at(0.4).limit, 3, "room to spare: the base"); assert.equal(at(1).limit, 0, "used up");
});

test("AC2: within one window the higher figure wins (an idle session re-sends an old one); a new reset replaces it", () => {
  const fresh = win(60, 3 * DAY_MS, "seven_day", NOW), stale = win(30, 3 * DAY_MS, "seven_day", NOW + 5000);
  assert.equal(mergeUsage(fresh, stale).windows.seven_day.used, 60, "stale after fresh: the fresh 60% stays");
  assert.equal(mergeUsage(fresh, stale).windows.seven_day.at, NOW, "the losing re-send does not move the read time");
  assert.equal(mergeUsage(stale, fresh).windows.seven_day.used, 60);
  const next = win(2, 10 * DAY_MS, "seven_day", NOW + 9000);
  assert.equal(mergeUsage(fresh, next).windows.seven_day.used, 2, "a later reset is a new week");
  assert.equal(mergeUsage(next, fresh).windows.seven_day.used, 2, "an earlier reset is the old week: ignored");
  const both = mergeUsage(fromStatusLine(json("statusline-max.json"), NOW), fromRateLimitEvent(event(), NOW + 1000));
  assert.equal(both.windows.seven_day.used, 41.2, "the status line's higher figure stays");
  assert.equal(both.windows.five_hour.used, 23.5, "a window the newer reading did not send is kept");
});

test("AC2: a window past its reset is dropped; an old reading is marked old", () => {
  const m = fromStatusLine(json("statusline-max.json"), NOW);
  assert.deepEqual(usageView(m, FIVE_RESET + 1).windows.map(w => w.key), ["seven_day"]);
  assert.equal(usageView(m, NOW + HOUR_MS).old, false);
  assert.equal(usageView(m, NOW + 7 * HOUR_MS).old, true, "read 7 h ago: old");
});

test("AC2/AC4: the file holds only window numbers, 0600; same numbers are not rewritten within a minute; one temp name", t => {
  const dir = tempDir(t, "rh-plan-usage-");
  recordUsage(dir, fromStatusLine(json("statusline-max.json"), NOW), NOW);
  const file = path.join(dir, USAGE_FILE);
  const raw = fs.readFileSync(file, "utf8");
  for (const leak of ["abc123", "Opus", "claude-opus", "cost", "session", "context"]) assert.ok(!raw.includes(leak), "no " + leak + " in the file");
  assert.deepEqual(Object.keys(JSON.parse(raw)), ["windows"]);
  for (const w of Object.values(JSON.parse(raw).windows)) assert.deepEqual(Object.keys(w).sort(), ["at", "from", "resetsAt", "used"]);
  assert.equal(fs.statSync(file).mode & 0o077, 0);
  recordUsage(dir, fromStatusLine(json("statusline-max.json"), NOW + 5000), NOW + 5000);
  assert.equal(readUsage(dir).windows.seven_day.at, NOW, "same numbers within a minute: not written again");
  recordUsage(dir, fromStatusLine(json("statusline-max.json"), NOW + 61000), NOW + 61000);
  assert.equal(readUsage(dir).windows.seven_day.at, NOW + 61000, "after a minute: the time moves on");
  // a cancelled run's temp file: this write is skipped; once it is a minute old it is cleared
  fs.writeFileSync(file + ".tmp", "partial");
  assert.equal(writeUsage(dir, {windows: {}}, Date.now()), false);
  assert.equal(writeUsage(dir, {windows: {}}, Date.now() + 61000), false);
  assert.ok(!fs.existsSync(file + ".tmp"), "the old temp file is gone");
  assert.equal(writeUsage(dir, readUsage(dir), Date.now()), true);
  assert.deepEqual(fs.readdirSync(dir).sort(), [USAGE_FILE]);
  fs.writeFileSync(file, "{bad");
  assert.deepEqual(readUsage(dir), {windows: {}}, "a bad file reads as no reading");
});

test("AC2: GET /v1/status's older `quota` shape still comes out (percent, reset in seconds, at in ms)", () => {
  const r = fromStatusLine(json("statusline-max.json"), NOW);
  assert.deepEqual(quotaCompat(r, NOW), {fiveHour: {pct: 24, resetsAt: 1798300800}, sevenDay: {pct: 41, resetsAt: 1798351200}, at: NOW});
  assert.deepEqual(quotaCompat(r, FIVE_RESET + 1), {fiveHour: null, sevenDay: {pct: 41, resetsAt: 1798351200}, at: NOW});
  assert.equal(quotaCompat({windows: {}}, NOW), null);
});

test("AC3: per window, share left over time left against an even share; smallest wins; 0 when used up", () => {
  assert.equal(usageLimit(win(40, 2 * DAY_MS), 3, NOW).limit, 3, "60% over 2 days: room to spare, capped at the base");
  assert.equal(usageLimit(win(90, 3.5 * DAY_MS), 3, NOW).limit, 1, "never below 1 while something is left");
  assert.equal(usageLimit(win(50, 3.5 * DAY_MS), 4, NOW).limit, 4, "on pace: the base");
  assert.equal(usageLimit(win(65, 3.5 * DAY_MS), 4, NOW).limit, 3, "35/50 x 4 = 2.8");
  assert.equal(usageLimit(win(100, DAY_MS), 3, NOW).limit, 0, "used up");
  assert.equal(usageLimit(win(112, DAY_MS, "spend_limit", NOW, {period: "monthly"}), 3, NOW).limit, 0, "past 100%: 0");
  assert.equal(usageLimit(win(100, DAY_MS), 3, NOW + DAY_MS + 1), null, "after the reset with no new reading: the cap is free again");
  const both = {windows: {...win(40, 2 * DAY_MS).windows, ...win(85, 4 * HOUR_MS, "five_hour").windows}};
  assert.deepEqual([usageLimit(both, 3, NOW).by, usageLimit(both, 3, NOW).limit], ["five_hour", 1], "15% over 4 h vs 20%/h");
  assert.equal(usageLimit({windows: {}}, 3, NOW), null);
  assert.equal(usageLimit(win(99, DAY_MS, "spend_limit"), 3, NOW), null, "a spend limit with no period: shown, not paced");
  assert.equal(usageLimit(win(100, DAY_MS, "seven_day_opus"), 3, NOW), null, "a model's own weekly window never sets the cap");
  assert.equal(usageLimit(fromStatusLine(json("statusline-gateway.json"), NOW), 3, NOW).by, "spend_limit", "a monthly spend limit counts");
});

test("AC3: an old reading never makes the limit rise as time passes", () => {
  const r = win(80, 4 * HOUR_MS, "five_hour");
  let last = Infinity;
  for (let dt = 0; dt < 4 * HOUR_MS; dt += 20 * 60000) {
    const l = usageLimit(r, 4, NOW + dt).limit;
    if (dt > 30 * 60000) assert.ok(l <= last, `at +${dt / 60000} min: ${l} > ${last}`);
    last = l;
  }
});

test("AC3: `- pace by plan: on|off` under ## Limits; missing: null (the board's switch decides)", () => {
  assert.equal(queuePaceOf("## Limits\n\n- workers: 2\n- pace by plan: on\n"), true);
  assert.equal(queuePaceOf("## Limits\n\n- workers: 2\n- pace by plan: off\n"), false);
  assert.equal(queuePaceOf("## Limits\n\n- workers: 2\n"), null, "no line");
  assert.equal(queuePaceOf("## Other\n- pace by plan: on\n"), null, "only under ## Limits");
});

test("AC3: the pace uses Claude Code's weekly figure when it is newer than the typed one, and the 5-hour window lowers it", () => {
  const typed = {used: 20, resetAt: NOW + 3.5 * DAY_MS, at: NOW - HOUR_MS};
  const auto = {windows: {...win(70, 3.5 * DAY_MS).windows, ...win(10, 4 * HOUR_MS, "five_hour").windows}};
  let p = pacePlan({pace: {on: false, reading: typed}, base: 3, now: NOW, auto, forced: null});
  assert.equal(p.on, false); assert.deepEqual(pacedLimit(p, 3), {limit: 3, paced: false}, "off: the fixed cap");
  p = pacePlan({pace: {on: false, reading: typed}, base: 3, now: NOW, auto, forced: true});
  assert.equal(p.set, "coordinator"); assert.equal(p.source, "auto"); assert.equal(p.status, "ahead"); assert.equal(p.limit, 2);
  assert.match(p.line, /^Using it faster than an even pace: about 70% used/);
  assert.ok(p.facts.includes("From Claude Code's own figures: see Plan usage above."), p.facts.join(" | "));
  assert.equal(p.reading, typed, "the typed reading stays for the board's form");
  p = pacePlan({pace: {on: true, reading: typed}, base: 3, now: NOW, auto, forced: false});
  assert.equal(p.on, false, "the coordinator line wins over the board's switch");
  // a typed reading newer than Claude Code's wins
  p = pacePlan({pace: {on: true, reading: {...typed, at: NOW}}, base: 3, now: NOW, auto: win(70, 3.5 * DAY_MS, "seven_day", NOW - HOUR_MS)});
  assert.equal(p.source, "typed"); assert.equal(p.status, "behind");
  // the 5-hour window nearly used up: it sets the limit
  const tight = {windows: {...win(40, 3.5 * DAY_MS).windows, ...win(97, 4 * HOUR_MS, "five_hour").windows}};
  p = pacePlan({pace: {on: true, reading: null}, base: 3, now: NOW, auto: tight});
  assert.equal(p.limit, 1); assert.equal(p.by, "five_hour"); assert.match(p.line, /Limit now: 1 worker at once \(normally 3\), set by the 5-hour limit: 3% left, resets in 4h 00m\.$/);
  // only a 5-hour window came (windows arrive alone): pace on it, never ask for a typed reading
  p = pacePlan({pace: {on: true, reading: null}, base: 3, now: NOW, auto: win(100, 2 * HOUR_MS, "five_hour")});
  assert.equal(p.status, "spent"); assert.equal(p.limit, 0); assert.match(p.line, /^5-hour: 0% left, resets in 2h 00m\. Limit now: no new workers until the reset\.$/);
});

test("AC2/AC4: the status line tool records into the state folder it is given and prints one short line", t => {
  const dir = tempDir(t, "rh-plan-usage-tool-");
  const tool = path.join(ROOT, "tools", "statusline-usage.mjs");
  const run = (input, args = []) => spawnSync(process.execPath, [tool, "--state", dir, ...args], {input, encoding: "utf8", env: {...process.env, HOME: dir, CLAUDE_CONFIG_DIR: path.join(dir, "cfg"), BRIDGE_URL: "", BRIDGE_PORT: "", NR_HOOK_STATE: ""}});
  // the tool reads the real clock: the recorded sample with its resets moved ahead of it
  const s = json("statusline-max.json"), secNow = Math.floor(Date.now() / 1000);
  s.rate_limits.five_hour.resets_at = secNow + 3600; s.rate_limits.seven_day.resets_at = secNow + 3 * 86400;
  const input = JSON.stringify(s);
  let r = run("not json");
  assert.equal(r.status, 0, "never breaks the status line"); assert.equal(r.stdout, ""); assert.ok(!fs.existsSync(path.join(dir, USAGE_FILE)), "no file");
  r = run("x".repeat(600 * 1024));
  assert.equal(r.status, 0); assert.equal(r.stdout, ""); assert.ok(!fs.existsSync(path.join(dir, USAGE_FILE)), "oversized: no file");
  r = run(input);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "plan: week 41% · 5h 24%");
  assert.deepEqual(Object.keys(readUsage(dir).windows).sort(), ["five_hour", "seven_day"]);
  r = run(input, ["--quiet"]);
  assert.equal(r.stdout, "");
});

test("AC4: a profile's tool writes only its own bridge's state folder", t => {
  const home = tempDir(t, "rh-plan-usage-prof-");
  const a = path.join(home, "state-a"), b = path.join(home, "state-b");
  const tool = path.join(ROOT, "tools", "statusline-usage.mjs");
  const s = json("statusline-max.json"), secNow = Math.floor(Date.now() / 1000);
  s.rate_limits.five_hour.resets_at = secNow + 3600; s.rate_limits.seven_day.resets_at = secNow + 3 * 86400;
  const r = spawnSync(process.execPath, [tool, "--quiet"], {input: JSON.stringify(s), encoding: "utf8", env: {...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude-a"), BRIDGE_URL: "http://127.0.0.1:1", BRIDGE_PORT: "", NR_HOOK_STATE: a}});
  assert.equal(r.status, 0);
  assert.ok(fs.existsSync(path.join(a, USAGE_FILE)));
  assert.ok(!fs.existsSync(b) && !fs.existsSync(path.join(home, ".roundhouse-bridge")), "no other profile's folder");
});

test("AC4: no plan-usage module fetches or reads a login", () => {
  for (const f of ["bridge/plan-usage.mjs", "tools/statusline-usage.mjs", "tools/watch-plan.mjs"]) {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const bad of ["fetch(", "http.request", "https", "keychain", "security find", "OAUTH", "claude.ai/api"]) assert.ok(!src.includes(bad), `${f} has ${bad}`);
  }
});

test("AC2/AC3 bridge: GET /v1/status and /v1/tokens carry the reading; coordinator.md's line turns pacing on and locks the switch", async t => {
  const {addonsBridge} = await import("./helpers/addons-bridge.mjs");
  const dir = tempDir(t, "rh-plan-usage-bridge-"), coord = path.join(dir, "coordinator.md");
  fs.writeFileSync(coord, "# c\n\n## Limits\n\n- workers: 3\n- pace by plan: on\n");
  const now = Date.now(), at = now - 60000;
  const reading = {windows: {seven_day: {used: 80, resetsAt: now + 3.5 * DAY_MS, at, from: "statusline"}, five_hour: {used: 10, resetsAt: now + 4 * HOUR_MS, at, from: "statusline"}}};
  const b = await addonsBridge(t, {dir, env: {CLAUDE_CONFIG_DIR: "", BRIDGE_COORDINATOR_FILE: coord}, before: state => writeUsage(state, reading, now)});
  const st = (await b.keyed("GET", "/v1/status")).json;
  assert.deepEqual(st.plan.windows.map(w => [w.key, w.used, w.left]), [["seven_day", 80, 20], ["five_hour", 10, 90]]);
  assert.equal(st.plan.limit, 1, "80% used with half the week left: 20/50 x 3 = 1.2 -> 1"); assert.equal(st.plan.base, 3);
  assert.deepEqual(st.quota, {fiveHour: {pct: 10, resetsAt: Math.round(reading.windows.five_hour.resetsAt / 1000)}, sevenDay: {pct: 80, resetsAt: Math.round(reading.windows.seven_day.resetsAt / 1000)}, at});
  const tok = (await b.keyed("GET", "/v1/tokens")).json;
  assert.equal(tok.pace.on, true); assert.equal(tok.pace.set, "coordinator"); assert.equal(tok.pace.source, "auto");
  assert.equal(tok.plan.windows.length, 2);
  const r = await b.keyed("POST", "/v1/tokens/pace", {on: false});
  assert.equal(r.status, 409, "set in coordinator.md: the board's switch cannot change it");
});

test("review: a lower re-send never makes the reading look fresh, and is not written again", t => {
  const old = win(50, 3 * DAY_MS, "seven_day", NOW - 5 * HOUR_MS), stale = win(30, 3 * DAY_MS, "seven_day", NOW);
  const m = mergeUsage(old, stale).windows.seven_day;
  assert.deepEqual([m.used, m.at], [50, NOW - 5 * HOUR_MS]);
  const dir = tempDir(t, "rh-plan-usage-stale-");
  writeUsage(dir, old, NOW);
  const before = fs.statSync(path.join(dir, USAGE_FILE)).mtimeMs;
  recordUsage(dir, stale, NOW);
  assert.equal(fs.statSync(path.join(dir, USAGE_FILE)).mtimeMs, before, "nothing changed: no write");
});

test("review: Claude Code's weekly figure is not projected with the token report (the queue and Settings agree), and never drifts up", () => {
  const auto = win(50, 3.5 * DAY_MS, "seven_day", NOW - 2 * HOUR_MS);
  const byHour = [{at: NOW - 3 * HOUR_MS, tokens: 1e6, usd: 50}, {at: NOW - HOUR_MS, tokens: 5e6, usd: 300}];
  const a = pacePlan({pace: {on: true, reading: null}, base: 3, now: NOW, auto});
  const b = pacePlan({pace: {on: true, reading: null}, report: {byHour}, base: 3, now: NOW, auto});
  assert.equal(a.limit, b.limit); assert.equal(a.usedNow, 50); assert.equal(b.usedNow, 50);
  assert.ok(!b.facts.some(f => /tokens/.test(f)), b.facts.join(" | "));
  let last = Infinity;
  for (let dt = 0; dt < 3 * DAY_MS; dt += 6 * HOUR_MS) { const l = pacePlan({pace: {on: true, reading: null}, base: 4, now: NOW + dt, auto: win(70, 3.5 * DAY_MS, "seven_day", NOW)}).limit; assert.ok(l <= last, `+${dt / HOUR_MS} h: ${l} > ${last}`); last = l; }
});

test("review: only a 5-hour window keeps the weekly form (source typed); quota goes null once both windows reset", () => {
  const p = pacePlan({pace: {on: true, reading: null}, base: 3, now: NOW, auto: win(50, 2 * HOUR_MS, "five_hour")});
  assert.equal(p.source, "typed"); assert.equal(p.by, "five_hour");
  assert.equal(quotaCompat(fromStatusLine(json("statusline-max.json"), NOW), WEEK_RESET + 1), null);
});

test("review: an unwritable state folder still prints the line and exits 0", t => {
  const dir = tempDir(t, "rh-plan-usage-ro-"), file = path.join(dir, "not-a-dir");
  fs.writeFileSync(file, "x");
  const s = json("statusline-max.json"), secNow = Math.floor(Date.now() / 1000);
  s.rate_limits.five_hour.resets_at = secNow + 3600; s.rate_limits.seven_day.resets_at = secNow + 3 * 86400;
  const r = spawnSync(process.execPath, [path.join(ROOT, "tools", "statusline-usage.mjs"), "--state", file], {input: JSON.stringify(s), encoding: "utf8", env: {...process.env, HOME: dir, CLAUDE_CONFIG_DIR: path.join(dir, "cfg")}});
  assert.equal(r.status, 0); assert.equal(r.stdout.trim(), "plan: week 41% · 5h 24%"); assert.equal(r.stderr, "");
});

test("review bridge: pacing off (no coordinator line): `plan` has no limit and the board's switch still works", async t => {
  const {addonsBridge} = await import("./helpers/addons-bridge.mjs");
  const dir = tempDir(t, "rh-plan-usage-off-"), coord = path.join(dir, "coordinator.md");
  fs.writeFileSync(coord, "# c\n\n## Limits\n\n- workers: 3\n");
  const now = Date.now();
  const b = await addonsBridge(t, {dir, env: {CLAUDE_CONFIG_DIR: "", BRIDGE_COORDINATOR_FILE: coord}, before: state => writeUsage(state, {windows: {seven_day: {used: 80, resetsAt: now + 3.5 * DAY_MS, at: now, from: "statusline"}}}, now)});
  const st = (await b.keyed("GET", "/v1/status")).json;
  assert.equal(st.plan.windows.length, 1); assert.equal(st.plan.limit, undefined);
  const r = await b.keyed("POST", "/v1/tokens/pace", {on: true});
  assert.equal(r.status, 200, r.text); assert.equal(r.json.pace.on, true); assert.equal(r.json.pace.set, "board"); assert.equal(r.json.pace.limit, 1);
});
