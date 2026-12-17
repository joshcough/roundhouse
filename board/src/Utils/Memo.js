// To-do #1338: the value kept under a key while it stays equal, so a lazy part of the page (Halogen.HTML.lazy compares
// its argument by reference) is not drawn again on the board's 1 s tick when nothing in it changed.
const kept = new Map();
export const keep = same => key => v => {
  const o = kept.get(key);
  if (o !== undefined && same(o)(v)) return o;
  kept.set(key, v);
  return v;
};
// what `make` gives for `sig`, worked out again only when the key's sig changed
const made = new Map();
export const keepOn = key => sig => make => {
  const o = made.get(key);
  if (o !== undefined && o.sig === sig) return o.v;
  const v = make();
  made.set(key, {sig, v});
  return v;
};
