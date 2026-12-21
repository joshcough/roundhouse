// To-do #1907: the Jira graph's zoom (Graph/Zoom.purs). The frame is the .graph-pan of the .graph-wrap the event is in
// (the event's target, not currentTarget: the action runs after the dispatch).
const panOf = e => {
  const t = e && e.target;
  const w = t && t.closest ? t.closest(".graph-wrap") : null;
  return w ? w.querySelector(".graph-pan") : null;
};
const pointOf = e => {
  if (e.type === "graphpinch" && e.detail) return {x: e.detail.x, y: e.detail.y};
  if (e.type === "wheel") return {x: e.clientX, y: e.clientY};
  return null;
};
export const wheelFactor = e => () => {
  if (!(e.ctrlKey || e.metaKey)) return 0;
  e.preventDefault();
  const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
  return Math.exp(-Math.max(-60, Math.min(60, d)) * 0.0025);
};
// A pinch: passive touch listeners on the document (a scroll never waits on them; to-do #1257), which tell the frame
// under the fingers with a "graphpinchstart" event, then a "graphpinch" event per move carrying the fingers' gap over
// their first gap and their middle. The frame's touch-action (pan-x pan-y) keeps the page itself from zooming.
let pinch = null, watching = false;
const watchPinch = () => {
  if (watching || typeof document === "undefined") return;
  watching = true;
  const gap = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const opt = {capture: true, passive: true};
  document.addEventListener("touchstart", e => {
    const p = e.touches.length >= 2 && e.target && e.target.closest ? e.target.closest(".graph-pan") : null;
    pinch = p && gap(e.touches) > 0 ? {p, g: gap(e.touches)} : null;
    if (pinch) p.dispatchEvent(new CustomEvent("graphpinchstart"));
  }, opt);
  document.addEventListener("touchmove", e => {
    if (!pinch || e.touches.length < 2) return;
    const t = e.touches;
    pinch.p.dispatchEvent(new CustomEvent("graphpinch", {detail: {ratio: gap(t) / pinch.g, x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2}}));
  }, opt);
  const end = e => { if (e.touches.length < 2) pinch = null; };
  document.addEventListener("touchend", end, opt);
  document.addEventListener("touchcancel", end, opt);
};
watchPinch();
export const pinchRatio = e => () => (e.detail && e.detail.ratio > 0 ? e.detail.ratio : -1);
export const keepPoint = e => old => z => () => {
  const p = panOf(e);
  if (!p || !(old > 0) || old === z) return;
  const r = p.getBoundingClientRect(), pt = pointOf(e);
  const ox = pt ? pt.x - r.left : p.clientWidth / 2, oy = pt ? pt.y - r.top : p.clientHeight / 2;
  const cx = (p.scrollLeft + ox) / old, cy = (p.scrollTop + oy) / old;
  requestAnimationFrame(() => { p.scrollLeft = cx * z - ox; p.scrollTop = cy * z - oy; });
};
export const scrollHome = e => () => {
  const p = panOf(e);
  if (p) requestAnimationFrame(() => { p.scrollLeft = 0; p.scrollTop = 0; });
};
export const panBox = e => () => {
  const p = panOf(e);
  if (!p) return {w: 0, h: 0};
  const cs = getComputedStyle(p), mh = parseFloat(cs.maxHeight);
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  return {w: p.clientWidth - padX - 4, h: (isFinite(mh) ? Math.min(mh, p.clientHeight) : p.clientHeight) - padY - 4};
};
// Story #428: place the Jira graph again (an epic chip picked: its frame comes first)
export const placeAgain = () => {
  for (const p of document.querySelectorAll('.graph-pan[data-testid="ai.jira.graph.pan"][data-placed]')) p.removeAttribute("data-placed");
  placeNew();
};
export const placeNew = () => {
  watchPinch();
  requestAnimationFrame(() => {
    for (const p of document.querySelectorAll('.graph-pan[data-testid="ai.jira.graph.pan"]:not([data-placed])')) {
      const boxes = [...p.querySelectorAll("rect.box")].map(b => b.getBoundingClientRect());
      if (!boxes.length) continue;
      p.setAttribute("data-placed", "");
      const r = p.getBoundingClientRect(), top = Math.min(...boxes.map(b => b.top));
      // story #428: frames per epic: the first frame's header at the top left (its name is what he looks for)
      const frame = p.querySelector("rect.epic-frame");
      if (frame) { const f = frame.getBoundingClientRect(); p.scrollLeft = Math.max(0, f.left - r.left + p.scrollLeft - 8); p.scrollTop = 0; continue; }
      const row = boxes.filter(b => b.top <= top + 4);
      // to-do #1940: the layered drawing puts a box over the ones it blocks, so its left column may start lower down:
      // from the drawing's left edge, moved right only as far as the first box of the top row needs to be in view
      const x = v => v - r.left + p.scrollLeft;
      const left = Math.min(...boxes.map(b => x(b.left))), right = Math.max(...boxes.map(b => x(b.right)));
      const first = row.reduce((a, b) => (b.left < a.left ? b : a));
      p.scrollLeft = right - left <= p.clientWidth - 32 ? (left + right) / 2 - p.clientWidth / 2 : Math.max(left - 16, x(first.right) + 16 - p.clientWidth);
      p.scrollTop = Math.max(0, top - r.top + p.scrollTop - 16);
    }
  });
};
