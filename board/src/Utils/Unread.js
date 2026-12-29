// To-do #2726 ("we are scrolling past unread messages"): the page's side of it.
//
// What was read. A message counts as read when its end, or a screenful of it, has really been on screen: the page
// visible, nothing drawn over it, and for a moment (SETTLE), so a log on its way somewhere marks nothing. What his own
// scroll carried past the screen was on it too. Checked on every scroll and, while something is unread, 5 times a second.
// At the end (to-do #3415): the log at its very end for that moment reads everything drawn, also a long message he came
// past without his own scroll (the End key, a jump), which held the mark for all the later ones. The view never goes to
// the end past an unread message by itself (the floor), so being there is his doing, or everything unread fits.
// Not after "Go to the end" (to-do #3816): what that passed stays unread, and the button leads back up to it.
// A page that was not running (a Mac asleep) starts its moment anew: nothing counts from before the gap.
//
// The floor. The log that follows its end (Utils/Dom.js, data-follow) never goes past the first unread message: `floor`
// is that message (or the "New" line over it), HEAD px under the log's top. It is put on the log as __endTop, which
// Dom.js asks. His own scroll takes it away. Once all is read it holds until he touches the page, and at most HOLD ms
// (a picture landing late must not push away what he is reading), then the log follows its end as before.
const SETTLE = 350, EVERY = 200, HEAD = 36, HOLD = 10000, ASLEEP = 3000, END = 2;
const now = () => (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
const logOf = () => document.querySelector(".chatlog:not(.starred-log)");
let watched = [], since = new Map(), fire = null, scrolling = () => false, timer = null, was = null;
let floor = null; // {ids, at, read: ms or 0}
let acted = -1, skip = false, aim = null; // aim: where a button of his put the log; the scroll event of that is not his scroll
let endAt = null, looked = 0; // since when the log is at its end; the last look (the wall clock: it goes on while a Mac sleeps)

// The notes of `ids` that are read now: the log at scrollTop `st`, having come from `from` by his own scroll (else the same).
export function onScreen(items, st, from, h) {
  const lo = Math.min(st, from), hi = Math.max(st, from), out = [];
  for (const x of items) { // top and foot in the log's own px
    const end = x.foot > lo + 1 && x.foot <= hi + h + 1;
    const full = Math.max(lo, x.top - 1) <= Math.min(hi, x.foot - h + 1);
    if (end || full) out.push(x.id);
  }
  return out;
}

// The log at its end since `endAt` (null: it was not), `now`; the last unread message is drawn and nothing is over it.
export const atEndLongEnough = (gap, endAt, now) => gap <= END && endAt !== null && now - endAt >= SETTLE;

// something over the log (a sheet, a menu) at this point: the message is not on screen
const covered = (log, x, y) => { const e = document.elementFromPoint(x, y), pane = log.closest(".chat") || log; return !(e && pane.contains(e)); };

const scan = swept => {
  const log = logOf(), wall = Date.now(), slept = looked && wall - looked > ASLEEP;
  looked = wall;
  if (slept) { since.clear(); was = null; endAt = null; }
  if (!watched.length || !log || log.clientHeight === 0 || document.visibilityState === "hidden") { since.clear(); was = null; endAt = null; return; }
  const r = log.getBoundingClientRect(), vv = window.visualViewport, st = log.scrollTop;
  const top = Math.max(r.top, 0), h = Math.min(r.bottom, vv ? vv.offsetTop + vv.height : window.innerHeight) - top; // what a phone's keyboard leaves
  const from = swept && was && was.log === log ? was.st : st;
  was = {log, st};
  if (h <= 0) { endAt = null; return; }
  const items = [];
  for (const id of watched) {
    const el = document.getElementById(id); if (!el) continue;
    const q = el.getBoundingClientRect(), t = q.top - top + st;
    items.push({id, el, top: t, foot: t + q.height});
    if (t > Math.max(st, from) + h) break; // they go down the page in order
  }
  const got = new Set(onScreen(items, st, from, h)), t = now(), done = [];
  for (const id of [...since.keys()]) if (!got.has(id)) since.delete(id);
  for (const x of items) if (got.has(x.id)) {
    const q = x.el.getBoundingClientRect(), y = Math.min(q.bottom - 3, top + h - 3);
    if (from !== st) { done.push(x.id); continue; } // his scroll carried it past
    if (covered(log, q.left + q.width / 2, y)) { since.delete(x.id); continue; }
    if (!since.has(x.id)) since.set(x.id, t);
    else if (t - since.get(x.id) >= SETTLE) done.push(x.id);
  }
  const gap = log.scrollHeight - st - log.clientHeight, last = document.getElementById(watched[watched.length - 1]);
  if (gap > END || r.bottom > top + h + END || !last || !log.contains(last) || covered(log, r.left + r.width / 2, top + h - 3)) endAt = null;
  else if (endAt === null) endAt = t;
  else if (!skip && atEndLongEnough(gap, endAt, t)) done.splice(0, done.length, ...watched);
  if (done.length && fire) { watched = watched.filter(id => !done.includes(id)); for (const id of done) since.delete(id); fire(done)(); }
};

export const watchUnread = userScrolling => go => () => {
  if (fire || typeof document === "undefined") return;
  fire = go; scrolling = userScrolling;
  const opt = {capture: true, passive: true}, act = () => { acted = now(); };
  for (const k of ["pointerdown", "touchstart", "wheel"]) document.addEventListener(k, act, opt);
  document.addEventListener("keydown", e => { if (!/^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || "")) act(); }, opt);
  document.addEventListener("scroll", e => {
    if (!e.target || e.target !== logOf()) return;
    const jumped = aim !== null && Math.abs(e.target.scrollTop - aim) < 1; aim = null;
    const his = !jumped && scrolling();
    if (his) clearFloor();
    scan(his);
  }, opt);
};
export const bindUnread = ids => () => {
  watched = ids;
  for (const id of [...since.keys()]) if (!ids.includes(id)) since.delete(id);
  if (!ids.length) endAt = null;
  if (ids.length && timer === null) { looked = 0; timer = setInterval(() => { if (watched.length) scan(false); else { clearInterval(timer); timer = null; } }, EVERY); }
};

// ---- the floor
const floorEl = log => { for (const id of floor.ids) { const el = document.getElementById(id); if (el && log.contains(el)) return el; } return null; };
// how far down the log may go by itself (Infinity: to its end)
const endTop = log => {
  if (!floor || (floor.read && (acted > floor.at || now() - floor.read > HOLD))) return Infinity;
  const el = floorEl(log); if (!el) return Infinity;
  return Math.max(0, Math.floor(el.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop - HEAD));
};
export const setFloor = ids => () => {
  if (!ids.length) return;
  floor = {ids, at: now(), read: 0};
  const log = logOf(); if (log) log.__endTop = () => endTop(log);
};
export const clearFloor = () => { floor = null; };
export const floorRead = () => { skip = false; if (floor && !floor.read) floor.read = now(); };
export const stillThere = () => !!floor && acted <= floor.at;

export const justPut = () => stillThere() && now() - floor.at < HOLD;

// ---- the button (to-do #3816)
export const skipping = on => () => { skip = on; };
export const aimed = () => { const log = logOf(); aim = log ? log.scrollTop : null; };
// Where a message is from what is on screen: `top` and `foot` from the log's top, `h` the log's height; `next`: he is
// reading down the pile and the message before it is on screen.
export const placed = ({top, foot, h, next}) => foot <= 1 ? "above" : top <= h / 2 || next ? "here" : "below";
export const placeOf = id => started => () => {
  const log = logOf(), el = document.getElementById(id); if (!log || !el || !log.contains(el) || log.clientHeight === 0) return "here";
  const r = log.getBoundingClientRect(), q = el.getBoundingClientRect();
  let p = started ? el.previousElementSibling : null; while (p && !p.classList.contains("bubble")) p = p.previousElementSibling;
  return placed({top: q.top - r.top, foot: q.bottom - r.top, h: r.height, next: !!p && p.getBoundingClientRect().top < r.bottom});
};

export const touched = () => acted >= 0;

export const inMiddleOf = id => () => {
  const log = logOf(), next = document.getElementById(id); if (!log || !next) return false;
  let p = next.previousElementSibling; while (p && !p.classList.contains("bubble")) p = p.previousElementSibling;
  if (!p) return false;
  const r = log.getBoundingClientRect(), q = p.getBoundingClientRect();
  return q.height > r.height && q.top < r.top && q.bottom > r.bottom + 1;
};

export const steady = () => {
  const log = logOf(); if (!log || log.clientHeight === 0) return () => {};
  const top = log.getBoundingClientRect().top;
  const el = [...log.querySelectorAll(".bubble[id]")].find(x => x.getBoundingClientRect().bottom > top + 1);
  if (!el) return () => {};
  const y = el.getBoundingClientRect().top;
  return () => { if (el.isConnected) { const by = el.getBoundingClientRect().top - y; if (Math.abs(by) >= 0.5) log.scrollTop += by; } };
};
