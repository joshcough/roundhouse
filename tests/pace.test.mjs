// tests/pace.test.mjs — plan pacing (story #191, bridge/pace.mjs): a reading the user types (percent of the weekly plan
// used, the reset time), tokens counted from this Mac's transcripts since it (the token report's byHour), a pace line
// (ahead, on track, behind) and a suggested worker limit from remaining share over remaining days. Off by default; on
// per bridge from Settings > Tokens; the file holds the switch and the two numbers only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {readPace, writePace, paceChange, pacePlan, pacedLimit, resetTime, localField, PACE_FILE, WEEK_MS, HOUR_MS} from "../bridge/pace.mjs";
import {buildReport} from "../bridge/tokens.mjs";
import {writeTokenFixture, CHAT_HELPER} from "./helpers/token-fixture.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {addonsBridge} from "./helpers/addons-bridge.mjs";

const D = 86400000;
const NOW = new Date(2026, 11, 17, 12, 0, 0).getTime();
const on = (used, resetIn, readAgo = 0) => ({on: true, reading: {used, resetAt: NOW + resetIn, at: NOW - readAgo}});

test("AC4: off by default; a bad or missing file is off with no reading", t => {
  const dir = tempDir(t, "rh-pace-");
  assert.deepEqual(readPace(dir), {on: false, reading: null});
  const p = pacePlan({pace: readPace(dir), base: 3, now: NOW});
  assert.equal(p.status, "off"); assert.equal(p.limit, null);
  assert.deepEqual(pacedLimit(p, 3), {limit: 3, paced: false}, "off: the coordinator's limit");
  fs.writeFileSync(path.join(dir, PACE_FILE), "{not json");
  assert.deepEqual(readPace(dir), {on: false, reading: null});
});

test("AC4: a change takes only on, used and reset; the file holds the switch and the two numbers, nothing else", t => {
  const dir = tempDir(t, "rh-pace-"), cur = readPace(dir);
  for (const bad of [{}, [], {token: "sk-x"}, {cookie: "a=b"}, {on: "yes"}, {used: 40}, {used: 140, reset: NOW + D}, {used: 40, reset: "soon"}, {used: 40, reset: NOW - 1}, {used: 40, reset: NOW + 9 * D}])
    assert.equal(paceChange(cur, bad, NOW).status, 400, JSON.stringify(bad));
  let r = paceChange(cur, {on: true}, NOW);
  assert.deepEqual(r.pace, {on: true, reading: null});
  r = paceChange(r.pace, {used: "42.5%", reset: localField(NOW + 2 * D)}, NOW);
  assert.deepEqual(r.pace.reading, {used: 42.5, resetAt: NOW + 2 * D, at: NOW}, "typed text from the board's fields");
  writePace(dir, r.pace);
  const raw = JSON.parse(fs.readFileSync(path.join(dir, PACE_FILE), "utf8"));
  assert.deepEqual(Object.keys(raw).sort(), ["at", "on", "resetAt", "used"]);
  assert.equal(fs.statSync(path.join(dir, PACE_FILE)).mode & 0o077, 0, "only this user may read it");
  assert.deepEqual(readPace(dir), r.pace);
  assert.deepEqual(paceChange(r.pace, {on: false}, NOW).pace.reading, r.pace.reading, "off keeps the reading for next time");
  // the module reads no secret and fetches nothing: no network, keychain or cookie code in it
  const src = fs.readFileSync(new URL("../bridge/pace.mjs", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /fetch\(|https?:|node:https?|keychain|security find|cookie|sessionKey|oauth|\.credentials/i);
});

test("resetTime: the board's local date-and-time field, an ISO time or ms; anything else is not a time", () => {
  assert.equal(resetTime("2026-12-20T14:00"), new Date(2026, 11, 20, 14, 0).getTime());
  assert.equal(resetTime("2026-12-20T14:00:00Z"), Date.UTC(2026, 11, 20, 14));
  assert.equal(resetTime(5), 5);
  for (const v of ["Sunday", "", null, "2026-12-20"]) assert.ok(Number.isNaN(resetTime(v)), String(v));
  assert.equal(localField(new Date(2026, 0, 2, 3, 4).getTime()), "2026-01-02T03:04");
});

test("AC2: ahead, on track, behind and used up, each with a suggested limit from remaining share over remaining days", () => {
  // 3.5 days left = half the week gone: an even pace is 50%
  const at = (used, base = 3) => pacePlan({pace: on(used, 3.5 * D), base, now: NOW});
  let p = at(50);
  assert.equal(p.status, "on track"); assert.equal(p.evenNow, 50); assert.equal(p.limit, 3);
  assert.match(p.line, /^On an even pace: about 50% used, an even pace is 50% by now\. Limit now: 3 workers at once\.$/);
  p = at(54); assert.equal(p.status, "on track", "within 5 points");
  p = at(70); // 30% over 3.5 days: 0.6 of an even day -> 3 x 0.6 = 1.8 -> 2
  assert.equal(p.status, "ahead"); assert.equal(p.limit, 2);
  assert.match(p.line, /^Using it faster than an even pace: about 70% used, an even pace is 50% by now\. Limit now: 2 workers at once \(normally 3\)\.$/);
  p = at(95); assert.equal(p.limit, 1, "never under 1 while some is left");
  p = at(20); assert.equal(p.status, "behind"); assert.equal(p.limit, 3, "never over the coordinator's limit");
  assert.match(p.line, /^Using it slower than an even pace: about 20% used/);
  p = at(100); assert.equal(p.status, "spent"); assert.equal(p.limit, 0);
  assert.match(p.line, /no new workers until the reset/);
  assert.equal(at(70, 6).limit, 4, "scales with the base");
  assert.deepEqual(pacedLimit(at(70), 3), {limit: 2, paced: true});
});

test("no reading yet, or the reset has passed: the line asks for one and the coordinator's limit applies", () => {
  let p = pacePlan({pace: {on: true, reading: null}, base: 3, now: NOW});
  assert.equal(p.status, "none"); assert.equal(p.limit, null); assert.match(p.line, /^Enter how much of your weekly plan is used/);
  p = pacePlan({pace: on(30, -HOUR_MS, 2 * D), base: 3, now: NOW});
  assert.equal(p.status, "stale"); assert.equal(p.limit, null); assert.match(p.line, /reset has passed/);
});

test("AC1: tokens since the reading come from the token report's hours, turned into percent at the week's own rate", () => {
  const resetAt = NOW + 3.5 * D, start = resetAt - WEEK_MS, at = NOW - 10 * HOUR_MS;
  // before the reading: $40 over the week so far for 40% (1% a dollar); since it: $10 -> about 10% more
  const byHour = [{at: start + 5 * HOUR_MS, tokens: 2e6, usd: 40}, {at: at + HOUR_MS, tokens: 5e5, usd: 6}, {at: NOW - HOUR_MS, tokens: 3e5, usd: 4}, {at: start - D, tokens: 9e9, usd: 999}];
  const p = pacePlan({pace: {on: true, reading: {used: 40, resetAt, at}}, report: {byHour}, base: 3, now: NOW});
  assert.deepEqual(p.since, {tokens: 8e5, usd: 10, pct: 10});
  assert.equal(p.usedNow, 50); assert.equal(p.status, "on track");
  assert.ok(p.facts.some(f => /^Since the reading this Mac used 800k tokens, about 10% more of the plan\.$/.test(f)), p.facts.join(" | "));
  assert.ok(p.facts.some(f => /^Your reading: 40% used, entered 10 h ago\. Resets in 3 d 12 h\.$/.test(f)));
  // no use counted before the reading: the tokens are shown, the reading is used as it is
  const q = pacePlan({pace: {on: true, reading: {used: 40, resetAt, at}}, report: {byHour: byHour.slice(1, 3)}, base: 3, now: NOW});
  assert.equal(q.usedNow, 40);
  const z = pacePlan({pace: {on: true, reading: {used: 40, resetAt, at: NOW - 60e3}}, report: {byHour: []}, base: 3, now: NOW});
  assert.ok(z.facts.includes("No use on this Mac since the reading.") && z.facts.some(f => /entered just now\./.test(f)), z.facts.join(" | ")); assert.equal(q.since.pct, null); assert.equal(q.since.tokens, 8e5);
});

test("the token report carries tokens and cost by hour for the week", async t => {
  const dir = tempDir(t, "rh-pace-tok-");
  const projects = writeTokenFixture(dir);
  const {report: r} = await buildReport({dir: projects, from: "env", now: new Date(2026, 11, 15, 20).getTime(), helperSessions: new Set([CHAT_HELPER])});
  assert.ok(Array.isArray(r.byHour) && r.byHour.length > 0);
  assert.ok(r.byHour.every((h, i) => h.at % HOUR_MS === 0 && (i === 0 || h.at > r.byHour[i - 1].at)), "whole hours, in order");
  const sum = r.byHour.reduce((s, h) => s + h.tokens, 0);
  assert.ok(Math.abs(sum - r.total.week.tokens) <= r.byHour.length, `hours add up to the week (${sum} vs ${r.total.week.tokens})`);
});

test("AC4 bridge: per bridge in its state folder; changed from the board on this Mac, never a web page; GET /v1/tokens carries the pace", async t => {
  const b = await addonsBridge(t, {env: {CLAUDE_CONFIG_DIR: ""}});
  let v = (await b.keyed("GET", "/v1/tokens")).json;
  assert.equal(v.pace.on, false, "off by default"); assert.equal(v.pace.status, "off");
  const page = await b.req("POST", "/v1/tokens/pace", {"content-type": "application/json", origin: "http://example.com", "sec-fetch-site": "cross-site"}, {on: true});
  assert.equal(page.status, 403, "a web page may not");
  assert.equal((await b.keyed("POST", "/v1/tokens/pace", {on: true, cookie: "x"})).status, 400, "no account details taken");
  let r = await b.keyed("POST", "/v1/tokens/pace", {on: true});
  assert.equal(r.status, 200, r.text); assert.equal(r.json.pace.status, "none");
  r = await b.keyed("POST", "/v1/tokens/pace", {used: 70, reset: new Date(Date.now() + 3.5 * D).toISOString()});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.pace.status, "ahead"); assert.equal(r.json.pace.limit, 2);
  assert.match(r.json.pace.line, /^Using it faster than an even pace: about 70% used/);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(b.state, PACE_FILE), "utf8"))).sort(), ["at", "on", "resetAt", "used"]);
});
