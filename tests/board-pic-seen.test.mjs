// tests/board-pic-seen.test.mjs — to-do #3784: which places of pictures that did not load came into view
// (board/src/Utils/PicSeen.js); the walk on the page is board/tools/pic-retry.mjs.
//   node --test tests/board-pic-seen.test.mjs
import {test} from "node:test";
import assert from "node:assert/strict";
import {cameIn} from "../board/src/Utils/PicSeen.js";

test("a place comes into view when it was off the screen at one look and is on it at the next; never at its first look", () => {
  const at = (key, top) => ({key, top, bottom: top + 100});
  let r = cameIn([at("a", 50), at("b", 900), at("c", -300)], new Map(), 800);
  assert.deepEqual(r.keys, []);
  r = cameIn([at("a", -500), at("b", 700), at("c", -850)], r.now, 800); assert.deepEqual(r.keys, ["b"]);
  r = cameIn([at("a", -500), at("b", 600), at("c", -850)], r.now, 800); assert.deepEqual(r.keys, [], "once");
  r = cameIn([at("a", 20), at("a", 5000), at("d", 30)], r.now, 800); assert.deepEqual(r.keys, ["a"], "drawn twice: one of them in view is enough");
});
