// tests/helpers/fake-whisper-server.mjs — stands in for whisper.cpp's whisper-server when the bridge runs with
// BRIDGE_TRANSCRIBE_BIN=node BRIDGE_TRANSCRIBE_SCRIPT=<this file>: the same flags (--host, --port, -m, --vad, -vm, -l,
// --carry-initial-prompt), POST /inference with multipart/form-data, a JSON answer {text}. No model, no sound.
// The text comes from the uploaded audio's bytes:
//   "SAY:<words>" (ended by a NUL or the end)  → text "<words>"
//   "SLEEP:<ms>;"                              → waits that long first (a slow engine, for the timeout and queue tests)
//   "HOLD:<file>;"                             → waits until that file exists (the test decides when the engine answers)
//   "FAIL"                                     → HTTP 500
//   nothing                                    → "Thank you." (Whisper's own words over silence: the guard drops it)
// Extra answer fields echo what arrived (prompt, carry_initial_prompt, vad, temperature, response_format, args).
// FAKE_WHISPER_LOG=<file> gets one JSON line per start ("up") and per request start/end, so a test can prove one at a
// time and see the idle stop. FAKE_WHISPER_START_MS delays listening (a model load). Exits when its parent goes, so a
// test bridge killed hard leaves no orphan.
import http from "node:http";
import fs from "node:fs";

const argv = process.argv.slice(2);
const flag = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const port = +flag("--port", 8080), host = flag("--host", "127.0.0.1"), model = flag("-m"), vad = flag("-vm");
const LOG = process.env.FAKE_WHISPER_LOG;
const log = o => { if (LOG) fs.appendFileSync(LOG, JSON.stringify({t: Date.now(), pid: process.pid, ...o}) + "\n"); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (!model || !fs.existsSync(model)) { process.stderr.write("error: failed to load model '" + model + "'\n"); process.exit(1); }
if (argv.includes("--vad") && (!vad || !fs.existsSync(vad))) { process.stderr.write("error: failed to load VAD model\n"); process.exit(1); }

const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 300).unref();

let n = 0;
const server = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/inference") { res.writeHead(404); return res.end("not found"); }
  const chunks = []; for await (const c of req) chunks.push(c);
  const form = await new Response(Buffer.concat(chunks), {headers: {"content-type": req.headers["content-type"] || ""}}).formData();
  const file = form.get("file"), bytes = file ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0);
  const s = bytes.toString("latin1"), k = ++n;
  log({ev: "start", n: k});
  const sl = s.match(/SLEEP:(\d+);/); if (sl) await sleep(+sl[1]);
  const hold = s.match(/HOLD:([^;]+);/); if (hold) while (!fs.existsSync(hold[1])) await sleep(20);
  log({ev: "end", n: k});
  if (s.includes("FAIL")) { res.writeHead(500, {"content-type": "application/json"}); return res.end(JSON.stringify({error: "the fake was told to fail"})); }
  const say = s.match(/SAY:([^\0]*)/);
  const field = k => form.get(k) === null ? null : String(form.get(k));
  res.writeHead(200, {"content-type": "application/json"});
  res.end(JSON.stringify({text: say ? " " + say[1].trim() + "\n" : " Thank you.\n", prompt: field("prompt"), carry_initial_prompt: field("carry_initial_prompt"), vad: field("vad"),
    temperature: field("temperature"), response_format: field("response_format"), language: field("language"), wavHead: bytes.toString("latin1", 0, 4), args: argv}));
});
setTimeout(() => server.listen(port, host, () => log({ev: "up", args: argv})), +process.env.FAKE_WHISPER_START_MS || 0);
