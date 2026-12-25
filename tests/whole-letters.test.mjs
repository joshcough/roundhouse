// tests/whole-letters.test.mjs — a letter of more than one byte is never cut where its bytes arrived in two pieces: a
// request's body, a child process's output and errors, and any other stream (bridge/whole-text.mjs). The check at the
// end refuses new code in bridge/ and tools/ that turns a stream's pieces into text one by one. A fake `claude`, no AI,
// own port, own state.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {PassThrough} from "node:stream";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import * as httpx from "./helpers/http-request.mjs";
import {onText, wholeText} from "../bridge/whole-text.mjs";

const WORDS = "aé🐙中b", BYTES = Buffer.from(WORDS);
const pause = ms => new Promise(r => setTimeout(r, ms));

test("onText and wholeText: whole letters wherever the bytes are cut", async () => {
  const cuts = Array.from({length: BYTES.length + 1}, (_, i) => [BYTES.subarray(0, i), BYTES.subarray(i)]);
  for (const pieces of [...cuts, Array.from(BYTES, b => Buffer.from([b]))]) {
    const a = new PassThrough(), b = new PassThrough(), got = [];
    onText(a, s => got.push(s)); const whole = wholeText(b);
    for (const p of pieces) { a.write(p); b.write(p); await pause(0); }
    a.end(); b.end();
    assert.equal(await whole, WORDS); assert.equal(got.join(""), WORDS);
    assert.ok(got.every(s => !s.includes("\ufffd")), JSON.stringify(got));
  }
  // bytes that are no letter, and a letter that never got its end, still show as they always did
  const s = new PassThrough(), got = []; onText(s, x => got.push(x)); s.write(Buffer.from([0x61, 0xff])); s.end(Buffer.from([0xf0, 0x9f]));
  await new Promise(r => s.on("close", r));
  assert.equal(got.join(""), "a\ufffd\ufffd");
  const broken = new PassThrough(), p = wholeText(broken); broken.destroy(new Error("cut off"));
  await assert.rejects(p, /cut off/);
});

// The bridge, with a `claude` that prints the bytes of the words one at a time.
async function rig(t) {
  const dir = tempDir(t, "nr-letters-"), f = n => path.join(dir, n);
  fs.writeFileSync(f("claude"), `#!${process.execPath}
const fs = require("fs");
if (process.argv[2] === "--version") process.exit(0);
const {out, err, code} = JSON.parse(fs.readFileSync(${JSON.stringify(f("play.json"))}, "utf8"));
const slowly = async (fd, text) => { for (const part of text.split(/(${WORDS})/)) { if (part !== ${JSON.stringify(WORDS)}) { if (part) fs.writeSync(fd, part); continue; } for (const b of Buffer.from(part)) { fs.writeSync(fd, Buffer.from([b])); await new Promise(r => setTimeout(r, 25)); } } };
(async () => { await slowly(1, out || ""); await slowly(2, err || ""); process.exit(code || 0); })();
`);
  fs.chmodSync(f("claude"), 0o755);
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", f("jobs")], env: {CLAUDE_BIN: f("claude")}});
  const post = (p, body, headers = {}) => fetch("http://127.0.0.1:" + port + p, {method: "POST", headers: {"content-type": "application/json", ...headers}, body: JSON.stringify(body), signal: AbortSignal.timeout(20000)});
  return {port, post, plays: o => fs.writeFileSync(f("play.json"), JSON.stringify(o)),
    chat: song => post("/v1/chat/completions", {model: "claude-code", messages: [{role: "user", content: "hi"}]}, {"x-nr-song": song})};
}
const line = o => JSON.stringify(o) + "\n";

test("a real bridge: a body and a child's words and errors that come a byte at a time", async t => {
  const b = await rig(t);
  // a body, one byte a packet inside the words
  const body = Buffer.from(JSON.stringify({text: WORDS})), at = body.indexOf(BYTES);
  const sent = await new Promise((resolve, reject) => {
    const req = httpx.request({host: "127.0.0.1", port: b.port, path: "/v1/terminal", method: "POST", headers: {"content-type": "application/json", "content-length": body.length}}, res => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject); req.setNoDelay(true);
    (async () => {
      req.write(body.subarray(0, at)); await pause(25);
      for (const x of BYTES) { req.write(Buffer.from([x])); await pause(25); }
      req.end(body.subarray(at + BYTES.length));
    })();
  });
  assert.equal(sent, 200);
  const {msgs} = await (await fetch("http://127.0.0.1:" + b.port + "/v1/terminal")).json();
  assert.equal(msgs.at(-1).text, WORDS);

  // a chat's answer (stdout), then its error (stderr)
  b.plays({out: line({type: "stream_event", event: {type: "content_block_delta", index: 0, delta: {type: "text_delta", text: WORDS}}}) + line({type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0})});
  const said = await (await b.chat("letters")).json();
  assert.equal(said.choices[0].message.content, WORDS);
  b.plays({err: "no " + WORDS, code: 1});
  assert.equal((await (await b.chat("letters-2")).json()).error.message, "no " + WORDS);
  // a compact's error, both ways it can come
  for (const play of [{err: "no " + WORDS, code: 1}, {out: line({type: "result", is_error: true, result: "no " + WORDS})}]) {
    b.plays(play);
    assert.ok(JSON.stringify(await (await b.post("/v1/sessions/letters/compact", {})).json()).includes("no " + WORDS), JSON.stringify(play));
  }
});

// ---- the check: in bridge/ and tools/ a stream's piece is never made into text by itself
const ROOT = new URL("..", import.meta.url).pathname, HELPER = "bridge/whole-text.mjs";
const walk = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? (e.name === "node_modules" || e.name === "board" ? [] : walk(path.join(d, e.name))) : /\.(m?js|cjs|sh)$/.test(e.name) ? [path.join(d, e.name)] : []);
const span = (s, i) => { // the text from the bracket at i to the one that closes it
  const [a, z] = {"(": "()", "{": "{}"}[s[i]]; let n = 0;
  for (let k = i; k < s.length; k++) { if (s[k] === a) n++; else if (s[k] === z && !--n) return s.slice(i, k + 1); }
  return s.slice(i);
};
// Comments gone, and no bracket left inside a string or a regex, so span() counts only the code's own.
const bare = src => src.replace(/(^|\s)\/\/ .*$/gm, "$1").replace(/\\[(){}]/g, "  ").replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, q => q.replace(/[(){}]/g, " "));
// A guard against the usual slips, read from the text of the code, not a proof: a piece passed on under another name gets by.
// What may be done with a piece v of bytes: count it, keep it whole, hand it on whole as bytes. Anything else may cut a letter.
const FINE = v => new RegExp(`(?<![\\w.])${v}\\s*\\.\\s*(?:length|byteLength)\\b|\\.(?:push|write|update|enqueue)\\(\\s*${v}\\s*\\)|Buffer\\.concat\\(\\[\\s*\\w+\\s*,\\s*${v}\\s*\\]\\)`, "g");
function cuts(code, v, after) { // code: what is done with each piece; after: the source from there on
  const kept = [...code.matchAll(new RegExp(`(\\w+)\\.push\\(\\s*${v}\\s*\\)`, "g"))].map(m => m[1]);
  return new RegExp(`(?<![\\w.])${v}\\b(?!\\s*:)`).test(code.replace(FINE(v), "")) || kept.some(k => new RegExp(`\\b${k}\\.(?:join\\(\\s*(?:""|'')?\\s*\\)|map\\(\\s*(?:String\\b|\\(?(\\w+)\\)?\\s*=>\\s*(?:\\1\\.toString|String)\\())`).test(after));
}
const BYTES_FROM = /\b(?:req|request|res|response|stdin|stdout|stderr|body|stream|socket|sock|createReadStream)\b/i;
function cutSpots(source) {
  const src = bare(source), bad = new Set(), at = i => bad.add(src.slice(0, i).split("\n").length);
  for (const m of src.matchAll(/\.(?:on|once|addListener|prependListener)\(\s*["'`](data|readable)["'`]/g)) {
    const call = span(src, m.index + m[0].indexOf("(")), fn = call.match(/^\([^,]*,\s*(?:async\s*)?(?:function\s*\w*\s*)?(?:\(\s*(\w*)[^)]*\)|(\w+)\s*=>)/);
    const v = fn && (fn[1] || fn[2]);
    if (m[1] === "readable" || !fn || (v && cuts(call.slice(fn[0].length), v, src.slice(m.index)))) at(m.index);
  }
  for (const m of src.matchAll(/for\s+await\s*\(\s*(?:const|let|var)\s+(\w+)\s+of\s+/g)) {
    const open = m.index + m[0].indexOf("("), head = span(src, open), from = head.slice(m[0].length - m[0].indexOf("(")), rest = src.slice(open + head.length);
    if (!BYTES_FROM.test(from) || /setEncoding\(|createInterface\(/.test(from)) continue; // lines, pages, or a stream already decoded
    if (cuts(/^\s*\{/.test(rest) ? span(rest, rest.indexOf("{")) : rest.split(/;|\n/)[0], m[1], src.slice(m.index))) at(m.index);
  }
  for (const m of src.matchAll(/\.decode\(\s*(?:value|chunk|piece)\s*\)/g)) at(m.index); // a reader's piece, without {stream: true}
  return [...bad];
}

test("the check knows the ways a letter gets cut, and the ways that are fine", () => {
  for (const s of [
    `child.stdout.on("data", d => { buf += d.toString(); });`, `req.on('data', c => { data += c; });`, `s.on("data", function (c) { b = b + c; });`,
    `s.on("data", d => keep("out", String(d)));`, `s.on("data", (d) => { t = (t + d).slice(-9); });`, "s.on(\"data\", d => { t += `${d}`; });", `s.on("data", feed(true));`,
    `s.once("data", d => {\n  n += d.length;\n  all += d;\n});`, `s.on("data", d => bufs.push(d)); s.on("end", () => done(bufs.join("")));`, `s.on("data", d => bufs.push(d.toString()));`,
    `s.on("data", d => { bufs.push(d); feed(d); });`, `s.on("data", d => { bufs.push(d); t += dec.decode(d); });`, `s.on("readable", () => { let c; while ((c = s.read())) t += c; });`,
    `for await (const c of req) { n += c.length; b += c; }`, `for await (const c of process.stdin) raw += c;`, `for await (const c of req) out.push(c.toString("utf8"));`,
    `for await (const c of req) chunks.push(c); return chunks.join("");`, `for await (const c of req) { s += dec.decode(c); }`, `for await (const c of res.body) text += Buffer.from(c).toString();`,
    `for await (const c of req) { const p = c; b += p; }`, `const {value} = await reader.read(); buf += new TextDecoder().decode(value);`,
    `const {value} = await reader.read(); const t = dec.decode(value); buf += t;`, `s.on("data", d => bufs.push(d)); f(bufs.map(b => b.toString()).join(""));`,
  ]) assert.deepEqual(cutSpots("\n" + s), [2], s);
  for (const s of [
    `res.on("data", d => { n += d.length; if (n > MAX) return; bufs.push(d); }); f(Buffer.concat(bufs).toString("utf8"));`, `onText(child.stdout, s => { buf += s; });`,
    `res.on("data", () => {});`, `s.on("data", d => hash.update(d));`, `s.on("data", d => out.write(d));`, `s.on("data", d => { total += d.length; });`,
    `// never s.on("data", d => { buf += d; })`, `res.on("data", d => { if (/\\)/.test(x) || y === ")") return; bufs.push(d); }); const p = bufs2.join("");`, `s.on("data", d => parts.push(d)); const q = parts.join("/");`,
    `for await (const c of req) { n += c.length; if (n > max) throw e; chunks.push(c); }`, `for await (const line of lines) { t += line; }`, `for await (const x of pages()) { s += x; }`,
    `for await (const c of process.stdin.setEncoding("utf8")) raw += c;`, `buf += dec.decode(value, {stream: true}); buf += dec.decode();`,
    `s.on("data", d => { acc = Buffer.concat([acc, d]); });`, `for await (const line of readline.createInterface({input: process.stdin})) { t += line; }`,
  ]) assert.deepEqual(cutSpots(s), [], s);
});

test("bridge/ and tools/ never make a stream's pieces into text one by one (use onText or wholeText, bridge/whole-text.mjs)", () => {
  const files = ["bridge", "tools"].flatMap(d => walk(path.join(ROOT, d))).filter(f => path.relative(ROOT, f) !== HELPER);
  assert.ok(files.length > 50);
  assert.deepEqual(files.flatMap(f => cutSpots(fs.readFileSync(f, "utf8")).map(n => path.relative(ROOT, f) + ":" + n)), []);
});
