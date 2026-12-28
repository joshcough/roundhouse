// To-do #3784: a picture that did not load is asked for again when it is scrolled into view. Its place carries
// data-pic-hold (Component/View.purs picHold, the Pictures tab's tiles); a place that was off the screen at one look and
// is on it at the next has come into view. One listener for every list, at most a look each EVERY ms while one scrolls.
const EVERY = 200;

// boxes: [{key, top, bottom}]; before: key -> was it on screen. Answers the keys that came in, and what is known now.
export function cameIn(boxes, before, height) {
  const now = new Map();
  for (const b of boxes) now.set(b.key, now.get(b.key) === true || (b.bottom > 0 && b.top < height));
  return {keys: [...now].filter(([k, on]) => on && before.get(k) === false).map(([k]) => k), now};
}
export const watch = fire => () => {
  if (typeof document === "undefined") return;
  let known = new Map(), timer = null, again = false;
  const look = () => {
    const boxes = [];
    for (const e of document.querySelectorAll("[data-pic-hold]")) { const q = e.getBoundingClientRect(); if (q.width) boxes.push({key: e.dataset.picHold, top: q.top, bottom: q.bottom}); }
    const r = cameIn(boxes, known, innerHeight);
    known = r.now;
    if (r.keys.length) fire(r.keys)();
  };
  const next = () => { timer = again ? setTimeout(next, EVERY) : null; if (again) { again = false; look(); } };
  document.addEventListener("scroll", () => { if (timer) { again = true; return; } look(); timer = setTimeout(next, EVERY); }, {capture: true, passive: true});
};
