// #1493, #1509: a text paste always reaches the chat box. About every other paste (plain Cmd+V and Superwhisper) did
// nothing in Brave after story #277 widened what the box's paste handler takes. The board may take a paste
// (preventDefault, Utils.Pictures.pastedFiles) only when the clipboard holds files and nothing else: any words, in any
// flavor (plain, HTML, RTF, a link; cells from Numbers or Excel carry words AND a rendered picture), are the browser's
// to paste, and so is a clipboard the browser will not show (no clipboardData, or one that throws).
export const filesOnly = e => () => {
  try {
    const dt = e.clipboardData;
    if (!dt) return false;
    const types = Array.from(dt.types || []), items = Array.from(dt.items || []);
    if (types.some(t => t !== "Files")) return false;
    if (items.length === 0 || items.some(i => i.kind !== "file")) return false;
    return true;
  } catch (_) { return false; }
};
