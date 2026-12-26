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

// ---- to-do #3253: swiping between the pictures of one message
test("which way a touch goes is decided once: sideways pages, down closes, a zoomed picture pans until its edge", () => {
  const way = o => V.way({dx: 0, dy: 0, many: true, zoomed: false, atLeft: false, atRight: false, ...o});
  for (const [o, want] of [
    [{dx: 5, dy: 5}, ""], // too short to tell
    [{dx: -20, dy: 3}, "page"], [{dx: 20, dy: -3}, "page"],
    [{dx: 3, dy: 20}, "close"], [{dx: 3, dy: -20}, "close"],
    [{dx: -20, dy: 15}, "page"], [{dx: -15, dy: 20}, "close"], [{dx: 10, dy: 10}, "close"], // slanted: the longer way, once
    [{dx: -20, dy: 3, many: false}, "close"], // one picture alone: as before, no sideways swipe
    [{dx: -20, dy: 3, zoomed: true}, "pan"], [{dx: 3, dy: 30, zoomed: true}, "pan"],
    [{dx: -20, dy: 3, zoomed: true, atRight: true}, "page"], [{dx: 20, dy: 3, zoomed: true, atRight: true}, "pan"],
    [{dx: 20, dy: 3, zoomed: true, atLeft: true}, "page"], [{dx: 3, dy: 20, zoomed: true, atLeft: true, atRight: true}, "pan"],
    [{dx: -20, dy: 3, zoomed: true, atRight: true, many: false}, "pan"],
  ]) assert.equal(way(o), want, JSON.stringify(o));
});

test("where a swipe lands: past a third or with a flick one on, else back; never past the ends, never two", () => {
  const land = o => { const dx = o.dx ?? o.offset; return V.landing({offset: dx, v: 0, w: 390, at: 1, n: 4, ...o, dx}); };
  for (const [o, want] of [
    [{dx: -100}, 1], [{dx: -140}, 2], [{dx: 140}, 0], [{dx: -380}, 2],
    [{dx: -40, v: -0.8}, 2], [{dx: 40, v: 0.8}, 0], // a flick
    [{dx: -10, v: -0.8}, 1], // a twitch is no flick
    [{dx: -200, v: 0.8}, 1], // pulled far, then flicked back: he changed his mind
    [{dx: -300, at: 3}, 3], [{dx: 300, at: 0}, 0], [{dx: -60, v: -2, at: 3}, 3], // the ends
    [{offset: 60, dx: -40, v: -0.8}, 2], // a second flick while the last slide still runs
    [{offset: 20, dx: 0}, 1], // a tap that stopped a slide
  ]) assert.equal(land(o), want, JSON.stringify(o));
});

test("the strip follows the finger, and gives only a little past the first and the last picture", () => {
  assert.equal(V.give(-120, 390, 1, 4), -120);
  assert.equal(V.give(120, 390, 1, 4), 120);
  assert.equal(V.give(-120, 390, 0, 4), -120);
  for (const [off, at] of [[200, 0], [-200, 3]]) {
    const g = V.give(off, 390, at, 4);
    assert.equal(Math.sign(g), Math.sign(off));
    assert.ok(Math.abs(g) > 20 && Math.abs(g) < 80, String(g));
  }
  assert.ok(Math.abs(V.give(-5000, 390, 3, 4)) < 195);
});
