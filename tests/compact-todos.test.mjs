// To-do #1272 ("Some of these to-dos are nasty. They can't be shrunk down to one line or even two lines"): a closed
// to-do row is at most 2 lines. These pin the "+N" arithmetic (board/src/Utils/RowFit.js) and the CSS that clamps the
// title and keeps the meta on one line; board/tools/shots.mjs --todos measures the real page.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {keepCount} from "../board/src/Utils/RowFit.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("+N: every chip when they all fit beside the number; none hidden", () => {
  assert.equal(keepCount([40, 50, 30], 200, 30, 34, 8), 3);
  assert.equal(keepCount([], 10, 30, 34, 8), 0);
});

test("+N: the chips that fit with the +N button's room; the rest are counted", () => {
  // 200 px: #n 30 + more 34 + gap 8 = 72 used; 40+8 -> 120, 50+8 -> 178, 30+8 = 216 > 200: two kept
  assert.equal(keepCount([40, 50, 30, 60], 200, 30, 34, 8), 2);
  // a first chip wider than the room: none kept, all in +N (the number still shows)
  assert.equal(keepCount([400, 20], 120, 30, 34, 8), 0);
});

test("+N: without the button's room it would have fit, so the row never shows +N for nothing", () => {
  // all three fit exactly in 30 + 3*(40+8) = 174
  assert.equal(keepCount([40, 40, 40], 174, 30, 34, 8), 3);
});

test("the CSS: a closed row's title stops at 2 lines, its meta is one line beside it, +N hidden when empty", () => {
  const css = fs.readFileSync(path.join(ROOT, "board/static/board.css"), "utf8");
  assert.match(css, /\.row\.todo:not\(\.open\) \.title-text \{[^}]*-webkit-line-clamp: 2;[^}]*overflow: hidden;/);
  assert.match(css, /\.row\.todo:not\(\.open\) \.row-meta \{[^}]*flex-wrap: nowrap; overflow-x: clip; overflow-y: visible;/);
  assert.match(css, /\.row\.todo:not\(\.open\) \.lead \{ flex: 1 1 0; min-width: 0; align-items: center; \}/, "the title widens with the lane");
  assert.match(css, /\.row\.todo \.row-meta > \.meta-more:empty \{ display: none; \}/);
});

test("the board installs the fitter before it draws", () => {
  const main = fs.readFileSync(path.join(ROOT, "board/src/Main.purs"), "utf8");
  assert.match(main, /RowFit\.install/);
});
