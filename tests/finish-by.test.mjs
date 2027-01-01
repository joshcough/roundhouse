// tests/finish-by.test.mjs — to-do #3388: "I must be done by then": an optional time before the week's reset that the
// week's pace runs to instead. Made-up figures only; the window's side is in board/test/Test/PlanUsageSpec.purs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {pacePlan} from "../bridge/pace.mjs";
import {readPacing, writePacing, pacingChange, finishOver, PACING_FILE} from "../bridge/pacing.mjs";
import {dayClock, paceSays, restartWords} from "../views/plan-usage.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {addonsBridge} from "./helpers/addons-bridge.mjs";

const H = 3600000, D = 24 * H, NOW = Date.UTC(2026, 0, 10, 17), END = Date.UTC(2026, 0, 11, 22), NINE = END - 5 * H; // Saturday 5 PM; the week ends Sunday 10 PM
const auto = (used, extra = {}) => ({windows: {seven_day: {used, resetsAt: END, at: NOW, from: "watcher", ...extra}}});
const plan = (a, finish, now = NOW) => pacePlan({pace: {on: true, reading: null}, auto: a, base: 6, now, finish});
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);

test("the week's pace runs to the finish time: even is 100% by then, and status and words follow", () => {
  const none = plan(auto(80)), set = plan(auto(80), {by: NINE, weekEnd: END});
  near(none.evenNow, (1 - 29 / 168) * 100); assert.equal(none.finishBy, undefined); assert.equal(none.weekEnd, END);
  near(set.evenNow, (1 - 24 / 163) * 100); assert.equal(set.finishBy, NINE); assert.equal(set.weekEnd, END);
  const cut = {restartedAt: NOW - 24 * H, restartedFrom: 100};
  assert.equal(plan(auto(42, cut)).status, "on track");
  const p = plan(auto(42, cut), {by: NINE, weekEnd: END});
  near(p.evenNow, 50); assert.equal(p.status, "behind", "from the reset partway to the finish time"); assert.equal(p.endsAt, NINE);
  assert.ok(p.facts.some(f => /^Counting to .*, the finish time you set/.test(f)));
});

test("a time that is over, past the reset, or of another week does not count", () => {
  for (const f of [{by: NOW, weekEnd: END}, {by: END, weekEnd: END}, {by: NINE, weekEnd: END - 7 * D}, null]) assert.equal(plan(auto(80), f).finishBy, undefined);
  const r = {finishBy: NINE, finishWeek: END};
  assert.deepEqual([finishOver(r, END, NOW), finishOver(r, END + 60000, NOW), finishOver(r, null, NOW), finishOver(r, END, NINE), finishOver(r, END + 7 * D, NOW), finishOver({}, END, NOW)], [false, false, false, true, true, false]);
});

test("saved with the other rules and moving none of them; null takes it back; refused outside now to the week's end", t => {
  const cur = {mode: "manual", max: 3, onPace: 2, ahead: 1, pauseAt: 95, pin: null};
  const set = pacingChange(cur, {finishBy: NINE}, NOW, END).pacing;
  assert.deepEqual(set, {...cur, finishBy: NINE, finishWeek: END});
  assert.equal(pacingChange(set, {onPace: 4}, NOW, END).pacing.finishBy, NINE, "another change keeps it");
  assert.deepEqual(pacingChange(set, {finishBy: null}, NOW, END).pacing, cur);
  for (const [by, end, status] of [[NOW, END, 400], [END, END, 400], ["9", END, 400], [NINE, null, 409]]) assert.equal(pacingChange(cur, {finishBy: by}, NOW, end).status, status);
  const dir = tempDir(t, "rh-finish-");
  writePacing(dir, set); assert.deepEqual(readPacing(dir), {...set, saved: true});
  writePacing(dir, cur); assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, PACING_FILE), "utf8"))), ["mode", "max", "onPace", "ahead", "pauseAt"], "unset: the file as before");
});

test("the words: the day and time in the viewer's zone; a used-up week still names its real reset", () => {
  assert.equal(dayClock({ms: NINE, now: NOW, tz: 480}), "Sunday 9:00 AM");
  assert.equal(dayClock({ms: NINE, now: NINE - H, tz: 480}), "today 9:00 AM");
  assert.equal(dayClock({ms: NINE + 7 * D, now: NINE, tz: 480}), "Sunday Jan 18, 9:00 AM");
  assert.equal(paceSays({used: 100, lenMs: 7 * D, leftMs: 10 * H, resetMs: 15 * H}).line, "Used up; resets in 15 h");
  assert.equal(paceSays({used: 65, lenMs: 4 * D, leftMs: 16 * H, resetMs: 21 * H}).line, "35% left for the 16 h to your finish time");
  assert.equal(restartWords({restartedAt: NOW - D, endsAt: NINE, usedNow: 65, now: NOW, tz: 480}), "Reset Friday. 35% to use by Sunday 9 AM.");
});

test("bridge: set and taken back on /v1/pacing, served on status, and dropped by itself when its time comes", async t => {
  const now = Date.now(), end = now + 29 * H;
  const b = await addonsBridge(t, {env: {CLAUDE_CONFIG_DIR: "", BRIDGE_COORDINATOR_FILE: ""}, before: state => {
    fs.mkdirSync(state, {recursive: true});
    fs.writeFileSync(path.join(state, "plan-usage.json"), JSON.stringify({windows: {seven_day: {used: 65, resetsAt: end, at: now, from: "watcher", restartedAt: now - 48 * H, restartedFrom: 90}}}));
    fs.writeFileSync(path.join(state, PACING_FILE), JSON.stringify({mode: "manual", max: 5, onPace: 4, ahead: 2, pauseAt: 95}));
  }});
  const file = () => JSON.parse(fs.readFileSync(path.join(b.state, PACING_FILE), "utf8"));
  const v = (await b.local("GET", "/v1/pacing")).json;
  assert.equal(v.weekEnd, end); assert.equal(v.finishBy, undefined);
  let r = await b.keyed("POST", "/v1/pacing", {finishBy: now + 24 * H});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.finishBy, r.json.weekEnd, r.json.endsAt, r.json.onPace, r.json.ahead], [now + 24 * H, end, now + 24 * H, 4, 2]);
  assert.ok(r.json.evenNow > v.evenNow + 3, `${v.evenNow} -> ${r.json.evenNow}`);
  assert.equal((await b.local("GET", "/v1/status")).json.plan.pacing.finishBy, now + 24 * H);
  assert.equal((await b.keyed("POST", "/v1/pacing", {finishBy: end + H})).status, 400);
  r = await b.keyed("POST", "/v1/pacing", {finishBy: null});
  assert.deepEqual([r.json.finishBy, r.json.evenNow], [undefined, v.evenNow]); assert.equal(file().finishBy, undefined);
  r = await b.keyed("POST", "/v1/pacing", {finishBy: Date.now() + 700});
  assert.equal(r.status, 200, r.text);
  await new Promise(done => setTimeout(done, 900));
  assert.equal((await b.local("GET", "/v1/status")).json.plan.pacing.finishBy, undefined, "its time came: the reset counts again");
  assert.deepEqual(file(), {mode: "manual", max: 5, onPace: 4, ahead: 2, pauseAt: 95});
});

// To-do #3632: "Back to the week's end" and "Change" wrap at 320 px and at the larger text sizes. Growing, each fills its
// line, so the two that stand one above the other have one width; `flex: none` gave each the width of its words.
test("the usage window's pairs of buttons fill their line, so two stacked ones are equally wide", () => {
  const css = fs.readFileSync(new URL("../board/static/board.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const body = sel => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(r => r[1].trim() === sel).map(r => r[2]).join(";");
  assert.match(body(".plan-finish .plan-pace-actions"), /flex-wrap:\s*wrap/);
  assert.match(body(".plan-pop .plan-pace-actions > button:is(.chip, .send)"), /flex:\s*1 1 auto/); // as strong as the chip's own flex: none, and after it
  assert.ok(css.indexOf(".plan-pop .plan-pace-actions > button:is(") > css.indexOf(".plan-finish .chip:not(.plan-pace-btn)"));
});
