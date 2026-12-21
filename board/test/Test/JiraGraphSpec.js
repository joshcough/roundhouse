// To-do #1907: the drawing's size and the zoom buttons' state in a Halogen HTML value, for the spec (as htmlFacts walks
// it: the vdom's own objects; a function is never called): "width=…", "height=…", "viewBox=…" of an svg element's
// attributes and "disabled" for each disabled button.
export const sizeFacts = html => {
  const out = [], seen = new Set();
  const walk = v => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const k = v.constructor && v.constructor.name;
    if (k === "Attribute" && ["width", "height", "viewBox"].includes(v.value1)) out.push(v.value1 + "=" + v.value2);
    if (k === "Property" && v.value0 === "disabled" && v.value1 === true) out.push("disabled");
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(html);
  return out;
};

// To-do #1928: every svg class attribute in a Halogen HTML value ("class=node jira cat-new ready-go ..."), walked as above.
export const classFacts = html => {
  const out = [], seen = new Set();
  const walk = v => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const k = v.constructor && v.constructor.name;
    if (k === "Attribute" && v.value1 === "class") out.push("class=" + v.value2);
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(html);
  return out;
};
