// A stream's bytes as text. A letter of more than one byte (é, 中, an emoji) can arrive in two pieces; making each piece
// into text by itself (`buf += d`, `d.toString()`) breaks it into "\ufffd" for good. So every stream read as text in
// bridge/ and tools/ goes through one of these two (tests/whole-letters.test.mjs refuses anything else).
import {StringDecoder} from "node:string_decoder";

// Hands fn the text as it comes; the first bytes of an unfinished letter wait for the rest. fn is called for every piece,
// with "" when it held only part of a letter: a caller that watches for a sign of life sees each one.
export function onText(stream, fn) {
  const dec = new StringDecoder("utf8");
  stream.on("data", d => fn(dec.write(d)));
  stream.on("end", () => { const rest = dec.end(); if (rest) fn(rest); });
  return stream;
}

// The whole stream as one text, once it ends; rejects if it breaks off with an error.
export const wholeText = stream => new Promise((resolve, reject) => {
  const parts = [];
  stream.on("data", d => { parts.push(typeof d === "string" ? Buffer.from(d) : d); });
  stream.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
  stream.on("error", reject);
});
