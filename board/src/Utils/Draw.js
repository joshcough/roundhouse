// Story #512: the board's own picture of itself (Utils/Draw.purs), with no question to him. Every
// element that is on screen is copied with the style the browser computed for it, so nothing is decided again inside the
// picture: not the phone rules (pointer, hover, width), not a wrapped line, not a scroll place. The copy is one SVG
// (foreignObject) drawn on a canvas. No library and no network; nothing is written into the page.
// What it cannot draw (a frame, a video, a picture that is not loaded) is left out as an empty box and counted, so the
// sheet can say so. What must never be in a picture (a password box, anything in [data-secret]) is a filled box.
const PROPS = `display position float clear box-sizing top right bottom left z-index width height
margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left
border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style
border-top-color border-right-color border-bottom-color border-left-color border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius
border-collapse border-spacing table-layout vertical-align
background-color background-image background-position-x background-position-y background-size background-repeat background-origin background-clip
box-shadow outline-width outline-style outline-color outline-offset opacity visibility overflow-x overflow-y clip-path transform transform-origin rotate scale translate filter
flex-direction flex-wrap justify-content align-items align-content align-self justify-self justify-items order row-gap column-gap
grid-template-columns grid-template-rows grid-template-areas grid-auto-flow grid-auto-columns grid-auto-rows grid-row-start grid-row-end grid-column-start grid-column-end
color font-family font-size font-weight font-style font-stretch font-variant-numeric font-variant-caps font-feature-settings font-kerning line-height letter-spacing word-spacing
text-align text-align-last text-indent text-transform text-overflow text-shadow text-decoration-line text-decoration-style text-decoration-color text-decoration-thickness text-underline-offset text-wrap-style
white-space-collapse text-wrap-mode white-space overflow-wrap word-break line-break hyphens tab-size direction unicode-bidi -webkit-line-clamp -webkit-font-smoothing
list-style-type list-style-position list-style-image counter-increment counter-reset object-fit object-position aspect-ratio appearance accent-color color-scheme caption-side writing-mode zoom`.split(/\s+/);
const SHAPE = "display visibility opacity color fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset transform transform-origin font-family font-size font-weight text-anchor dominant-baseline letter-spacing marker-end marker-start".split(" ");
// each box is as big as it is: it neither grows nor shrinks again
const FIXED = "flex-grow:0;flex-shrink:0;flex-basis:auto;min-width:0;min-height:0;max-width:none;max-height:none;animation:none;transition:none;";
const NEAR = 200; // px past the edge that are still copied (a badge or a shadow that hangs out)
const SECRET = "[data-secret],input[type=password]";
const clean = t => t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
// Lines are not decided again either: where a line of words ends on the screen, the copy has a break, and it wraps
// nowhere else. flow: the box of the last thing on the line so far (at: null when there is none).
const newLine = (flow, r) => !!flow.at && (r.top + r.bottom) / 2 > flow.at.bottom;
const wide = rs => [...rs].filter(r => r.width > 0);
const wordsOf = (node, flow, keeps) => { // the text in pieces, a break between every two
  const t = node.data, g = document.createRange(), cuts = [];
  if (!t.trim()) return [t];
  const at = (a, b) => { g.setStart(node, a); g.setEnd(node, b); return wide(g.getClientRects()); };
  const flat = rs => rs.every(r => (r.top + r.bottom) / 2 < rs[0].bottom);
  const all = at(0, t.length); if (!all.length) return [t];
  // a new line that the text's own line end makes needs no break
  const step = (a, r) => { if (newLine(flow, r) && !(keeps && /\n\s*$/.test(t.slice(Math.max(0, a - 80), a)))) cuts.push(a); flow.at = r; };
  if (flat(all)) step(t.search(/\S/), all[0]);
  else for (const m of t.matchAll(/\S+/g)) {
    const a = m.index, b = a + m[0].length, rs = at(a, b); if (!rs.length) continue;
    if (flat(rs)) step(a, rs[0]);
    else for (let k = a, n; k < b; k = n) { n = k + (t.codePointAt(k) > 0xffff ? 2 : 1); const [r] = at(k, n); if (r) step(k, r); } // a word broken inside
  }
  if (keeps && /\n\s*$/.test(t)) flow.at = null;
  const out = []; let from = 0; for (const c of cuts) { out.push(t.slice(from, c)); from = c; } out.push(t.slice(from)); return out;
};
// backgrounds that scroll with what is in the box (the soft edges of a strip): where they are now, in px
const scrolledBack = (el, cs) => {
  const list = p => cs.getPropertyValue(p).split(/,\s*/), at = list("background-attachment"); if (!at.includes("local")) return "";
  const x = list("background-position-x"), y = list("background-position-y"), size = list("background-size");
  const go = (pos, i, axis) => {
    const [all, seen, by] = axis ? [el.scrollHeight, el.clientHeight, el.scrollTop] : [el.scrollWidth, el.clientWidth, el.scrollLeft], p = pos[i % pos.length];
    if (at[i % at.length] !== "local" || !/^[\d.]+%$/.test(p)) return p;
    const z = size[i % size.length].split(" ")[axis] || "auto", own = z.endsWith("px") ? parseFloat(z) : z.endsWith("%") ? all * parseFloat(z) / 100 : 0;
    return own ? px(parseFloat(p) / 100 * (all - own) - by) : p;
  };
  const n = list("background-size").length;
  return `background-position-x:${Array.from({length: n}, (_, i) => go(x, i, 0)).join(",")};background-position-y:${Array.from({length: n}, (_, i) => go(y, i, 1)).join(",")};`;
};
const px = n => Math.round(n * 1000) / 1000 + "px";

// {svg, missing, blanked}: the page as one SVG, w by h CSS pixels.
const copyPage = (scale = 1) => {
  const w = innerWidth, h = innerHeight, doc = document.implementation.createHTMLDocument(""), names = new Map();
  let missing = 0, blanked = 0;
  const name = css => { let n = names.get(css); if (!n) names.set(css, n = "c" + names.size); return n; };
  const read = (cs, props) => { let s = ""; for (const p of props) { const v = cs.getPropertyValue(p); if (v !== "") s += p + ":" + v + ";"; } return s; };
  const pseudo = (el, which) => {
    const cs = getComputedStyle(el, which), c = cs.content;
    if (!c || c === "none" || c === "normal" || cs.display === "none") return "";
    return `content:${c};` + read(cs, PROPS) + "animation:none;transition:none;";
  };
  const boxed = (el, cs, tag, more) => {
    const e = doc.createElement(tag); e.setAttribute("class", name(read(cs, PROPS) + FIXED + more)); return e;
  };
  // a picture's pixels (this page's own: a data: or blob: URL, or the bridge's)
  const pixels = (src, iw, ih, r) => {
    const k = Math.min(1, Math.max(r.width * scale / iw, r.height * scale / ih) || 1), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(iw * k)); c.height = Math.max(1, Math.round(ih * k));
    c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  };
  const shape = el => {
    const e = el.cloneNode(false); e.removeAttribute("style"); e.removeAttribute("class");
    for (const a of [...e.attributes]) if (/^on/i.test(a.name)) e.removeAttribute(a.name);
    e.setAttribute("class", name(read(getComputedStyle(el), SHAPE) + "animation:none;transition:none;"));
    for (const c of el.childNodes) if (c.nodeType === 1) { if (!/^(script|style)$/i.test(c.localName)) e.appendChild(shape(c)); } else if (c.nodeType === 3) e.appendChild(doc.createTextNode(clean(c.data)));
    return e;
  };
  const inside = (r, c) => r.right > c.l - NEAR && r.left < c.r + NEAR && r.bottom > c.t - NEAR && r.top < c.b + NEAR;
  // clip: what of the page can be seen here; sx, sy: how far the box around it is scrolled
  const copy = (el, clip, sx, sy, wraps, line) => {
    const cs = getComputedStyle(el), tag = el.localName;
    if (cs.display === "none" || /^(script|style|link|meta|noscript|template|head|title)$/.test(tag)) return null;
    if (el.checkVisibility && !el.checkVisibility() && cs.display !== "contents") return null;
    const r = el.getBoundingClientRect(), svg = tag === "svg";
    let more = "";
    if (cs.position === "sticky") { // where it is stuck now: measured against where it would be
      const was = el.style.position; el.style.position = "relative";
      const n = el.getBoundingClientRect(); el.style.position = was;
      sx -= r.left - n.left; sy -= r.top - n.top; more += "position:relative;top:auto;right:auto;bottom:auto;left:auto;";
    }
    if ((sx || sy) && cs.position !== "fixed") {
      const t = cs.translate === "none" ? [0, 0] : cs.translate.split(" ").map(parseFloat);
      if (cs.display === "inline") more += `position:relative;left:${px(-sx)};top:${px(-sy)};`;
      else if (cs.display !== "contents") more += `translate:${px((t[0] || 0) - sx)} ${px((t[1] || 0) - sy)};`;
    }
    if (cs.webkitLineClamp && cs.webkitLineClamp !== "none") more += "display:-webkit-box;-webkit-box-orient:vertical;";
    if (wraps && /px$/.test(cs.marginRight)) more += `margin-right:${parseFloat(cs.marginRight) - .1}px;`; // rounding must not send the last box of a full row to the next one
    if (tag !== "textarea" && tag !== "input") more += {normal: "white-space:nowrap;", "pre-wrap": "white-space:pre;", "break-spaces": "white-space:pre;"}[cs.whiteSpace] || "";
    const hidden = v => v !== "visible" && v !== "clip";
    if (hidden(cs.overflowX) || hidden(cs.overflowY)) more += "overflow:hidden;" + scrolledBack(el, cs);
    if (el.matches(SECRET) && !(tag === "input" && !el.value)) { // an empty box hides nothing
      blanked++; return boxed(el, cs, "div", more + (cs.display.startsWith("inline") ? "display:inline-block;" : "display:block;") + `width:${px(r.width)};height:${px(r.height)};box-sizing:border-box;padding:0;background:#929CC2;color:transparent;`); }
    const flat = cs.display === "inline" || cs.display === "contents" || cs.display.startsWith("table");
    if (!flat && !inside(r, clip) && !svg) return boxed(el, cs, tag === "input" || tag === "textarea" || tag === "select" || tag === "button" || tag === "img" ? "div" : tag, more + "visibility:hidden;");
    if (svg) {
      const e = el.cloneNode(false); for (const a of ["style", "class"]) e.removeAttribute(a);
      e.setAttribute("class", name(read(cs, PROPS) + read(cs, SHAPE) + FIXED + more));
      for (const c of el.children) e.appendChild(shape(c));
      return e;
    }
    if (tag === "img" || tag === "canvas") {
      let src = "";
      try { const iw = tag === "img" ? el.naturalWidth : el.width, ih = tag === "img" ? el.naturalHeight : el.height; if (iw && ih && (tag === "canvas" || el.complete)) src = pixels(el, iw, ih, r); } catch (_) { src = ""; }
      const e = boxed(el, cs, src ? "img" : "div", more); if (src) e.setAttribute("src", src); else if (r.width > 2 && r.height > 2 && inside(r, {...clip, l: clip.l + NEAR, t: clip.t + NEAR, r: clip.r - NEAR, b: clip.b - NEAR})) missing++;
      return e;
    }
    if (/^(iframe|video|object|embed|audio)$/.test(tag)) { missing++; return boxed(el, cs, "div", more); }
    const e = boxed(el, cs, tag, more), cls = e.getAttribute("class");
    const before = pseudo(el, "::before"), after = pseudo(el, "::after");
    if (before || after) { // its own class: the pseudo boxes are this element's
      const own = "p" + names.size; names.set(own + "|" + before + "|" + after, {own, before, after}); e.setAttribute("class", cls + " " + own);
    }
    for (const a of el.attributes) if (/^(data-(?!testid)|open$|start$|value$|type$|rows$|cols$|colspan$|rowspan$|reversed$|disabled$|size$|dir$|lang$|multiple$)/.test(a.name)) { try { e.setAttribute(a.name, clean(a.value)); } catch (_) { /* no XML name */ } }
    if (tag === "input" || tag === "textarea") {
      if (tag === "input") { e.setAttribute("value", clean(el.value)); if (el.checked) e.setAttribute("checked", ""); }
      else { e.textContent = clean(el.value); }
      if (el.placeholder && !el.value) {
        e.setAttribute("placeholder", clean(el.placeholder)); const p = getComputedStyle(el, "::placeholder"), own = "p" + names.size;
        names.set(own + "|ph", {own, holder: `color:${p.color};opacity:${p.opacity};`}); e.setAttribute("class", e.getAttribute("class") + " " + own);
      }
      return e;
    }
    if (tag === "select") { for (const o of el.options) if (o.selected) { const x = doc.createElement("option"); x.setAttribute("selected", ""); x.textContent = clean(o.textContent); e.appendChild(x); } return e; }
    let c = clip;
    if (hidden(cs.overflowX) || hidden(cs.overflowY)) c = {l: Math.max(clip.l, r.left), t: Math.max(clip.t, r.top), r: Math.min(clip.r, r.right), b: Math.min(clip.b, r.bottom)};
    const through = cs.display === "contents", cx = through ? sx : el.scrollLeft, cy = through ? sy : el.scrollTop;
    const wrap = through ? wraps : cs.display.endsWith("flex") && cs.flexWrap !== "nowrap", keeps = /^(pre|break)/.test(cs.whiteSpace);
    const flow = cs.display === "inline" && line ? line : {at: null}; // a link's words are on the lines of the text it is in
    for (const k of el.childNodes) {
      if (k.nodeType === 3) {
        let to = e; if ((cx || cy) && k.data.trim()) { to = doc.createElement("span"); to.setAttribute("class", name(`position:relative;left:${px(-cx)};top:${px(-cy)};`)); e.appendChild(to); }
        wordsOf(k, flow, keeps).forEach((t, i) => { if (i) to.appendChild(doc.createElement("br")); to.appendChild(doc.createTextNode(clean(t))); });
      } else if (k.nodeType === 1) {
        const ks = getComputedStyle(k), out = ks.position === "absolute" || ks.position === "fixed" || ks.float !== "none", d = ks.display;
        if (d.startsWith("inline-") || (d === "inline" && /^(img|svg|canvas)$/.test(k.localName))) { // a box on the line, by the room it takes
          const q = k.getBoundingClientRect(), r = {top: q.top - (parseFloat(ks.marginTop) || 0), bottom: q.bottom + (parseFloat(ks.marginBottom) || 0)};
          if (!out && q.width) { if (newLine(flow, r)) e.appendChild(doc.createElement("br")); flow.at = r; }
        } else if (k.localName === "br" || (d !== "inline" && d !== "none" && d !== "contents" && !out)) flow.at = null;
        const x = copy(k, c, cx, cy, wrap, flow); if (x) e.appendChild(x);
      }
    }
    return e;
  };
  const root = document.documentElement, rs = getComputedStyle(root), page = document.scrollingElement || root;
  const all = {l: 0, t: 0, r: w, b: h}, body = doc.createElement("div");
  // the page's own scroll is the root's; its body is copied as a box of its own
  const b = copy(document.body, all, page.scrollLeft, page.scrollTop);
  if (b) { const d = doc.createElement("div"); d.setAttribute("class", b.getAttribute("class")); d.append(...b.childNodes); body.appendChild(d); }
  body.setAttribute("class", name(read(rs, PROPS) + `position:relative;display:block;width:${px(w)};height:${px(h)};margin:0;overflow:hidden;background-color:${opaque(rs.backgroundColor) || opaque(getComputedStyle(document.body).backgroundColor) || "Canvas"};`));
  let css = "";
  for (const [k, v] of names) {
    if (typeof v === "string") css += `.${v}{${k}}\n`;
    else { if (v.before) css += `.${v.own}::before{${v.before}}\n`; if (v.after) css += `.${v.own}::after{${v.after}}\n`; if (v.holder) css += `.${v.own}::placeholder{${v.holder}}\n`; }
  }
  const NS = "http://www.w3.org/2000/svg", s = document.implementation.createDocument(NS, "svg", null), top = s.documentElement;
  top.setAttribute("width", w); top.setAttribute("height", h); // its own size: Safari misplaces boxes in a scaled one, so the canvas scales it
  const st = s.createElementNS(NS, "style"); st.textContent = clean(css); top.appendChild(st);
  const f = s.createElementNS(NS, "foreignObject"); f.setAttribute("width", w); f.setAttribute("height", h); f.appendChild(s.importNode(body, true)); top.appendChild(f);
  return {svg: new XMLSerializer().serializeToString(s), missing, blanked, w, h};
};
const opaque = c => c && c !== "transparent" && !/^rgba\(.*, 0\)$/.test(c) ? c : "";

// {blob, missing, blanked}. Rejects when this browser cannot draw it.
const drawPage = async () => {
  const scale = globalThis.devicePixelRatio || 1, p = copyPage(scale), img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(p.svg);
  await img.decode();
  const c = document.createElement("canvas"); c.width = Math.round(p.w * scale); c.height = Math.round(p.h * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise(ok => c.toBlob(ok, "image/png"));
  if (!blob) throw new Error("no picture");
  return {blob, missing: p.missing, blanked: p.blanked};
};

// EffectFnAff: {ok, files (one, or none), missing (how many things are empty boxes in it), blanked (secrets covered)}. Never fails.
export const drawImpl = (onError, onSuccess) => {
  const none = {ok: false, files: [], missing: 0, blanked: 0};
  const late = new Promise(r => setTimeout(() => r(null), 8000)); // never a dead button
  Promise.race([drawPage(), late]).then(p => onSuccess(p ? {ok: true, files: [new File([p.blob], "screen.png", {type: "image/png"})], missing: p.missing, blanked: p.blanked} : none), () => onSuccess(none));
  return (e, onCancelError, onCancelSuccess) => onCancelSuccess();
};

// The camera itself is never in a picture, whoever takes it: hidden (its place kept) from the tap until there is one.
// The browser takes the focus off a camera that is hidden: it is put back, unless something else has it by then (to-do #3266).
let cameraFocus = null;
export const cameraHidden = on => () => {
  if (on) { const at = document.activeElement; cameraFocus = at && at.matches(".capture-btn") ? at : null; }
  document.documentElement.classList.toggle("capturing", on);
  if (on) return;
  const at = document.activeElement;
  if (cameraFocus && (!at || at === document.body) && cameraFocus.isConnected) cameraFocus.focus({preventScroll: true});
  cameraFocus = null;
  document.dispatchEvent(new Event("nr-pictured")); // an open drop-down was in it, and closes now (Utils/PickMenu.js)
};
