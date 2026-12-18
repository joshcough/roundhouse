// Component.Search's one DOM call (story #326, UI review): the box focused with its words selected, so a reopened
// search is replaced by the next typing, never appended to.
export const selectBox = () => {
  const el = document.getElementById("search-box");
  if (el) { el.focus(); if (el.select) el.select(); }
};
