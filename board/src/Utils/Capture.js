// Story #512: a picture of this page by the browser's own screen capture (Utils/Capture.purs): the second choice, when he
// wants the real pixels or the page could not draw itself (Utils/Draw.js). It asks him each time; one frame is read and
// the capture is stopped at once. No frame, no picture.
const media = () => { try { return globalThis.isSecureContext && navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function" ? navigator.mediaDevices : null; } catch (_) { return null; } };
export const canShare = () => !!media();

const ANSWER_MS = 120000; // a question nobody answers (or that never came up) does not keep him from his picture
const FRAME_MS = 5000, STEADY_MS = 1200;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A name of our own on this page while it is captured: the browser says it back only when the captured tab is this very
// one (Capture Handle, in Chrome). Without it (another tab or window, or a browser that cannot say): not known to be ours.
const named = md => {
  try { const handle = crypto.randomUUID(); md.setCaptureHandleConfig({handle, permittedOrigins: [location.origin]}); return handle; } catch (_) { return null; }
};
const unnamed = md => { try { md.setCaptureHandleConfig({}); } catch (_) { /* a browser without it */ } };
const isOurs = async (track, handle) => {
  if (!handle || typeof track.getCaptureHandle !== "function") return false;
  for (const end = performance.now() + 500; ; await sleep(25)) { // the name reaches the track a moment later
    const h = track.getCaptureHandle();
    if (h && h.handle === handle) return true;
    if (performance.now() > end) return false;
  }
};

// EffectFnAff: {got: "page" | "other" | "no" | "late" | "failed", files (one; none without a picture), moved}. Never fails. moved: the
// browser's own sharing bar made the page another height between the tap and the frame.
export const grabImpl = (onError, onSuccess) => {
  const none = got => ({got, files: [], moved: false});
  (async () => {
    const md = media();
    if (!md) return none("failed");
    const dpr = globalThis.devicePixelRatio || 1, size = () => [Math.round(innerWidth * dpr), Math.round(innerHeight * dpr)];
    const [w0, h0] = size(), handle = named(md);
    let stream = null;
    try {
      // the first thing done after the tap: Safari gives it only inside one
      const asked = md.getDisplayMedia({video: {displaySurface: "browser", width: {ideal: w0}, height: {ideal: h0}}, audio: false, preferCurrentTab: true, selfBrowserSurface: "include", surfaceSwitching: "exclude"});
      stream = await Promise.race([asked, sleep(ANSWER_MS)]);
      if (!stream) { asked.then(s => s.getTracks().forEach(t => t.stop()), () => {}); unnamed(md); return none("late"); } // a yes after that is stopped at once
    } catch (e) { unnamed(md); return none(e && e.name === "NotAllowedError" ? "no" : "failed"); }
    const v = document.createElement("video");
    try {
      const track = stream.getVideoTracks()[0], ours = await isOurs(track, handle);
      v.muted = true; v.playsInline = true; v.srcObject = stream;
      v.play().catch(() => {}); // a refusal shows as no frame
      const start = performance.now();
      const has = () => v.readyState >= 2 && v.videoWidth > 0;
      while (!has()) { if (performance.now() - start > FRAME_MS || track.readyState === "ended") return none("failed"); await sleep(8); }
      // this page: Chrome's sharing bar makes it shorter a moment after the start (57 px, seen headless). The first frame
      // is the screen as he saw it when it is as big as the page was; a later one waits until the page stands still again
      const asItWas = () => Math.abs(v.videoWidth - w0) <= 2 && Math.abs(v.videoHeight - h0) <= 2 && size()[1] === h0;
      if (ours && !asItWas()) for (let same = 0, was = "", from = performance.now(); same < 4 && performance.now() - from < STEADY_MS; await sleep(50)) {
        const [w, h] = size(), now = `${w} ${h} ${v.videoWidth} ${v.videoHeight}`;
        same = now === was && Math.abs(v.videoWidth - w) <= 2 && Math.abs(v.videoHeight - h) <= 2 ? same + 1 : 0; was = now;
      }
      const c = document.createElement("canvas");
      c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext("2d").drawImage(v, 0, 0);
      const moved = ours && size()[1] !== h0;
      stream.getTracks().forEach(t => t.stop());
      const blob = await new Promise(ok => c.toBlob(ok, "image/png"));
      return blob ? {got: ours ? "page" : "other", files: [new File([blob], "screen.png", {type: "image/png"})], moved} : none("failed");
    } catch (_) { return none("failed"); }
    finally { stream.getTracks().forEach(t => t.stop()); v.srcObject = null; unnamed(md); }
  })().then(onSuccess, () => onSuccess(none("failed")));
  return (e, onCancelError, onCancelSuccess) => onCancelSuccess(); // the capture stops by itself
};

// Which of these elements are on screen now (their ids): at least a line's height of each inside every box that scrolls
// or clips it. An opened row scrolled out of its panel is not in the picture.
export const onScreen = ids => () => ids.filter(id => {
  const el = document.getElementById(id);
  if (!el) return false;
  const r = el.getBoundingClientRect();
  let l = Math.max(0, r.left), t = Math.max(0, r.top), rt = Math.min(innerWidth, r.right), b = Math.min(innerHeight, r.bottom);
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.overflowX === "visible" && s.overflowY === "visible") continue;
    const q = p.getBoundingClientRect();
    l = Math.max(l, q.left); t = Math.max(t, q.top); rt = Math.min(rt, q.right); b = Math.min(b, q.bottom);
  }
  return rt - l > 24 && b - t >= Math.min(24, r.height);
});
