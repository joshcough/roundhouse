// tests/board-reply-focus.test.mjs: to-do #3072. Reply put the focus in the message box, so on an iPad or iPhone the
// keyboard covered half the screen before he could press Speak. Board.purs ReplyTo asks these two: is this a touch screen
// with no keyboard of its own, and is he typing already?
import test from "node:test";
import assert from "node:assert/strict";
import {fingersOnly, fingerTyping, isTyping, watchTyping} from "../board/src/Utils/Dom.js";

const m = o => ({kind: "", hardware: false, coarse: false, platform: "", touchPoints: 0, ...o});

test("a touch screen with no hardware keyboard, whatever its pointer says", () => {
  for (const kind of ["iPhone", "iPad"]) {
    assert.equal(fingersOnly(m({kind})), true, `${kind}, with a Pencil or a trackpad too`);
    assert.equal(fingersOnly(m({kind, hardware: true})), false, `${kind} with a keyboard connected`);
  }
  assert.equal(fingersOnly(m({kind: "Mac", coarse: true, touchPoints: 5})), false);
  assert.equal(fingersOnly(m({coarse: true})), true, "a phone's browser");
  assert.equal(fingersOnly(m({platform: "MacIntel", touchPoints: 5})), true, "an iPad's browser calls itself a Mac");
  assert.equal(fingersOnly(m({platform: "MacIntel"})), false, "a Mac's browser");
  assert.equal(fingersOnly(m({platform: "Win32", touchPoints: 10})), false, "a laptop with a touch screen has keys");
});

/** The page's globals for one check. */
const on = (g, f) => {
  const had = {document: globalThis.document, nrKeyboard: globalThis.nrKeyboard};
  Object.assign(globalThis, {document: {activeElement: null}, nrKeyboard: undefined, ...g});
  try { return f(); } finally { Object.assign(globalThis, had); }
};

test("the app says what the keyboard does, and its word wins", () => {
  const box = {activeElement: {localName: "textarea"}};
  assert.equal(on({nrKeyboard: "up"}, isTyping), true);
  assert.equal(on({nrKeyboard: "down", document: box}, isTyping), false, "a box can have the focus with no keyboard up");
  assert.equal(on({nrKeyboard: "hardware"}, fingerTyping("iPad")), false);
  assert.equal(on({nrKeyboard: "down"}, fingerTyping("iPad")), true);
});

test("in a browser: a text box has the focus, or had it when his finger came down", () => {
  assert.equal(on({document: {activeElement: {localName: "textarea"}}}, isTyping), true);
  assert.equal(on({document: {activeElement: {localName: "textarea", readOnly: true}}}, isTyping), false);
  assert.equal(on({document: {activeElement: {localName: "input", type: "checkbox"}}}, isTyping), false);
  let down;
  const doc = {activeElement: {localName: "textarea"}, addEventListener: (_, f) => { down = f; }};
  on({document: doc}, () => {
    watchTyping();
    down();
    doc.activeElement = {localName: "body"};
    assert.equal(isTyping(), true, "the tap on Reply took the focus away");
    down();
    assert.equal(isTyping(), false, "the next tap: no longer typing");
  });
});
