// The key the bridge wrote into the page (rule 3). Read once at start, then the meta element is removed (code review
// S2), so the key lives only in memory after that: nothing else on the page can read it from the document.
export const metaContent = name => () => {
  const m = document.querySelector('meta[name="' + name + '"]');
  if (!m) return "";
  const v = m.getAttribute("content") || "";
  m.remove();
  return v;
};
// A start that failed says so on the page (textContent: nothing is parsed as HTML).
export const showFailure = text => () => {
  const p = document.createElement("p");
  p.className = "notice";
  p.textContent = "The board could not start: " + text;
  document.body.appendChild(p);
};
// What device the app runs on, "iPhone", "iPad" or "Mac": the app says so at document start (window.nrDeviceKind, BridgeChat's
// BridgeDevice.kind). "" in a browser. window.nrNativeShell is set by every app, so alone it means the Mac only on the
// bridge's own page (a Mac app from before nrDeviceKind), never on the app's bundled one (to-do #3047).
export const deviceKind = () => {
  if (typeof window === "undefined") return "";
  if (["iPhone", "iPad", "Mac"].includes(window.nrDeviceKind)) return window.nrDeviceKind;
  return window.nrNativeShell === true && typeof location !== "undefined" && location.protocol !== "nr-board:" ? "Mac" : "";
};
