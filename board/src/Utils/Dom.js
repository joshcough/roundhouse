// The board's only DOM helpers that web-dom does not have. Nothing here writes HTML or a style attribute.
export const scrollIntoViewById = id => () => {
  const el = document.getElementById(id);
  if (el && el.scrollIntoView) el.scrollIntoView({block: "nearest"});
};
// To-do #2204: a to-do opened at the foot of its lane: its why lines (under the title) scrolled into view after the
// draw, by the least scroll ("nearest"); a row with none, its head. Never past the head: a tall row keeps its title.
export const focusNoScroll = id => () => {
  const el = document.getElementById(id);
  if (el && el.focus) el.focus({preventScroll: true});
};
// to-do #2269: a Work ⋯'s buttons, just shown, scrolled into view when they opened below the fold
export const revealMenu = id => () => {
  requestAnimationFrame(() => { const el = document.getElementById(id); if (el && el.scrollIntoView) el.scrollIntoView({block: "nearest"}); });
};
export const revealOpened = id => () => {
  requestAnimationFrame(() => {
    const row = document.getElementById(id); if (!row || !row.classList.contains("open")) return;
    const head = row.querySelector(".row-head"), why = row.querySelector(".why-full");
    const el = why || head; if (!el || !el.scrollIntoView) return;
    el.scrollIntoView({block: "nearest"});
  });
};
// #2005: a question card opened whole on a short phone screen shows from its top (its question first)
export const scrollStartById = id => () => {
  const el = document.getElementById(id);
  if (el && el.scrollIntoView) el.scrollIntoView({block: "start"});
};
export const keepAtEnd = sel => () => {
  const install = el => {
    if (el.dataset.keepAtEnd) return;
    el.dataset.keepAtEnd = "1";
    let stick = true;
    const end = () => { el.scrollTop = el.scrollHeight; };
    el.addEventListener("scroll", () => { stick = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }, {passive: true});
    if (typeof MutationObserver === "function") new MutationObserver(() => { if (stick) end(); }).observe(el, {childList: true, characterData: true, subtree: true});
    end();
  };
  document.querySelectorAll(sel).forEach(install);
  // a folded box (a kept run's <details>) has no height until it opens: it goes to its end when it does
  if (!document.documentElement.dataset.keepAtEndToggle) {
    document.documentElement.dataset.keepAtEndToggle = "1";
    document.addEventListener("toggle", e => { const d = e.target; if (d && d.open && d.querySelectorAll) d.querySelectorAll(sel).forEach(el => { el.scrollTop = el.scrollHeight; }); }, true);
  }
};
export const flashById = id => () => {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
  setTimeout(() => el.classList.remove("flash"), 1800);
};
// Story #277 UI review: after a drop types paths into the box, show its end (where he types on), once it is drawn.
export const boxToEnd = id => () => {
  requestAnimationFrame(() => { const el = document.getElementById(id); if (el) { el.scrollTop = el.scrollHeight; try { el.setSelectionRange(el.value.length, el.value.length); } catch (_) {} } });
};
export const matchesAny = sel => () => { try { return document.querySelector(sel) !== null; } catch (_) { return false; } };
// To-do #2475: is he still on this list? The pointer over it (a device that hovers), the keyboard's focus in it, a press
// or a scroll on it in the last 1.5 s (a finger has no hover: each touch counts), or a held row on screen whose line
// (what happened, and Undo) he cannot see yet.
let listTouchSel = null, listTouchAt = 0, mouseAt = null;
const watchListTouch = sel => {
  if (listTouchSel !== null) { listTouchSel = sel; return; }
  listTouchSel = sel;
  const on = e => { try { const t = e.target; if (t && ((t.closest && t.closest(listTouchSel)) || (t.querySelector && t.querySelector(listTouchSel)))) listTouchAt = Date.now(); } catch (_) {} };
  for (const type of ["pointerdown", "touchstart", "touchmove", "scroll", "keydown"]) document.addEventListener(type, on, {capture: true, passive: true});
  // where the mouse is, hit-tested afresh each time it is asked (:hover can be stale after a redraw under a still pointer,
  // and a toast drawn over the list must not count as having left it)
  document.addEventListener("pointermove", e => { if (e.pointerType !== "touch") mouseAt = {x: e.clientX, y: e.clientY}; }, {capture: true, passive: true});
  document.documentElement.addEventListener("mouseleave", () => { mouseAt = null; });
};
const heldLineUnseen = sel => [...document.querySelectorAll(sel + " .row.held")].some(row => {
  const line = row.querySelector(".held-line"); if (!line) return false;
  const pane = (row.closest(".pane") || document.documentElement).getBoundingClientRect();
  const top = Math.max(0, pane.top), bottom = Math.min(innerHeight, pane.bottom);
  const r = row.getBoundingClientRect(), l = line.getBoundingClientRect();
  return r.bottom > top && r.top < bottom && (l.top < top || l.bottom > bottom);
});
export const pointerOrFocusIn = sel => () => {
  try {
    watchListTouch(sel);
    const hovers = typeof matchMedia === "function" && matchMedia("(hover: hover)").matches;
    const over = hovers && mouseAt !== null && document.elementsFromPoint(mouseAt.x, mouseAt.y).some(e => e.matches(sel));
    return over || (hovers && document.querySelector(sel + ":hover") !== null) || document.querySelector(sel + " :focus-visible") !== null || Date.now() - listTouchAt < 1500 || heldLineUnseen(sel);
  } catch (_) { return false; }
};
// The control the keyboard is on (its test id, "" for none), and the focus put back on one after a redraw took it away
// (a button disabled while its tick is on its way loses the focus to the page).
export const focusedTestId = () => { try { const a = document.activeElement; return (a && a.matches(":focus-visible") && a.dataset && a.dataset.testid) || ""; } catch (_) { return ""; } };
// To-do #3293 (UI review): the focus put on a control a tap just drew (its ring only where the browser shows one: a keyboard).
export const focusTestId = id => () => { try { const el = document.querySelector('[data-testid="' + CSS.escape(id) + '"]'); if (el) el.focus({preventScroll: true}); } catch (_) {} };
// the first one on screen (story #625: the chat's filter has a button in the lane's head and one in the phone's bar)
export const focusSel = sel => () => { try { const el = [...document.querySelectorAll(sel)].find(e => e.getClientRects().length); if (el) el.focus({preventScroll: true}); } catch (_) {} };
// An opened Work row (or the question in it) scrolled into view by the least scroll, never its top above the lane's
// pinned bar; one that is closed, or is all in view, moves nothing.
export const revealWorkRow = id => () => {
  try {
    const el = document.querySelector('[data-testid="' + CSS.escape(id) + '"]');
    if (!el || (el.classList.contains("slim") && !el.classList.contains("open"))) return;
    const lane = el.closest(".pane"); if (!lane) return;
    const r = el.getBoundingClientRect(), l = lane.getBoundingClientRect(), bar = lane.querySelector(".lane-head");
    const by = Math.min(r.bottom + 12 - Math.min(l.bottom, innerHeight), r.top - l.top - (bar ? bar.offsetHeight : 0) - 6);
    if (by > 0) lane.scrollTop += by;
  } catch (_) {}
};
export const refocusTestId = id => () => {
  try {
    const a = document.activeElement;
    // left alone when the focus is somewhere he put it since: only a lost focus, or one a redraw left on another control of a to-do row
    if (id === "" || (a && a !== document.body && a.isConnected && !a.disabled && !(a.closest(".row.todo") && a.dataset.testid !== id))) return;
    const el = document.querySelector('[data-testid="' + id + '"]');
    if (el && el.focus) el.focus({preventScroll: true, focusVisible: true});
  } catch (_) {}
};
// to-do #2480: after a touch arrow moved a story, once the list has redrawn: focus that story's arrow (the other one when
// it is now disabled, at an end), bring its row into view and flash it, so a second tap moves the same story again
export const focusMoved = id => alt => () => {
  requestAnimationFrame(() => {
    let el = document.getElementById(id);
    if (!el || el.disabled) el = document.getElementById(alt);
    if (!el) return;
    const row = el.closest(".plan-drag-row");
    if (row && row.scrollIntoView) row.scrollIntoView({block: "center"}); // the middle: never under the lane's sticky bar
    if (el.focus) el.focus({preventScroll: true});
    const card = row && row.querySelector(".row");
    if (card) { card.classList.remove("move-flash"); void card.offsetWidth; card.classList.add("move-flash"); setTimeout(() => card.classList.remove("move-flash"), 1800); }
  });
};
export const focusById = id => () => {
  const el = document.getElementById(id);
  if (el && el.focus) el.focus();
};
// A CSS custom property through the CSSOM (#2008: the lanes' widths). The board's CSP (style-src 'self') refuses a
// style ATTRIBUTE but not this; board/tools/shots.mjs --csp proves it in Brave.
export const setVar = el => name => value => () => { el.style.setProperty(name, value); };
// A grip's pointer: its x, and the capture that keeps the moves coming while the finger is off the 9 px line.
export const pointerX = e => typeof e.clientX === "number" ? e.clientX : 0;
export const capturePointer = e => () => {
  const t = e.currentTarget;
  try { if (t && t.setPointerCapture && e.pointerId != null) t.setPointerCapture(e.pointerId); } catch (_) { /* a pointer already gone */ }
};
// #2019: the tab is hidden. Not web-html's visibilityState: its FFI (web-html 4.x) returns document.readyState, so
// it always parses as Visible.
export const pageHidden = () => document.visibilityState === "hidden";
// The dock layout's drags (docs/plans/2026-12-11-board-dock-layout.md): the pointer's y, an element's box, and
// whether a pointerdown began on a control (a title line's ⋯ / × / List / Graph buttons are not drag handles).
export const pointerY = e => typeof e.clientY === "number" ? e.clientY : 0;
export const boundingRect = el => () => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, width: r.width, height: r.height}; };
export const onControl = e => { const t = e.target; return !!(t && t.closest && t.closest("button, input, select, textarea, a")); };
// Only the main button starts a drag (a right- or ctrl-click's pointerup can be eaten by the context menu); no button
// held any more ends it.
export const pointerButton = e => typeof e.button === "number" ? e.button : 0;
export const pointerButtons = e => typeof e.buttons === "number" ? e.buttons : 1;
// Enter presses a focused control only inside a lane's ⋯ menu (Move to by keyboard), or on the ⋯ itself; elsewhere a
// button keeps the focus a click left there and Enter stays the row cursor's Open.
export const inLaneMenu = e => { const t = e.target; return !!(t && t.closest && (t.closest(".lane-menu") || t.closest(".lane-btn[aria-expanded]"))); };
// to-do #2015: a tap inside the reactions bar or on what opens it (the open bar closes on any other tap)
export const inReactBar = e => { const t = e.target; return !!(t && t.closest && t.closest(".react-bar, .react-btn, .reaction-badge")); };
export const keyboardFocused = e => { const t = e.target; try { return !!(t && t.matches && t.matches(":focus-visible")); } catch (_) { return false; } };
// A Copy button (Component.Markdown): the exact text on the clipboard. navigator.clipboard where the page has it (a
// secure context; WKWebView and Safari want the click's user activation, so this runs in the click's own turn), else
// a hidden textarea and execCommand("copy"). The button gets data-copied (its "Copied" word, by CSS) for 1.5 s; Halogen
// never sets that attribute, so it leaves it alone.
const copyFallback = text => {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.className = "copy-scratch";
  document.body.appendChild(ta);
  ta.select();
  try { ta.setSelectionRange(0, text.length); } catch (_) { /* not every engine */ }
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
  document.body.removeChild(ta);
  return ok;
};
export const copyText = text => e => () => {
  const t = e && e.target;
  const btn = t && t.closest ? t.closest(".copy-btn") : null;
  const mark = ok => {
    if (!btn) return;
    btn.setAttribute("data-copied", ok ? "yes" : "no");
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => btn.removeAttribute("data-copied"), 1500);
  };
  if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext !== false) {
    navigator.clipboard.writeText(text).then(() => mark(true), () => mark(copyFallback(text)));
  } else {
    mark(copyFallback(text));
  }
};

// The chat box (#composer) grows with its text, up to 40% of the window, then scrolls. Text arrives in many ways, so:
// input and paste events, focus, a wrapped value setter (script or dictation setting .value), and while focused a 250 ms
// check of scrollHeight (dictation that inserts text with no event at all). The height goes through the CSSOM (the CSP
// refuses a style attribute). `rule` is Component.ChatHelpers.composerHeight.
// To-do #2015: scroll a text box so its caret shows. At the end: its end. Elsewhere: where the caret's line is, measured
// on a hidden copy of the box with the text up to the caret (a textarea cannot say where its caret is drawn).
const caretIntoView = el => {
  const at = el.selectionEnd == null ? el.value.length : el.selectionEnd;
  if (at >= el.value.length) { el.scrollTop = el.scrollHeight; return; }
  const cs = getComputedStyle(el), m = document.createElement("div");
  for (const p of ["boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "wordSpacing", "tabSize", "overflowWrap", "wordBreak"]) m.style[p] = cs[p];
  m.style.position = "absolute"; m.style.visibility = "hidden"; m.style.top = "0"; m.style.left = "-9999px"; m.style.whiteSpace = "pre-wrap"; m.style.height = "auto";
  m.textContent = el.value.slice(0, at) + "\u200b";
  document.body.appendChild(m);
  const y = m.scrollHeight, line = parseFloat(cs.lineHeight) || 20;
  m.remove();
  if (y > el.scrollTop + el.clientHeight) el.scrollTop = y - el.clientHeight + 4;
  else if (y - line < el.scrollTop) el.scrollTop = Math.max(0, y - line - 4);
};

export const growComposer = rule => () => {
  const fit = el => {
    if (!el || el.id !== "composer" || el.localName === "message-box") return; // #527: that box grows and scrolls by board.css
    if (!el.offsetParent) { el.style.height = ""; return; } // hidden pane: nothing to measure (it is fitted on focus)
    const top = el.scrollTop;
    // to-do #2291: the "auto" below shrinks the box for a moment, the log over it grows, and a log at its end has its
    // scrollTop clamped (19 px at 320 wide) before the box is its height again: the log's place is put back after
    const log = document.querySelector(".chatlog"), logTop = log ? log.scrollTop : 0;
    el.style.height = "auto"; // natural one-row height, so scrollHeight is the content's
    // story #277 review: with pictures or files in the tray the box gives up more room, so on a phone at Huge text the
    // paperclip and Send stay on screen
    // to-do #2244: of what the keyboard leaves (the visual viewport), and never past the box's own max-height, so a box
    // the CSS caps still scrolls inside (an inline overflow "hidden" under a max-height hid his newest lines)
    const seen = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
    const most = parseFloat(getComputedStyle(el).maxHeight);
    const cap = Math.min(Math.round(seen * (document.querySelector(".shot-tray") ? 0.2 : 0.4)), most > 0 ? Math.round(most) : Infinity);
    const edge = el.offsetHeight - el.clientHeight; // the borders (the box is border-box)
    const want = rule(el.scrollHeight + edge)(cap);
    el.style.height = want + "px";
    el.style.overflowY = el.scrollHeight + edge > cap ? "auto" : "hidden";
    if (log && log.scrollTop !== logTop) log.scrollTop = logTop;
    // to-do #2015: the "auto" above took the box back to its top, so after a long paste he saw its first lines and not
    // where he was typing. The box keeps its place and, while he is in it, brings the caret into view.
    el.scrollTop = top;
    if (document.activeElement === el && el.scrollHeight > el.clientHeight) caretIntoView(el);
  };
  // story #281: while the app's dictation writes the box (read-only then), its newest words stay in view: a box past its
  // cap scrolls to its end on every write, as the words arrive (they were landing below its visible part)
  const follow = el => { if (el.readOnly && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight; };
  const comp = () => document.getElementById("composer");
  let timer = null, last = -1;
  const tick = () => { const el = comp(); if (!el) return; const h = el.scrollHeight + "/" + el.value.length + "/" + window.innerHeight; if (h !== last) { last = h; fit(el); } };
  document.addEventListener("input", e => fit(e.target), true);
  document.addEventListener("paste", e => setTimeout(() => fit(e.target), 0), true);
  document.addEventListener("focusin", e => { if (e.target && e.target.id === "composer") { fit(e.target); last = -1; if (!timer) timer = setInterval(tick, 250); } });
  document.addEventListener("focusout", e => { if (e.target && e.target.id === "composer") { if (timer) { clearInterval(timer); timer = null; } setTimeout(() => fit(comp()), 0); } });
  window.addEventListener("resize", () => fit(comp()));
  if (window.visualViewport) window.visualViewport.addEventListener("resize", () => fit(comp())); // to-do #2244: the keyboard
  const proto = HTMLTextAreaElement.prototype, d = Object.getOwnPropertyDescriptor(proto, "value");
  if (d && d.set) Object.defineProperty(proto, "value", { get: d.get, configurable: true, set(v) { d.set.call(this, v); if (this.id === "composer") { fit(this); follow(this); } } });
  // Halogen draws the box after the page starts; fit it when it appears (and after a send empties it)
  // and when the tray of pictures and files comes or goes (story #277 review: its cap changes then, not only on a key)
  // A new picture or file scrolls the (capped) tray to it, so a too-big file's reason is never below the fold.
  let hadTray = false, items = 0;
  new MutationObserver(() => {
    const el = comp();
    if (el && !el.dataset.fitted) { el.dataset.fitted = "1"; fit(el); }
    const t = document.querySelector(".shot-tray"), tray = !!t;
    if (tray !== hadTray) { hadTray = tray; fit(el); }
    const n = t ? t.children.length : 0;
    if (t && n > items) t.scrollTop = t.scrollHeight;
    items = n;
  }).observe(document.body, {childList: true, subtree: true});
};

export const touchKeyboard = () => typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;
// To-do #3072: does the board bring up a keyboard over half the screen by putting the focus in a box? On a touch screen
// yes, so a Reply there leaves the box alone and he speaks, or taps the box. Not touchKeyboard: an iPad with a Pencil or
// a trackpad says "fine pointer" with no keyboard there. `m`: the device the app says it is ("" in a browser), whether
// the app says a hardware keyboard is connected, the media query, and the touch points of what calls itself a Mac (an
// iPad's browser does).
export const fingersOnly = m => !m.hardware && (m.kind === "iPhone" || m.kind === "iPad" || (m.kind === "" && (m.coarse || (/^Mac/.test(m.platform) && m.touchPoints > 1))));
const keyboardNow = () => ["up", "down", "hardware"].includes(globalThis.nrKeyboard) ? globalThis.nrKeyboard : ""; // the app says (BoardShell keyboardScript); "" in a browser
export const fingerTyping = kind => () => fingersOnly({kind, hardware: keyboardNow() === "hardware", coarse: touchKeyboard(),
  platform: (typeof navigator !== "undefined" && navigator.platform) || "", touchPoints: (typeof navigator !== "undefined" && navigator.maxTouchPoints) || 0});
// He is typing already, so his keyboard is up: the app knows; in a browser, a text box had the focus when his finger
// came down (the tap itself may move it).
const typable = el => !!el && !el.readOnly && !el.disabled && (el.isContentEditable || el.localName === "textarea" || (el.localName === "input" && !/^(button|checkbox|radio|range|file|submit|reset|color)$/.test(el.type)));
let typedAt = -1e9;
export const watchTyping = () => {
  if (typeof document === "undefined") return;
  document.addEventListener("pointerdown", () => { typedAt = typable(document.activeElement) ? nowMs() : -1e9; }, {capture: true, passive: true});
};
export const isTyping = () => keyboardNow() ? keyboardNow() === "up" : typable(document.activeElement) || nowMs() - typedAt < 1500;
// A lane's scroll back to its top (story #149: a story's page never opens mid-page). `slug`: the lane's (plan).
export const scrollTopSel = sel => () => { const el = document.querySelector(sel); if (el) el.scrollTop = 0; };
export const scrollTopOf = slug => () => {
  const el = document.querySelector(".pane.p-" + slug);
  if (el) el.scrollTop = 0;
};

// To-do #2494: a lane's place in its list, kept while a page is open over it and given back after (once).
const lanePlace = {};
export const keepLanePlace = slug => () => { const el = document.querySelector(".pane.p-" + slug); if (el) lanePlace[slug] = el.scrollTop; };
export const backToLanePlace = slug => () => {
  const el = document.querySelector(".pane.p-" + slug);
  if (el && lanePlace[slug] !== undefined) el.scrollTop = lanePlace[slug];
  delete lanePlace[slug];
};

// Story #177: the lane bar scrolls sideways on a narrow screen; the selected tab is brought into sight after the next
// render (a route at start runs before the bar is drawn).
export const revealTab = id => () => {
  setTimeout(() => { const el = document.getElementById(id); if (el && el.scrollIntoView) el.scrollIntoView({block: "nearest", inline: "nearest"}); }, 60);
};

// To-do #1013 (msg #1112): on the iPhone a poll's scroll to the end landed while his finger (or its fling) was moving the
// chat: the list jumped back, skipped, or would not leave the end. Who is scrolling: a touch on the page, then every
// scroll event while it lasts and for 300 ms after the last one (the fling decelerating); a wheel the same. A scroll the
// board makes itself, with nobody touching, does not count.
// To-do #2271 (UI review): a tap is not a scroll. The 300 ms after a lift count only when his finger (or a held mouse)
// moved the page; a tap (the pill, Send) leaves the end followed at once. Leaving the end (Board's ChatScrolled) asks
// userActed: a touch, a press or a key in the last 600 ms (a card he opened scrolls the log after his tap).
const userScroll = {touching: 0, mouse: false, moved: false, until: 0, acted: -1e9, on: false};
const nowMs = () => (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
export const watchUserScroll = () => {
  if (userScroll.on || typeof document === "undefined") return;
  userScroll.on = true;
  const settle = () => { userScroll.until = nowMs() + 300; };
  const act = () => { userScroll.acted = nowMs(); };
  const opt = {capture: true, passive: true};
  document.addEventListener("touchstart", e => { userScroll.touching = e.touches ? e.touches.length : 1; userScroll.moved = false; act(); }, opt);
  const up = e => { userScroll.touching = e.touches ? e.touches.length : 0; act(); if (userScroll.moved) settle(); };
  document.addEventListener("touchend", up, opt);
  document.addEventListener("touchcancel", up, opt);
  document.addEventListener("wheel", () => { settle(); act(); }, opt);
  // a mouse held down (a scrollbar dragged, text being selected) and the keys (arrows, Page Up, Home) are his too
  document.addEventListener("pointerdown", e => { if (e.pointerType !== "touch") { userScroll.mouse = true; userScroll.moved = false; act(); } }, opt);
  const mouseUp = e => { if (e.pointerType !== "touch") { userScroll.mouse = false; act(); if (userScroll.moved) settle(); } };
  document.addEventListener("pointerup", mouseUp, opt);
  document.addEventListener("pointercancel", mouseUp, opt);
  document.addEventListener("keydown", e => { const t = e.target; if (!(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || "")))) { settle(); act(); } }, opt); // typing in the box is not scrolling
  document.addEventListener("scroll", () => {
    if (userScroll.touching > 0 || userScroll.mouse) { userScroll.moved = true; settle(); }
    else if (nowMs() < userScroll.until) settle(); // a fling going on after the lift
  }, opt);
};
export const userScrolling = () => userScroll.touching > 0 || userScroll.mouse || nowMs() < userScroll.until;
export const userActed = () => userScrolling() || nowMs() < userScroll.acted + 600;

// To-do #1257: "sometimes I grab with my thumb and nothing happens". A long press on one of Claude's notes opens its
// reactions. That press used to be four Halogen touch listeners on every note: listeners the page must answer before
// the phone may start a scroll (not passive), and a touchstart and the first touchmove each redrew the whole board. A
// drag that began on a note while the page was busy (a redraw, a poll's notes) waited on it, or never started. Now one
// passive listener on the document for each event, no state until the press is long: `fire` gets the note's id
// (data-press) after 500 ms of a still finger; a move past 10 px, a lift, a second finger or a scroll drops it.
// Story #323: hands-free ends on a press, a scroll or a key anywhere. Passive capture listeners on the document, once;
// nothing is swallowed. The Hands-free switch itself says "switch" (its own click toggles it).
let touches = false;
export const watchTouches = fire => () => {
  if (touches || typeof document === "undefined") return;
  touches = true;
  const onSwitch = e => { try { return !!(e.target && e.target.closest && e.target.closest("[data-hf-switch]")); } catch (_) { return false; } };
  const press = e => fire(onSwitch(e) ? "switch" : "tap")();
  document.addEventListener("pointerdown", press, {capture: true, passive: true});
  document.addEventListener("wheel", () => fire("tap")(), {capture: true, passive: true});
  document.addEventListener("keydown", e => fire(onSwitch(e) && /^(Enter| |Spacebar)$/.test(e.key) ? "switch" : "key")(), {capture: true, passive: true});
};

let longPress = null;
export const watchLongPress = fire => () => {
  if (longPress || typeof document === "undefined") return;
  longPress = {timer: null, x: 0, y: 0, live: 0, gen: 0, el: null, y0: 0, eat: false};
  const drop = () => { longPress.live = 0; if (longPress.timer) { clearTimeout(longPress.timer); longPress.timer = null; } };
  const opt = {capture: true, passive: true};
  document.addEventListener("touchstart", e => {
    drop(); longPress.eat = false;
    const t = e.target, el = t && t.closest ? t.closest("[data-press]") : null;
    if (!el || !e.touches || e.touches.length !== 1) return;
    const id = parseInt(el.getAttribute("data-press"), 10);
    if (!Number.isFinite(id)) return;
    longPress.x = e.touches[0].clientX; longPress.y = e.touches[0].clientY;
    // UI review: with the page busy (new notes drawn) one 500 ms timer ran before the touchmoves queued behind it, while
    // the phone had already scrolled the list under the finger, and the bar opened mid-drag. So the 500 ms are counted
    // only while the page is answering: five 100 ms ticks, and a tick more than 80 ms late (the page was jammed, his
    // moves may be waiting) starts the count again. On a busy page a press takes longer; a drag never opens it.
    // To-do #1290: "still" is the note under the finger, not the log's scrollTop. A note landing at the end moved the
    // log's scrollTop (the browser keeps the view where it was) while nothing moved under his finger, and the press died.
    const y0 = el.getBoundingClientRect().top, gen = longPress.live = ++longPress.gen;
    longPress.el = el; longPress.y0 = y0;
    const still = () => longPress.live === gen && el.isConnected && Math.abs(el.getBoundingClientRect().top - y0) <= 10;
    let count = 0, due = nowMs() + 100;
    const tick = () => {
      longPress.timer = null;
      if (!still()) return;
      // To-do #1338: a late tick no longer starts the count again (with 500+ notes each 1 s redraw made one late, and a
      // press took 0.9 to 1.1 s); it only does not count. His moves queued behind the jam are heard before the next
      // tick (input comes before timers) and drop the press there, so a drag still never opens it.
      const late = nowMs() - due;
      if (late <= 80) count += 1;
      if (count >= 5) { longPress.live = 0; longPress.eat = true; fire(id)(); return; }
      due = nowMs() + 100;
      longPress.timer = setTimeout(tick, 100);
    };
    longPress.timer = setTimeout(tick, 100);
  }, opt);
  document.addEventListener("touchmove", e => {
    if (!longPress.live) return;
    const p = e.touches && e.touches[0];
    if (!p || Math.abs(p.clientX - longPress.x) > 10 || Math.abs(p.clientY - longPress.y) > 10) drop();
  }, opt);
  document.addEventListener("touchend", drop, opt);
  document.addEventListener("touchcancel", drop, opt);
  // a scroll drops the press only when it moved the note under the finger (a drag the busy page heard late)
  document.addEventListener("scroll", () => { if (longPress.live && longPress.el && Math.abs(longPress.el.getBoundingClientRect().top - longPress.y0) > 10) drop(); }, opt);
  // To-do #1290: the lift after a long press is no tap. The browser may still send a click there, and with the bar just
  // opened (and brought into view) that click landed on a reaction, Reply or the bar's own note and closed it.
  document.addEventListener("click", e => { if (longPress.eat) { longPress.eat = false; e.preventDefault(); e.stopPropagation(); } }, true);
  document.addEventListener("touchend", () => { if (longPress.eat) setTimeout(() => { longPress.eat = false; }, 700); }, opt);
};

// To-do #1290: is the chat at its end (new notes follow) after this scroll? It used to be "within 40 px of the end", so a
// small pull up was undone by the next note. Now a scroll up that leaves the end by more than 2 px leaves it, and it is
// reached again within 40 px only on the way down (or at the very end). `was`: the board's answer before this scroll.
const lastTop = new WeakMap(), movedUp = new WeakMap();
export const chatMovedUp = el => () => movedUp.get(el) === true;
export const chatAtEnd = was => el => () => {
  const top = el.scrollTop, d = el.scrollHeight - top - el.clientHeight, prev = lastTop.get(el);
  lastTop.set(el, top);
  movedUp.set(el, prev !== undefined && top < prev - 0.5);
  if (d <= 2) return true;
  if (prev === undefined) return d < 40;
  if (top < prev - 0.5) return false;
  if (top > prev + 0.5) return d < 40;
  return was && d < 40;
};

// To-do #1290 (UI review): "Other…" on a card in the log: the new field gets the focus, and the field and the card's
// Send are brought into the log's view (at Huge text the Send sat under the log's edge).
export const revealOther = id => () => {
  setTimeout(() => {
    const f = document.getElementById(id); if (!f) return;
    const send = f.closest(".card") && f.closest(".card").querySelector(".card-send");
    // to-do #1338: in cut cards, their end first (the Send is the card's last line), then the log brings it into view
    const cs = f.closest(".cards"); if (cs) cs.scrollTop = cs.scrollHeight;
    (send || f).scrollIntoView({block: "nearest"});
    try { f.focus({preventScroll: true}); } catch (e) { f.focus(); }
  }, 30);
};

// To-do #1338: the chat log at its end stays at its end when its notes or its own box change size without a scroll
// (Huge text chosen at the end left it 297 px up, with no pill: no note came, so nothing followed). The board marks the
// log data-follow="1" while it follows the end (at the end, no bar open, nobody scrolling); when it turns "1" again (a
// reactions bar closed) the log goes back to its end at once.
// A question card taller than the log left no note in view at the end (Huge text on a phone). The cards are cut
// (--cards-max) so the newest note keeps 72 px, but only when the cut is worth it: not for 40 px or less (all but the
// card's border showed), and not in a log under 200 px (the keyboard up: the card he is typing in comes first). A cut
// card says "More below" (data-more) until it is scrolled to its end.
const pinned = new WeakSet();
const KEEP = 72, SMALL = 40, TINY = 200;
const cutCards = (el, c) => {
  const lh = el.clientHeight, room = lh - KEEP, whole = c.scrollHeight; // a scroller's scrollHeight: all of it, cut or not
  const cut = lh >= TINY && whole > room + SMALL ? Math.round(room) + "px" : "none";
  if (el.style.getPropertyValue("--cards-max") !== cut) el.style.setProperty("--cards-max", cut);
  moreOf(c);
};
const moreOf = c => {
  // UI review: not for the last 40 px (it covered the card's Send, and stayed with 2 px to go)
  const more = c.scrollTop + c.clientHeight < c.scrollHeight - 40 ? "1" : "0";
  if (c.dataset.more !== more) c.dataset.more = more;
};
// To-do #2271 ("text just moves around, even when I'm trying to grab it"): the chat never moves under his eyes. At the
// end (data-follow="1") it stays glued to the newest note; anywhere else the note at the top of what he sees stays
// exactly where it is on screen, whatever lands late above or below it (pictures, history, a card, the header's lines).
// Safari and the app's WKWebView have no CSS scroll anchoring, so the board keeps the place itself (and Chrome's is off,
// .chatlog's overflow-anchor: none, so both behave alike). The place is that note and its top on the page (the page's
// own scroll added back: a keyboard that scrolls the page moves nothing here); it is taken after every scroll, his or
// the board's, and put back after every change of size or of the notes, in the ResizeObserver and MutationObserver
// callbacks (after layout, before paint: no frame shows the move). While his finger or its fling moves the log
// (to-do #1013) the end is not forced; the place is kept, and the 1 s tick's followCatchUp goes to the end after.
const places = new WeakMap();
const pageY = () => (typeof window !== "undefined" ? window.scrollY || 0 : 0);
const notesOf = el => el.querySelector(":scope > .chatlog-notes");
export const markPlace = el => {
  const n = notesOf(el), kids = n ? n.children : [];
  if (!kids.length || el.clientHeight === 0) { places.delete(el); return; } // nothing drawn, or the log off screen
  const top = el.getBoundingClientRect().top;
  let lo = 0, hi = kids.length - 1; // the first note whose foot is below the log's top: notes go down the page in order
  while (lo < hi) { const mid = (lo + hi) >> 1; if (kids[mid].getBoundingClientRect().bottom > top + 1) hi = mid; else lo = mid + 1; }
  // the place is the first note that starts in view (what he reads from; a note cut at the top can change below its
  // top without moving it), one with an id when one is near (a time line is drawn anew when the note after it changes)
  const bottom = top + el.clientHeight;
  let node = kids[lo], plain = null;
  for (let j = lo; j < kids.length && j < lo + 8; j++) {
    const t = kids[j].getBoundingClientRect().top;
    if (t >= bottom) break;
    if (t < top - 0.5) continue;
    if (kids[j].id) { node = kids[j]; plain = null; break; }
    if (!plain) plain = kids[j];
  }
  if (plain) node = plain;
  places.set(el, {node, id: node.id || "", y: node.getBoundingClientRect().top + pageY(), st: el.scrollTop});
};
// To-do #2726: the end the log follows. It never goes past an unread message: Utils/Unread.js puts __endTop on the log,
// how far down it may go by itself (none, or Infinity: to its end).
const limitOf = el => el.__endTop ? el.__endTop() : Infinity;
export const toEnd = el => () => { el.scrollTop = Math.min(el.scrollHeight, limitOf(el)); };
export const keepPlace = el => {
  if (el.clientHeight === 0) { places.delete(el); return; }
  if (el.dataset.follow === "1") {
    if (!userScrolling()) { toEnd(el)(); markPlace(el); return; }
    // his finger is on it: the place is kept now, and the end is taken once he lets go (the 1 s tick can wait behind a
    // slow round, seconds on a slow link)
    if (!el.__again) el.__again = setTimeout(() => { el.__again = 0; keepPlace(el); }, 350);
  }
  // UI review: a place taken before a scroll whose event has not come yet (his finger, the pill's jump to the end) is
  // stale: putting it back undid his scroll (a slow drag off the end was pinned back, the pill did not go down)
  const p = places.get(el);
  if (p && Math.abs(el.scrollTop - p.st) <= 0.5) {
    // a note drawn again as a new element (it has an id: a message or a note) is found by it
    const node = p.node.isConnected ? p.node : (p.id ? document.getElementById(p.id) : null);
    if (node && el.contains(node)) {
      const dy = node.getBoundingClientRect().top + pageY() - p.y;
      if (Math.abs(dy) >= 0.5) el.scrollTop += dy;
    }
  }
  markPlace(el);
};
export const watchChatEnd = () => {
  if (typeof ResizeObserver !== "function") return;
  document.querySelectorAll(".chatlog[data-follow]").forEach(el => {
    if (!pinned.has(el)) {
      pinned.add(el);
      el.__pin = new ResizeObserver(() => { const c = el.querySelector(":scope > .cards"); if (c) cutCards(el, c); keepPlace(el); });
      el.__pin.observe(el);
      // a scroll nobody made while it follows (the log clamped as a note was drawn again, shorter then taller, with no
      // size change left for the observers to see) goes back to the end at once
      el.addEventListener("scroll", () => {
        if (el.dataset.follow === "1" && !userScrolling() && el.scrollHeight - el.scrollTop - el.clientHeight > 1 && Math.abs(el.scrollTop - limitOf(el)) > 1) toEnd(el)();
        markPlace(el);
      }, {passive: true});
      if (typeof MutationObserver === "function") {
        new MutationObserver(() => keepPlace(el)).observe(el, {attributes: true, attributeFilter: ["data-follow"]});
        // a part drawn now (the notes' box, a card that came up) is watched at once, not at the next tick
        new MutationObserver(() => watchChatEnd()).observe(el, {childList: true});
      }
      markPlace(el);
    }
    // the notes themselves: one put in or taken out above his place (history, a merge), a picture swapped in, a line
    // redrawn: put right at the end of the task that drew it, before it is painted (a redraw that measured the page half
    // way, the composer fitting its text, could leave the log clamped short of its end with no size change to observe)
    const n = notesOf(el);
    if (n && !pinned.has(n) && typeof MutationObserver === "function") new MutationObserver(() => keepPlace(el)).observe(n, {childList: true, subtree: true, characterData: true});
    // its parts drawn since (the notes' box, a card that came up) are watched too
    for (const c of el.children) if (!pinned.has(c)) {
      pinned.add(c); el.__pin.observe(c);
      if (c.classList.contains("cards")) {
        c.addEventListener("scroll", () => moreOf(c), {passive: true});
        // a tap on "More below" (the cards' own ::after, over their bottom edge) shows more of them; it never reaches
        // the option under it (a single-choice card answers on one tap)
        c.addEventListener("click", e => {
          if (e.target !== c || c.dataset.more !== "1" || e.clientY < c.getBoundingClientRect().bottom - 30) return;
          e.stopPropagation();
          c.scrollBy({top: Math.round(c.clientHeight * 0.7), behavior: "smooth"});
        });
      }
    }
  });
};

// The profile sheet is a dialog (aria-modal): Tab and Shift+Tab cycle inside it, and when it goes away the focus
// returns to what opened it (the Add profile or Edit button), if that is still on the page.
const SHEET_FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
let sheetOpener = null, sheetWatch = null;
// the sheet may be drawn by the board itself (a pairing waiting, a reload): whenever it appears with the focus outside
// it, the focus goes in (the Name field, else the first control, else the sheet), and what had it is remembered
const watchSheet = () => {
  let was = false;
  new MutationObserver(() => {
    const dlg = document.querySelector(".profile-sheet");
    if (dlg && !was) {
      const a = document.activeElement;
      if (!dlg.contains(a)) {
        sheetOpener = a && a !== document.body ? a : null;
        const f = dlg.querySelector("#profileName") || dlg.querySelector(SHEET_FOCUSABLE) || dlg;
        try { f.focus({preventScroll: true}); } catch (e) { f.focus(); }
      }
    } else if (!dlg && was) {
      const o = sheetOpener; sheetOpener = null;
      if (o && o.isConnected && o.focus && (!document.activeElement || document.activeElement === document.body)) o.focus();
    }
    was = !!dlg;
  }).observe(document.body, {childList: true, subtree: true});
};
export const sheetOpened = () => {
  const a = document.activeElement;
  if (a && a !== document.body) sheetOpener = a;
  if (!sheetWatch) { sheetWatch = true; watchSheet(); }
};
export const trapTab = e => trapTabIn(".profile-sheet")(e);
// story #357: the same wrap inside any open panel (the header's Claude menu and its confirm)
export const trapTabIn = sel => e => () => {
  const dlg = document.querySelector(sel);
  if (!dlg || e.key !== "Tab") return false;
  const els = [...dlg.querySelectorAll(SHEET_FOCUSABLE)].filter(x => x.getClientRects().length > 0);
  if (els.length === 0) { e.preventDefault(); dlg.focus(); return true; }
  const first = els[0], last = els[els.length - 1], a = document.activeElement;
  if (!dlg.contains(a) || a === dlg) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return true; }
  if (e.shiftKey && a === first) { e.preventDefault(); last.focus(); return true; }
  if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); return true; }
  return false;
};
// To-do #2291: a note's tapback bar floats over the log (it pushed the notes under it 60 px): above its note, as
// iMessage's, when the log has room there; else under it. Only a bar that would still be cut off scrolls the log.
export const placeReactBar = id => () => {
  requestAnimationFrame(() => {
    const bar = document.getElementById(id), log = bar && bar.closest(".chatlog");
    if (!bar || !log) return;
    const note = bar.parentElement.getBoundingClientRect(), lr = log.getBoundingClientRect(), h = bar.offsetHeight;
    bar.classList.toggle("above", note.top - lr.top >= h + 8);
    const r = bar.getBoundingClientRect();
    if (r.top < lr.top || r.bottom > lr.bottom) bar.scrollIntoView({block: "nearest"});
  });
};
