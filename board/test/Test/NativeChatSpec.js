// The app's bundled board for the step-4 specs: the nr-board: scheme, both handlers (nrNative keeps what it was
// given) and the app's features. `removeApp` puts the globals back.
let posted = [];
let saved = null;
export const installApp = dictation => () => {
  posted = [];
  saved = {location: globalThis.location, webkit: globalThis.webkit, features: globalThis.nrNativeFeatures};
  try { Object.defineProperty(globalThis, "location", {value: {protocol: "nr-board:"}, configurable: true, writable: true}); } catch (_) { /* fixed */ }
  globalThis.webkit = {messageHandlers: {nrBridge: {postMessage: () => Promise.resolve({status: 0})}, nrNative: {postMessage: m => { posted.push(JSON.stringify(m)); }}}};
  globalThis.nrNativeFeatures = {dictation, attach: dictation};
};
// the same with exactly these features (JSON), as an older or a newer app's start script sets them
export const installAppWith = features => () => { installApp(true)(); globalThis.nrNativeFeatures = JSON.parse(features); };
export const removeApp = () => {
  if (!saved) return;
  try { Object.defineProperty(globalThis, "location", {value: saved.location, configurable: true, writable: true}); } catch (_) { /* fixed */ }
  if (saved.webkit === undefined) delete globalThis.webkit; else globalThis.webkit = saved.webkit;
  if (saved.features === undefined) delete globalThis.nrNativeFeatures; else globalThis.nrNativeFeatures = saved.features;
  saved = null;
};
export const postedMessages = () => posted.slice();
// Story #323: the screenshots run's stand-in for the app's hands-free half (outside the app only).
export const installStandIn = () => { posted = []; globalThis.nrNativeStandIn = {features: {handsFree: true}, postMessage: m => { posted.push(JSON.stringify(m)); }}; };
export const removeStandIn = () => { delete globalThis.nrNativeStandIn; };
// An `nr-native` event as the app dispatches it (a CustomEvent's detail), or one with none.
export const nativeEvent = detail => ({type: "nr-native", detail});
export const bareEvent = {type: "nr-native"};

