// To-do #3114: a dictation app presses Command-V again when the page is slow (board/src/Utils/PasteGuard.js). The same on
// the real page, in both message boxes: node board/tools/message-box-mac.mjs
import {test} from "node:test";
import assert from "node:assert/strict";
import {createGuard, otherMs, windowMs} from "../board/src/Utils/PasteGuard.js";

// a box and its guard; press(words, at, key): Command-V at `key`, handled by the page at `at`
const setup = () => {
  const g = createGuard(), box = {value: ""};
  return {g, box, press(words, at, key = at) { g.pressed(key); const ok = g.paste(box, words, at, box.value); if (ok) box.value += words; return ok; }};
};

for (const gap of [150, 350]) test(`#3114: the same words again ${gap} ms later land once, line ends and outer spaces aside`, () => {
  const s = setup();
  assert.equal(s.press("One.\nTwo. ", 1000), true);
  assert.equal(s.press("One.\r\nTwo.", 1000 + gap), false);
  assert.equal(s.press("One.\nTwo. ", 1000 + 2 * gap), false, "nor a third time");
  assert.equal(s.box.value, "One.\nTwo. ");
});

test("#3114: a busy page: both pastes handled late, back to back or far apart", () => {
  const s = setup();
  s.g.pressed(1000); s.g.pressed(1150); // both keys heard before either paste
  assert.equal(s.g.paste(s.box, "Words.", 2400, ""), true); s.box.value = "Words.";
  assert.equal(s.g.paste(s.box, "Words.", 2401, s.box.value), false);
  const t = setup();
  assert.equal(t.press("Words.", 1010, 1000), true);
  assert.equal(t.press("Words.", 3500, 1150), false, "pressed 150 ms later, handled 2.5 s later");
});

test("#3114: the old clipboard after his words is not taken", () => {
  const s = setup();
  s.press("What he said.", 1000);
  assert.equal(s.press("an old copy", 1350), false);
  assert.equal(s.box.value, "What he said.");
  assert.equal(s.press("an old copy", 9000), true, "pasted by himself later, it is");
  assert.equal(s.press("New words.", 9200), true, "words after what is known to be the old copy are his");
});

test("#3114: what he dictates next is never turned away, however late the page gets to it", () => {
  const s = setup();
  s.press("First.", 1000);
  assert.equal(s.press(" Second.", 1001 + otherMs), true);
  const t = setup();
  t.g.pressed(1000); t.g.pressed(3000); // both said while the page was stuck
  assert.equal(t.g.paste(t.box, "First.", 5000, ""), true); t.box.value = "First.";
  assert.equal(t.g.paste(t.box, " Second.", 5001, t.box.value), true);
});

test("#3114: a repeat on purpose, after the window, is a paste", () => {
  const s = setup();
  s.press("again ", 1000);
  assert.equal(s.press("again ", 1001 + windowMs), true);
  assert.equal(s.box.value, "again again ");
});

test("#3114: anything he does himself in between ends the window", () => {
  const s = setup();
  s.press("again ", 1000); s.g.person();
  assert.equal(s.press("again ", 1200), true);
});

test("#3114: words that are not in the box are never turned away; nor another box, nor a picture", () => {
  const s = setup();
  s.press("Words.", 1000); s.box.value = "";
  assert.equal(s.press("Words.", 1150), true);
  assert.equal(s.g.paste({}, "Words.", 1200, ""), true);
  const t = setup();
  t.press("Words.", 1000);
  assert.equal(t.g.paste(t.box, "", 1100, t.box.value), true);
});
