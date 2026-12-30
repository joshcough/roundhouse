// Is it the very same value? A poll that brings nothing new hands back what the board holds already, so this says in one
// step that nothing derived from it has to be worked out again.
export const same = a => b => a === b;
export const sameFields = a => b => {
  if (a === b) return true;
  const ks = Object.keys(b);
  if (ks.length !== Object.keys(a).length) return false;
  for (const k of ks) if (a[k] !== b[k]) return false;
  return true;
};
// Plain data only: PureScript's records, arrays, Maybe and the like. Different lengths, keys or kinds end it at once.
export const alike = a => b => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || a.constructor !== b.constructor) return a !== a && b !== b;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => alike(x)(b[i]));
  const ks = Object.keys(b);
  return ks.length === Object.keys(a).length && ks.every(k => k in a && alike(a[k])(b[k]));
};
export const counted = name => f => x => {
  const g = globalThis, d = g.boardDraws || (g.boardDraws = {});
  d[name] = (d[name] || 0) + 1;
  return f(x);
};
