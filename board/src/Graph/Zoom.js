// To-do #1907: the Jira graph's zoom (Graph/Zoom.purs). The frame is the .graph-pan of the .graph-wrap the event is in
// (the event's target, not currentTarget: the action runs after the dispatch).
const panOf = e => {
  const t = e && e.target;
  const w = t && t.closest ? t.closest(".graph-wrap") : null;
  return w ? w.querySelector(".graph-pan") : null;
};
const pointOf = e => {
  if (e.touches && e.touches.length >= 2) return {x: (e.touches[0].clientX + e.touches[1].clientX) / 2, y: (e.touches[0].clientY + e.touches[1].clientY) / 2};
  if (e.type === "wheel") return {x: e.clientX, y: e.clientY};
  return null;
};
export const wheelFactor = e => () => {
  if (!(e.ctrlKey || e.metaKey)) return 0;
  e.preventDefault();
  const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
  return Math.exp(-Math.max(-60, Math.min(60, d)) * 0.0025);
};
export const pinchGap = e => () => {
  const t = e.touches;
  if (!t || t.length < 2) return -1;
  if (e.type === "touchmove" && e.cancelable) e.preventDefault();
  return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
};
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
export const placeNew = () => {
  requestAnimationFrame(() => {
    for (const p of document.querySelectorAll('.graph-pan[data-testid="ai.jira.graph.pan"]:not([data-placed])')) {
      const boxes = [...p.querySelectorAll("rect.box")].map(b => b.getBoundingClientRect());
      if (!boxes.length) continue;
      p.setAttribute("data-placed", "");
      const r = p.getBoundingClientRect(), top = Math.min(...boxes.map(b => b.top));
      const row = boxes.filter(b => b.top <= top + 4);
      const left = Math.min(...row.map(b => b.left)) - r.left + p.scrollLeft, right = Math.max(...row.map(b => b.right)) - r.left + p.scrollLeft;
      p.scrollLeft = right - left <= p.clientWidth - 32 ? (left + right) / 2 - p.clientWidth / 2 : left - 16;
      p.scrollTop = Math.max(0, top - r.top + p.scrollTop - 16);
    }
  });
};
