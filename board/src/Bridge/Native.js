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
    return URL.createObjectURL(new Blob([b], {type: mime}));
  } catch (_) { return ""; }
};

// Steps 3 to 5 (step 4 of the plan): the app's native side of the chat, a second handler `nrNative` (fire and forget).
// What the app offers (its start script sets window.nrNativeFeatures); nothing outside the app's bundled board.
const nativeHandler = () => webkitHandler("nrNative") || (link() && link().native) || null;
// Story #323: outside the app only, a stand-in for the app's hands-free half (the screenshots run for the UI review sets
// it before the page loads): `globalThis.nrNativeStandIn = {features: {handsFree: true}, postMessage}`. It offers
// hands-free alone and is given only the `op: "handsfree"` messages. Inside the app it is never looked at.
const standIn = () => {
  try { const s = !inApp() && globalThis.nrNativeStandIn; return (s && typeof s.postMessage === "function") ? s : null; } catch (_) { return null; }
};
export const featuresImpl = () => {
  try {
    const f = inApp() && nativeHandler() ? globalThis.nrNativeFeatures : null;
    const s = standIn();
    return {dictation: !!(f && f.dictation === true), attach: !!(f && f.attach === true),
      handsFree: !!(f && f.handsFree === true) || !!(s && s.features && s.features.handsFree === true)};
  } catch (_) { return {dictation: false, attach: false, handsFree: false}; }
};
export const postImpl = m => () => {
  const s = standIn();
  if (s && m && m.op === "handsfree") { try { s.postMessage(m); } catch (_) { /* the stand-in went away */ } return; }
  const h = inApp() || !webkitHandler("nrNative") ? nativeHandler() : null; // the app's handler only in the app's page
  if (!h) return;
  try { h.postMessage(m); } catch (_) { /* the app went away: nothing to do */ }
};
// An `nr-native` event's detail (null when it has none).
export const eventDetail = e => {
  try { const d = e && e.detail; return (d && typeof d === "object") ? d : null; } catch (_) { return null; }
};
