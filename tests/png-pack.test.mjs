// tests/png-pack.test.mjs — to-do #3784: an uploaded PNG is packed well without changing a dot (bridge/png-pack.mjs), and
// what cannot be packed is kept as it was sent.
//   node --test tests/png-pack.test.mjs
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {crc32, packPng} from "../bridge/png-pack.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const SIG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
const chunk = (type, data) => { const len = Buffer.alloc(4), crc = Buffer.alloc(4), td = Buffer.concat([Buffer.from(type), data]); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
// a drawing of blocks with a see-through edge, its rows written with every filter; `level` 0 is "not packed at all"
function drawing(w, h, level, {parts = 1, extra = []} = {}) {
  const rows = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    rows[y * (w * 4 + 1)] = y % 5;
    for (let x = 0; x < w; x++) { const o = y * (w * 4 + 1) + 1 + x * 4, c = ((x >> 4) * 7 + (y >> 4) * 13) % 5; rows[o] = c * 50; rows[o + 1] = 200 - c * 30; rows[o + 2] = c * 20; rows[o + 3] = x < 8 ? 128 : 255; }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const z = zlib.deflateSync(rows, {level}), n = Math.ceil(z.length / parts);
  return {rows, png: Buffer.concat([SIG, chunk("IHDR", ihdr), ...extra, ...Array.from({length: parts}, (_, i) => chunk("IDAT", z.subarray(i * n, (i + 1) * n))), chunk("IEND", Buffer.alloc(0))])};
}
function read(png) { // every chunk with its CRC checked, the rows unpacked
  const cs = []; let at = 8;
  while (at < png.length) { const n = png.readUInt32BE(at), body = png.subarray(at + 4, at + 8 + n); assert.equal(png.readUInt32BE(at + 8 + n), crc32(body)); cs.push({type: body.toString("latin1", 0, 4), data: body.subarray(4)}); at += 12 + n; }
  return {types: cs.map(c => c.type), rows: zlib.inflateSync(Buffer.concat(cs.filter(c => c.type === "IDAT").map(c => c.data))), of: t => cs.find(c => c.type === t).data};
}

test("an unpacked PNG gets small and keeps every dot, its size and its other chunks", async () => {
  const gamma = chunk("gAMA", Buffer.from([0, 0, 0xB1, 0x8F])), {rows, png} = drawing(750, 1620, 0, {parts: 3, extra: [gamma]});
  assert.ok(png.length > 4.8e6, "4.8 MB, as the one that failed");
  const out = await packPng(png), r = read(out);
  assert.ok(out.length < 200e3, out.length + " bytes");
  assert.deepEqual(r.types, ["IHDR", "gAMA", "IDAT", "IEND"]);
  assert.ok(r.rows.equals(rows), "the same rows, so the same dots");
  assert.deepEqual([r.of("IHDR").readUInt32BE(0), r.of("IHDR").readUInt32BE(4)], [750, 1620]);
});

test("one packed already, one cut short, a JPEG and one that lies about its size are answered as they were given", async () => {
  const same = async b => assert.equal(await packPng(b), b);
  await same(drawing(400, 300, 9).png);
  const {png} = drawing(400, 300, 0);
  await same(png.subarray(0, png.length - 900));
  await same(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3]));
  await same(Buffer.alloc(0));
  const lie = Buffer.from(png); lie.writeUInt32BE(299, 20); await same(lie); // more rows than it says
  const broken = Buffer.from(png); broken.fill(7, 60, 90); await same(broken);
  await same(await packPng(png));
});

test("a device's own screenshot is left alone (looseOnly); one written unpacked is not", async () => {
  const fair = drawing(400, 300, 1).png;
  assert.equal(await packPng(fair, {looseOnly: true}), fair);
  assert.ok((await packPng(drawing(400, 300, 0).png, {looseOnly: true})).length < 50e3);
});

test("POST /v1/images and /v1/shot keep the packed file; the size in the note is right; a PNG that cannot be read is kept as sent", async t => {
  const dir = tempDir(t, "nr-png-pack-");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}});
  const b = {B: "http://127.0.0.1:" + port};
  const up = async (p, body) => { const r = await fetch(b.B + p, {method: "POST", headers: {"content-type": "application/octet-stream"}, body}); return {status: r.status, ...(await r.json())}; };
  const {rows, png} = drawing(750, 1620, 0), r = await up("/v1/images", png);
  assert.deepEqual([r.status, r.w, r.h], [200, 750, 1620]);
  assert.ok(r.bytes < 200e3, r.bytes + " bytes kept");
  const back = Buffer.from(await (await fetch(b.B + "/v1/images/" + r.id)).arrayBuffer());
  assert.equal(back.length, r.bytes); assert.ok(read(back).rows.equals(rows));
  const bad = Buffer.from(png); bad.fill(7, 60, 90);
  const k = await up("/v1/images", bad);
  assert.equal(k.status, 200); assert.ok(Buffer.from(await (await fetch(b.B + "/v1/images/" + k.id)).arrayBuffer()).equals(bad));
  const s = await up("/v1/shot", png);
  assert.equal(s.status, 200); assert.equal(path.extname(s.path), ".png"); assert.ok(read(fs.readFileSync(s.path)).rows.equals(rows)); assert.ok(fs.statSync(s.path).size < 200e3);
});
