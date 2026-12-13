// tests/helpers/fake-afconvert.mjs — stands in for /usr/bin/afconvert (BRIDGE_TRANSCRIBE_CONVERT=<this file>): takes the
// same `-f WAVE -d LEI16@16000 -c 1 <in> <out>` and writes a WAV whose data chunk is the input's bytes after its
// 12-byte "....ftypM4A " head, so a SAY: marker in a fake m4a reaches the fake engine. An input without "ftyp" fails
// like afconvert does on a file it cannot read.
import fs from "node:fs";

const a = process.argv.slice(2);
const [input, output] = a.slice(-2);
if (a[0] !== "-f" || a[1] !== "WAVE" || !a.includes("LEI16@16000") || a[a.indexOf("-c") + 1] !== "1") { process.stderr.write("fake-afconvert: unexpected args " + a.join(" ") + "\n"); process.exit(2); }
const buf = fs.readFileSync(input);
if (buf.toString("latin1", 4, 8) !== "ftyp") { process.stderr.write("Error: AudioFileOpen failed ('typ?')\n"); process.exit(1); }
const data = buf.subarray(12), h = Buffer.alloc(44);
h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
fs.writeFileSync(output, Buffer.concat([h, data]));
