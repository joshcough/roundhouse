import test from "node:test";
import assert from "node:assert/strict";
import {stripReceipt} from "../bridge/receipt.mjs";

test("receipt prefixes are stripped", () => {
  for (const [a, b] of [
    ["#183 full: Done, it works", "Done, it works"],
    ["#12 quick: ok", "ok"],
    ["#12 quick - ok", "ok"],
    ["#12 Quick — ok", "ok"],
    ["  #183 FULL:   hi\nthere", "hi\nthere"],
    ["full: hi", "hi"],
    ["Quick: hi", "hi"],
    ["#5 full hi", "#5 full hi"],
  ]) assert.equal(stripReceipt(a), b, a);
});

test("normal sentences are never touched", () => {
  for (const t of ["#58 shipped", "#58 is done", "#58 quick fix landed", "#58 full suite ran", "Full suite ran",
    "Quick question: which one?", "full - not this", "fully done", "quickly: x", "Here is #5 full: x", "", "#9 full", "full:", "  keep  spacing "])
    assert.equal(stripReceipt(t), t, t);
});
