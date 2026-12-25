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
