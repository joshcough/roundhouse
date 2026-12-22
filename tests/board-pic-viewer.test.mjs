// tests/board-pic-viewer.test.mjs — to-do #2299: Save in the full-screen picture viewer (board/src/Utils/PicViewer.js).
// The picture's own bytes under its own name and type: the app's share sheet first, then a phone browser's share sheet,
// else a download. The browser walk (taps, zoom, swipe, Escape, a real download) is board/tools/pic-viewer.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import * as V from "../board/src/Utils/PicViewer.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 1, 2, 3, 4]);
const JPG = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);

const env = (blob, over = {}) => {
  const calls = [];
  return {calls, e: {blobOf: u => (u === "blob:pic" ? blob : null), native: null, share: null,
    download: (name, url) => { calls.push(["download", name, url]); return "downloaded"; }, ...over}};
};

test("a picture's file name: his own keep the bridge's name; Claude's get their type's extension", () => {
  assert.equal(V.fileName("2026-12-23T10-11-12-345Z.png", "image/png"), "2026-12-23T10-11-12-345Z.png");
  assert.equal(V.fileName("2026-12-23T10-11-12-345Z-2.jpg", "image/jpeg"), "2026-12-23T10-11-12-345Z-2.jpg");
  assert.equal(V.fileName("img_abc123", "image/png"), "img_abc123.png");
  assert.equal(V.fileName("img_abc123", "image/jpeg"), "img_abc123.jpg");
  assert.equal(V.fileName("img_abc123", "image/webp"), "img_abc123.webp");
  assert.equal(V.fileName("img_abc123", ""), "img_abc123.png");
  assert.equal(V.sniff(PNG), "image/png");
  assert.equal(V.sniff(JPG), "image/jpeg");
  assert.equal(V.sniff(new Uint8Array([1, 2, 3])), "");
});

test("the web: Save downloads the picture's own object URL under its own name", async () => {
  const {calls, e} = env(new Blob([PNG], {type: "image/png"}));
  assert.equal(await V.save("blob:pic", "img_abc123", e), "downloaded");
  assert.deepEqual(calls, [["download", "img_abc123.png", "blob:pic"]]);
});

test("a picture served with no type: the type is read from its bytes and the download carries it", async () => {
  let got = null;
  const {calls, e} = env(new Blob([JPG]), {download: (name, url) => { calls.push([name]); got = url; return "downloaded"; }});
  assert.equal(await V.save("blob:pic", "img_abc123", e), "downloaded");
  assert.deepEqual(calls, [["img_abc123.jpg"]]);
  assert.notEqual(got, "blob:pic", "a blob of its own, typed image/jpeg");
});

test("the app's share sheet first (name and bytes), then a phone's share sheet; a closed sheet is no error", async () => {
  const blob = new Blob([PNG], {type: "image/png"});
  let seen = null;
  const n = env(blob, {native: async (name, b) => { seen = [name, b.type, b.size]; return "shared"; }, share: async () => { throw new Error("not this"); }});
  assert.equal(await V.save("blob:pic", "img_abc123", n.e), "shared");
  assert.deepEqual(seen, ["img_abc123.png", "image/png", PNG.length]);
  assert.deepEqual(n.calls, []);
  assert.equal(await V.save("blob:pic", "img_abc123", env(blob, {native: async () => "cancelled"}).e), "cancelled");
  assert.equal(await V.save("blob:pic", "x.png", env(blob, {share: async () => "shared"}).e), "shared");
  assert.equal(await V.save("blob:pic", "x.png", env(blob, {share: async () => { throw Object.assign(new Error("closed"), {name: "AbortError"}); }}).e), "cancelled");
  const refused = env(blob, {share: async () => { throw Object.assign(new Error("no gesture"), {name: "NotAllowedError"}); }});
  assert.equal(await V.save("blob:pic", "x.png", refused.e), "downloaded", "a refused share downloads instead");
  assert.equal(await V.save("blob:pic", "x.png", env(blob, {share: async () => "unsupported"}).e), "downloaded");
});

test("nothing to save: a picture the page does not hold, or a download that throws, is 'failed'", async () => {
  assert.equal(await V.save("blob:gone", "img_abc123", env(new Blob([PNG], {type: "image/png"})).e), "failed");
  assert.equal(await V.save("blob:pic", "img_abc123", env(new Blob([PNG], {type: "image/png"}), {download: () => { throw new Error("no"); }}).e), "failed");
});
