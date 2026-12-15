// Which of the <details> an HTML value draws are open, in order (msg #890: a watcher card's passes; the newest is
// open, the rest folded). Walked through the vdom's own objects, as htmlFacts does; a function is never called.
export const openFolds = html => {
  const out = [], seen = new Set();
  const walk = v => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v.constructor && v.constructor.name === "Elem" && v.value1 === "details") out.push(JSON.stringify(v.value2, (k, x) => typeof x === "function" ? undefined : x).includes('"open"'));
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(html);
  return out;
};
