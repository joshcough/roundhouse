// To-do #2251 (#2244: "App is overly cramped on chat screen"): Chat on a phone under a finger with the keyboard down.
// The top bar on one row, Project and All / Starred on one row (the lane's own head row steps aside), Hands-free a
// switch in the composer's row (its own row only while it is on or says something); an iPad, a desktop and a narrow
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
const MINI = ".compose-row .hf-mini";

test("#2251: the lane bar's All | Starred and the composer's Hands-free switch are drawn only on a phone under a finger", () => {
  assert.ok(has(topRules(), ".bar-chat-mode", /display:\s*none/) && has(topRules(), MINI, /display:\s*none/), "hidden everywhere by default (an iPad, a desktop, a narrow window with a mouse)");
  const phone = rulesIn(PHONE);
  assert.ok(phone.length > 0, "the phone-under-a-finger block exists");
  assert.ok(has(phone, ".tabs .bar-chat-mode", /display:\s*inline-flex/) && has(phone, MINI, /display:\s*inline-flex/), "a phone shows both");
  for (const r of phone) for (const s of r.sels) assert.ok(!/^\.(top|tabs|brand)\b/.test(s) || !/display:\s*none/.test(r.body) || /bar-chat-mode|focus/.test(s), `nothing on the top bar or lane bar is hidden (${s})`);
});

test("#2251: on a phone Project and All | Starred share the lane bar's row and the lane's own head row steps aside", () => {
  const phone = rulesIn(PHONE);
  assert.ok(has(phone, ".board:has(.tabs .bar-chat-mode) .pane.p-chat .lane-head", /display:\s*none/), "the lane head only when the bar has All | Starred");
  assert.ok(has(phone, ".tabs .bar-chat-mode", /margin-left:\s*auto/), "All | Starred at the right of the row");
  assert.ok(has(phone, ".tabs:has(.bar-chat-mode) .proj-pick", /min-width:\s*9\.5em/) && has(phone, ".tabs:has(.bar-chat-mode) .proj-pick", /flex:\s*1 1 0/), "the picker takes the row's room, never squeezed onto the tabs' row");
  assert.ok(has(phone, ".tabs:has(.bar-chat-mode) .proj-select", /min-width:\s*0/) && has(phone, ".tabs:has(.bar-chat-mode) .proj-select", /text-overflow:\s*ellipsis/), "a long project name gives way, not All | Starred");
  assert.ok(has(phone, ".board:has(#composer:focus) .tabs .bar-chat-mode", /display:\s*none/), "it steps aside while he types, as Project does (#2010)");
  // UI review round 1: the word Project stays at 320 at the default size (the menu read as Jira's); only the larger
  // sizes at 360 px and under drop it, where the menu, its word and All / Starred cannot share a row
  assert.ok(!has(rulesIn(SMALL), ".tabs:has(.bar-chat-mode) .proj-word", /display:\s*none/), "kept at the default size");
  assert.ok(has(rulesIn(/^\(max-width: 389px\) and \(hover: none\) and \(pointer: coarse\)\s*$/), ".ts-big .tabs:has(.bar-chat-mode) .proj-word", /display:\s*none/), "dropped only at the larger sizes, up to 389 px");
  assert.ok(has(rulesIn(/^\(max-width: 389px\)/), ".ts-big .tabs:has(.bar-chat-mode) .proj-pick", /min-width:\s*76px/), "never a sliver (confirmation pass: 18 px at 360 Large)");
  assert.ok(has(rulesIn(SMALL), ".chat .handsfree.on .hf-hint", /display:\s*none/), "hands-free on at 360 px and under: the switch and its state, no hint");
  // the bar's copy: the same action and words as the lane head's, its own test ids, and only while Chat is on screen
  assert.match(board, /elem Chat v\.panes then \[ chatModeInBar s \]/);
  const fn = board.slice(board.indexOf("chatModeInBar ::"), board.indexOf("skippedLine ::"));
  assert.match(fn, /ChatStarred false/); assert.match(fn, /ChatStarred true/);
  assert.match(fn, /"board\.tabs\.chat\." <> tid/); assert.doesNotMatch(fn, /board\.lane\.chat/, "no test id shared with the lane head's");
  assert.match(fn, /aria-pressed/); assert.match(fn, /role"\) "group"/);
});

test("#2251: on a phone Hands-free is a switch in the composer's row; its own row comes back while it is on or says something", () => {
  const phone = rulesIn(PHONE);
  assert.ok(has(phone, ".chat .handsfree:not(.on):not(:has(.hf-state))", /display:\s*none/), "the row with the explainer steps aside only while off and quiet");
  assert.ok(has(phone, ".compose-row:has(.hf-mini) textarea", /flex-basis:\s*100%/) && has(phone, ".compose-row:has(.hf-mini)", /flex-wrap:\s*wrap/), "the box keeps the first line; the clip, Speak, Hands-free and Send share the next");
  assert.ok(has(phone, ".chat .handsfree", /flex-wrap:\s*wrap/) && has(phone, ".chat .handsfree .hf-text", /flex:\s*1 1 12em/), "UI review round 1: with hands-free on at 320 Huge its state goes under the switch, not a tall column");
  assert.ok(has(phone, "html.phone-typing .compose-row .hf-mini", /display:\s*none/), "with the keyboard up it steps aside, as the row does (#2244)");
  assert.ok(has(rulesIn(SMALL), ".compose-row .hf-mini .hf-track", /display:\s*none/), "at 360 px and under it is its word alone");
  // drawn only while off with no state line, as a switch with the row's action and a 44 px target (.hf-switch)
  const fn = chat.slice(chat.indexOf("handsFreeMini ::"), chat.indexOf("render ::"));
  assert.match(fn, /Just r \| not r\.on && isNothing r\.line ->/);
  assert.match(fn, /HandsFreeToggle/); assert.match(fn, /role"\) "switch"/); assert.match(fn, /aria-checked"\) "false"/);
  assert.match(fn, /HP\.disabled \(not r\.canStart\)/); assert.match(fn, /"Hands-free: " <> r\.why/, "why it cannot come on yet is in its spoken name");
  assert.match(fn, /cls \[ "hf-switch", "hf-mini" \]/);
  assert.ok(has(topRules(), ".hf-switch", /min-height:\s*44px/), "44 px tall");
  assert.match(chat, /, handsFreeMini p\.handsFree\n/, "in the composer's row");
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
  assert.match(shots, /h\("\.tabs \.bar-chat-mode"\)/); assert.match(shots, /h\("\.compose-row \.hf-mini"\)/);
});
