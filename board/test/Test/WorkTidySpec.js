// The texts under the element a data-testid names in a Halogen HTML value (to-do #932: the model and its ▾ are one
// piece), in order; [] when none. Walks the vdom's own objects as TodoPicturesSpec.htmlFacts does.
const textsIn = v => {
  const out = [], seen = new Set();
  const walk = x => {
    if (x === null || typeof x !== "object" || seen.has(x)) return;
    seen.add(x);
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x.constructor && x.constructor.name === "Text" && typeof x.value0 === "string") out.push(x.value0);
    for (const k of Object.keys(x)) walk(x[k]);
  };
  walk(v);
  return out;
};
const props = (arr, id) => Array.isArray(arr) && arr.some(p => p && p.constructor && p.constructor.name === "Attribute" && p.value1 === "data-testid" && p.value2 === id);
export const textsUnderImpl = id => html => {
  const seen = new Set();
  let found = null;
  const walk = v => {
    if (found !== null || v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (v.constructor && v.constructor.name === "Elem" && props(v.value2, id)) { found = textsIn(v.value3); return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(html);
  return found === null ? [] : found;
};
