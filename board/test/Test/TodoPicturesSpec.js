// What a Halogen HTML value draws, for the specs (to-do #212): every data-testid, img src, link href, role and text in it, walked
// through the vdom's own objects (Elem, Attribute, Property, Text); a function is never called.
export const htmlFacts = html => {
  const out = [], seen = new Set();
  const walk = v => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const k = v.constructor && v.constructor.name;
    if (k === "Attribute" && v.value1 === "data-testid") out.push("testid=" + v.value2);
    if (k === "Elem" && Array.isArray(v.value2)) { // to-do #3734: an element with a test id that is switched off
      const id = v.value2.find(p => p?.value1 === "data-testid");
      if (id && v.value2.some(p => p?.value0 === "disabled" && p.value1 === true)) out.push("off=" + id.value2);
    }
    if (k === "Property" && v.value0 === "src") out.push("src=" + v.value1);
    if (k === "Property" && v.value0 === "href") out.push("href=" + v.value1); // story #177: where a link goes
    if (k === "Attribute" && v.value1 === "role") out.push("role=" + v.value2);
    if (k === "Attribute" && v.value1 === "aria-expanded") out.push("aria-expanded=" + v.value2); // to-do #1272: a row says whether it is open
    if (k === "Attribute" && v.value1 === "aria-pressed") out.push("aria-pressed=" + v.value2); // story #505: which mode a switch shows
    if (k === "Attribute" && v.value1 === "aria-label") out.push("aria-label=" + v.value2); // to-do #3253: what a screen reader is told
    if (k === "Attribute" && v.value1 === "aria-disabled") out.push("aria-disabled=" + v.value2); // to-do #3412: a button that can do nothing now
    // to-do #3383: a menu (Component.Menu) carries its rows and headings, and its button's words, as attributes
    if (k === "Attribute" && v.value1 === "items") for (const r of JSON.parse(v.value2)) { if (r.g) out.push("heading=" + r.g); out.push("text=" + r.t); }
    if (k === "Attribute" && v.value1 === "face") out.push("text=" + v.value2);
    if (k === "Text" && typeof v.value0 === "string") out.push("text=" + v.value0);
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(html);
  return out;
};
