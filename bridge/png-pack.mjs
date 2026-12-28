// bridge/png-pack.mjs (to-do #3784) — a PNG packed well without changing a dot. Some drawing tools write a PNG's rows
// unpacked (a 750 x 1620 screen: 4.8 MB, 0.1 MB packed), and a device far away then waits for megabytes of nothing. Only the
// IDAT chunks are packed anew with node's zlib: the rows' own bytes, filters included, are the same after, so every dot
// is; every other chunk (size, colours, text) is kept as it came. Whatever is not a plain PNG, does not unpack to exactly
// its rows, or gets less than MIN_GAIN smaller is answered as it was given.
import {promisify} from "node:util";
import zlib from "node:zlib";

const inflate = promisify(zlib.inflate), deflate = promisify(zlib.deflate);
const SIG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
const MIN_GAIN = 0.05, MAX_ROWS = 256 * 1024 * 1024;
const CHANNELS = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}; // by the IHDR's colour type
const TABLE = Array.from({length: 256}, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

// the chunks as they lie in the file, or null: [{type, at, end}], IEND last
function chunksOf(buf) {
  if (buf.length < 45 || !buf.subarray(0, 8).equals(SIG)) return null;
  const out = [];
  for (let at = 8; at + 12 <= buf.length;) {
    const end = at + 12 + buf.readUInt32BE(at);
    if (end > buf.length) return null;
    const type = buf.toString("latin1", at + 4, at + 8);
    out.push({type, at, end});
    if (type === "IEND") return out;
    at = end;
  }
  return null;
}
// how many bytes the rows are unpacked (each row: its filter, its dots); null: not a size this reads (interlaced: 7 passes)
function rowsSize(ihdr) {
  const w = ihdr.readUInt32BE(0), h = ihdr.readUInt32BE(4), ch = CHANNELS[ihdr[9]];
  if (!w || !h || !ch || ihdr[12] !== 0) return null;
  return h * (1 + Math.ceil(w * ch * ihdr[8] / 8));
}

// looseOnly: only one written hardly packed at all (a device's own screenshot is packed already, and he waits for it).
export async function packPng(buf, {looseOnly = false} = {}) {
  try {
    const cs = chunksOf(buf);
    if (!cs || cs[0].type !== "IHDR" || cs[0].end - cs[0].at !== 25) return buf;
    const size = rowsSize(buf.subarray(16, 29)), first = cs.findIndex(c => c.type === "IDAT"), idat = cs.filter(c => c.type === "IDAT");
    if (!size || size > MAX_ROWS || !idat.length || cs.slice(first, first + idat.length).some(c => c.type !== "IDAT")) return buf;
    if (looseOnly && buf.length < size * 0.7) return buf;
    const rows = await inflate(Buffer.concat(idat.map(c => buf.subarray(c.at + 8, c.end - 4))), {maxOutputLength: size + 1});
    if (rows.length !== size) return buf;
    const packed = await deflate(rows, {level: 9, memLevel: 9});
    const body = Buffer.concat([Buffer.from("IDAT"), packed]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(packed.length); crc.writeUInt32BE(crc32(body));
    const last = cs[first + idat.length - 1];
    const out = Buffer.concat([buf.subarray(0, cs[first].at), len, body, crc, buf.subarray(last.end)]);
    return out.length <= buf.length * (1 - MIN_GAIN) ? out : buf;
  } catch { return buf; }
}
