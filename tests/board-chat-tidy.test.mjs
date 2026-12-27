// To-do #2251 (#2244: "App is overly cramped on chat screen"): Chat on a phone under a finger with the keyboard down.
// The top bar on one row, Project and All / Starred on one row (the lane's own head row steps aside); hands-free is
// one round button in the composer's row everywhere (to-do #3256, tests/board-mic-stop.test.mjs); an iPad, a desktop and a narrow
// window with a mouse unchanged. Read from the sources (board/static/board.css, Component.Board, Component.ChatPanel);
// a branch never carries the built bridge/board/. The real-pixel sweep, with the iPad and desktop compared to a
// baseline: node board/tools/shots.mjs <port> --tidy <out dir> [--baseline <tidy-wide.json>].
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");
const css = read("board/static/board.css").replace(/\/\*[\s\S]*?\*\//g, "");
const board = read("board/src/Component/Board.purs");
const chat = read("board/src/Component/ChatPanel.purs");

// Every rule inside an @media whose query matches `query`, as {sels: [selector], body}.
function rulesIn(query) {
  const out = [];
  for (const m of css.matchAll(/@(?:media|container) ([^{]+)\{/g)) {
    if (!query.test(m[1])) continue;
    let i = m.index + m[0].length, depth = 1, start = i;
    for (; i < css.length && depth > 0; i++) { if (css[i] === "{") depth++; else if (css[i] === "}") depth--; }
    for (const r of css.slice(start, i - 1).matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push({sels: r[1].split(",").map(x => x.trim()), body: r[2]});
  }
  return out;
}
const topRules = () => [...css.replace(/@(?:media|container)[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(r => ({sels: r[1].split(",").map(x => x.trim()), body: r[2]}));
const has = (rules, sel, decl) => rules.some(r => r.sels.includes(sel) && decl.test(r.body));
// a phone under a finger: the query Utils/Keyboard.js uses for phone typing, up to its 500 px
const PHONE = /^\(max-width: 500px\) and \(hover: none\) and \(pointer: coarse\)\s*$/;
const SMALL = /^\(max-width: 360px\) and \(hover: none\) and \(pointer: coarse\)\s*$/;

test("#2251: the lane bar's All | Starred is drawn only on a phone under a finger", () => {
  assert.ok(has(topRules(), ".bar-chat-mode", /display:\s*none/), "hidden everywhere by default (an iPad, a desktop, a narrow window with a mouse)");
  const phone = rulesIn(PHONE);
  assert.ok(phone.length > 0, "the phone-under-a-finger block exists");
  assert.ok(has(phone, ".tabs .bar-chat-mode", /display:\s*inline-flex/), "a phone shows it");
  for (const r of phone) for (const s of r.sels) assert.ok(!/^\.(top|tabs|brand)\b/.test(s) || !/display:\s*none/.test(r.body) || /bar-chat-mode|focus/.test(s), `nothing on the top bar or lane bar is hidden (${s})`);
});

test("#2251: on a phone Project and All | Starred | Pictures share the lane bar's row and the lane's own head row steps aside", () => {
  const phone = rulesIn(PHONE);
  assert.ok(has(phone, ".board:has(.tabs .bar-chat-mode) .pane.p-chat .lane-head", /display:\s*none/), "the lane head only when the bar has All | Starred | Pictures");
  assert.ok(has(phone, ".tabs .bar-chat-mode", /margin-left:\s*auto/), "All | Starred | Pictures at the right of the row");
  assert.ok(has(phone, ".tabs:has(.bar-chat-mode) .proj-pick", /min-width:\s*9\.5em/) && has(phone, ".tabs:has(.bar-chat-mode) .proj-pick", /flex:\s*1 1 0/), "the picker takes the row's room, never squeezed onto the tabs' row");
  assert.ok(has(phone, ".tabs:has(.bar-chat-mode) .proj-select", /min-width:\s*0/) && /(^|\})\s*\.pick-face\s*\{[^}]*text-overflow:\s*ellipsis/.test(css), "a long project name gives way, not All | Starred | Pictures");
  assert.ok(has(phone, ".board:has(#composer:focus) .tabs .bar-chat-mode", /display:\s*none/), "it steps aside while he types, as Project does (#2010)");
  // UI review round 1: the word Project stays at 320 at the default size (the menu read as Jira's); only the larger
  // sizes at 360 px and under drop it, where the menu, its word and All / Starred cannot share a row
  assert.ok(!has(rulesIn(SMALL), ".tabs:has(.bar-chat-mode) .proj-word", /display:\s*none/), "kept at the default size");
  assert.ok(has(rulesIn(/^\(max-width: 389px\) and \(hover: none\) and \(pointer: coarse\)\s*$/), ".ts-big .tabs:has(.bar-chat-mode) .proj-word", /display:\s*none/), "dropped only at the larger sizes, up to 389 px");
  assert.ok(has(rulesIn(/^\(max-width: 389px\)/), ".ts-big .tabs:has(.bar-chat-mode) .proj-pick", /min-width:\s*76px/), "never a sliver (confirmation pass: 18 px at 360 Large)");
  // the bar's copy: the same action and words as the lane head's, its own test ids, and only while Chat is on screen
  assert.match(board, /elem Chat v\.panes then \[ chatModeInBar s \]/);
  const fn = board.slice(board.indexOf("chatModeInBar ::"), board.indexOf("skippedLine ::"));
  assert.match(fn, /ChatStarred false/); assert.match(fn, /ChatStarred true/);
  assert.match(fn, /PicsOpen "pictures"/, "Pictures is in the bar too (story #592)");
  assert.match(fn, /chatModes s "board\.tabs\.chat\."/); assert.match(fn, /testId \(id <> tid\)/); assert.doesNotMatch(fn, /board\.lane\.chat/, "no test id shared with the lane head's");
  assert.match(fn, /aria-pressed/); assert.match(fn, /role"\) "group"/);
});

test("#2251: the top bar on a phone: tighter chips and gaps, and the icon gives way before a control wraps", () => {
  const phone = rulesIn(PHONE);
  assert.ok(has(phone, ".top", /gap:\s*4px/) && has(phone, ".top .chip", /padding-left:\s*8px/), "tighter");
  assert.ok(has(phone, ".brand", /min-width:\s*0/), "the icon's room is the first to go");
  assert.ok(has(rulesIn(SMALL), ".top .brand-icon", /display:\s*none/), "at 360 px and under the icon steps aside");
});

test("#2251: the screen sweep exists and the keyboard sweep reads the moved controls", () => {
  const shots = read("board/tools/shots.mjs");
  assert.match(shots, /process\.argv\[3\] === "--tidy"/);
  assert.match(shots, /h\("\.tabs \.bar-chat-mode"\)/); assert.match(shots, /h\("\.compose-row \.hf-round"\)/);
});
