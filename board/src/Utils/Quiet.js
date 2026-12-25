// Story #512: a floating line that never lies over a button (Utils/Quiet.purs).
const EDGE = 16, GAP = 4, STEP = 8;
const TALL = 8.2; // em
const WIDE = 12; // round a line with buttons of its own: none of them right beside a row's Stop
const PRESS = "a[href], button, input, select, textarea, label, summary, message-box, [contenteditable='true'], [role='button'], [role='tab'], [role='link'], [tabindex='0'], .shot-said";
const over = (r, x, y, w, h) => {
  const a = Math.min(r.x + r.w, x + w) - Math.max(r.x, x), b = Math.min(r.y + r.h, y + h) - Math.max(r.y, y);
  return a > 0 && b > 0 ? a * b : 0;
};
const covered = (boxes, x, y, w, h, gap) => boxes.reduce((n, r) => n + over(r, x - gap, y - gap, w + 2 * gap, h + 2 * gap), 0);

export const quietSpot = ({boxes, size: {w, h}, screen, gap = GAP}) => {
  const mid = (screen.w - w) / 2, xs = [mid];
  for (let d = STEP; mid - d >= EDGE; d += STEP) xs.push(mid - d, mid + d);
  let best = null;
  for (let y = screen.h - EDGE - h; y >= EDGE; y -= STEP) for (const x of xs) {
    const n = covered(boxes, x, y, w, h, gap);
    if (n === 0) return {x, y, free: true};
    if (best === null || n < best.n) best = {x, y, n};
  }
  return best ? {x: best.x, y: best.y, free: false} : {x: Math.max(0, mid), y: Math.max(0, screen.h - EDGE - h), free: false};
};

// The boxes of what can be pressed and seen now: not what a sheet or a bar covers, nor the line itself.
const pressable = (line, screen) => {
  const out = [];
  for (const el of document.querySelectorAll(PRESS)) {
    if (line.contains(el)) continue;
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left), y = Math.max(0, r.top), w = Math.min(screen.w, r.right) - x, h = Math.min(screen.h, r.bottom) - y;
    if (w <= 0 || h <= 0) continue;
    const seen = [[.5, .5], [.5, .1], [.5, .9], [.1, .5], [.9, .5]].some(([a, b]) => { const t = document.elementFromPoint(x + w * a, y + h * b); return t && (el.contains(t) || t.contains(el)); });
    if (seen) out.push({x, y, w, h});
  }
  return out;
};

export const placeQuiet = id => () => requestAnimationFrame(() => {
  const el = document.getElementById(id);
  if (!el) return;
  const own = id === "capture-line", gap = own ? WIDE : GAP;
  if (el.quietPut) return el.quietPut(); // the same line with new words
  const put = el.quietPut = () => {
    const screen = {w: document.documentElement.clientWidth, h: window.innerHeight};
    el.style.pointerEvents = "none"; // looked through, for elementFromPoint
    const boxes = pressable(el, screen), r = el.getBoundingClientRect();
    el.style.pointerEvents = "";
    // the screenshot's line grows by its two buttons when it cannot be sent: room for them is kept over it from the
    // start, so it stays in one place from "Sending" to "Sent"
    const h = own ? Math.max(r.height, TALL * parseFloat(getComputedStyle(el).fontSize)) : r.height, top = r.bottom - h;
    const inside = r.left >= 0 && r.top >= 0 && r.right <= screen.w && r.bottom <= screen.h;
    if (el.style.visibility === "visible" && inside && (covered(boxes, r.left, top, r.width, h, gap) === 0 || (el.quietTight && covered(boxes, r.left, r.top, r.width, r.height, GAP) === 0))) return; // still clear: it stays put
    // off every button first; a full screen may cost it its one place, then its wider room
    let at = null;
    for (const [high, room] of [[h, gap], [r.height, gap], [r.height, GAP]]) {
      at = {...quietSpot({boxes, size: {w: r.width, h: high}, screen, gap: room}), high};
      if (at.free) break;
    }
    el.quietTight = at.high !== h || !at.free; // it could not have all its room: a smaller clear place is good enough to stay
    el.style.left = at.x + "px"; el.style.visibility = "visible";
    if (own) { el.style.top = "auto"; el.style.bottom = screen.h - at.y - at.high + "px"; } // it grows upwards
    else el.style.top = at.y + "px";
  };
  let wait = 0;
  const soon = () => { clearTimeout(wait); wait = setTimeout(check, 100); };
  const check = () => {
    if (el.isConnected) return put();
    clearInterval(every); clearTimeout(wait);
    document.removeEventListener("scroll", soon, true); window.removeEventListener("resize", soon);
  };
  const every = setInterval(check, 500); // a redraw under it
  document.addEventListener("scroll", soon, {capture: true, passive: true}); window.addEventListener("resize", soon);
  put();
});
