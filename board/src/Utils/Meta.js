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
// The Mac app's window sets window.nrNativeShell at document start (app/App/Sources/MacShell.swift startScript).
export const nativeShell = () => typeof window !== "undefined" && window.nrNativeShell === true;
