// His pictures for a message (docs/plans/2026-12-11-board-send-pictures.md): the image files in a paste, a drop or the
// file picker, a preview URL, and the bytes to upload (web/attach.js aiPrepImage: a PNG or JPEG of at most 2 MB and
// 2752 px goes as it is; anything bigger, and every GIF, WebP or HEIC, is drawn again as a JPEG). Nothing here writes
// HTML or a style attribute; the bytes go out through Bridge.Api (the key and the token).
const MAX_SIDE = 2752, KEEP_BYTES = 2 * 1024 * 1024;
const isPicture = f => !!f && /^image\//i.test(f.type || "");
const filesOf = list => Array.from(list || []);

// Story #277: the folders among dropped or pasted files. A folder from Finder comes as a File with no type that can never
// be read; only its DataTransferItem's entry says it is a directory, and only while the event runs, so it is marked then.
const folders = new WeakSet();
const isDirItem = i => { try { const en = i && i.webkitGetAsEntry && i.webkitGetAsEntry(); return !!(en && en.isDirectory); } catch (_) { return false; } };
export const fileIsFolder = f => !!f && folders.has(f);
// each File from its own item (marking folders); [] when none
const itemFiles = items => items.filter(i => i.kind === "file").flatMap(i => { const f = i.getAsFile(); if (f && isDirItem(i)) folders.add(f); return f ? [f] : []; });
// a paste: the files on the clipboard (a screenshot, a copied picture or a file copied in Finder); [] for words
export const pastedFiles = e => () => {
  const items = filesOf(e.clipboardData && e.clipboardData.items);
  if (items.some(i => i.kind === "string" && i.type === "text/plain")) return []; // cells from Numbers or Excel carry words AND a rendered picture: the words win
  return itemFiles(items);
};
// a drag over the pane carries files (not words or a link being dragged)
export const dragHasFiles = e => () => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));
// a file dropped anywhere else on the page must not replace the board with the file (installed once, from Main)
export const guardDrops = () => {
  const stop = e => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files") && !(e.target && e.target.closest && e.target.closest(".chat"))) { e.preventDefault(); e.dataTransfer.dropEffect = "none"; } };
  window.addEventListener("dragover", stop); window.addEventListener("drop", stop);
};
// the drag left the chat pane itself (not just one bubble inside it for another)
export const leftPane = e => () => { const to = e.relatedTarget, pane = e.currentTarget; return !(to && pane && pane.contains && pane.contains(to)); };
// a drop: every file, so the board can say "only pictures" about the rest
// (story #277: each File comes from its own item, which says whether it is a folder; dataTransfer.files when the items
// gave fewer, so nothing he dropped is lost)
export const droppedFiles = e => () => {
  const dt = e.dataTransfer, fromItems = itemFiles(filesOf(dt && dt.items)), all = filesOf(dt && dt.files);
  return fromItems.length >= all.length ? fromItems : all;
};
// Story #277: a file with no type and no extension (what an unmarked folder looks like)
export const fileUntyped = f => !!f && !f.type && !/\.[A-Za-z0-9]{1,10}$/.test(String(f.name || ""));
// the file picker: its files, then the input emptied so the same file can be picked again
export const inputFiles = e => () => {
  const t = e.target, fs = filesOf(t && t.files);
  try { if (t) t.value = ""; } catch (_) { /* a browser that refuses */ }
  return fs;
};
export const fileIsPicture = isPicture;
// the app's attach menu (a screenshot of the app, the photo library, the camera, files): its pictures, base64, as files
export const nativeFiles = pics => () => pics.flatMap((p, i) => {
  try {
    const s = atob(p.base64), b = new Uint8Array(s.length);
    for (let k = 0; k < s.length; k++) b[k] = s.charCodeAt(k);
    return [new File([b], "picture-" + (i + 1) + (p.mime === "image/png" ? ".png" : ".jpg"), {type: p.mime})];
  } catch (_) { return []; }
});
export const objectUrl = f => () => URL.createObjectURL(f);
// Story #277: what the board tells the bridge about a dropped or picked file to find it on the Mac.
export const fileInfo = f => ({name: String(f.name || ""), size: Number(f.size) || 0, modified: Number(f.lastModified) || 0});
// the app's Files picker (story #277): a file that is not a picture, as a File with no type (so it goes as a file)
export const nativeDocs = docs => () => docs.flatMap(d => {
  try {
    const s = atob(d.base64), b = new Uint8Array(s.length);
    for (let k = 0; k < s.length; k++) b[k] = s.charCodeAt(k);
    return [new File([b], d.name)];
  } catch (_) { return []; }
});
// A file's bytes, as they are (never opened, parsed or run here). EffectFnAff.
export const fileBytesImpl = file => (onError, onSuccess) => {
  let alive = true;
  file.arrayBuffer().then(b => { if (alive) onSuccess(b); }, () => { if (alive) onError(new Error("couldn't read that file")); });
  return (cancelError, onCancelerError, onCancelerSuccess) => { alive = false; onCancelerSuccess(); };
};
// Story #277: a path as the terminal types a dropped file: each space and shell character after a backslash.
export const terminalPath = p => String(p).replace(/([ \t'"\\()&;|<>*?$`!#{}\[\]])/g, "\\$1");

// EffectFnAff: (onError, onSuccess) -> canceler. Answers {bytes: ArrayBuffer, mime}.
export const prepImageImpl = file => (onError, onSuccess) => {
  let alive = true;
  (async () => {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error("couldn't read that picture (use PNG or JPEG)")); img.src = url; });
      const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height, longest = Math.max(w0, h0);
      if (!longest) throw new Error("couldn't read that picture");
      if (file.size <= KEEP_BYTES && longest <= MAX_SIDE) { // the bytes say what it is, not its label (a mislabelled file would be refused)
        const bytes = await file.arrayBuffer(), b = new Uint8Array(bytes.slice(0, 2));
        if (b[0] === 0x89 && b[1] === 0x50) return {bytes, mime: "image/png"};
        if (b[0] === 0xFF && b[1] === 0xD8) return {bytes, mime: "image/jpeg"};
      }
      const scale = longest > MAX_SIDE ? MAX_SIDE / longest : 1;
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w0 * scale)); c.height = Math.max(1, Math.round(h0 * scale));
      const g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); // a see-through picture on white, not black, as a JPEG
      g.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.85));
      if (!blob) throw new Error("couldn't convert that picture");
      return {bytes: await blob.arrayBuffer(), mime: "image/jpeg"};
    } finally { URL.revokeObjectURL(url); }
  })().then(r => { if (alive) onSuccess(r); }, err => { if (alive) onError(err instanceof Error ? err : new Error(String(err))); });
  return (cancelError, onCancelerError, onCancelerSuccess) => { alive = false; onCancelerSuccess(); };
};
