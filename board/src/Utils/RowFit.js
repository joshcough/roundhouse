// To-do #1272 ("some of these to-dos are nasty ... taking up so much space"): a closed to-do row's meta (status, owner,
// priority, chips, tag, #n) is one line beside its title. What does not fit is hidden from the end, never the number,
// and its "+N" button says how many (a tap opens the row, where everything shows). An opened row shows all of it.
// The meta gets what the title does not use (a short title leaves it most of a wide lane), at least 40% of the row.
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

// a title's whole text on one line, in its own font (a canvas: no layout)
let ctx = null;
function textWidth(el) {
  if (!ctx) ctx = document.createElement("canvas").getContext("2d");
  const c = getComputedStyle(el);
  ctx.font = c.fontStyle + " " + c.fontWeight + " " + c.fontSize + " " + c.fontFamily;
  return ctx.measureText(el.textContent || "").width;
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
    // the meta's room: what the title does not use (its whole text on one line), never under 40% of the head
    const head = m.parentElement, lead = head.querySelector(":scope > .lead"), tt = lead && lead.querySelector(".title-text");
    const back = head.querySelector(":scope > .row-back"), hgap = parseFloat(getComputedStyle(head).columnGap) || 0;
    const act = head.querySelector(":scope > .row-act"), actW = act ? act.getBoundingClientRect().width : 0;
    // to-dos #2138/#2139: in a narrow lane under a finger the tags sit under the title, Reply beside both
    const stacked = getComputedStyle(head).display === "grid", under = !!back || stacked || getComputedStyle(head).flexWrap === "wrap";
    const headW = head.clientWidth - (back ? back.getBoundingClientRect().width + hgap : 0) - (actW ? actW + hgap : 0) - (stacked ? parseFloat(getComputedStyle(m).paddingLeft) || 0 : 0);
    const titleW = tt && !under ? textWidth(tt) : 0, lgap = lead ? parseFloat(getComputedStyle(lead).columnGap) || 0 : 0;
    // the box, the gaps and the caret (the lead itself stretches, so its own width says nothing)
    const leadRest = !lead || under ? 0 : // to-do #2133: with Bring back in the row, the title has a line of its own
      [...lead.children].reduce((a, c) => a + lgap + (c.matches(".title") ? 0 : c.getBoundingClientRect().width), 0)
      + [...lead.querySelectorAll(".title > :not(.title-text)")].reduce((a, c) => a + c.getBoundingClientRect().width, 0);
    const room = Math.max(0.4 * headW, headW - (under ? 0 : hgap) - leadRest - titleW - 1);
    const kids = [...m.children].filter(c => c !== more && c.getBoundingClientRect().width > 0);
    const pinned_ = c => c.classList.contains("id") || c.classList.contains("pin"); // .pin: a parked row's owner tag (story #253), never hidden
    const pinnedEls = kids.filter(pinned_);
    const chips = kids.filter(c => !pinned_(c));
    const gap = parseFloat(getComputedStyle(m).columnGap) || 0;
    const ts = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ts")) || 1;
    const pinned = pinnedEls.reduce((a, c) => a + c.getBoundingClientRect().width, 0);
    const room_ = Math.max(room, Math.ceil(pinned + gap * pinnedEls.length + 1)); // review (story #253): the pinned ones always fit whole, never clipped
    const keep = keepCount(chips.map(c => c.getBoundingClientRect().width), room_, pinned + gap * Math.max(0, pinnedEls.length - 1), MORE_W * ts, gap);
    // to-do #2204: room for "+N" too, whole, when chips are left out (at Huge with Bring back in the row there was room for
    // the number alone, and "+N" was pushed out of the row's left edge)
    const roomMore = keep < chips.length ? Math.max(room_, Math.ceil(pinned + gap * pinnedEls.length + MORE_W * ts + 1)) : room_;
    plan.push({m, more, hide: chips.slice(keep), n: chips.length - keep, room: roomMore});
  }
  // write: hide what did not fit and say how many
  for (const {m, more, hide, n, room} of plan) {
    const mw = room ? Math.floor(room) + "px" : "";
    if (m.style.maxWidth !== mw) m.style.maxWidth = mw;
    for (const c of hide) c.style.display = "none";
    if (!more) continue;
    const text = n > 0 ? "+" + n : "";
    if (more.textContent !== text) more.textContent = text;
    const label = n > 0 ? n + " more: open the row to see them" : "";
    if ((more.getAttribute("aria-label") || "") !== label) { if (label) more.setAttribute("aria-label", label); else more.removeAttribute("aria-label"); }
  }
}

// To-do #2204: a closed waiting row's why line ("Waits on #12 Title, #14 Other · until Jan 10") is cut with "…" where
// the row ends; "+N more" after it counts the waits that did not show at all (a wait cut part way showed). Each wait is
// a .why-item in .why-text (TodosPanel); the count's own room shrinks the line, so it is measured again until it settles.
export function hiddenCount(lefts, right) {
  return lefts.filter(l => l >= right - 2).length;
}

function fitWhy() {
  for (const line of document.querySelectorAll(".row.todo .row-sub.wait-why")) {
    const text = line.querySelector(":scope > .why-text"), more = line.querySelector(":scope > .why-more");
    if (!text || !more || !line.offsetParent) continue;
    for (let i = 0; i < 3; i++) {
      const cut = text.scrollWidth > text.clientWidth + 0.5;
      const right = text.getBoundingClientRect().right;
      const n = cut ? hiddenCount([...text.querySelectorAll(":scope > .why-item")].map(e => e.getBoundingClientRect().left), right) : 0;
      const want = n > 0 ? "+" + n + " more" : "";
      if (more.textContent === want) break;
      more.textContent = want;
    }
  }
}

export const install = () => {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  let queued = false;
  const soon = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; fitAll(); fitWhy(); }); };
  // the board's own draws (rows, chips, a row opened or closed); our writes are a style or the "+N" text, which settle
  // after one pass (nothing changes the second time)
  const ours = el => !!el && !!el.classList && (el.classList.contains("meta-more") || el.classList.contains("why-more"));
  // to-do #3125: only a draw in a to-do row, or of something that holds one (the clock in another lane changes no fit)
  const touches = n => { const el = n.nodeType === 1 ? n : n.parentElement; return !!el && !!(el.closest(".row.todo") || el.querySelector(".row.todo")); };
  new MutationObserver(muts => { if (muts.some(m => !ours(m.target) && !ours(m.target.parentElement) && touches(m.target))) soon(); })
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
