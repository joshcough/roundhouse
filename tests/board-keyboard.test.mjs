// To-do #2244 ("Chat is almost unusable when the keyboard comes up. I get two rows of text"): typing on a phone, the
// header, the lane bar, All / Starred and the hands-free button step aside, and come back when the box lets go.
// board/src/Utils/Keyboard.js (the rule and its listeners, with a fake page here) and the CSS in board/static/board.css.
// The real-pixel sweep: node board/tools/shots.mjs <port> --keyboard <out dir> (320, 390 and 440 touch, an iPad, a desktop).
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {step, install, phoneMax, keyboardMin} from "../board/src/Utils/Keyboard.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");

// A run of measurements through step, each from the last answer.
const run = ms => { let st = null; return ms.map(m => (st = step(st, m))); };
const phone = (height, focused, width = 390) => ({width, height, focused, touch: true});

test("#2244: on a phone the box's focus is typing at once; the keyboard is a drop of the visible height of at least keyboardMin", () => {
  const [down, focus, up] = run([phone(740, false), phone(740, true), phone(400, true)]);
  assert.deepEqual([down.typing, down.keyboard], [false, false]);
  assert.deepEqual([focus.typing, focus.keyboard], [true, false], "the chrome steps aside as he taps, before the keyboard is up");
  assert.deepEqual([up.typing, up.keyboard, up.base], [true, true, 740]);
  const bars = run([phone(740, true), phone(740 - keyboardMin + 1, true)]); // a browser's own bars moving: not a keyboard
  assert.equal(bars[1].keyboard, false);
});

test("#2244: the keyboard going down with the box still focused (the iPhone keyboard's check) lets the box go; a blur ends typing", () => {
  const [, , down] = run([phone(740, true), phone(400, true), phone(740, true)]);
  assert.deepEqual([down.letGo, down.typing, down.keyboard], [true, false, false]);
  // UI review: a tap on a note's Reply or star moves the focus while the keyboard is still up: typing holds until it goes
  const [, , blurred, gone] = run([phone(740, true), phone(400, true), phone(400, false), phone(740, false)]);
  assert.deepEqual([blurred.typing, blurred.letGo], [true, false]);
  assert.deepEqual([gone.typing, gone.letGo], [false, false]);
  // typing again: the next focus with the keyboard down is typing, and no let-go until a keyboard was up again
  const again = run([phone(740, true), phone(400, true), phone(740, true), phone(740, true), phone(400, true)]);
  assert.deepEqual(again.slice(3).map(s => [s.typing, s.letGo]), [[true, false], [true, false]]);
});

test("#2244: a turn of the phone starts the tallest height again (no keyboard read from the old width's height)", () => {
  const [, turned] = run([phone(740, true), phone(300, true, 740)]);
  assert.deepEqual([turned.base, turned.keyboard, turned.letGo], [300, false, false]);
});

test("#2244: an iPad, a desktop and a narrow window with a mouse are never phone typing", () => {
  for (const m of [{width: 1194, height: 834, focused: true, touch: true}, {width: phoneMax + 1, height: 700, focused: true, touch: true},
    {width: 1280, height: 900, focused: true, touch: false}, {width: 390, height: 740, focused: true, touch: false}]) {
    const [s] = run([m]);
    assert.equal(s.typing, false, JSON.stringify(m));
  }
  const [, ipad] = run([{width: 1194, height: 834, focused: true, touch: true}, {width: 1194, height: 400, focused: true, touch: true}]);
  assert.deepEqual([ipad.keyboard, ipad.letGo], [false, false]);
});

// A fake page for install(): the focus, the visual viewport, a class list and the CSS variables.
function fakePage({width = 390, height = 740, touch = true} = {}) {
  const listeners = {doc: {}, win: {}, vv: {}};
  const on = where => (type, fn) => { (listeners[where][type] ||= []).push(fn); };
  const classes = new Set(), vars = {};
  const box = {id: "composer", blurred: 0, focused: 0, blur() { this.blurred++; page.active = null; }, focus() { this.focused++; page.active = box; }};
  const send = {closest: sel => sel === ".compose-row .send" ? send : null};
  const page = {active: null, box, send, classes, vars,
    fire: async (where, type, e = {}) => { for (const fn of listeners[where][type] || []) fn(e); await new Promise(r => setTimeout(r, 1)); }};
  const vv = {height, offsetTop: 0, addEventListener: on("vv")};
  globalThis.window = {innerWidth: width, innerHeight: height, visualViewport: vv, scrollX: 0, scrollY: 0, scrollTo() {}, addEventListener: on("win")};
  globalThis.document = {get activeElement() { return page.active; }, getElementById: id => id === "composer" ? box : null, addEventListener: on("doc"),
    documentElement: {classList: {toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); }}, style: {setProperty: (k, v) => { vars[k] = v; }}}};
  globalThis.matchMedia = () => ({matches: touch});
  page.vv = vv;
  return page;
}

test("#2244: install sets phone-typing on the box's focus, sizes the page to the visual viewport, lets go when the keyboard goes", async () => {
  const saved = {window: globalThis.window, document: globalThis.document, matchMedia: globalThis.matchMedia};
  try {
    const p = fakePage();
    install();
    assert.equal(p.classes.has("phone-typing"), false);
    assert.equal(p.vars["--vvh"], "740px");
    p.active = p.box; await p.fire("doc", "focusin");
    assert.equal(p.classes.has("phone-typing"), true);
    p.vv.height = 400; await p.fire("vv", "resize");
    assert.equal(p.vars["--vvh"], "400px");
    // Send: a tap that began in the box leaves the focus there, even when the touch moved it
    await p.fire("doc", "pointerdown", {target: p.send}); p.active = null; await p.fire("doc", "click", {target: p.send});
    assert.equal(p.box.focused, 1); assert.equal(p.active, p.box);
    // the keyboard's check: the keyboard goes down, the box still focused: it lets go and the chrome comes back
    p.vv.height = 740; await p.fire("vv", "resize");
    assert.equal(p.box.blurred, 1);
    await p.fire("doc", "focusout");
    assert.equal(p.classes.has("phone-typing"), false);
    // a tap on the box: typing again
    p.active = p.box; await p.fire("doc", "focusin");
    assert.equal(p.classes.has("phone-typing"), true);
  } finally { Object.assign(globalThis, saved); }
});

test("#2244: install on a desktop never sets phone-typing", async () => {
  const saved = {window: globalThis.window, document: globalThis.document, matchMedia: globalThis.matchMedia};
  try {
    const p = fakePage({width: 1280, height: 900, touch: false});
    install();
    p.active = p.box; await p.fire("doc", "focusin");
    assert.equal(p.classes.has("phone-typing"), false);
  } finally { Object.assign(globalThis, saved); }
});

test("#2244: the CSS hides the header, lane bar, All / Starred, Hands-free and Speak while phone-typing, and sizes the page to --vvh", () => {
  const css = read("board/static/board.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const hide = css.match(/([^{}]+)\{\s*display:\s*none;\s*\}/g).filter(r => r.includes("html.phone-typing")).join(" ");
  for (const sel of ["html.phone-typing .board > .top", "html.phone-typing .board > .tabs", "html.phone-typing .pane.p-chat .lane-head", "html.phone-typing .compose-row .hf-round:not(.on)", "html.phone-typing .compose-row .speak:not(.on)"])
    assert.ok(hide.includes(sel), `${sel} is hidden while typing`);
  assert.match(css, /html\.phone-typing body\s*\{[^}]*height:\s*var\(--vvh, 100dvh\)/);
  assert.match(css, /html\.phone-typing \.compose-row textarea\s*\{\s*max-height:\s*6\.5em/);
  // the box, Send and the clip stay: nothing hides them
  assert.doesNotMatch(hide, /phone-typing[^,{]*(#composer|\.send|\.attach|\.composer)\s*[,{]/);
});

test("#2244: the board installs it, and the box's cap is of the visual viewport and never past its CSS max-height", () => {
  assert.match(read("board/src/Main.purs"), /Keyboard\.install/);
  const dom = read("board/src/Utils/Dom.js");
  assert.match(dom, /window\.visualViewport && window\.visualViewport\.height/);
  assert.match(dom, /getComputedStyle\(el\)\.maxHeight/);
});
