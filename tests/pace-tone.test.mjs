// tests/pace-tone.test.mjs: the one rule for a usage colour and for over / under pace (to-do #3110, views/plan-usage.mjs
// paceTone) at its edges, and the bridge's status by the same rule. The board reads the same tests/fixtures/pace-tone.json.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {paceTone, paceSays} from "../views/plan-usage.mjs";
import {pacePlan, WEEK_MS} from "../bridge/pace.mjs";
import {pacingLimit} from "../bridge/pacing.mjs";

const read = f => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");
const {cases} = JSON.parse(read("tests/fixtures/pace-tone.json"));
const NOW = 1797854400000, H = 3600000;

test("the colour and the word at every edge", () => {
  for (const c of cases) { const {tone, word} = paceTone(c); assert.deepEqual({tone, word}, {tone: c.tone, word: c.word}, JSON.stringify(c)); }
  assert.equal(paceTone({used: NaN, gone: 50}).tone, "");
  assert.equal(paceTone({used: 95, gone: 88}).tone, "", "no stop given: never a stop");
});

test("the bridge's over / under pace is the same word, for a full week and one cut short by a reset; Manual's over-pace count follows the colour", () => {
  const STATUS = {"over pace": "ahead", "under pace": "behind", "on pace": "on track"}, rules = {mode: "manual", onPace: 3, ahead: 1, pauseAt: 100};
  for (const c of cases) {
    if (c.gone >= 100 || c.used > 100) continue; // the reset has passed, or no such reading
    for (const len of [WEEK_MS, WEEK_MS / 4]) {
      const resetsAt = NOW + (1 - c.gone / 100) * len;
      const p = pacePlan({pace: {on: true, reading: null}, base: 3, now: NOW, auto: {windows: {seven_day: {used: c.used, resetsAt, at: NOW, from: "statusline", ...(len < WEEK_MS ? {restartedAt: resetsAt - len} : {})}}}});
      const unstopped = paceTone({...c, stopAt: 100}); // the bridge pauses by its own rule, before this one
      assert.equal(p.status, c.used >= 100 ? "spent" : STATUS[unstopped.word], JSON.stringify(c));
      if (c.used < 100) assert.equal(pacingLimit(rules, p, {now: NOW}).limit, unstopped.tone === "" ? 3 : 1, JSON.stringify(c));
    }
  }
});

test("the line under a bar", () => {
  const line = (used, gone, extra = {}) => paceSays({used, lenMs: WEEK_MS, leftMs: (1 - gone / 100) * WEEK_MS, ...extra}).line;
  assert.equal(line(28, 27), "");
  assert.equal(line(63, 50), "13 points ahead of the time gone: about 22 h early at an even pace");
  assert.equal(line(20, 50), "80% left for the last 3 d 12 h");
  assert.equal(line(20, 50, {spend: true}), "", "a spend limit is never under pace");
  assert.equal(paceSays({used: 100, lenMs: 5 * H, leftMs: 2 * H}).line, "Used up; resets in 2 h");
  assert.equal(line(95, 95, {stopAt: 95}), "New work paused at 95%; resets in 8 h");
  assert.equal(line(94.6, 98, {stopAt: 95}), "New work pauses at 95%; resets in 3 h", "shown as 95%, not paused yet");
  assert.deepEqual(paceSays({used: 100, leftMs: H, lenMs: null}), {tone: "", ahead: 0, word: "on pace", line: ""}, "no known length: no colour");
});

test("no second copy of the rule in the board or the bridge", () => {
  const walk = d => fs.readdirSync(new URL("../" + d + "/", import.meta.url), {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(d + "/" + e.name) : [d + "/" + e.name]);
  const files = [...walk("board/src"), ...fs.readdirSync(new URL("../bridge/", import.meta.url)).filter(f => f.endsWith(".mjs")).map(f => "bridge/" + f)].filter(f => /\.(purs|js|mjs)$/.test(f));
  assert.ok(files.length > 50);
  for (const f of files) assert.doesNotMatch(read(f), /PACE_SLACK|\bw\.used >=? (?!100)\d|usedNow - evenNow|\bu - e\b/, f);
});
