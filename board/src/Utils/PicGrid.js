// Story #592: the Pictures grid's eyes (Component/ChatPictures.purs draws it): which small pictures are on screen or
// about to be, whether the end of the list is near, and the place he scrolled to, kept while the grid is off the page.
const log = () => document.getElementById("pics-log");
const tiles = l => l.querySelectorAll(".pic-tile[data-pic]");
let place = null; // {uid, off}: the first picture on screen and how far its top is under the list's

// The tiles from the first on screen to one screenful further on, then the screenful above; the ones in view first.
export function lookAt(boxes, top, bottom) {
  const h = bottom - top, seen = [], after = [], before = [];
  for (const b of boxes) {
    if (b.bottom < top - h) continue;
    if (b.top > bottom + h) break; // they go down the page in order
    (b.bottom <= top ? before : b.top >= bottom ? after : seen).push(b.uid);
  }
  return [...seen, ...after, ...before.reverse()];
}
export const look = () => {
  const l = log();
  if (!l || !l.clientHeight) return {ids: [], end: false};
  const r = l.getBoundingClientRect(), boxes = [];
  for (const t of tiles(l)) { const q = t.getBoundingClientRect(); boxes.push({uid: t.dataset.pic, top: q.top, bottom: q.bottom}); }
  const first = boxes.find(b => b.bottom > r.top + 1);
  place = first && l.scrollTop > 0 ? {uid: first.uid, off: first.top - r.top} : null;
  return {ids: lookAt(boxes, r.top, r.bottom), end: l.scrollHeight - l.scrollTop - l.clientHeight < 2 * l.clientHeight};
};
const tileOf = uid => document.getElementById("pic-tile-" + uid);
// the kept place on screen again (the grid drawn anew, or newer pictures came in above it)
export const restore = () => {
  const l = log(), t = place && tileOf(place.uid);
  if (!l || !t) return;
  const d = t.getBoundingClientRect().top - l.getBoundingClientRect().top - place.off;
  if (Math.abs(d) > 1) l.scrollTop += d;
};
export const top = () => { place = null; const l = log(); if (l) l.scrollTop = 0; };
// the picture he looked at last: on screen (no further than it takes), the focus on it
export const show = uid => () => {
  const l = log(), t = tileOf(uid);
  if (!l || !t) return;
  const q = t.getBoundingClientRect(), r = l.getBoundingClientRect(), head = 44; // the day's heading stays over the top
  if (q.top < r.top + head) l.scrollTop -= r.top + head - q.top;
  else if (q.bottom > r.bottom) l.scrollTop += q.bottom - r.bottom + 8;
  t.focus({preventScroll: true});
};
// the message in the middle of the chat's log
export const chatAt = () => {
  const l = document.querySelector(".chatlog:not(.starred-log)");
  if (!l || !l.clientHeight) return "";
  const r = l.getBoundingClientRect(), mid = (r.top + r.bottom) / 2;
  for (const b of l.querySelectorAll(".bubble[id]")) if (b.getBoundingClientRect().bottom >= mid) return b.id;
  return "";
};
let marked = null, unmark = 0;
export const land = id => () => {
  const b = document.getElementById(id), l = b && b.closest(".chatlog"); if (!l) return;
  const q = b.getBoundingClientRect(), r = l.getBoundingClientRect();
  l.scrollTop += q.top - r.top - Math.max(12, (r.height - q.height) / 2);
  mark(id)();
};
// to-do #4293: where a message is: "on" (all of it on screen), "off" (not), "" (not drawn)
export const seen = id => () => {
  const b = document.getElementById(id), l = b && b.closest(".chatlog"); if (!l) return "";
  const q = b.getBoundingClientRect(), r = l.getBoundingClientRect();
  return q.top >= r.top - 1 && q.bottom <= r.bottom + 1 ? "on" : "off";
};
export const mark = id => () => {
  const b = document.getElementById(id); if (!b) return;
  if (marked) marked.classList.remove("landed");
  clearTimeout(unmark); marked = b; b.classList.add("landed");
  const off = () => { // to-do #3877: marked for as long as the way back is over it
    if (b.isConnected && document.querySelector(".pics-back")) { unmark = setTimeout(off, 1000); return; }
    b.classList.remove("landed"); marked = null;
  };
  unmark = setTimeout(off, 6000);
};
