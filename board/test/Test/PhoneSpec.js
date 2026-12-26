// What a Halogen HTML value draws, for the Settings specs (msgs #456 / #458): every data-testid, class, aria-label and
// text in it, walked through the vdom's own objects (Elem, Attribute, Property, Text); a function is never called.
export const settingsFacts = html => {
  const out = [], seen = new Set();
  const walk = v => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const k = v.constructor && v.constructor.name;
    if (k === "Attribute" && v.value1 === "data-testid") out.push("testid=" + v.value2);
    if (k === "Attribute" && v.value1 === "aria-label") out.push("aria=" + v.value2);
    if (k === "Property" && v.value0 === "className") out.push("class=" + v.value1);
    if (k === "Property" && v.value0 === "value") out.push("value=" + v.value1); // to-do #1000: a field's value
    if (k === "Property" && v.value0 === "autofocus" && v.value1) out.push("autofocus"); // to-do #998: never by itself
    // to-do #3383: a menu (Component.Menu) carries its rows and headings, and its button's words, as attributes
    if (k === "Attribute" && v.value1 === "items") for (const r of JSON.parse(v.value2)) { if (r.g) out.push("heading=" + r.g); out.push("text=" + r.t); }
    if (k === "Attribute" && v.value1 === "face") out.push("text=" + v.value2);
    if (k === "Attribute" && v.value1 === "value") out.push("value=" + v.value2);
    if (k === "Text" && typeof v.value0 === "string") out.push("text=" + v.value0);
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(html);
  return out;
};
