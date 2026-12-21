// Thin bridge M5 (docs/plans/2026-12-22-thin-m5-served-words.md): the AI state's words, the time spec and the relay
// usage's words are views/words.mjs, which the board runs itself (FFI: Bridge/Types/Status.js, Utils/Time.js,
// Bridge/Types/Phone.js). The bridge serves the same fields from the same file for its other clients; these check that
// nothing it serves changed and that the board's copies are gone.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as served from "../bridge/served.mjs";
import * as words from "../views/words.mjs";

const contract = JSON.parse(fs.readFileSync(new URL("./contract/served.json", import.meta.url), "utf8"));
const board = f => fs.readFileSync(new URL("../board/src/" + f, import.meta.url), "utf8");

test("bridge/served.mjs serves views/words.mjs's own functions (one copy)", () => {
  for (const k of ["AI_STATES", "AI_TEXT_UNKNOWN", "aiText", "spanText", "agoText", "secondsAgoText", "TIME_CASES_MS", "APPROVALS_OFF_TEXT", "pctText", "groupedText", "usagePeak", "usageWarningText"]) assert.equal(served[k], words[k], k);
});

test("the AI state's words are the contract's for every state; one it does not know is unknown, never offline", () => {
  for (const c of contract.ai) assert.deepEqual(words.aiText(c.served.aiState), c.expect, c.served.aiState);
  assert.deepEqual(words.aiText(contract.unknown.ai.aiState), contract.unknown.ai.expect);
  for (const st of ["toString", "constructor", "__proto__", "", undefined, null]) assert.deepEqual(words.aiText(st), words.AI_TEXT_UNKNOWN, String(st));
});

test("the times are the contract's; a time not known reads under 1m, never NaN", () => {
  for (const c of contract.times) assert.deepEqual({ms: c.ms, span: words.spanText(c.ms), ago: words.agoText(c.ms), secondsAgo: words.secondsAgoText(c.ms)}, c, String(c.ms));
  assert.equal(words.spanText(NaN), "under 1m");
  assert.equal(words.agoText(NaN), "under 1m ago");
  assert.equal(words.secondsAgoText(NaN), "0 s ago");
});

test("the relay budget's words in Settings are the notice's, made by the same function", () => {
  let budgets = 0;
  for (const c of contract.notices) {
    const n = c.expect.find(e => e.id === "relay-budget");
    if (!n) continue;
    budgets++;
    assert.equal(words.usageWarningText(c.input.usage), n.text);
  }
  assert.ok(budgets >= 2, "the contract has a warn and an error case");
  assert.equal(words.usageWarningText({level: "ok", today: 1, limit: 2}), null);
  assert.equal(words.pctText(12.34), "12.3");
  assert.equal(words.groupedText(1234567), "1,234,567");
});

test("the board keeps no copy of its own: its words come from views/words.mjs", () => {
  assert.match(board("Bridge/Types/Status.js"), /from "..\/..\/..\/views\/words.mjs"/);
  assert.match(board("Utils/Time.js"), /from "..\/..\/..\/views\/words.mjs"/);
  assert.match(board("Bridge/Types/Phone.js"), /from "..\/..\/..\/views\/words.mjs"/);
  assert.doesNotMatch(board("Component/ConnHelpers.purs"), /Claude is busy and will see|Claude not running"/);
  assert.doesNotMatch(board("Bridge/Types/Phone.purs"), /requests for today/);
  assert.doesNotMatch(board("Bridge/Types/Status.purs"), /Approvals are off on this bridge/);
  assert.doesNotMatch(board("Utils/Time.purs"), /then "under 1m"/);
});
