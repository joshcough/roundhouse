// To-do #2299: the full-screen picture viewer's hands (Component/PicViewer.purs draws it). As iMessage: a tap on a
// chat picture opens it over the chat; pinch or double-tap zooms, a drag pans the zoomed picture, a swipe down (or
// Close, or Escape) closes it. Save hands over the picture's own bytes: the app's share sheet (Save Image, AirDrop), a
// phone browser's share sheet, else a download with the picture's own name and type.
// The gestures are one listener set on the document (installed once), so the viewer's elements need no wiring: they
// act on `.pic-viewer-stage` and its `.pic-viewer-img`, and keep their state on the img (a new picture starts at 1x).
const STAGE = ".pic-viewer-stage";
const MAX = 5, DOUBLE = 2.5, SWIPE = 110;
const st = new WeakMap(); // img -> {src, s, x, y}
const touchy = () => { try { return globalThis.matchMedia("(pointer: coarse)").matches; } catch (_) { return false; } };

const stateOf = img => {
  let v = st.get(img);
  if (!v || v.src !== img.currentSrc + "|" + img.getAttribute("src")) { v = {src: img.currentSrc + "|" + img.getAttribute("src"), s: 1, x: 0, y: 0}; st.set(img, v); }
  return v;
};
// a zoomed picture pans only as far as it is bigger than the stage (UI review: never black past its edge)
const clamp = (img, v) => {
  if (v.s <= 1) { v.s = 1; v.x = 0; v.y = 0; return; }
  const stage = img.closest(STAGE), sw = stage ? stage.clientWidth : img.offsetWidth, sh = stage ? stage.clientHeight : img.offsetHeight;
  const w = Math.max(0, (img.offsetWidth * v.s - sw) / 2), h = Math.max(0, (img.offsetHeight * v.s - sh) / 2);
  v.x = Math.max(-w, Math.min(w, v.x)); v.y = Math.max(-h, Math.min(h, v.y));
};
const draw = (img, v, dy = 0, animate = false) => {
  img.style.transition = animate ? "transform .18s ease-out" : "none";
  img.style.transform = `translate(${v.x}px, ${v.y + dy}px) scale(${v.s})`;
  img.classList.toggle("zoomed", v.s > 1); // the cursor says a double-click zooms out and a drag pans
  const stage = img.closest(STAGE), back = stage && stage.closest(".pic-viewer");
  if (back) back.style.setProperty("--pic-viewer-fade", String(Math.max(0.35, 1 - Math.abs(dy) / 400)));
};
// zoom to `s` keeping the point (cx, cy) (client px) where it is
const zoomAt = (img, v, s, cx, cy) => {
  const r = img.getBoundingClientRect(), ox = cx - (r.left + r.width / 2), oy = cy - (r.top + r.height / 2);
  const k = s / v.s;
  v.x = v.x - ox * (k - 1); v.y = v.y - oy * (k - 1); v.s = s;
  clamp(img, v);
};
const closeViewer = () => { const b = document.getElementById("pic-viewer-close"); if (b) b.click(); };

let installed = false;
export const install = () => {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const pts = new Map();
  let g = null, lastTap = null;
  const imgIn = t => { const s = t && t.closest && t.closest(STAGE); return s ? {stage: s, img: s.querySelector(".pic-viewer-img")} : null; };
  document.addEventListener("pointerdown", e => {
    const h = imgIn(e.target);
    if (!h) return;
    pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
    try { h.stage.setPointerCapture(e.pointerId); } catch (_) { /* fine */ }
    if (!h.img) { g = {stage: h.stage, img: null, moved: false, x0: e.clientX, y0: e.clientY, onImg: false}; return; }
    const v = stateOf(h.img);
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      g = {stage: h.stage, img: h.img, pinch: true, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: v.s, moved: true};
    } else if (pts.size === 1) {
      g = {stage: h.stage, img: h.img, pinch: false, x0: e.clientX, y0: e.clientY, vx0: v.x, vy0: v.y, moved: false, t0: Date.now(), onImg: e.target === h.img};
    }
  });
  document.addEventListener("pointermove", e => {
    if (!g || !pts.has(e.pointerId)) return;
    pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (!g.img) { if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > 8) g.moved = true; return; }
    const v = stateOf(g.img);
    if (g.pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const s = Math.max(1, Math.min(MAX, g.s0 * Math.hypot(a.x - b.x, a.y - b.y) / g.d0));
      zoomAt(g.img, v, s, (a.x + b.x) / 2, (a.y + b.y) / 2);
      draw(g.img, v);
    } else if (!g.pinch) {
      const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
      if (Math.hypot(dx, dy) > 8) g.moved = true;
      if (!g.moved) return;
      if (v.s > 1) { v.x = g.vx0 + dx; v.y = g.vy0 + dy; clamp(g.img, v); draw(g.img, v); }
      else { g.swipe = dy; draw(g.img, v, Math.max(0, dy)); }
    }
  });
  const up = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!g) return;
    const cur = g;
    if (pts.size > 0) { // one finger of a pinch lifted: the other pans from here
      if (cur.pinch && cur.img) { const [p] = [...pts.values()], v = stateOf(cur.img); g = {stage: cur.stage, img: cur.img, pinch: false, x0: p.x, y0: p.y, vx0: v.x, vy0: v.y, moved: true}; }
      return;
    }
    g = null;
    if (!cur.img) { if (!cur.moved && e.type === "pointerup") closeViewer(); return; }
    const v = stateOf(cur.img);
    if (!cur.pinch && cur.moved && v.s <= 1) {
      if ((cur.swipe || 0) > SWIPE) { closeViewer(); return; }
      draw(cur.img, v, 0, true); return;
    }
    if (cur.moved || e.type !== "pointerup") return;
    // a tap: two close together zoom in at the tap (or back out); one alone on the dark around the picture closes
    const now = Date.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      lastTap = null;
      if (v.s > 1) { v.s = 1; v.x = 0; v.y = 0; } else zoomAt(cur.img, v, DOUBLE, e.clientX, e.clientY);
      draw(cur.img, v, 0, true);
      return;
    }
    lastTap = {t: now, x: e.clientX, y: e.clientY};
    if (!cur.onImg && v.s <= 1) setTimeout(() => { if (lastTap && lastTap.t === now) { lastTap = null; closeViewer(); } }, 330);
  };
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", up);
  // a trackpad pinch (ctrl + wheel) zooms; any other wheel over the viewer stays there (the chat behind never scrolls)
  document.addEventListener("wheel", e => {
    const h = imgIn(e.target);
    if (!h) return;
    e.preventDefault();
    if (!h.img || !e.ctrlKey) return;
    const v = stateOf(h.img);
    zoomAt(h.img, v, Math.max(1, Math.min(MAX, v.s * Math.exp(Math.max(-0.25, Math.min(0.25, -e.deltaY / 100))))), e.clientX, e.clientY); // a step at most 1.28x (UI review)
    draw(h.img, v);
  }, {passive: false});
};

// The focus: Close on open (a keyboard and VoiceOver land in the viewer), and back where it was on close.
let before = null;
export const opened = () => {
  try { before = document.activeElement; } catch (_) { before = null; }
  const go = () => { const b = document.getElementById("pic-viewer-close"); if (b) b.focus({preventScroll: true}); };
  (globalThis.requestAnimationFrame || setTimeout)(go);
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
