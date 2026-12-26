// The board inside the app: every bridge call is a message to the app's `nrBridge` handler (a
// WKScriptMessageHandlerWithReply, so postMessage answers a promise). The page has no network (connect-src 'none') and
// never sees the token: native code checks the call, adds the token and the app's headers and calls the bridge.
// docs/plans/2026-12-11-native-shell.md, step 2, "The message format".
let next = 0;
// A browser board whose live profile is another bridge (to-do #351): Bridge/Link.js puts its stand-ins for the app's two
// handlers on globalThis.nrLink (bridge: the signed rpc; native: Settings' shell), so the board runs the app's path.
const link = () => { try { return globalThis.nrLink || null; } catch (_) { return null; } };
const inApp = () => {
  try { return typeof location !== "undefined" && location.protocol === "nr-board:" && !!(globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.nrBridge); }
  catch (_) { return false; }
};
const webkitHandler = name => { try { return (globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers[name]) || null; } catch (_) { return null; } };
const handler = () => webkitHandler("nrBridge") || (link() && link().bridge) || null;

// The app's bundled board (its own scheme and the handler), or a browser board on another bridge's profile. The Mac
// shell (http://127.0.0.1) on This Mac has neither.
export const availableImpl = () => inApp() || !!(link() && link().bridge);
export const inAppImpl = () => inApp();
// Settings' shell answers here (the app's, or the browser's own: Bridge/Link.js), so profiles can be added.
export const shellImpl = () => !!nativeHandler();

// A hook for board.css (the app's start script adds it too).
export const markApp = () => { try { document.documentElement.classList.add("nr-app"); } catch (_) { /* no document */ } };

// To-do #3256: is the page's own Stop on the screen, where a finger can press it? The app asks while its microphone is on
// (MicSign in BoardShell.swift) and shows its own Stop under the page only when this says no, or nothing. Three points of
// the button must be inside the visible window with nothing drawn over them: a sheet, a menu, another lane, a scroll.
export const stopSeen = () => {
  try {
    const v = globalThis.visualViewport, w = globalThis.innerWidth, h = globalThis.innerHeight;
    const [l, t, r, b] = v ? [v.offsetLeft, v.offsetTop, v.offsetLeft + v.width, v.offsetTop + v.height] : [0, 0, w, h];
    return [...document.querySelectorAll('[data-mic-stop="1"]')].some(e => {
      if (e.disabled) return false;
      const x = e.getBoundingClientRect();
      if (!(x.width > 0 && x.height > 0)) return false;
      return [.2, .5, .8].every(k => {
        const px = x.left + x.width * k, py = x.top + x.height * k;
        if (px < l || px > r || py < t || py > b) return false;
        const hit = document.elementFromPoint(px, py);
        return !!hit && e.contains(hit);
      });
    });
  } catch (_) { return false; }
};
export const installStopSeen = () => { globalThis.nrStopSeen = stopSeen; };

// To-do #3096: board.css shows the microphone beside every Reply only with this class.
export const showVoiceReply = () => { try { document.documentElement.classList.add("voice-reply"); } catch (_) { /* no document */ } };

const shape = r => (r && typeof r === "object" && Number.isInteger(r.status))
  ? {status: r.status, type: typeof r.type === "string" ? r.type : "", body: typeof r.body === "string" ? r.body : "", base64: r.base64 === true}
  : {status: -1, type: "", body: "", base64: false}; // not the agreed shape: BadAnswer

// EffectFnAff: (onError, onSuccess) -> canceler. Never fails: no handler, a rejected promise or the page's own guard
// (no reply in guardMs) all answer status 0, which the board words as "the bridge is not answering".
export const callImpl = guardMs => req => (onError, onSuccess) => {
  let alive = true;
  const h = handler();
  const unreachable = {status: 0, type: "", body: "", base64: false};
  if (!h) { onSuccess(unreachable); return (e, onCErr, onCOk) => onCOk(); }
  const m = {v: req.v, id: "b" + (++next), method: req.method, path: req.path, want: req.want,
    body: req.hasBody ? req.body : null, bodyType: req.bodyType === "" ? null : req.bodyType, bodyBase64: req.bodyBase64};
  const done = r => { if (alive) { alive = false; clearTimeout(timer); onSuccess(r); } };
  const timer = setTimeout(() => done(unreachable), guardMs);
  Promise.resolve().then(() => h.postMessage(m)).then(r => done(shape(r)), () => done(unreachable));
  return (e, onCErr, onCOk) => { alive = false; clearTimeout(timer); onCOk(); };
};

// To-do #2270: an upload (a picture, a file) that says how far it got. While it goes, the app (BoardShell, from
// PhoneLink's pieces through the relay) and a browser's relay profile (Link.js) send `nr-upload` events on the page,
// detail {id, sent, total}, with this call's id: each goes to onProgress (0 to 1, once per whole percent) and starts
// the guard again, so the guard is "nothing moved for guardMs", never a slow link that keeps moving. An app too old to
// send them: the guard runs from the start, as callImpl's.
const UPLOAD_EVENT = "nr-upload";
export const callUpImpl = guardMs => onProgress => req => (onError, onSuccess) => {
  let alive = true, shown = -1, timer = null;
  const h = handler();
  const unreachable = {status: 0, type: "", body: "", base64: false};
  if (!h) { onSuccess(unreachable); return (e, onCErr, onCOk) => onCOk(); }
  const id = "b" + (++next);
  const m = {v: req.v, id, method: req.method, path: req.path, want: req.want,
    body: req.hasBody ? req.body : null, bodyType: req.bodyType === "" ? null : req.bodyType, bodyBase64: req.bodyBase64};
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => done(unreachable), guardMs); };
  const heard = e => {
    const d = e && e.detail;
    if (!alive || !d || d.id !== id || !(d.total > 0)) return;
    arm();
    const pct = Math.floor(Math.max(0, Math.min(1, d.sent / d.total)) * 100);
    if (pct !== shown) { shown = pct; try { onProgress(pct / 100)(); } catch (_) { /* the page went on */ } }
  };
  const off = () => { try { globalThis.removeEventListener(UPLOAD_EVENT, heard); } catch (_) { /* no window */ } };
  const done = r => { if (alive) { alive = false; clearTimeout(timer); off(); onSuccess(r); } };
  try { globalThis.addEventListener(UPLOAD_EVENT, heard); } catch (_) { /* no window: the guard alone */ }
  arm();
  Promise.resolve().then(() => h.postMessage(m)).then(r => done(shape(r)), () => done(unreachable));
  return (e, onCErr, onCOk) => { alive = false; clearTimeout(timer); off(); onCOk(); };
};

// base64 both ways: his picture's bytes out, a picture's bytes back as a Blob and an object URL (img-src blob:).
export const base64Of = buf => {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
};
export const blobUrlImpl = mime => b64 => () => {
  try {
    const s = atob(b64), b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    const blob = new Blob([b], {type: mime}), u = URL.createObjectURL(blob);
    (globalThis.__nrPicBlobs || (globalThis.__nrPicBlobs = new Map())).set(u, blob); // to-do #2291: Utils/PicCache.js keeps it
    return u;
  } catch (_) { return ""; }
};

// Steps 3 to 5 (step 4 of the plan): the app's native side of the chat, a second handler `nrNative` (fire and forget).
// What the app offers (its start script sets window.nrNativeFeatures); nothing outside the app's bundled board.
const nativeHandler = () => webkitHandler("nrNative") || (link() && link().native) || null;
// Story #323: outside the app only, a stand-in for the app's hands-free half (the screenshots run for the UI review sets
// it before the page loads): `globalThis.nrNativeStandIn = {features: {handsFree: true}, postMessage}`. It offers
// hands-free and (story #512) `capture`, and is given only those messages. Inside the app it is never looked at.
const standIn = () => {
  try { const s = !inApp() && globalThis.nrNativeStandIn; return (s && typeof s.postMessage === "function") ? s : null; } catch (_) { return null; }
};
export const featuresImpl = () => {
  try {
    const f = inApp() && nativeHandler() ? globalThis.nrNativeFeatures : null;
    const s = standIn();
    return {dictation: !!(f && f.dictation === true), attach: !!(f && f.attach === true),
      handsFree: !!(f && f.handsFree === true) || !!(s && s.features && s.features.handsFree === true),
      capture: !!(f && f.capture === true) || !!(s && s.features && s.features.capture === true)};
  } catch (_) { return {dictation: false, attach: false, handsFree: false, capture: false}; }
};
export const postImpl = m => () => {
  const s = standIn();
  if (s && m && (m.op === "handsfree" || m.op === "capture")) { try { s.postMessage(m); } catch (_) { /* the stand-in went away */ } return; }
  const h = inApp() || !webkitHandler("nrNative") ? nativeHandler() : null; // the app's handler only in the app's page
  if (!h) return;
  try { h.postMessage(m); } catch (_) { /* the app went away: nothing to do */ }
};
// To-do #3255: the little bar beside hands-free's line. The app says how loud the microphone is (`nr-handsfree-level`, 0 to 1,
// up to ten times a second); only the bar moves, the board draws nothing again. No word from the app for half a second:
// nothing is coming in, and the bar is empty.
let levelOn = false, levelGone = null;
export const watchHandsFreeLevel = () => {
  if (levelOn || typeof document === "undefined") return;
  levelOn = true;
  const show = v => { try { document.documentElement.style.setProperty("--hf-level", String(v)); } catch (_) { /* the page went */ } };
  globalThis.addEventListener("nr-handsfree-level", e => {
    const v = Number(e && e.detail);
    show(Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
    clearTimeout(levelGone);
    levelGone = setTimeout(() => show(0), 500);
  });
};
// An `nr-native` event's detail (null when it has none).
export const eventDetail = e => {
  try { const d = e && e.detail; return (d && typeof d === "object") ? d : null; } catch (_) { return null; }
};
