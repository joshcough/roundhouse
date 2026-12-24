// To-do #2271: the chat log's place (Utils/Dom.js markPlace / keepPlace) on a made-up log, laid out by hand: a log
// 400 px tall whose top is at 100 on screen, its notes stacked from its top (10 px padding), each as tall as `h`. Each
// case answers how far the note he reads moved on screen (0: it stayed) and where the log is scrolled.
import {markPlace, keepPlace} from "../Utils.Dom/foreign.js";

const fakeLog = (heights, follow) => {
  const log = {clientHeight: 400, dataset: {follow: follow ? "1" : "0"}, _top: 0};
  const notes = {children: []};
  const stackTop = n => { let y = 10; for (const c of notes.children) { if (c === n) return y; y += c.h; } return y; };
  const node = (h, id) => ({h, id, isConnected: true, getBoundingClientRect() { const t = 100 + stackTop(this) - log._top; return {top: t, bottom: t + this.h}; }});
  notes.children = heights.map((h, i) => node(h, "n" + i));
  Object.defineProperty(log, "scrollHeight", {get: () => notes.children.reduce((s, c) => s + c.h, 20)});
  Object.defineProperty(log, "scrollTop", {get: () => log._top, set: v => { log._top = Math.max(0, Math.min(v, log.scrollHeight - log.clientHeight)); }});
  log.getBoundingClientRect = () => ({top: 100, bottom: 500});
  log.querySelector = sel => sel === ":scope > .chatlog-notes" ? notes : null;
  log.contains = n => notes.children.includes(n);
  return {log, notes, node, top: i => notes.children[i].getBoundingClientRect().top};
};

// 30 notes of 80 px (2410 px in all), scrolled back to 1000: note 12 (top at 970) is the first with its foot in view
const back = () => { const f = fakeLog(Array(30).fill(80), false); f.log.scrollTop = 1000; markPlace(f.log); return f; };

export const steadyCases = () => {
  const out = [];
  const say = (name, moved, extra = "") => out.push(name + ": moved " + Math.round(moved) + extra);
  { // a picture lands in note 5 (above him): 150 px more above
    const f = back(); const y = f.top(13);
    f.notes.children[5].h += 150; keepPlace(f.log);
    say("picture above", f.top(13) - y);
  }
  { // a picture lands in note 12, the one cut at the top (its foot in view): what he reads from does not move
    const f = back(); const y = f.top(13);
    f.notes.children[12].h += 100; keepPlace(f.log);
    say("picture in the note cut at the top", f.top(13) - y);
  }
  { // a picture lands in note 20 (below him)
    const f = back(); const y = f.top(13);
    f.notes.children[20].h += 150; keepPlace(f.log);
    say("picture below", f.top(13) - y);
  }
  { // an older page (or kept history) goes in above
    const f = back(); const y = f.top(13);
    f.notes.children.unshift(f.node(80, "old1"), f.node(120, "old2"), f.node(60, "old3")); keepPlace(f.log);
    say("history above", f.top(13 + 3) - y);
  }
  { // a new note comes at the end while he is back: nothing moves (the pill says so)
    const f = back(); const y = f.top(13); const st = f.log.scrollTop;
    f.notes.children.push(f.node(90, "new")); keepPlace(f.log);
    say("new note while back", f.top(13) - y, f.log.scrollTop === st ? ", scroll kept" : ", scroll changed");
  }
  { // the note he reads is drawn again as a new element (same id): found by its id
    const f = back(); const y = f.top(13);
    const old = f.notes.children[13]; old.isConnected = false;
    const again = f.node(80, old.id); f.notes.children[13] = again;
    f.notes.children[3].h += 40;
    globalThis.document = {getElementById: id => f.notes.children.find(c => c.id === id) || null};
    keepPlace(f.log); delete globalThis.document;
    say("note drawn again", f.top(13) - y);
  }
  { // two changes before one callback: both above, kept as one
    const f = back(); const y = f.top(13);
    f.notes.children[2].h += 60; f.notes.children[8].h -= 30; keepPlace(f.log);
    say("two changes above", f.top(13) - y);
  }
  { // his scroll (or the pill's jump) whose event has not come yet, then a redraw: it is not undone
    const f = back(); f.log.scrollTop = 988; f.notes.children[20].h += 10; keepPlace(f.log);
    out.push("scroll not yet heard: " + (f.log.scrollTop === 988 ? "kept" : "undone to " + f.log.scrollTop));
  }
  { // at the end (data-follow="1"): a picture lands in the newest note: still glued to the end
    const f = fakeLog(Array(30).fill(80), true); f.log.scrollTop = 1e9; markPlace(f.log);
    f.notes.children[29].h += 150; keepPlace(f.log);
    const gap = 500 - f.notes.children[29].getBoundingClientRect().bottom;
    out.push("follow: gap " + Math.round(gap));
  }
  { // to-do #2726: at the end with an unread note a screen up (Utils/Unread.js put its limit on the log): never past it
    const f = fakeLog(Array(30).fill(80), true); f.log.scrollTop = 1e9; markPlace(f.log);
    f.log.__endTop = () => f.top(20) - 100 + f.log.scrollTop - 36;
    f.notes.children.push(f.node(300, "new")); keepPlace(f.log);
    out.push("follow with unread above: first unread at " + Math.round(f.top(20) - 100));
  }
  { // the log off screen (another tab): nothing is done, nothing is kept
    const f = back(); f.log.clientHeight = 0; const st = f.log.scrollTop;
    f.notes.children[5].h += 150; keepPlace(f.log);
    out.push("hidden: " + (f.log.scrollTop === st ? "untouched" : "scrolled"));
  }
  return out;
};

// Every <canvas> and <img> a Halogen HTML value draws, with its width and height properties ("canvas 220x147").
export const canvasSizes = html => {
  const out = [], seen = new Set();
  const walk = v => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v.constructor && v.constructor.name === "Elem" && (v.value1 === "canvas" || v.value1 === "img")) {
      const prop = k => { const p = (v.value2 || []).find(x => x && x.constructor && x.constructor.name === "Property" && x.value0 === k); return p ? p.value1 : "?"; };
      out.push(v.value1 + " " + prop("width") + "x" + prop("height"));
    }
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(html);
  return out;
};
