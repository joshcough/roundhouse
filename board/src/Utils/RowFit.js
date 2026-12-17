// To-do #1272 ("some of these to-dos are nasty ... taking up so much space"): a closed to-do row's meta (status, owner,
// priority, chips, tag, #n) is one line beside its title. What does not fit is hidden from the end, never the number,
// and its "+N" button says how many (a tap opens the row, where everything shows). An opened row shows all of it.
// Runs after every draw (a MutationObserver), on a resize of a lane and on a Text size change; styles only the chips'
// own display, which Halogen never sets.

// How many of the chips (their widths, in order) fit in `avail` px beside the pinned ones (`pinned`: the #n's width),
// with `gap` px between items and, when some are left out, room for the "+N" button (`more` px wide).
export function keepCount(widths, avail, pinned, more, gap) {
  const total = widths.reduce((a, w) => a + w + gap, 0) + pinned;
  if (total <= avail + 0.5) return widths.length;
  let used = pinned + more + gap, n = 0;
  for (const w of widths) { if (used + w + gap > avail + 0.5) break; used += w + gap; n++; }
  return n;
}

const MORE_W = 34; // "+9" with its padding, at Default text; scaled by --ts below

function fitAll() {
  const metas = [...document.querySelectorAll(".row.todo .row-meta")];
  // write: everything shown again, so the reads below see each chip's own width
  for (const m of metas) for (const c of m.children) if (c.style.display === "none") c.style.display = "";
  const plan = [];
  for (const m of metas) {
    const open = m.closest(".row.todo").classList.contains("open");
    const more = m.querySelector(":scope > .meta-more");
    if (open || !m.offsetParent) { plan.push({m, more, hide: [], n: 0}); continue; }
    const kids = [...m.children].filter(c => c !== more && c.getBoundingClientRect().width > 0);
    const pinnedEls = kids.filter(c => c.classList.contains("id"));
    const chips = kids.filter(c => !c.classList.contains("id"));
    const gap = parseFloat(getComputedStyle(m).columnGap) || 0;
    const ts = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ts")) || 1;
    const pinned = pinnedEls.reduce((a, c) => a + c.getBoundingClientRect().width, 0);
    const keep = keepCount(chips.map(c => c.getBoundingClientRect().width), m.clientWidth, pinned, MORE_W * ts, gap);
    plan.push({m, more, hide: chips.slice(keep), n: chips.length - keep});
  }
  // write: hide what did not fit and say how many
  for (const {more, hide, n} of plan) {
    for (const c of hide) c.style.display = "none";
    if (!more) continue;
    const text = n > 0 ? "+" + n : "";
    if (more.textContent !== text) more.textContent = text;
    const label = n > 0 ? n + " more: open the row to see them" : "";
    if ((more.getAttribute("aria-label") || "") !== label) { if (label) more.setAttribute("aria-label", label); else more.removeAttribute("aria-label"); }
  }
}

export const install = () => {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  let queued = false;
  const soon = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; fitAll(); }); };
  // the board's own draws (rows, chips, a row opened or closed); our writes are a style or the "+N" text, which settle
  // after one pass (nothing changes the second time)
  new MutationObserver(muts => { if (muts.some(m => !(m.target.classList && m.target.classList.contains("meta-more")) && !(m.target.parentElement && m.target.parentElement.classList.contains("meta-more")))) soon(); })
    .observe(document.documentElement, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"]});
  // a lane made wider or narrower, the window, Text size (--ts on <html>)
  new MutationObserver(soon).observe(document.documentElement, {attributes: true, attributeFilter: ["style"]});
  window.addEventListener("resize", soon);
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(soon), seen = new WeakSet();
    new MutationObserver(() => { for (const p of document.querySelectorAll("[data-testid='ai.todos.panel']")) if (!seen.has(p)) { seen.add(p); ro.observe(p); } })
      .observe(document.documentElement, {childList: true, subtree: true});
  }
  soon();
};
