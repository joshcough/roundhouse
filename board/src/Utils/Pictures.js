// His pictures for a message (docs/plans/2026-12-11-board-send-pictures.md): the image files in a paste, a drop or the
// file picker, a preview URL, and the bytes to upload (web/attach.js aiPrepImage: a PNG or JPEG within the road's budget
// goes as it is; anything bigger, and every GIF, WebP or HEIC, is drawn again as a JPEG: BUDGETS). Nothing here writes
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
export const bytesUrl = bytes => type => () => {
  const blob = new Blob([bytes], {type}), u = URL.createObjectURL(blob);
  (globalThis.__nrPicBlobs || (globalThis.__nrPicBlobs = new Map())).set(u, blob); // to-do #2291: Utils/PicCache.js keeps it
  return u;
};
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

// To-do #2270 (a phone on a slow link): how big a picture goes up. "fast" is the browser on the bridge's own address,
// as before (a PNG or JPEG of at most 2 MB and 2752 px as it is). "slow" is the app and a browser on a relay profile:
// every 1.8 KB through the relay is one relay message, so a picture goes at most 1568 px on its long side and 1.15
// megapixels (what Claude reads at full detail: a bigger one is scaled down there anyway) and 250 KB (the app's own
// relayPicture takes up to 400 KB as it is, so it is never shrunk twice).
// A bigger one is drawn again as a JPEG, one rung of the ladder after another, until it fits (the last rung goes anyway).
export const BUDGETS = {
  fast: {keepBytes: KEEP_BYTES, keepSide: MAX_SIDE, ladder: [[2752, 0.85], [2048, 0.8], [1600, 0.7], [1280, 0.6], [1024, 0.55]]},
  slow: {keepBytes: 250 * 1024, keepSide: 1568, maxPixels: 1150000, ladder: [[1568, 0.75], [1280, 0.7], [1024, 0.65], [800, 0.6], [640, 0.55]]},
};
const budgetOf = road => BUDGETS[road] || BUDGETS.fast;
// Pure: does a picture go as it is (its bytes a PNG or JPEG within the road's size and side)?
export const keepAsIs = (road, {size, width, height, kind}) => {
  const b = budgetOf(road);
  return (kind === "png" || kind === "jpeg") && size <= b.keepBytes && Math.max(width, height) <= b.keepSide && (!b.maxPixels || width * height <= b.maxPixels);
};
// Pure: the sides a picture is drawn at for each rung (never bigger than it is), with each rung's JPEG quality.
export const ladderFor = (road, width, height) => {
  const longest = Math.max(width, height), b = budgetOf(road), area = width * height;
  return b.ladder.map(([side, q]) => {
    const scale = Math.min(1, side / longest, b.maxPixels ? Math.sqrt(b.maxPixels / area) : 1);
    return {width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: q};
  });
};
const kindOf = b => b[0] === 0x89 && b[1] === 0x50 ? "png" : b[0] === 0xFF && b[1] === 0xD8 ? "jpeg" : "";

// EffectFnAff: (onError, onSuccess) -> canceler. Answers {bytes: ArrayBuffer, mime}. road: "fast" or "slow".
export const prepImageImpl = road => file => (onError, onSuccess) => {
  let alive = true;
  (async () => {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error("couldn't read that picture (use PNG or JPEG)")); img.src = url; });
      const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height, longest = Math.max(w0, h0);
      if (!longest) throw new Error("couldn't read that picture");
      if (file.size <= budgetOf(road).keepBytes) { // the bytes say what it is, not its label (a mislabelled file would be refused)
        const bytes = await file.arrayBuffer(), kind = kindOf(new Uint8Array(bytes.slice(0, 2)));
        if (keepAsIs(road, {size: file.size, width: w0, height: h0, kind})) return {bytes, mime: kind === "png" ? "image/png" : "image/jpeg"};
      }
      const rungs = ladderFor(road, w0, h0);
      let last = null;
      for (const r of rungs) {
        const c = document.createElement("canvas");
        c.width = r.width; c.height = r.height;
        const g = c.getContext("2d");
        g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); // a see-through picture on white, not black, as a JPEG
        g.drawImage(img, 0, 0, c.width, c.height);
        const blob = await new Promise(ok => c.toBlob(ok, "image/jpeg", r.quality));
        if (!blob) throw new Error("couldn't convert that picture");
        last = blob;
        if (blob.size <= budgetOf(road).keepBytes) break;
      }
      return {bytes: await last.arrayBuffer(), mime: "image/jpeg"};
    } finally { URL.revokeObjectURL(url); }
  })().then(r => { if (alive) onSuccess(r); }, err => { if (alive) onError(err instanceof Error ? err : new Error(String(err))); });
  return (cancelError, onCancelerError, onCancelerSuccess) => { alive = false; onCancelerSuccess(); };
};

// To-do #2270 UI review 2: the tray tile draws a 160 px copy, never a 2000 px picture squeezed into 72 px.
export const thumbUrlImpl = bytes => type => (onError, onSuccess) => {
  const blob = new Blob([bytes], {type});
  const plain = () => onSuccess(URL.createObjectURL(blob));
  (async () => {
    try {
      const bmp = await createImageBitmap(blob);
      const k = Math.min(1, 160 / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      if (bmp.close) bmp.close();
      c.toBlob(b => b ? onSuccess(URL.createObjectURL(b)) : plain(), "image/jpeg", 0.8);
    } catch { plain(); }
  })();
  return (e, onCancelError, onCancelSuccess) => onCancelSuccess();
};

// To-do #2271: the sizes of his own pictures (the bridge's thread says only their names), so a reopened chat or a sent
// message keeps each one's box before its bytes come. Kept on the device, the newest 300; storage that fails is fine.
const SIZES_KEY = "board.@shotSizes", SIZES_MAX = 300;
let sizes = null;
const sizeMap = () => {
  if (sizes) return sizes;
  sizes = new Map();
  try { for (const [k, w, h] of JSON.parse(globalThis.localStorage.getItem(SIZES_KEY) || "[]")) if (typeof k === "string" && w > 0 && h > 0) sizes.set(k, {w, h}); } catch (_) {}
  return sizes;
};
export const keptSizes = () => Array.from(sizeMap(), ([id, s]) => ({id, w: s.w, h: s.h}));
export const keepSize = id => w => h => () => {
  if (!(w > 0 && h > 0)) return;
  const m = sizeMap(); m.delete(id); m.set(id, {w, h});
  while (m.size > SIZES_MAX) m.delete(m.keys().next().value);
  try { globalThis.localStorage.setItem(SIZES_KEY, JSON.stringify(Array.from(m, ([k, s]) => [k, s.w, s.h]))); } catch (_) {}
};
// a picture's size from its bytes or its URL; {w: 0, h: 0} when it cannot be read
export const bytesSizeImpl = bytes => type => (onError, onSuccess) => {
  (async () => {
    try { const bm = await createImageBitmap(new Blob([bytes], {type})); const r = {w: bm.width, h: bm.height}; bm.close && bm.close(); onSuccess(r); }
    catch (_) { onSuccess({w: 0, h: 0}); }
  })();
  return (e, onCancelError, onCancelSuccess) => onCancelSuccess();
};
export const urlSizeImpl = url => (onError, onSuccess) => {
  const im = new Image();
  im.onload = () => onSuccess({w: im.naturalWidth || 0, h: im.naturalHeight || 0});
  im.onerror = () => onSuccess({w: 0, h: 0});
  im.src = url;
  return (e, onCancelError, onCancelSuccess) => onCancelSuccess();
};
