// To-do #3383: the board's own drop-down, a custom element `pick-menu` that answers as a <select> does (`value`, a
// `change` event) and looks as Night Roll's menus do (roundhouse-ui NightRollMenu). Component.Menu draws it; the button is
// in the element, the open menu at the end of <body>, over every sheet. It is part of the page, so the camera button's
// picture has it in it (Utils/Draw.js, and the app's own picture of the screen).
//
// While it is open a press outside it only closes it, as in the native menus, with one exception: a press on the camera
// goes through and the menu stays until the picture is taken (`nr-pictured`, from Utils/Draw.js cameraHidden).
const TAG = "pick-menu", CAMERA = ".capture-btn";
export const searchOver = 12; // a longer list can be searched
const GAP = 4, EDGE = 8;

const plain = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// Where the menu goes: under its button, over it when there is no room below, always whole inside `b`, or as tall as fits
// and scrolling. `was`: the side it opened on ("below", "over", "" when it opens), so typing a search never makes it jump
// over its button.
export const place = ({button: a, menu: size, room: b, was}) => {
  const top = Math.min(Math.max(a.top, b.top), b.bottom), bottom = Math.min(Math.max(a.bottom, b.top), b.bottom);
  const w = Math.min(size.w, b.right - b.left);
  let x = a.left; if (x + w > b.right) x = a.right - w;
  x = Math.min(Math.max(x, b.left), b.right - w);
  const below = b.bottom - bottom - GAP, above = top - GAP - b.top;
  const need = Math.min(140, size.h); // a few rows: with less than that on both sides it goes over the button
  const side = was && (was === "below" ? below : above) >= need ? was === "below" : size.h <= below ? true : size.h <= above ? false : below >= above;
  const room = side ? below : above;
  if (room < need) {
    const h = Math.min(size.h, b.bottom - b.top);
    return {x, y: Math.min(Math.max(bottom + GAP, b.top), b.bottom - h), w, h, side: "below"};
  }
  const h = Math.min(size.h, room);
  return {x, y: side ? bottom + GAP : top - GAP - h, w, h, side: side ? "below" : "over"};
};

// The rows a search leaves: every word he typed is somewhere in the row's words, whatever the case or the accents.
export const matching = items => query => {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return items.filter(i => { const t = plain(i.t + " " + (i.n || "")); return words.every(w => t.includes(w)); });
};

// Letters typed in a list that has no search: within a second they make one word; the same letter again goes to the next
// row that starts with it. typed, at: what the last letter gave. Gives {typed, at, row} (row: -1 for none).
export const typeTo = ({names, lit, typed: had, at, letter, now}) => {
  const l = plain(letter), old = now - at > 1000 ? "" : had;
  const again = old !== "" && [...old].every(c => c === l), typed = again ? old : old + l;
  const from = typed.length === 1 ? lit + 1 : Math.max(lit, 0);
  for (let k = 0; k < names.length; k++) { const r = (from + k) % names.length; if (plain(names[r]).startsWith(typed)) return {typed, at: now, row: r}; }
  return {typed, at: now, row: -1};
};

const make = (tag, cls, attrs = {}) => { const e = document.createElement(tag); if (cls) e.className = cls; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const chevron = up => {
  const NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"), p = document.createElementNS(NS, "path");
  for (const [k, v] of [["viewBox", "0 0 12 8"], ["class", "pick-arrow"], ["aria-hidden", "true"]]) s.setAttribute(k, v);
  for (const [k, v] of [["d", up ? "M1.5 6.5 6 2l4.5 4.5" : "M1.5 1.5 6 6l4.5-4.5"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.7"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"]]) p.setAttribute(k, v);
  s.appendChild(p); return s;
};
const seen = e => !!e && e.getClientRects().length > 0;
// the camera he can press now: on screen, with nothing (a sheet) over it
const camera = () => [...document.querySelectorAll(CAMERA)].find(c => {
  if (c.disabled || !seen(c)) return false;
  const r = c.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!at && c.contains(at);
});

// While a choice is saved its button may be off, or its row may move and be drawn again: either way the browser drops the
// focus. It goes back to the button, or to the one with its name, unless he has gone elsewhere meanwhile.
const keepFocus = button => {
  const end = performance.now() + 3000, stop = () => { clearInterval(t); removeEventListener("pointerdown", stop, true); removeEventListener("keydown", stop, true); };
  const t = setInterval(() => {
    const a = document.activeElement, b = (button.id && document.getElementById(button.id)) || button;
    if (performance.now() > end || (a && a !== document.body && a !== b)) stop();
    else if (a !== b && b.isConnected && !b.disabled) b.focus({preventScroll: true});
  }, 60);
  addEventListener("pointerdown", stop, true); addEventListener("keydown", stop, true);
};

let count = 0;

// One open menu: its panel, its keys, its place. `el` is the pick-menu it belongs to.
class Open {
  constructor(el, byKey) {
    this.el = el; this.lit = -1; this.litBy = ""; this.query = ""; this.was = {typed: "", at: -1e9}; this.side = ""; this.ptr = "";
    this.id = "pick-" + ++count;
    const p = this.panel = make("div", "pick-panel", {id: this.id, "data-testid": (el.getAttribute("data-testid") || "pick") + ".menu"});
    this.search = null;
    if (el.items.length > searchOver) {
      const s = this.search = make("input", "pick-search", {type: "text", role: "combobox", placeholder: "Search", "aria-label": "Search: " + el.label, "aria-expanded": "true", "aria-autocomplete": "list", "aria-controls": this.id + "-list", autocomplete: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "done", "data-testid": (el.getAttribute("data-testid") || "pick") + ".search"});
      s.addEventListener("input", () => { this.query = s.value; this.draw(); this.light(this.query.trim() && this.rows.length ? 0 : this.chosen(), "key"); this.put(); });
      p.appendChild(s);
    }
    const box = make("div", "pick-scroll");
    this.list = make("div", "pick-list", {id: this.id + "-list", role: "listbox", tabindex: "-1", "aria-label": el.label});
    this.none = make("p", "pick-none", {role: "status"});
    this.up = make("div", "pick-more up"); this.up.appendChild(chevron(true)); this.down = make("div", "pick-more down"); this.down.appendChild(chevron(false));
    box.append(this.list, this.up, this.down); p.append(this.none, box);
    const shut = make("button", "pick-shut", {type: "button", tabindex: "-1"}); shut.textContent = "Close the menu"; shut.addEventListener("click", () => this.close()); p.appendChild(shut); // for a screen reader: the way out
    this.list.addEventListener("scroll", () => this.edges());
    p.addEventListener("click", e => { const r = e.target.closest && e.target.closest(".pick-row"); if (r) this.choose(this.rows.indexOf(r)); });
    p.addEventListener("pointermove", e => { // a pointer at rest over a list that moves does not take the light from the keys
      const at = e.screenX + " " + e.screenY; if (e.pointerType === "touch" || at === this.ptr) return; this.ptr = at;
      const r = e.target.closest && e.target.closest(".pick-row"); this.light(r ? this.rows.indexOf(r) : -1, "pointer");
    });
    p.addEventListener("pointerleave", () => { if (this.litBy === "pointer") this.light(-1, "pointer"); });
    p.addEventListener("mousedown", e => { if (e.target !== this.search) e.preventDefault(); }); // the focus stays where the keys are heard
    document.body.appendChild(p);
    el.button.setAttribute("aria-expanded", "true"); el.button.setAttribute("aria-controls", this.id + "-list");
    this.draw(); this.put();
    const c = this.chosen(); this.light(byKey ? Math.max(c, 0) : -1, "key"); if (c >= 0) this.reveal(c, true);
    // under a finger the search waits for a tap: its keyboard would cover the list
    const quick = this.search && !matchMedia("(pointer: coarse)").matches ? this.search : this.list;
    quick.focus({preventScroll: true});
    this.on = [
      [window, "keydown", e => this.key(e)], [window, "pointerdown", e => this.press(e)], [window, "resize", () => this.put()],
      [window, "scroll", e => { if (!p.contains(e.target)) this.follow(); }], [document, "nr-pictured", () => this.close(document.activeElement && document.activeElement.matches(CAMERA))],
      ...(window.visualViewport ? [[visualViewport, "resize", () => this.put()], [visualViewport, "scroll", () => this.put()]] : []),
    ];
    for (const [t, k, f] of this.on) t.addEventListener(k, f, true);
    p.classList.add("shown");
  }

  chosen() { return this.shown.findIndex(i => i.v === this.el.value); }

  draw() {
    const el = this.el, items = this.shown = matching(el.items)(this.query);
    this.rows = []; this.list.textContent = "";
    let group = "", into = this.list;
    items.forEach((i, n) => {
      if ((i.g || "") !== group) {
        group = i.g || ""; into = this.list;
        if (n) this.list.appendChild(make("div", "pick-line", {"aria-hidden": "true"}));
        if (group) { into = make("div", "pick-group", {role: "group", "aria-label": group}); const h = make("div", "pick-heading", {"aria-hidden": "true"}); h.textContent = group; into.appendChild(h); this.list.appendChild(into); }
      }
      const on = i.v === el.value, r = make("div", "pick-row", {role: "option", id: `${this.id}-${n}`, "aria-selected": String(on), "data-value": i.v});
      if (i.n && i.n !== i.t) r.title = i.n;
      const tick = make("span", "pick-tick", {"aria-hidden": "true"}), words = make("span", "pick-words"); tick.textContent = on ? "\u2713" : ""; words.textContent = i.t;
      if (!el.acts) r.appendChild(tick);
      r.appendChild(words); into.appendChild(r); this.rows.push(r);
    });
    this.none.textContent = items.length ? "" : `Nothing matches \u201c${this.query.trim()}\u201d`;
    this.lit = -1;
  }
  // the board drew its rows again while it is open: the same row stays lit, and the list where it was
  again() {
    const v = this.lit >= 0 ? this.shown[this.lit].v : null, by = this.litBy, top = this.list.scrollTop;
    this.draw(); this.list.scrollTop = top; this.light(this.shown.findIndex(i => i.v === v), by); this.put();
  }

  light(n, by) {
    if (this.rows[this.lit]) this.rows[this.lit].classList.remove("lit", "by-key");
    this.lit = n; this.litBy = by;
    const r = this.rows[n], heard = this.search || this.list;
    if (r) { r.classList.add("lit"); if (by === "key") { r.classList.add("by-key"); this.reveal(n); } }
    for (const e of new Set([heard, this.list])) if (r && by === "key") e.setAttribute("aria-activedescendant", r.id); else e.removeAttribute("aria-activedescendant");
  }
  reveal(n, middle) {
    const r = this.rows[n], l = this.list; if (!r) return;
    const a = r.getBoundingClientRect(), b = l.getBoundingClientRect(), room = 30; // clear of the "more" edges
    if (middle) { if (a.bottom > b.bottom || a.top < b.top) l.scrollTop += (a.top + a.bottom - b.top - b.bottom) / 2; }
    else if (n === 0) l.scrollTop = 0;
    else if (n === this.rows.length - 1) l.scrollTop = l.scrollHeight;
    else if (a.top < b.top + room) l.scrollTop += a.top - b.top - room;
    else if (a.bottom > b.bottom - room) l.scrollTop += a.bottom - b.bottom + room;
    this.edges();
  }
  edges() {
    const l = this.list, more = l.scrollHeight - l.clientHeight;
    this.up.classList.toggle("on", more > 1 && l.scrollTop > 4); this.down.classList.toggle("on", more > 1 && l.scrollTop < more - 4);
  }

  // Its place, measured again: it opened, the window or the keyboard changed, or a search left fewer rows.
  put() {
    const p = this.panel, vv = window.visualViewport, cs = getComputedStyle(p), safe = k => parseFloat(cs.getPropertyValue("scroll-margin-" + k)) || 0;
    if (seen(this.el.button)) { const r = this.el.button.getBoundingClientRect(); this.at = {left: r.left, right: r.right, top: r.top, bottom: r.bottom}; }
    const v = vv ? {l: vv.offsetLeft, t: vv.offsetTop, w: vv.width, h: vv.height} : {l: 0, t: 0, w: innerWidth, h: innerHeight};
    const b = {left: v.l + Math.max(EDGE, safe("left")), right: v.l + v.w - Math.max(EDGE, safe("right")), top: v.t + Math.max(EDGE, safe("top")), bottom: v.t + v.h - Math.max(EDGE, safe("bottom"))};
    p.style.pointerEvents = "none"; const cam = camera(); p.style.pointerEvents = ""; // the menu itself is not what lies over it
    const c = cam && cam.getBoundingClientRect(); // never over the camera
    if (c && c.bottom <= this.at.top) b.top = Math.max(b.top, c.bottom + GAP);
    p.style.maxHeight = "none"; p.style.maxWidth = `min(${b.right - b.left}px, calc(420px * var(--ts, 1)))`;
    if (this.search && !this.wide) this.wide = p.offsetWidth; // a search never makes it narrower
    if (this.wide) p.style.minWidth = Math.min(this.wide, b.right - b.left) + "px";
    const top = this.list.scrollTop, f = place({button: this.at, menu: {w: Math.ceil(p.offsetWidth), h: p.offsetHeight}, room: b, was: this.side});
    this.side ||= f.side;
    p.style.maxHeight = f.h + "px"; p.style.left = f.x + "px"; p.style.top = f.y + "px"; this.list.scrollTop = top;
    this.edges();
  }
  // What it hangs from moved: it goes along, and closes when that is out of sight.
  follow() {
    const r = this.el.button.getBoundingClientRect();
    if (seen(this.el.button) && (r.bottom < 0 || r.top > innerHeight)) this.close(); else this.put();
  }

  press(e) {
    const t = e.target;
    if (this.panel.contains(t) || this.el.button.contains(t)) return; // the button's own click closes it
    if (t.closest && t.closest(CAMERA)) return;
    e.stopPropagation(); this.close();
    // the press only closes it: what follows of it reaches nothing either
    const stop = x => { x.stopPropagation(); if (x.type === "click" || x.type === "contextmenu") { x.preventDefault(); off(); } if (x.type === "mousedown") x.preventDefault(); };
    const kinds = ["mousedown", "touchstart", "pointerup", "mouseup", "click", "contextmenu"], off = () => { for (const k of kinds) window.removeEventListener(k, stop, true); };
    for (const k of kinds) window.addEventListener(k, stop, {capture: true, passive: false});
    const over = () => { window.removeEventListener("pointerup", over, true); window.removeEventListener("pointercancel", over, true); setTimeout(off, 400); };
    window.addEventListener("pointerup", over, true); window.addEventListener("pointercancel", over, true);
  }

  key(e) {
    const k = e.key, typing = e.target === this.search, n = this.rows.length, cam = document.activeElement && document.activeElement.matches(CAMERA) ? document.activeElement : null;
    if (e.isComposing) return e.stopPropagation();
    if (k === "Tab") { // by the camera, which can take its picture of the open menu, then on from the button
      const c = !cam && !e.shiftKey && camera();
      if (c || (cam && e.shiftKey)) { e.preventDefault(); e.stopPropagation(); (c || this.search || this.list).focus({preventScroll: true}); }
      else this.close();
      return;
    }
    if (cam && (k === "Enter" || k === " ")) return e.stopPropagation(); // its own press
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const act = {
      ArrowDown: () => this.light(this.lit < 0 ? Math.max(this.chosen(), 0) : Math.min(this.lit + 1, n - 1), "key"),
      ArrowUp: () => this.light(this.lit < 0 ? n - 1 : Math.max(this.lit - 1, 0), "key"),
      PageDown: () => this.light(Math.min(Math.max(this.lit, 0) + 8, n - 1), "key"), PageUp: () => this.light(Math.max(this.lit - 8, 0), "key"),
      Home: typing ? null : () => this.light(0, "key"), End: typing ? null : () => this.light(n - 1, "key"),
      Enter: () => { if (this.lit >= 0) this.choose(this.lit); }, " ": typing ? null : () => { if (this.lit >= 0) this.choose(this.lit); },
      Escape: () => this.close(),
    }[k];
    e.stopPropagation();
    if (act) {
      if (e.repeat && (k === "Enter" || k === " ")) { e.preventDefault(); return; }
      e.preventDefault(); if (cam) (this.search || this.list).focus({preventScroll: true}); if (n || k === "Escape") act();
    } else if (!typing && k.length === 1 && k !== " ") {
      if (this.search) this.search.focus({preventScroll: true}); // the letter lands in it
      else { e.preventDefault(); const r = this.was = typeTo({...this.was, names: this.shown.map(i => i.t), lit: this.lit, letter: k, now: performance.now()}); if (r.row >= 0) this.light(r.row, "key"); }
    }
  }

  choose(n) { const i = this.shown[n]; if (!i) return; this.close(); this.el.chose(i.v); }

  // The focus goes back to the button, unless something outside took it.
  close(quiet) {
    if (this.closed) return; this.closed = true;
    for (const [t, k, f] of this.on) t.removeEventListener(k, f, true);
    const a = document.activeElement, mine = !a || a === document.body || this.panel.contains(a) || a.matches(CAMERA);
    this.panel.remove(); this.el.menu = null;
    this.el.button.setAttribute("aria-expanded", "false"); this.el.button.removeAttribute("aria-controls");
    if (mine && !quiet) this.el.button.focus({preventScroll: true});
  }
}

export const install = () => {
  if (typeof customElements === "undefined" || typeof document === "undefined" || customElements.get(TAG)) return;
  customElements.define(TAG, class extends HTMLElement {
    static get observedAttributes() { return ["items", "value", "label", "face", "off", "button-id"]; }
    constructor() {
      super();
      this.items = []; this.menu = null; this.mine = null; // mine: what he chose, until the board says what it is now
      const b = this.button = make("button", "pick-btn", {type: "button", "aria-haspopup": "listbox", "aria-expanded": "false"});
      this.words = make("span", "pick-face"); b.append(this.words, chevron(false));
      b.addEventListener("click", e => { e.stopPropagation(); if (this.menu) this.menu.close(); else this.show(e.detail === 0); });
      b.addEventListener("keydown", e => { if (!this.menu && !e.altKey && !e.metaKey && !e.ctrlKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); e.stopPropagation(); this.show(true); } });
    }
    connectedCallback() { if (this.button.parentNode !== this) this.appendChild(this.button); this.draw(); }
    disconnectedCallback() { if (this.menu) this.menu.close(true); clearTimeout(this.timer); }
    attributeChangedCallback(name, was, now) {
      if (name === "items") { try { this.items = JSON.parse(now) || []; } catch (_) { this.items = []; } }
      if (name === "value") this.mine = null;
      if (was !== now) this.draw();
      if (this.menu && was !== now) { if (this.button.disabled) this.menu.close(); else if (name === "items" || name === "value") this.menu.again(); }
    }
    get value() { return this.mine ?? this.getAttribute("value") ?? ""; }
    get label() { return this.getAttribute("label") || ""; }
    get acts() { return this.hasAttribute("acts"); } // a list of things to do: nothing in it stays chosen
    draw() {
      const v = this.value, i = this.items.find(x => x.v === v), words = i ? i.t : this.getAttribute("face") || (this.items[0] ? this.items[0].t : "");
      this.words.textContent = words; this.button.disabled = this.hasAttribute("off");
      this.button.title = i && i.n ? i.n : words;
      this.button.setAttribute("aria-label", this.label ? `${this.label}: ${words}` : words);
      const id = this.getAttribute("button-id"); if (id) this.button.id = id;
    }
    show(byKey) { if (!this.button.disabled && this.items.length) this.menu = new Open(this, byKey); }
    chose(v) {
      if (v === this.value && !this.acts) return;
      this.mine = v;
      if (document.activeElement === this.button) keepFocus(this.button);
      this.dispatchEvent(new Event("change", {bubbles: true}));
      if (this.acts) { this.mine = null; return; }
      this.draw();
      clearTimeout(this.timer); this.timer = setTimeout(() => { this.mine = null; this.draw(); }, 5000); // a choice that was refused does not stay on the button
    }
  });
};
