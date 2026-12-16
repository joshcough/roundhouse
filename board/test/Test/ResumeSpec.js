// The class of the element a data-testid names in a Halogen HTML value (to-do #925: "Stop it" is the style guide's red
// Destructive button), walked through the vdom's own objects as TodoPicturesSpec.htmlFacts does; "" when none.
export const classOfImpl = id => html => {
  const seen = new Set();
  let found = null;
  const walk = v => {
    if (found !== null || v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      if (v.some(p => p && p.constructor && p.constructor.name === "Attribute" && p.value1 === "data-testid" && p.value2 === id)) {
        const c = v.find(p => p && p.constructor && p.constructor.name === "Property" && p.value0 === "className");
        found = c ? String(c.value1) : "";
        return;
      }
      v.forEach(walk);
      return;
    }
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(html);
  return found === null ? "" : found;
};

// Whether the element a data-testid names is disabled (its `disabled` property), false when none.
export const disabledOfImpl = id => html => {
  const seen = new Set();
  let found = null;
  const walk = v => {
    if (found !== null || v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      if (v.some(p => p && p.constructor && p.constructor.name === "Attribute" && p.value1 === "data-testid" && p.value2 === id)) {
        const d = v.find(p => p && p.constructor && p.constructor.name === "Property" && p.value0 === "disabled");
        found = !!(d && d.value1);
        return;
      }
      v.forEach(walk);
      return;
    }
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(html);
  return found === true;
};
