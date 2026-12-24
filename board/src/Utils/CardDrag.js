// To-do #2523: a card dragged in a list. The card lifts and follows the pointer (up and down, inside its list), the
// others slide apart to open a gap where it will land, and on the drop it settles into the gap. The numbers (which spot,
// how far each card slides) are the rules passed in from Component.PlanHelpers; here is only the page: the boxes are
// measured once at the lift, and every move is a CSS variable set through the CSSOM (the CSP refuses a style attribute),
// so the page never lays out again mid-drag. The marks are data attributes, which Halogen never set and leaves alone.
//
// To-do #2494: what starts a drag. The whole card is the handle ([data-drag-list], [data-drag-ref]): a mouse presses and
// pulls anywhere on it (SLOP px, so a click still opens it and a button on it still works), a finger holds it still for
// HOLD ms (a swipe scrolls), and the grip drags at once under either. The listeners are the document's own, once: a card
// drawn again by a poll between the press and the pull never loses the drag. A card that cannot move ([data-stay]) says
// why when it is pulled.
let live = null; // {list, rows, me, slots, y, y0, top0, over, held, rules, frame, timer, was}

const SETTLE = 200; // ms: board.css's .18s, and a frame over
const PAST = 10; // px a card may be pulled past its list's ends
const PULLED = 40; // px past an end that say he meant to take it out of its list
const EDGE = 64; // px from the lane's top or bottom where the list scrolls
const SPEED = 900; // px a second at the very edge

const SLOP = 5; // px a mouse moves before a press is a pull
const HOLD = 400; // ms a finger rests on a card before it lifts
const SWIPE = 10; // px a finger may tremble in that time

const still = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) { return false; } };
const px = n => Math.round(n * 100) / 100 + "px";

// every mark off, at once (the transitions go with the marks, so nothing slides back)
const clean = d => {
  if (!d) return;
  d.held = false; cancelAnimationFrame(d.frame); clearTimeout(d.timer);
  delete d.list.dataset.cardDrag;
  for (const v of ["--slot-top", "--slot-h"]) d.list.style.removeProperty(v);
  for (const r of d.rows) { delete r.dataset.card; r.style.removeProperty("--card-y"); }
  if (live === d) live = null;
};

// the list's scroller, and the part of it a card can be seen in (under the lane's sticky head)
const scrollerOf = el => {
  while (el && !(el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
  return el || document.scrollingElement;
};
const viewOf = el => {
  const r = el === document.scrollingElement ? {top: 0, bottom: innerHeight} : el.getBoundingClientRect(), head = el.querySelector(".lane-head");
  return {top: Math.max(r.top, 0, head ? head.getBoundingClientRect().bottom : 0), bottom: Math.min(r.bottom, innerHeight)};
};

const place = d => {
  const me = d.slots[d.me], last = d.slots[d.slots.length - 1], end = last.top + last.height;
  // the list's own top on screen: it moves when the lane scrolls, and the card stays under the finger
  const raw = me.top + (d.y - d.y0) - (d.list.getBoundingClientRect().top - d.top0);
  const top = Math.max(-PAST, Math.min(end - me.height + PAST, raw));
  d.past = raw < -PULLED ? -1 : raw > end - me.height + PULLED ? 1 : 0;
  d.rows[d.me].style.setProperty("--card-y", px(top - me.top));
  const over = d.rules.dropAt(d.slots)(d.me)(top);
  if (over !== d.over) {
    d.over = over;
    const {shifts, land} = d.rules.layout(d.slots)(d.me)(over);
    shifts.forEach((s, i) => { if (i !== d.me) d.rows[i].style.setProperty("--card-y", px(s)); });
    d.land = land;
    d.list.style.setProperty("--slot-top", px(me.top + land));
    d.list.style.setProperty("--slot-h", px(me.height));
  }
};

// while held: near the lane's top or bottom edge it scrolls by itself (a still finger too), faster nearer the edge, and
// only while the list goes on that way
const frame = (d, t) => {
  if (live !== d || !d.held) return;
  if (!d.rows[d.me].isConnected) return clean(d);
  const dt = Math.min(50, t - (d.was || t)); d.was = t;
  const el = d.scroller, v = viewOf(el), box = d.list.getBoundingClientRect(), edge = Math.min(EDGE, (v.bottom - v.top) / 4);
  const up = box.top < v.top + PAST ? Math.min(1, (v.top + edge - d.y) / edge) : 0;
  const down = box.bottom > v.bottom - PAST ? Math.min(1, (d.y - (v.bottom - edge)) / edge) : 0;
  const by = up > 0 ? -up : down > 0 ? down : 0;
  if (by) { d.part = (d.part || 0) + by * SPEED * dt / 1000; const whole = Math.trunc(d.part); d.part -= whole; if (whole) { el.scrollTop += whole; place(d); } } else d.part = 0;
  d.frame = requestAnimationFrame(n => frame(d, n));
};

// The row `me` of the rows a selector finds, pressed at client y `y0`, comes up. False when the page has no such row.
export const lift = rules => sel => me => y0 => () => {
  clean(live);
  const rows = [...document.querySelectorAll(sel)], row = rows[me];
  if (!row) return false;
  const list = row.parentElement, top0 = list.getBoundingClientRect().top;
  const slots = rows.map(r => { const b = r.getBoundingClientRect(); return {top: b.top - top0, height: b.height}; });
  const d = live = {list, rows, me, slots, y: press ? press.y : y0, y0, top0, over: -1, land: 0, held: true, rules, scroller: scrollerOf(list)};
  list.dataset.cardDrag = "on";
  row.dataset.card = "held";
  place(d);
  d.frame = requestAnimationFrame(t => frame(d, t));
  return true;
};
const moveTo = y => { if (live && live.held) { live.y = y; place(live); } };
// Let go: the card settles into the gap and stays there. Its spot, the ms it takes, and which end he pulled it past (-1, 0, 1).
export const settle = () => {
  const d = live;
  if (!d || !d.held) return {over: -1, ms: 0, past: 0};
  d.held = false; cancelAnimationFrame(d.frame);
  d.rows[d.me].dataset.card = "landing";
  d.rows[d.me].style.setProperty("--card-y", px(d.land));
  return {over: d.over, ms: still() ? 0 : SETTLE, past: d.past || 0};
};
// The list is drawn in its new order: every mark off in the same frame, so nothing on screen moves.
export const done = () => clean(live);
// Nothing was moved (let go on its own spot, cancelled, refused): every card slides back to where it was.
export const goBack = () => {
  const d = live;
  if (!d) return;
  d.held = false; cancelAnimationFrame(d.frame); clearTimeout(d.timer);
  d.rows[d.me].dataset.card = "landing";
  for (const r of d.rows) r.style.setProperty("--card-y", "0px");
  d.list.style.setProperty("--slot-top", px(d.slots[d.me].top));
  if (still()) clean(d); else d.timer = setTimeout(() => clean(d), SETTLE);
};
// Is a card held now (false once its lane has left the page)?
export const held = () => !!(live && live.held && live.rows[live.me].isConnected);

// The press now down: {id, touch, grip, row, stay, x0, y0, y, state: "down" | "lifted" | "over", timer}
let press = null, eat = false, watching = false;
export const pressing = () => !!(press && press.state === "lifted");
const letGo = () => { if (!press) return; clearTimeout(press.timer); delete press.row.dataset.cardPress; press = null; };
// Buttons, links and words keep their own click; these keep the press itself (typing, selecting a path, a move arrow).
const OWN = "input, textarea, select, .plan-askbox, .plan-worktree .v, .plan-move";

export const watch = lifted => ended => cancelled => stays => () => {
  if (watching || typeof document === "undefined") return;
  watching = true;
  const start = () => {
    clearTimeout(press.timer);
    if (press.stay) { press.state = "over"; stays(press.row.dataset.stay)(); return; }
    press.state = "lifted";
    try { press.row.setPointerCapture(press.id); } catch (_) { /* a pointer already gone */ }
    lifted(press.row.dataset.dragList)(press.row.dataset.dragRef)(press.y0)();
  };
  const stop = () => { const was = press.state; letGo(); if (was === "lifted") cancelled(); };
  const on = (type, f) => document.addEventListener(type, f, {capture: true, passive: true});
  on("pointerdown", e => {
    eat = false;
    if (press) { if (e.pointerId !== press.id || press.touch) { stop(); return; } letGo(); }
    if (e.button !== 0 || e.ctrlKey || !e.target.closest) return;
    const row = e.target.closest("[data-drag-list], [data-stay]");
    if (!row || e.target.closest(OWN)) return;
    const touch = e.pointerType === "touch", grip = !!e.target.closest(".plan-grip");
    press = {id: e.pointerId, touch, grip, row, stay: row.dataset.stay !== undefined, x0: e.clientX, y0: e.clientY, y: e.clientY, state: "down", timer: 0};
    if (grip) row.dataset.cardPress = "on";
    if (touch && !grip) press.timer = setTimeout(start, HOLD);
  });
  on("pointermove", e => {
    if (!press || e.pointerId !== press.id) return;
    press.y = e.clientY;
    if (press.state === "lifted") { if (!press.touch && e.buttons === 0) stop(); else moveTo(press.y); return; }
    if (press.state === "over") return;
    if (!press.touch && e.buttons === 0) { letGo(); return; }
    const far = Math.hypot(e.clientX - press.x0, e.clientY - press.y0);
    if (press.touch && !press.grip) { if (far > SWIPE) letGo(); } else if (far >= SLOP) start();
  });
  on("pointerup", e => {
    if (!press || e.pointerId !== press.id) return;
    const was = press.state, touch = press.touch;
    letGo();
    if (was === "down") return;
    // the browser's click after a drag is not his: it would open the card, or press the button he pulled it by
    eat = true; setTimeout(() => { eat = false; }, touch ? 700 : 60);
    if (was === "lifted") ended();
  });
  on("pointercancel", e => { if (press && e.pointerId === press.id) stop(); });
  document.addEventListener("click", e => { if (eat && e.detail > 0) { eat = false; e.preventDefault(); e.stopPropagation(); } }, true);
  // the browser's own drag of a link or a picture, and its long-press menu, would take the pointer away
  document.addEventListener("dragstart", e => { if (press) e.preventDefault(); }, true);
  document.addEventListener("contextmenu", e => { if (press && press.touch) e.preventDefault(); }, true);
};
// A card's own touchmove (Halogen adds it to the card, not passive): with the card held the finger moves it, not the page.
export const keepPage = none => e => { if (press && press.touch && press.state === "lifted" && e.cancelable) e.preventDefault(); return none; };
