// To-do #2299: the full-screen picture viewer's hands (Component/PicViewer.purs draws it). As iMessage: a tap on a
// chat picture opens it over the chat; pinch or double-tap zooms, a drag pans the zoomed picture, a swipe down (or
// Close, or Escape) closes it. Save hands over the picture's own bytes: the app's share sheet (Save Image, AirDrop), a
// phone browser's share sheet, else a download with the picture's own name and type.
// The gestures are one listener set on the document (installed once), so the viewer's elements need no wiring: they
// act on `.pic-viewer-stage` and the picture shown in it, and keep their state on the img (a new picture starts at 1x).
// To-do #3253: the pictures of one message lie side by side on `.pic-viewer-track`, which stands at `--at` (which one is
// shown) and `--drag` (how far a finger has pulled it): a sideways swipe pulls it along, and let go it moves on to the
// next picture or springs back. One picture alone has no sideways swipe at all.
// To-do #3412: made for looking at one part of a big picture, then another. What lies under the fingers stays under them;
// two fingers carry the picture as they pinch; on a trackpad a pinch zooms (Chrome: ctrl + wheel, Safari: its gesture
// events) and two fingers sliding move the zoomed picture; the buttons (.pic-viewer-zoom) and the keys + - 0 and arrows
// do the same. A zoomed picture never goes on to the next one or closes under a finger: whole first, then swipe.
const VIEWER = ".pic-viewer", STAGE = ".pic-viewer-stage";
const LEAST_MAX = 5, DOT = 8, DOUBLE = 2.5, STEP = 1.6, SWIPE = 110;
const GAP = 24;      // between two pictures on the track (board.css .pic-viewer-track)
const SLIDE_MS = 260; // board.css .pic-viewer-track.sliding

// Pure: what one touch does, decided once, as soon as it has moved 8 px, and kept until the finger lifts (a slanted swipe
// never does two things): "page" (sideways, to the next picture or the one before), "close" (down), "pan" (a zoomed
// picture, always), or "" while it is too short to tell.
export const way = ({dx, dy, many, zoomed}) => {
  if (Math.hypot(dx, dy) <= 8) return "";
  if (zoomed) return "pan";
  return many && Math.abs(dx) > Math.abs(dy) ? "page" : "close";
};
// ---- Pure: the zoom's arithmetic. A view {s, x, y}: s times the whole picture, its middle x, y px from the stage's middle.
// A box {w, h, nw}: the whole picture as it is fitted to the stage, and how many dots it is wide. Points are px from the
// stage's middle.
// The largest zoom: one dot of the picture DOT px wide (a sprite on a big sheet fills the screen), never under 5 times.
export const largest = ({w, nw}) => Math.max(LEAST_MAX, w > 0 ? DOT * nw / w : 0);
// How far a zoomed picture goes: until its edge stands where it stood on the whole picture. Just enough to bring any part in
// without more dark than there was, and the one rule under which zooming in never has to let go of the point under the
// fingers (that point lies on the picture, so its edges only ever move outwards from it).
const held = ({s, x, y}, {w, h}) => {
  const mx = w * (s - 1) / 2, my = h * (s - 1) / 2;
  return {s, x: Math.max(-mx, Math.min(mx, x)) + 0, y: Math.max(-my, Math.min(my, y)) + 0};
};
export const panned = (v, dx, dy, box) => held({s: v.s, x: v.x + dx, y: v.y + dy}, box);
// k times larger, the picture's point that lay under `from` brought under `to` (two fingers' middle, before and now)
export const pinched = (v, from, to, k, box) => {
  const s = Math.max(1, Math.min(largest(box), v.s * k)), r = s / v.s;
  return held({s, x: to.x - (from.x - v.x) * r, y: to.y - (from.y - v.y) * r}, box);
};
// A pinch ends at s, having begun at s0: does he mean the whole picture? On the way out a little above it is the same to the
// eye, but would not turn to the next picture (UI review); on the way in only a brush of the fingers is.
export const wholeEnough = (s, s0) => s < (s < s0 ? 1.35 : 1.1);
// Is it drawn (pixel art, a screen) or a photo? In a drawing most dots are the very colour of the dot beside them; in a
// photo hardly any are (measured: sheets and screens 0.8 and up, a map of single dots 0.4, photos and JPEGs under 0.3).
// data: RGBA rows of `w` dots.
export const drawn = (data, w) => {
  let same = 0, all = 0;
  for (let i = 4; i < data.length; i += 4) {
    if ((i / 4) % w === 0) continue;
    all++;
    if (data[i] === data[i - 4] && data[i + 1] === data[i - 3] && data[i + 2] === data[i - 2]) same++;
  }
  return all > 0 && same / all > 0.35;
};
// Pure: the picture a sideways swipe lands on. offset: where the track is, px from its rest; dx: how far the finger went;
// v: its speed at the end, px a ms; w: a picture's width. A flick, or more than a third of the way, moves on by one.
export const landing = ({offset, dx, v, w, at, n}) => {
  const flick = Math.abs(v) > 0.3 && Math.abs(dx) > 16 && v * dx > 0;
  const d = flick ? (v < 0 ? 1 : -1) : Math.abs(offset) > w / 3 && v * offset > -0.3 * Math.abs(offset) ? (offset < 0 ? 1 : -1) : 0;
  return Math.max(0, Math.min(n - 1, at + d));
};
// Pure: how far the track follows a finger `offset` px along: all the way, and only a little past the first and the last.
export const give = (offset, w, at, n) => {
  const past = offset > 0 ? at === 0 : at === n - 1;
  if (!past) return offset;
  const a = Math.abs(offset);
  return Math.sign(offset) * (w * 0.55 * a) / (w + 0.55 * a) * 0.5;
};
const st = new WeakMap(); // img -> {src, s, x, y}
const touchy = () => { try { return globalThis.matchMedia("(pointer: coarse)").matches; } catch (_) { return false; } };

const stateOf = img => {
  let v = st.get(img);
  if (!v || v.src !== img.currentSrc + "|" + img.getAttribute("src")) { v = {src: img.currentSrc + "|" + img.getAttribute("src"), s: 1, x: 0, y: 0}; st.set(img, v); }
  return v;
};
const boxOf = img => ({w: img.offsetWidth, h: img.offsetHeight, nw: img.naturalWidth});
// a place on the screen, from the stage's middle (the stage never moves, whatever the picture is doing)
const fromMiddle = (stage, cx, cy) => { const r = stage.getBoundingClientRect(); return {x: cx - r.left - r.width / 2, y: cy - r.top - r.height / 2}; };
const curImg = root => (root || document).querySelector(".pic-viewer-slide.cur .pic-viewer-img");
// The rule for an enlarged picture: a drawn one has hard dots, a photo is smoothed. Looked at once, in five small patches.
const kinds = new WeakMap();
const isDrawn = img => {
  const src = img.getAttribute("src"), had = kinds.get(img);
  if (had && had.src === src) return had.drawn;
  let is = false;
  try {
    const n = 48, c = document.createElement("canvas"), W = img.naturalWidth, H = img.naturalHeight;
    c.width = n; c.height = n * 5;
    const x = c.getContext("2d");
    [[.5, .5], [.25, .25], [.75, .25], [.25, .75], [.75, .75]].forEach(([fx, fy], i) => {
      const w = Math.min(n, W), h = Math.min(n, H);
      x.drawImage(img, Math.round((W - w) * fx), Math.round((H - h) * fy), w, h, 0, i * n, w, h);
    });
    is = drawn(x.getImageData(0, 0, Math.min(n, W), n * 5).data, Math.min(n, W));
  } catch (_) { /* not readable: smooth */ }
  kinds.set(img, {src, drawn: is});
  return is;
};
const draw = (img, v, dy = 0, animate = false) => {
  const box = boxOf(img);
  img.style.transition = animate ? "transform .18s ease-out" : "none";
  img.style.transform = `translate(${v.x}px, ${v.y + dy}px) scale(${v.s})`;
  img.classList.toggle("zoomed", v.s > 1); // the cursor says a double-click zooms out and a drag pans
  img.classList.toggle("dots", v.s > 1 && box.w * v.s * (globalThis.devicePixelRatio || 1) > box.nw && isDrawn(img)); // past its own size on this screen
  const back = img.closest(VIEWER);
  if (back) back.style.setProperty("--pic-viewer-fade", String(Math.max(0.35, 1 - Math.abs(dy) / 400)));
  tellButtons(img, v);
};
// minus and Whole picture are grey while it is whole, plus at the largest (aria-disabled: the focus stays where it is)
const tellButtons = (img, v) => {
  const off = {out: v.s <= 1, whole: v.s <= 1, in: v.s >= largest(boxOf(img)) - 0.001};
  for (const b of document.querySelectorAll("[data-pic-zoom]")) b.setAttribute("aria-disabled", String(!!off[b.dataset.picZoom]));
};
const set = (img, next, animate = false) => { const v = stateOf(img); v.s = next.s; v.x = next.x; v.y = next.y; v.w = img.offsetWidth; draw(img, v, 0, animate); };
const WHOLE = {s: 1, x: 0, y: 0};
// what the buttons and the keys do: in, out (about the middle of what he sees), whole
const act = what => {
  const img = curImg();
  if (!img) return;
  glideStop();
  const v = stateOf(img), mid = {x: 0, y: 0};
  let next = what === "whole" ? WHOLE : pinched(v, mid, mid, what === "in" ? STEP : 1 / STEP, boxOf(img));
  if (next.s < 1.05) next = WHOLE;
  set(img, next, true);
  const said = document.querySelector(".pic-viewer-zoom-said"); // for a screen reader
  if (said) said.textContent = next.s > 1 ? "Zoomed " + Math.round(next.s * 10) / 10 + " times" : "Whole picture";
};
// A key in the viewer: true when it was used here. An arrow moves the zoomed picture (a fifth of the screen); on the whole
// one it is not ours, and the board goes to the next picture.
export const key = k => () => {
  const what = {"+": "in", "=": "in", "-": "out", "_": "out", "0": "whole"}[k];
  if (what) { act(what); return true; }
  const to = {ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1]}[k], img = to && curImg();
  if (!img || stateOf(img).s <= 1) return false;
  const stage = img.closest(STAGE);
  glideStop();
  set(img, panned(stateOf(img), to[0] * stage.clientWidth / 5, to[1] * stage.clientHeight / 5, boxOf(img)), true);
  return true;
};
// A finger that lets go while it still moves: the picture runs on a little and slows down (vx, vy: px a ms).
let gliding = 0;
const glideStop = () => { if (gliding) cancelAnimationFrame(gliding); gliding = 0; };
const glide = (img, vx, vy) => {
  glideStop();
  if (Math.hypot(vx, vy) < 0.1 || globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let last = performance.now();
  const step = now => {
    const dt = Math.min(40, Math.max(0, now - last)); last = now;
    if (!img.isConnected) { gliding = 0; return; }
    set(img, panned(stateOf(img), vx * dt, vy * dt, boxOf(img)));
    const slow = Math.exp(-dt / 160); vx *= slow; vy *= slow;
    gliding = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0;
  };
  gliding = requestAnimationFrame(step);
};

const trackOf = stage => stage && stage.querySelector(".pic-viewer-track");
const atOf = track => +track.style.getPropertyValue("--at") || 0;
let tidyTimer = null;
const put = (track, at, drag, slide) => {
  track.classList.toggle("sliding", slide);
  track.style.setProperty("--at", String(at));
  track.style.setProperty("--drag", drag.toFixed(1) + "px");
  if (!slide) return;
  clearTimeout(tidyTimer);
  tidyTimer = setTimeout(() => { track.classList.remove("sliding"); tidy(track); }, SLIDE_MS + 40);
};
// a picture left behind zoomed is whole again when he comes back; the ones beside this one are decoded ahead
const tidy = track => {
  for (const img of track.querySelectorAll(".pic-viewer-slide:not(.cur) .pic-viewer-img")) {
    if (st.has(img)) { st.delete(img); img.style.transition = "none"; img.style.transform = ""; img.classList.remove("zoomed", "dots"); }
    if (img.decode) img.decode().catch(() => {});
  }
};
const closeViewer = () => { const b = document.getElementById("pic-viewer-close"); if (b) b.click(); };

let installed = false, bySwipe = false;
export const install = () => {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const pts = new Map();
  let g = null, lastTap = null;
  const imgIn = (t, where = STAGE) => { const s = t && t.closest && t.closest(where); return s ? {stage: s.closest(VIEWER).querySelector(STAGE), img: curImg(s)} : null; };
  // two fingers: from here on the picture follows both (again whenever one comes or goes)
  const pair = stage => { const [a, b] = [...pts.values()]; return {mid: fromMiddle(stage, (a.x + b.x) / 2, (a.y + b.y) / 2), d: Math.hypot(a.x - b.x, a.y - b.y) || 1}; };
  const pinch = h => {
    const v = stateOf(h.img);
    // caught in the middle of a double tap's zoom: from where it is seen
    if (h.img.getAnimations && h.img.getAnimations().length) { const m = new DOMMatrix(getComputedStyle(h.img).transform); set(h.img, {s: m.a, x: m.e, y: m.f}); }
    return {stage: h.stage, img: h.img, pinch: true, v0: {...v}, from: pair(h.stage), moved: true};
  };
  // a new touch: the track stands still where it is, also halfway through a slide (drag0)
  const start = (h, e) => {
    const track = trackOf(h.stage), at = atOf(track), n = track.children.length;
    let drag0 = 0;
    if (track.classList.contains("sliding")) {
      drag0 = new DOMMatrix(getComputedStyle(track).transform).m41 + at * (h.stage.clientWidth + GAP);
      clearTimeout(tidyTimer);
      put(track, at, drag0, false);
      tidy(track);
    }
    return {stage: h.stage, img: h.img, track, at, n, drag0, mode: "", pinch: false, moved: false, x0: e.clientX, y0: e.clientY, trail: [{t: e.timeStamp, x: e.clientX, y: e.clientY}], onImg: !!h.img && e.target === h.img, again: e.target.closest(".pic-again")};
  };
  const rest = c => { if (c.track && (c.drag0 || c.mode === "page")) { put(c.track, c.at, 0, true); c.drag0 = 0; } };
  const trailed = (c, e) => { c.trail.push({t: e.timeStamp, x: e.clientX, y: e.clientY}); if (c.trail.length > 40) c.trail.shift(); };
  // the finger's speed over its last 100 ms (0 when it stood still before it lifted), px a ms
  const speed = (c, e, axis = "x") => {
    const from = c.trail.find(p => e.timeStamp - p.t <= 100), last = c.trail[c.trail.length - 1];
    return from && last.t > from.t && e.timeStamp - last.t < 60 ? (last[axis] - from[axis]) / (last.t - from.t) : 0;
  };
  document.addEventListener("pointerdown", e => {
    const h = imgIn(e.target, VIEWER), onStage = !!imgIn(e.target);
    if (!h) return;
    if (e.isPrimary) { pts.clear(); g = null; } // the first finger: one whose lift was never told is not a second one
    if (!onStage && pts.size === 0 && e.pointerType === "mouse") return;
    glideStop();
    pts.set(e.pointerId, {x: e.clientX, y: e.clientY}); // a finger of a pinch may stand beside the picture, on the bar too
    if (onStage) try { h.stage.setPointerCapture(e.pointerId); } catch (_) { /* fine */ }
    if (pts.size === 1) { if (onStage) g = start(h, e); }
    else if (pts.size === 2 && h.img) {
      if (g) rest(g);
      lastTap = null;
      g = pinch(h);
    }
  });
  document.addEventListener("pointermove", e => {
    if (!g || !pts.has(e.pointerId)) return;
    pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
    const v = g.img && stateOf(g.img);
    if (g.pinch && pts.size >= 2) {
      const now = pair(g.stage);
      set(g.img, pinched(g.v0, g.from.mid, now.mid, now.d / g.from.d, boxOf(g.img)));
    } else if (!g.pinch) {
      const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
      if (!g.mode) {
        g.mode = way({dx, dy, many: g.n > 1, zoomed: !!v && v.s > 1});
        if (!g.mode) return;
        g.moved = true;
        lastTap = null;
        if (g.mode !== "page") rest(g);
        if (g.mode === "pan") { g.px = e.clientX; g.py = e.clientY; g.lx = dx; g.ly = dy; } // from here: no jump over the first 8 px
      }
      if (g.mode === "page") {
        trailed(g, e);
        put(g.track, g.at, give(g.drag0 + dx, g.stage.clientWidth, g.at, g.n), false);
        return;
      }
      if (!v) return;
      if (g.mode === "pan") {
        trailed(g, e);
        // (those first 8 px come back over the next few, so the dot he took is under his finger again)
        const mx = e.clientX - g.px, my = e.clientY - g.py, part = Math.min(1, Math.hypot(mx, my) / 24), lx = (g.lx || 0) * part, ly = (g.ly || 0) * part;
        g.lx = (g.lx || 0) - lx; g.ly = (g.ly || 0) - ly;
        set(g.img, panned(v, mx + lx, my + ly, boxOf(g.img)));
        g.px = e.clientX; g.py = e.clientY;
      } else if (g.mode === "close") { g.swipe = dy; draw(g.img, v, Math.max(0, dy)); }
    }
  });
  const up = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!g) return;
    const cur = g;
    if (cur.pinch && pts.size >= 2) { g = pinch(cur); return; } // one of three lifted
    if (cur.pinch) settle(cur.img, cur.v0.s);
    if (pts.size > 0) { // one finger of a pinch lifted: the other pans from here, or does nothing more to a whole picture
      if (cur.pinch) { const [p] = [...pts.values()]; g = {stage: cur.stage, img: cur.img, pinch: false, mode: stateOf(cur.img).s > 1 ? "pan" : "none", x0: p.x, y0: p.y, px: p.x, py: p.y, trail: [], after: true, moved: true}; }
      return;
    }
    g = null;
    if (cur.mode === "page") {
      const dx = e.clientX - cur.x0;
      const to = e.type !== "pointerup" ? cur.at : landing({offset: cur.drag0 + dx, dx, v: speed(cur, e), w: cur.stage.clientWidth, at: cur.at, n: cur.n});
      const b = to !== cur.at && document.getElementById(to > cur.at ? "pic-viewer-next" : "pic-viewer-prev");
      if (b) { bySwipe = true; b.click(); bySwipe = false; } else rest(cur); // the board moves on (Component/Board.purs), and `moved` slides the track there
      return;
    }
    if (!cur.moved) rest(cur); // a tap that stopped a slide lets it end
    if (!cur.img) {
      // to-do #3784: "Tap to load it again" (the stage holds the finger, so the button itself hears no click)
      if (!cur.moved && e.type === "pointerup") { if (cur.again) cur.again.click(); else closeViewer(); }
      return;
    }
    const v = stateOf(cur.img);
    if (cur.mode === "pan") {
      // (after a pinch the last finger lifts a moment later: that is no throw)
      if (e.type === "pointerup" && e.pointerType !== "mouse" && !(cur.after && Math.hypot(e.clientX - cur.x0, e.clientY - cur.y0) < 24)) glide(cur.img, speed(cur, e), speed(cur, e, "y"));
      return;
    }
    if (cur.mode === "close" && v.s <= 1) {
      if (e.type === "pointerup" && (cur.swipe || 0) > SWIPE) { closeViewer(); return; }
      draw(cur.img, v, 0, true); return;
    }
    if (cur.moved || e.type !== "pointerup") return;
    // a tap: two close together zoom in at the tap (or back out); one alone on the dark around the picture closes
    const now = Date.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      lastTap = null;
      const p = fromMiddle(cur.stage, e.clientX, e.clientY);
      set(cur.img, v.s > 1 ? WHOLE : pinched(v, p, p, DOUBLE, boxOf(cur.img)), true);
      return;
    }
    lastTap = {t: now, x: e.clientX, y: e.clientY};
    if (!cur.onImg && v.s <= 1) setTimeout(() => { if (lastTap && lastTap.t === now) { lastTap = null; closeViewer(); } }, 330);
  };
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", up);
  const settle = (img, s0) => { const v = stateOf(img); if (v.s > 1 && wholeEnough(v.s, s0)) set(img, WHOLE, true); };
  const zoomBy = (h, k, cx, cy) => { const p = fromMiddle(h.stage, cx, cy); glideStop(); set(h.img, pinched(stateOf(h.img), p, p, k, boxOf(h.img))); };
  // a trackpad pinch in Chrome (ctrl + wheel) zooms at the pointer; two fingers sliding (or a wheel) move the zoomed picture;
  // over the whole one they stay here (the chat behind never scrolls)
  let still = null; // (such a pinch has no end of its own: it is over when it has been still for a moment)
  const settleSoon = (img, out) => { clearTimeout(still); if (out) still = setTimeout(() => { if (img.isConnected && pts.size === 0) settle(img, Infinity); }, 250); };
  document.addEventListener("wheel", e => {
    const h = imgIn(e.target, VIEWER);
    if (!h) return;
    e.preventDefault();
    if (!h.img) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? h.stage.clientHeight : 1;
    if (e.ctrlKey) zoomBy(h, Math.exp(Math.max(-0.25, Math.min(0.25, -e.deltaY * unit / 100))), e.clientX, e.clientY), settleSoon(h.img, e.deltaY > 0); // a step at most 1.28x (UI review)
    else if (stateOf(h.img).s > 1) { glideStop(); set(h.img, panned(stateOf(h.img), -e.deltaX * unit, -e.deltaY * unit, boxOf(h.img))); }
  }, {passive: false});
  // a trackpad pinch in Safari: its own events (scale: since the pinch began). An iPad sends them too, beside the fingers
  // themselves: there they are only kept from zooming the page
  let was = 1, s0 = 1;
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) document.addEventListener(type, e => {
    const h = imgIn(e.target, VIEWER);
    if (!h) return;
    e.preventDefault();
    if (type === "gesturestart") { was = 1; s0 = h.img ? stateOf(h.img).s : 1; }
    if (!h.img || pts.size > 0 || !(e.scale > 0)) return;
    if (type === "gesturechange") { zoomBy(h, e.scale / was, e.clientX, e.clientY); was = e.scale; }
    if (type === "gestureend") settle(h.img, s0);
  }, {passive: false});
  document.addEventListener("click", e => {
    const b = e.target && e.target.closest && e.target.closest("[data-pic-zoom]");
    if (b && b.getAttribute("aria-disabled") !== "true") act(b.dataset.picZoom);
  });
  // the window turned or changed its size: the same part stays in view
  globalThis.addEventListener("resize", () => {
    const img = curImg();
    if (!img || !st.has(img)) return;
    const v = stateOf(img), k = v.w > 0 ? img.offsetWidth / v.w : 1;
    glideStop();
    set(img, held({s: Math.min(v.s, largest(boxOf(img))), x: v.x * k, y: v.y * k}, boxOf(img)));
  });
};

// The focus: Close on open (a keyboard and VoiceOver land in the viewer), and back where it was on close.
// at: which picture it opens on (the track stands there at once).
let before = null;
const stand = (at, slide) => { glideStop(); const img = curImg(); if (img) tellButtons(img, stateOf(img)); const t = trackOf(document.querySelector(STAGE)); if (t) { put(t, at, 0, slide); if (!slide) tidy(t); } };
export const opened = at => () => {
  stand(at, false);
  try { before = document.activeElement; } catch (_) { before = null; }
  const go = () => { const b = document.getElementById("pic-viewer-close"); if (b) b.focus({preventScroll: true}); };
  (globalThis.requestAnimationFrame || setTimeout)(go);
};
// to-do #3253: the board shows another picture of the set: the track slides there. A side button that is gone (the first or
// the last picture) hands its focus to the viewer itself, so a keyboard never falls out of it and one Enter too many does
// nothing (UI review: on the other button it went back). A finger has no focus to keep.
export const moved = at => () => {
  stand(at, true);
  const box = document.getElementById("pic-viewer"), a = document.activeElement;
  if (bySwipe || !box || (a && box.contains(a))) return;
  box.focus({preventScroll: true});
};
export const closed = () => {
  const b = before; before = null;
  try { if (b && b.isConnected && typeof b.focus === "function") b.focus({preventScroll: true}); } catch (_) { /* gone */ }
};

// ---- Save. A picture's file name: his own pictures are named already (2026-12-23T10-11-12-345Z.png); Claude's
// (img_…) get the extension of their type.
const EXT = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/heic": "heic"};
export const sniff = b => {
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return "image/png";
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xD8) return "image/jpeg";
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return "";
};
export const fileName = (id, type) => {
  if (/\.(png|jpe?g|gif|webp|heic)$/i.test(id)) return id;
  return id + "." + (EXT[type] || "png");
};
const typeOfName = n => /\.png$/i.test(n) ? "image/png" : /\.jpe?g$/i.test(n) ? "image/jpeg" : /\.gif$/i.test(n) ? "image/gif" : /\.webp$/i.test(n) ? "image/webp" : "";

const b64 = async blob => {
  const b = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
};
const inApp = () => { try { return location.protocol === "nr-board:" && !!(globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.nrNative); } catch (_) { return false; } };

// env: {blobOf, native, share, download} (tests give their own). → "shared" | "downloaded" | "cancelled" | "failed"
export function liveEnv() {
  return {
    blobOf: url => { const m = globalThis.__nrPicBlobs; return (m && m.get(url)) || null; },
    native: inApp() && globalThis.nrNativeFeatures && globalThis.nrNativeFeatures.sharePicture === true ? (name, blob) => new Promise(resolve => {
      const on = e => { const d = e && e.detail; if (d && d.kind === "sharePicture") { globalThis.removeEventListener("nr-native", on); resolve(d.ok === true ? "shared" : "cancelled"); } };
      globalThis.addEventListener("nr-native", on);
      b64(blob).then(base64 => globalThis.webkit.messageHandlers.nrNative.postMessage({v: 1, op: "sharePicture", name, base64}))
        .catch(() => { globalThis.removeEventListener("nr-native", on); resolve("failed"); });
    }) : null,
    // a phone or tablet browser (and an app too old to share pictures itself): the system's share sheet
    share: (() => {
      try {
        const n = globalThis.navigator;
        if (!touchy() || !n || typeof n.share !== "function" || typeof n.canShare !== "function" || typeof File !== "function") return null;
        return async (name, blob) => {
          const file = new File([blob], name, {type: blob.type});
          if (!n.canShare({files: [file]})) return "unsupported";
          await n.share({files: [file]});
          return "shared";
        };
      } catch (_) { return null; }
    })(),
    download: (name, url) => {
      const a = document.createElement("a");
      a.href = url; a.download = name; a.style.display = "none";
      document.body.appendChild(a); a.click(); a.remove();
      return "downloaded";
    },
  };
}
export async function save(url, id, env = liveEnv()) {
  let blob = env.blobOf(url);
  if (!blob) return "failed";
  const type = blob.type && blob.type.startsWith("image/") ? blob.type : (sniff(new Uint8Array(await blob.slice(0, 16).arrayBuffer())) || typeOfName(id));
  if (type && blob.type !== type) blob = new Blob([blob], {type});
  const name = fileName(id, type);
  if (env.native) return env.native(name, blob);
  if (env.share) {
    try { const r = await env.share(name, blob); if (r !== "unsupported") return r; }
    catch (e) { if (e && e.name === "AbortError") return "cancelled"; /* refused: download it instead */ }
  }
  try {
    // the download keeps the right type: a blob of its own when the type had to be found
    if (blob !== env.blobOf(url)) { const u = URL.createObjectURL(blob); const r = env.download(name, u); const t = setTimeout(() => URL.revokeObjectURL(u), 60000); if (t && t.unref) t.unref(); return r; }
    return env.download(name, url);
  } catch (_) { return "failed"; }
}

// ---- PureScript (Utils.PicViewer)
export const saveImpl = url => id => (onError, onSuccess) => {
  save(url, id).then(onSuccess, () => onSuccess("failed"));
  return (e, onCErr, onCOk) => { onCOk(); };
};
