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
test("which way a touch goes is decided once: sideways pages, down closes, a zoomed picture only pans", () => {
  const way = o => V.way({dx: 0, dy: 0, many: true, zoomed: false, ...o});
  for (const [o, want] of [
    [{dx: 5, dy: 5}, ""], // too short to tell
    [{dx: -20, dy: 3}, "page"], [{dx: 20, dy: -3}, "page"],
    [{dx: 3, dy: 20}, "close"], [{dx: 3, dy: -20}, "close"],
    [{dx: -20, dy: 15}, "page"], [{dx: -15, dy: 20}, "close"], [{dx: 10, dy: 10}, "close"], // slanted: the longer way, once
    [{dx: -20, dy: 3, many: false}, "close"], // one picture alone: as before, no sideways swipe
    [{dx: -20, dy: 3, zoomed: true}, "pan"], [{dx: 3, dy: 30, zoomed: true}, "pan"],
    [{dx: -90, dy: 3, zoomed: true}, "pan"], [{dx: 3, dy: 90, zoomed: true, many: false}, "pan"], // to-do #3412: also at its edge, never on by accident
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

// ---- to-do #3412: zooming in on one part, then another. A box is the whole picture as it is fitted to the screen (w, h)
// and how many dots it is wide (nw); places are from the middle of the screen.
const BOXES = {
  tall: {w: 530, h: 932, nw: 1072}, // a comparison sheet on a wide screen: dark at both sides
  wide: {w: 359, h: 315, nw: 2176}, // the same on a phone: dark above and below
  photo: {w: 359, h: 239, nw: 4032},
  small: {w: 32, h: 32, nw: 32},
};
const WHOLE = {s: 1, x: 0, y: 0};
// the picture's own point (from its middle, on the whole picture) that lies under a place on the screen
const under = (v, p) => ({x: (p.x - v.x) / v.s, y: (p.y - v.y) / v.s});
const near = (a, b, what) => assert.ok(Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01, `${what}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`);

test("zooming in keeps the point under the fingers, in the middle and at the very edge, in one go and in steps", () => {
  for (const [name, box] of Object.entries(BOXES)) for (const [fx, fy] of [[0, 0], [0.3, -0.2], [-0.5, -0.5], [0.5, 0.1], [-0.02, 0.5]]) {
    const p = {x: fx * box.w, y: fy * box.h};
    for (const k of [1.1, 1.5, 2.5, 5]) near(under(V.pinched(WHOLE, p, p, k, box), p), p, `${name} ${fx},${fy} x${k}`);
    let v = WHOLE; for (let i = 0; i < 10; i++) v = V.pinched(v, p, p, 1.15, box);
    near(under(v, p), p, `${name} ${fx},${fy} in ten steps`);
    // and from there in on another point of what is on the screen
    const q = {x: v.x + 0.1 * box.w, y: v.y - 0.2 * box.h}, was = under(v, q);
    near(under(V.pinched(v, q, q, 1.2, box), q), was, `${name}: then another point`);
  }
});

test("a pinch whose middle moves carries the picture along", () => {
  const box = BOXES.tall, v0 = V.pinched(WHOLE, {x: 0, y: 0}, {x: 0, y: 0}, 3, box), m0 = {x: 40, y: -60}, m1 = {x: -80, y: 90};
  const pan = V.pinched(v0, m0, m1, 1, box);
  assert.deepEqual(pan, {s: 3, x: -120, y: 150});
  near(under(V.pinched(v0, m0, m1, 1.4, box), m1), under(v0, m0), "zoomed and carried");
});

test("a pan goes on to the picture's real edge and stops there; the whole picture stands in the middle", () => {
  for (const [name, box] of Object.entries(BOXES)) for (const s of [1.2, 2.5, 5]) for (const d of [-1, 1]) {
    const v = V.panned({s, x: 0, y: 0}, d * 1e5, d * 1e5, box);
    // the edge stands where it stood on the whole picture: every part can be brought in, and no more dark than before
    assert.ok(Math.abs(d * v.x - box.w * s / 2 + box.w / 2) < 0.01 && Math.abs(d * v.y - box.h * s / 2 + box.h / 2) < 0.01, `${name} ${s} ${JSON.stringify(v)}`);
  }
  const inside = V.panned({s: 3, x: 10, y: 10}, -25, 30, BOXES.tall);
  assert.deepEqual(inside, {s: 3, x: -15, y: 40}, "short of the edge it goes exactly as far as the finger");
  assert.deepEqual(V.panned(WHOLE, 50, 50, BOXES.tall), WHOLE);
  assert.deepEqual(V.pinched({s: 3, x: 400, y: -300}, {x: 9, y: 9}, {x: 50, y: 9}, 0.1, BOXES.tall), WHOLE, "out as far as it goes: the whole picture");
});

test("a pinch out let go near the whole picture is the whole picture; in, only a brush of the fingers", () => {
  for (const [s, s0, want] of [[1.3, 2.5, true], [1.5, 2.5, false], [1.05, 1, true], [1.2, 1, false], [1.6, 3, false]]) assert.equal(V.wholeEnough(s, s0), want, `${s0} to ${s}`);
});

test("the largest zoom: one dot of the picture about 8 points, and never less than 5 times", () => {
  assert.equal(V.largest(BOXES.small), 8);
  assert.ok(Math.abs(V.largest(BOXES.wide) * 359 / 2176 - 8) < 1e-9);
  assert.equal(V.largest({w: 1000, h: 500, nw: 400}), 5);
  assert.equal(V.largest({w: 0, h: 0, nw: 0}), 5, "not loaded yet");
  assert.equal(V.pinched(WHOLE, {x: 0, y: 0}, {x: 0, y: 0}, 1000, BOXES.small).s, 8);
});

test("drawn pictures stay sharp enlarged, photos smooth: a drawing's neighbouring dots are mostly the very same colour", () => {
  const image = (f, w = 64, h = 64) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) d.set([...f(i % w, Math.floor(i / w)), 255], i * 4); return d; };
  let r = 7; const noise = () => (r = (r * 16807) % 2147483647) % 9;
  assert.equal(V.drawn(image((x, y) => ((x >> 2) + (y >> 2)) % 2 ? [200, 40, 40] : [20, 30, 60]), 64), true, "pixel art, a dot of 4");
  assert.equal(V.drawn(image((x, y) => [x * 2 + noise(), y * 2 + noise(), 90 + noise()]), 64), false, "a photo");
});
