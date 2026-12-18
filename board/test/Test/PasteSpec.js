// A paste event as the browser hands it to the box's paste handler: clipboardData with its types and items. Each item
// is [kind, type]; a "file" item gives a file of that type (named after its type) from getAsFile.
export const pasteEventImpl = (items) => {
  const its = items.map(t => ({kind: t.value0, type: t.value1})).map(({kind, type}) => ({kind, type, getAsFile: () => (kind === "file" ? {name: type.replace("/", "."), type, size: 1, lastModified: 0} : null)}));
  const types = [...new Set(its.map(i => (i.kind === "file" ? "Files" : i.type)))];
  return {clipboardData: {types, items: its}};
};
export const noClipboard = {};
export const brokenClipboard = {get clipboardData() { throw new Error("refused"); }};
