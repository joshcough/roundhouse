// To-do #3256 (the Listening bar and the hands-free row took the chat's room): the app shows its own Stop under the page only
// while the page's Stop cannot be seen. `stopSeen` (board/src/Bridge/Native.js) is the page's answer, with a fake page here;
// how the app asks and waits is MicSignTests, and the real page in the app BoardShellUITests/testSpeakFillsTheBoardsBox.
// And hands-free: one round button beside Speak, only when the app offers it, with one line only while it says something.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {stopSeen, installStopSeen} from "../board/src/Bridge/Native.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");
const css = read("board/static/board.css").replace(/\/\*[\s\S]*?\*\//g, "");
const chat = read("board/src/Component/ChatPanel.purs"), speak = read("board/src/Component/Speak.purs");

// A page of 1000 by 800 with the page's Stop at `at` ([x, y, w, h], null: not drawn) and things drawn over it.
function page({at = [10, 740, 60, 44], over = [], disabled = false, visual = null, broken = false} = {}, ask = stopSeen) {
  const inside = (r, x, y) => x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3];
  const word = {}, stop = {disabled, contains: e => e === stop || e === word, getBoundingClientRect: () => ({left: at[0], top: at[1], width: at[2], height: at[3]})};
  const saved = {document: globalThis.document, innerWidth: globalThis.innerWidth, innerHeight: globalThis.innerHeight, visualViewport: globalThis.visualViewport};
  Object.assign(globalThis, {innerWidth: 1000, innerHeight: 800, visualViewport: visual, document: {
    querySelectorAll: s => { assert.equal(s, '[data-mic-stop="1"]'); if (broken) throw new Error("no page"); return at ? [stop] : []; },
    elementFromPoint: (x, y) => over.some(r => inside(r, x, y)) ? {} : at && inside(at, x, y) ? (x === at[0] + at[2] / 2 ? word : stop) : null}});
  try { return ask(); } finally { Object.assign(globalThis, saved); }
}

test("#3256: the page's Stop on the screen is seen", () => {
  assert.equal(page(), true);
  installStopSeen();
  assert.equal(page({}, () => globalThis.nrStopSeen()), true, "the name the app calls");
  delete globalThis.nrStopSeen;
});

test("#3256: not seen when it is not drawn, covered, scrolled away, under the keyboard, switched off, or the page is broken", () => {
  assert.equal(page({at: null}), false, "another panel, or nothing listening");
  assert.equal(page({over: [[0, 0, 1000, 800]]}), false, "a sheet over the page");
  assert.equal(page({over: [[0, 770, 1000, 30]]}), false, "half of it covered");
  assert.equal(page({at: [10, 790, 60, 44]}), false, "scrolled under the edge");
  assert.equal(page({at: [10, 740, 0, 0]}), false, "display: none");
  assert.equal(page({visual: {offsetLeft: 0, offsetTop: 0, width: 1000, height: 450}}), false, "under the keyboard");
  assert.equal(page({at: [10, 400, 60, 44], visual: {offsetLeft: 0, offsetTop: 0, width: 1000, height: 450}}), true, "above the keyboard");
  assert.equal(page({disabled: true}), false, "it cannot be pressed");
  assert.equal(page({broken: true}), false);
});

test("#3256: both of the page's Stops are marked, and the app's page answers", () => {
  assert.match(speak, /"data-mic-stop"\) \(if p\.on then "1" else "0"\)/, "Speak's Stop, only while it listens");
  assert.match(chat, /"data-mic-stop"\) \(if r\.on then "1" else "0"\)/, "hands-free's");
  assert.match(read("board/src/Main.purs"), /when app Native\.installStopSeen/);
  assert.match(read("app/App/Sources/BoardShell.swift"), /typeof nrStopSeen === \\?"function\\?" && nrStopSeen\(\) === true/, "the name the app asks for");
});

test("#3256: hands-free is one round 44 px button beside Speak: a name, on or off in more than colour, and nothing when it is not offered", () => {
  const fn = chat.slice(chat.indexOf("handsFreeButton ::"), chat.indexOf("handsFreeLine ::"));
  assert.match(fn, /Nothing -> HH\.text ""/, "not offered: nothing at all");
  assert.match(fn, /HandsFreeToggle/); assert.match(fn, /role"\) "switch"/); assert.match(fn, /aria-checked"\) \(if r\.on then "true" else "false"\)/);
  assert.match(fn, /aria-disabled"\) \(if r\.on \|\| r\.canStart then "false" else "true"\)/); assert.doesNotMatch(fn, /HP\.disabled/, "a tap still answers, with why"); assert.match(fn, /"Hands-free: " <> r\.why/, "why it cannot come on yet is in its spoken name");
  assert.match(fn, /\[ handsFreeIcon r\.on \]/, "another picture when on");
  assert.doesNotMatch(fn, /HH\.text "[^"]/, "no words in it");
  assert.match(css, /\.hf-round \{[^}]*width: 44px; height: 44px;[^}]*border-radius: 50%/);
  assert.match(chat, /else HH\.text ""\n\s+, handsFreeButton p\.handsFree\n/, "after Speak");
  const line = chat.slice(chat.indexOf("handsFreeLine ::"), chat.indexOf("handsFreeIcon ::"));
  assert.match(line, /Just l ->\n\s+HH\.div \[ cls \[ "hf-say", /); assert.match(line, /Nothing -> HH\.text ""/);
  assert.match(read("board/src/Component/Board.purs"), /\| not s\.hfOffered = Nothing/);
  assert.doesNotMatch(css, /\.handsfree\b|\.hf-(mini|switch|hint|track)/, "nothing left of the row");
});
