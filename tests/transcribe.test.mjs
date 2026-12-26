// tests/transcribe.test.mjs — /v1/transcribe against a real bridge process with the fake engine
// (tests/helpers/fake-whisper-server.mjs under node) and the fake converter (tests/helpers/fake-afconvert.mjs):
// the wire format, the prompt cut, the silence guard, the queue, the idle stop, temp-file deletion, clip keeping and
// the sweep. No model, no network beyond 127.0.0.1, no sound. One test runs the real /usr/bin/afconvert on a silent clip.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {createTranscribe, promptOf, ownWordsOf, OWN_WORDS_MAX, isSilence, timeoutFor, parseBody, CLIP_RE, CONTENT_TYPE, PENDING_MS, KEEP_MS} from "../bridge/addons/dictation/addon.mjs";
import {wer, vocabHits} from "../tools/dictation-bench.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {waitFor, scaled} from "./helpers/wait.mjs";
import {stopFirst, stopProc, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const FAKE = new URL("./helpers/fake-whisper-server.mjs", import.meta.url).pathname;
const CONVERT = new URL("./helpers/fake-afconvert.mjs", import.meta.url).pathname;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === "EPERM"; } };
function wav(payload = "") { // a 16 kHz mono 16-bit WAV whose data chunk carries the fake's markers
  const data = Buffer.concat([Buffer.from(payload, "latin1"), Buffer.alloc(64)]), h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const m4a = payload => Buffer.concat([Buffer.from("\0\0\0\x20ftypM4A ", "latin1"), Buffer.from(payload, "latin1"), Buffer.alloc(32)]);
const body = (meta, audio) => Buffer.concat([Buffer.from(JSON.stringify(meta) + "\n"), audio]);
const META = {words: ["Kubernetes", "Blue Moon"], apple: "cooper nettys", app: "test-app", seconds: 3};

function startBridge(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, ...args], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, ...env}});
    let out = "";
    child.stdout.on("data", d => { out += d; if (/roundhouse-test:/.test(out) && /transcribe:\s/.test(out) && /sessions:/.test(out)) resolve({child, out: () => out}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
// A bridge with the fake engine installed (models = any existing file). `setup(dir)` runs before it starts.
async function bridge(t, extraEnv = {}, {installed = true, setup} = {}) {
  const dir = tempDir(t, "nr-tr-"), port = testPort(), tdir = path.join(dir, "transcribe"), logFile = path.join(dir, "fake.log");
  mkdirSync(tdir, {recursive: true});
  writeFileSync(path.join(dir, "model.bin"), "fake model"); writeFileSync(path.join(dir, "vad.bin"), "fake vad");
  writeFileSync(path.join(tdir, "words.txt"), "# setup words\nFront Desk\nWorker\nkubernetes\nTailscale\n");
  if (setup) setup(tdir);
  const {child, out} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {
    BRIDGE_TRANSCRIBE_DIR: tdir, BRIDGE_TRANSCRIBE_BIN: "node", BRIDGE_TRANSCRIBE_SCRIPT: FAKE, BRIDGE_TRANSCRIBE_CONVERT: CONVERT,
    BRIDGE_TRANSCRIBE_MODEL: path.join(dir, installed ? "model.bin" : "missing.bin"), BRIDGE_TRANSCRIBE_VAD: path.join(dir, "vad.bin"), FAKE_WHISPER_LOG: logFile, ...extraEnv});
  stopFirst(t, async () => { child.kill("SIGTERM"); await sleep(300); await stopProc(child); for (const p of fakePids()) try { process.kill(p, "SIGKILL"); } catch (err) { /* gone */ } });
  const B = "http://127.0.0.1:" + port, H = {"x-nr-app": "test-app"};
  const req = async (method, p, b, headers = {}) => { const r = await fetch(B + p, {method, headers: {...H, ...headers}, body: b}); const ct = r.headers.get("content-type") || ""; return {status: r.status, body: ct.includes("json") ? await r.json() : await r.text()}; };
  const post = (b, headers = {}) => req("POST", "/v1/transcribe", b, {"content-type": CONTENT_TYPE, ...headers});
  const events = () => existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
  const fakePids = () => [...new Set(events().map(e => e.pid))];
  const files = sub => { try { return readdirSync(path.join(tdir, sub)).sort(); } catch (err) { return []; } };
  return {B, H, dir, tdir, out, req, post, events, fakePids, files};
}

test("transcribe: pure helpers — prompt merge/dedupe/cut, silence phrases, timeout scale, body parse", () => {
  assert.equal(promptOf(["Kubernetes", "Blue Moon"], ["Front Desk", "kubernetes", "Worker"]), "Kubernetes, Blue Moon, Front Desk, Worker", "host words first, case-insensitive dedupe");
  assert.equal(promptOf([" A ,b ", "", 3, null, "x".repeat(81)], []), "A b", "commas/space folded, junk and sentence-length entries dropped");
  const host = Array.from({length: 40}, (_, i) => "HostWord" + String(i).padStart(2, "0")), extra = Array.from({length: 40}, (_, i) => "Extra" + i);
  const p = promptOf(host, extra);
  assert.ok(p.length <= 600 && p.length > 550, "cut near 600: " + p.length);
  assert.ok(p.startsWith("HostWord00, HostWord01"), "the FRONT is kept");
  assert.ok(p.split(", ").every(w => /^HostWord\d\d$|^Extra\d+$/.test(w)), "whole words only");
  assert.ok(p.includes("HostWord39"), "all host words fit before any extra");
  assert.equal(promptOf(["abc", "def"], [], 7), "abc", "a word that would pass the cap ends the list");
  for (const s of ["Thank you.", " thank you ", "Thanks for watching!", "you", "You.", "Bye.", ".", "", "  ", "[BLANK_AUDIO]", "(silence)", "[Music]", "Thank you very much."]) assert.ok(isSilence(s), JSON.stringify(s));
  for (const s of ["Open Kubernetes", "thank you for the fix", "you know what", "Bye for now, Blue Moon"]) assert.ok(!isSilence(s), s);
  assert.equal(timeoutFor(0), 20000); assert.equal(timeoutFor(60), 50000); assert.equal(timeoutFor(10000), 300000); assert.equal(timeoutFor("x"), 20000); assert.ok(Number.isInteger(timeoutFor(3.1037)), "whole ms: setTimeout refuses a fraction");
  const ok = parseBody(body({...META, words: ["a", 5, "b"]}, wav("hi")));
  assert.deepEqual(ok.meta.words, ["a", "b"]); assert.equal(ok.ext, "wav"); assert.equal(ok.meta.apple, "cooper nettys"); assert.equal(ok.meta.seconds, 3);
  assert.equal(parseBody(body(META, m4a("x"))).ext, "m4a");
  for (const [b, re] of [[wav("x"), /JSON line/], [Buffer.from("nope\n" + "RIFF"), /not JSON/], [Buffer.from("[1]\n"), /object/], [body(META, Buffer.from("MThd" + "x".repeat(20))), /not audio/], [body(META, Buffer.from("ID3" + "x".repeat(20))), /not audio/]])
    assert.throws(() => parseBody(b), e => e.status === 400 && re.test(e.message), String(re));
  assert.ok(CLIP_RE.test("20261204-101112-ab12"));
});

test("transcribe: the person's own words — one file of words, sounds and fix-ups; Whisper's prompt gets the words only", async t => {
  const file = "# mine\nAcme Notes /{ k m i  n oU t s/\ngadget\n Gadget \nack me notes => Acme Notes\nACK me notes => other\nbad => \na => b => c\n" + "x".repeat(41) + "\nhis/hers\n";
  assert.deepEqual(ownWordsOf(file), {own: true, words: ["Acme Notes", "gadget", "his/hers"], said: [{word: "Acme Notes", sounds: ["{", "k", "m", "i", "n", "oU", "t", "s"]}],
    fixUps: [{heard: "ack me notes", meant: "Acme Notes"}]});
  assert.equal(ownWordsOf(Array.from({length: 300}, (_, i) => "w" + i).join("\n")).words.length, OWN_WORDS_MAX, "never a long hint list (#1875)");
  assert.deepEqual(ownWordsOf(""), {own: true, words: [], said: [], fixUps: []}, "an empty file is an empty list");
  const b = await bridge(t, {}, {installed: false, setup: d => writeFileSync(path.join(d, "words.txt"), file)});
  const r = await b.req("GET", "/v1/transcribe/words");
  assert.equal(r.status, 200, "also before the engine is installed: the app's live words use it"); assert.deepEqual(r.body, ownWordsOf(file));
  assert.equal((await b.req("POST", "/v1/transcribe/words", "{}")).status, 405);
  writeFileSync(path.join(b.tdir, "words.txt"), "gizmo\n");
  assert.deepEqual((await b.req("GET", "/v1/transcribe/words")).body.words, ["gizmo"], "an edit counts at once");
  rmSync(path.join(b.tdir, "words.txt"));
  assert.deepEqual((await b.req("GET", "/v1/transcribe/words")).body, {own: false, words: [], said: [], fixUps: []}, "no file: the app keeps what it has");
  // Whisper's prompt: the words, never a sound or a fix-up line
  const dir = tempDir(t, "nr-tr-own-"); let prompt = null;
  for (const f of ["m.bin", "v.bin"]) writeFileSync(path.join(dir, f), "x"); writeFileSync(path.join(dir, "words.txt"), file);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, o) => { if (String(u).endsWith("/inference")) prompt = o.body.get("prompt"); return realFetch(u, o); };
  const tr = createTranscribe({dir, bin: process.execPath, script: FAKE, model: path.join(dir, "m.bin"), vadModel: path.join(dir, "v.bin"), log: () => {}});
  try { await tr.transcribe(wav("SAY:ok"), {words: ["Host"], seconds: 1}, "wav"); } finally { globalThis.fetch = realFetch; tr.stop("test"); }
  assert.equal(prompt, "Host, Acme Notes, gadget, his/hers");
});

test("transcribe: not installed → 503 and /v1/jobs transcribe:false; the startup line says so", async t => {
  const b = await bridge(t, {}, {installed: false});
  assert.match(b.out(), /transcribe:\s+.*NOT installed: bridge\/transcribe\/install\.sh/);
  assert.equal((await b.req("GET", "/v1/jobs")).body.transcribe, false);
  const r = await b.post(body(META, wav("SAY:hello")));
  assert.equal(r.status, 503); assert.match(r.body.error.message, /install\.sh/); assert.equal(r.body.install, true);
  assert.deepEqual(b.events(), [], "no engine was started");
});

test("transcribe: WAV passthrough — text, engine fields sent (prompt, carry_initial_prompt, vad), flags, no file left", async t => {
  const b = await bridge(t);
  assert.match(b.out(), /transcribe:\s+.*engine installed/);
  assert.equal((await b.req("GET", "/v1/jobs")).body.transcribe, true);
  const r = await b.post(body(META, wav("SAY:Open Kubernetes in Blue Moon")));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.text, "Open Kubernetes in Blue Moon"); assert.equal(r.body.engine, "whisper-large-v3-turbo"); assert.ok(r.body.ms >= 0); assert.equal(r.body.clip, undefined, "keep is off");
  const up = b.events().find(e => e.ev === "up");
  for (const f of ["--host", "127.0.0.1", "-m", "--vad", "-vm", "-l", "en", "--carry-initial-prompt"]) assert.ok(up.args.includes(f), f);
  const st = (await b.req("GET", "/v1/status")).body.transcribe;
  assert.equal(st.warm, true); assert.equal(st.busy, 0);
  assert.deepEqual(b.files("tmp"), [], "the temp audio is gone after success");
  assert.deepEqual(b.files("clips"), [], "nothing kept");
});

test("transcribe: what the engine receives — prompt order and cut, carry_initial_prompt=true, vad=true, temperature 0", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-tr-unit-"));
  writeFileSync(path.join(dir, "m.bin"), "m"); writeFileSync(path.join(dir, "v.bin"), "v"); writeFileSync(path.join(dir, "words.txt"), "Front Desk\nblue moon\n");
  let echo = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, o) => { const r = await realFetch(u, o); if (String(u).endsWith("/inference")) { echo = await r.clone().json(); } return r; };
  const tr = createTranscribe({dir, bin: process.execPath, script: FAKE, model: path.join(dir, "m.bin"), vadModel: path.join(dir, "v.bin"), log: () => {}});
  try {
    const r = await tr.transcribe(wav("SAY:ok"), {words: ["Kubernetes", "Blue Moon"], apple: "", app: "x", seconds: 2}, "wav");
    assert.equal(r.status, 200); assert.equal(r.body.text, "ok");
    assert.equal(echo.prompt, "Kubernetes, Blue Moon, Front Desk"); assert.equal(echo.carry_initial_prompt, "true"); assert.equal(echo.vad, "true");
    assert.equal(echo.temperature, "0"); assert.equal(echo.response_format, "json"); assert.equal(echo.wavHead, "RIFF");
    const big = Array.from({length: 120}, (_, i) => "Word" + i);
    await tr.transcribe(wav("SAY:ok"), {words: big, seconds: 1}, "wav");
    assert.ok(echo.prompt.length <= 600 && echo.prompt.startsWith("Word0, Word1,") && !/Front Desk/.test(echo.prompt), "the bridge cuts, host words kept");
    const s = await tr.transcribe(wav(""), {words: [], seconds: 1}, "wav");
    assert.equal(s.status, 200); assert.equal(s.body.text, "", "\"Thank you.\" over silence becomes empty");
  } finally { globalThis.fetch = realFetch; tr.stop("test"); await sleep(200); rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("transcribe: m4a through the converter; format errors 400/415; 413 past the cap; x-nr-app; no GET serves a clip", async t => {
  const b = await bridge(t, {BRIDGE_TRANSCRIBE_MAX: "8192", BRIDGE_TRANSCRIBE_KEEP: "5"});
  const r = await b.post(body(META, m4a("SAY:from the m4a")));
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.text, "from the m4a");
  assert.deepEqual(b.files("tmp"), [], "the uploaded m4a is deleted once converted");
  assert.equal((await fetch(b.B + "/v1/transcribe", {method: "POST", headers: {"content-type": CONTENT_TYPE}, body: body(META, wav("SAY:x"))})).status, 400, "x-nr-app required");
  assert.equal((await b.post(body(META, wav("SAY:x")), {"content-type": "audio/wav"})).status, 415);
  assert.equal((await b.post(wav("SAY:x"))).status, 400, "no JSON line");
  assert.equal((await b.post(Buffer.concat([Buffer.from("{bad\n"), wav()]))).status, 400);
  assert.equal((await b.post(body(META, Buffer.from("not audio at all, really")))).status, 400);
  assert.equal((await b.post(Buffer.from(JSON.stringify(META) + "\n"))).status, 400, "no audio");
  const big = await b.post(body(META, wav("x".repeat(9000))));
  assert.equal(big.status, 413);
  assert.equal((await b.req("GET", "/v1/transcribe")).status, 405);
  for (const p of [`/v1/transcribe/${r.body.clip}`, `/v1/transcribe/${r.body.clip}.wav`, `/v1/transcribe/clips/${r.body.clip}.wav`, `/v1/transcribe/pending/${r.body.clip}.wav`])
    assert.equal((await b.req("GET", p)).status, 404, p);
  assert.equal((await b.req("GET", `/v1/transcribe/${r.body.clip}/sent`)).status, 405, "sent is POST only and never answers audio");
});

test("transcribe: engine error → 502 and timeout → 504; the temp audio is deleted either way (keep off and on)", async t => {
  // The timeout is what this test checks, so it cannot wait on an event instead: 0.6 s on an idle machine, longer in step
  // with the load (to-do #702: at a load of 250 the engine's instant "500" took over 0.6 s to arrive and read as a 504).
  const ms = scaled(600);
  for (const keep of ["", "5"]) {
    const b = await bridge(t, {BRIDGE_TRANSCRIBE_TIMEOUT_MS: String(ms), BRIDGE_TRANSCRIBE_KEEP: keep});
    const e = await b.post(body(META, wav("FAIL")));
    assert.equal(e.status, 502); assert.match(e.body.error.message, /engine/);
    assert.deepEqual(b.files("tmp"), [], "keep=" + keep + ": nothing in tmp after an error");
    assert.deepEqual(b.files("clips/pending"), [], "keep=" + keep + ": no pending clip after an error");
    const m = await b.post(body(META, m4a("FAIL")));
    assert.equal(m.status, 502); assert.deepEqual(b.files("tmp"), []);
    const slow = await b.post(body(META, wav(`SLEEP:${ms * 5};SAY:late`)));
    assert.equal(slow.status, 504); assert.match(slow.body.error.message, /longer than/);
    assert.deepEqual(b.files("tmp"), []); assert.deepEqual(b.files("clips/pending"), []);
    const after = await b.post(body(META, wav("SAY:back")));
    assert.equal(after.status, 200, "a stuck engine is restarted for the next clip"); assert.equal(after.body.text, "back");
  }
});

test("transcribe: one at a time — concurrent clips never overlap in the engine; more than 4 waiting is 503 busy", async t => {
  const b = await bridge(t);
  const rs = await Promise.all([1, 2, 3].map(i => b.post(body(META, wav(`SLEEP:200;SAY:clip ${i}`)))));
  assert.deepEqual(rs.map(r => r.status), [200, 200, 200]);
  assert.deepEqual(rs.map(r => r.body.text).sort(), ["clip 1", "clip 2", "clip 3"]);
  const ev = b.events().filter(e => e.ev === "start" || e.ev === "end");
  assert.equal(ev.length, 6);
  for (let i = 0; i < ev.length; i += 2) { assert.equal(ev[i].ev, "start"); assert.equal(ev[i + 1].ev, "end"); assert.equal(ev[i].n, ev[i + 1].n, "each request ends before the next starts"); }
  // The engine holds the first clip until every clip has its place (one running, four waiting, two turned away): with a
  // 150 ms sleep instead, a loaded bridge could finish the first before it had read the last, and turn away fewer.
  const gate = path.join(b.dir, "gate");
  let busy = 0;
  const posts = [1, 2, 3, 4, 5, 6, 7].map(i => b.post(body(META, wav(`HOLD:${gate};SAY:q ${i}`))).then(r => { if (r.status === 503) busy++; return r; }));
  await waitFor(() => busy >= 2, 15000);
  writeFileSync(gate, "");
  const six = await Promise.all(posts);
  const codes = six.map(r => r.status).sort();
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 503, 503], "one running + four waiting; the rest busy");
  assert.equal(six.find(r => r.status === 503).body.error.message, "busy");
});

test("transcribe: the warm engine stops after the idle time and starts again on the next clip", async t => {
  const b = await bridge(t, {BRIDGE_TRANSCRIBE_IDLE_MS: "400"});
  assert.equal((await b.post(body(META, wav("SAY:one")))).status, 200);
  const [pid] = b.fakePids();
  assert.ok(pid > 0, "the engine ran"); // not "still alive": 0.4 s idle may be over before a loaded test process looks
  assert.ok(await waitFor(() => !alive(pid)), "stopped after idle");
  assert.equal((await b.req("GET", "/v1/status")).body.transcribe.warm, false);
  assert.equal((await b.post(body(META, wav("SAY:two")))).body.text, "two");
  assert.equal(b.events().filter(e => e.ev === "up").length, 2, "a fresh start");
});

test("transcribe: keep on — pending clip with modes 0700/0600, /sent keeps it, bad /sent refused; keep off has no /sent", async t => {
  const b = await bridge(t, {BRIDGE_TRANSCRIBE_KEEP: "50"});
  assert.match(b.out(), /keeps 50 clips/);
  const r = await b.post(body({...META, apple: "cooper nettys Fred"}, wav("SAY:Kubernetes")));
  assert.equal(r.status, 200); assert.ok(CLIP_RE.test(r.body.clip));
  const id = r.body.clip, pend = path.join(b.tdir, "clips", "pending");
  assert.deepEqual(b.files("clips/pending"), [id + ".json", id + ".wav"]);
  assert.equal(statSync(path.join(b.tdir, "clips")).mode & 0o777, 0o700); assert.equal(statSync(pend).mode & 0o777, 0o700); assert.equal(statSync(b.tdir).mode & 0o777, 0o700);
  for (const f of [id + ".json", id + ".wav"]) assert.equal(statSync(path.join(pend, f)).mode & 0o777, 0o600, f);
  const rec = JSON.parse(readFileSync(path.join(pend, id + ".json"), "utf8"));
  assert.equal(rec.apple, "cooper nettys Fred"); assert.equal(rec.whisper, "Kubernetes"); assert.deepEqual(rec.words, META.words); assert.ok(rec.at);
  assert.deepEqual(b.files("tmp"), []);
  assert.equal((await b.req("POST", `/v1/transcribe/${id}/sent`, JSON.stringify({final: "x", engine: "cloud"}))).status, 400);
  assert.equal((await b.req("POST", `/v1/transcribe/20200101-000000-zzzz/sent`, JSON.stringify({final: "x", engine: "mac"}))).status, 404);
  assert.equal((await b.req("POST", `/v1/transcribe/../sent`, JSON.stringify({final: "x", engine: "mac"}))).status, 404);
  const s = await b.req("POST", `/v1/transcribe/${id}/sent`, JSON.stringify({final: "Kubernetes!", engine: "mac"}));
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.deepEqual(b.files("clips/pending"), []);
  assert.deepEqual(b.files("clips").filter(f => f !== "pending"), [id + ".json", id + ".wav"]);
  for (const f of [id + ".json", id + ".wav"]) assert.equal(statSync(path.join(b.tdir, "clips", f)).mode & 0o777, 0o600);
  const kept = JSON.parse(readFileSync(path.join(b.tdir, "clips", id + ".json"), "utf8"));
  assert.equal(kept.final, "Kubernetes!"); assert.equal(kept.engine, "mac"); assert.equal(kept.apple, "cooper nettys Fred");
  assert.equal((await b.req("POST", `/v1/transcribe/${id}/sent`, JSON.stringify({final: "again", engine: "mac"}))).status, 404, "sent once");

  const off = await bridge(t);
  const r2 = await off.post(body(META, wav("SAY:x")));
  assert.equal(r2.body.clip, undefined);
  assert.equal((await off.req("POST", `/v1/transcribe/${id}/sent`, JSON.stringify({final: "x", engine: "mac"}))).status, 404);
  assert.deepEqual(off.files("clips"), []);
});

function seed(d, id, at, extra = {}) { mkdirSync(d, {recursive: true}); writeFileSync(path.join(d, id + ".wav"), wav()); writeFileSync(path.join(d, id + ".json"), JSON.stringify({id, at, ...extra})); }
const cid = n => "20261201-000000-" + String(n).padStart(4, "0");

test("transcribe: sweep — unsent pending after 15 min, kept clips newest n and 7 days; keep off drops pending", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-tr-sweep-"));
  try {
    const T = 1_800_000_000_000, clips = path.join(dir, "clips"), pend = path.join(clips, "pending");
    const tr = createTranscribe({dir, bin: process.execPath, script: FAKE, model: "/nonexistent", vadModel: "/nonexistent", keep: 3, log: () => {}, now: () => T});
    seed(pend, cid(1), T - PENDING_MS - 1000); seed(pend, cid(2), T - 60e3);
    for (let i = 0; i < 6; i++) seed(clips, cid(10 + i), T - (i + 1) * 3600e3); // 10 newest … 15 oldest
    seed(clips, cid(20), T - KEEP_MS - 1000);
    tr.sweep(T);
    const names = d => readdirSync(d).filter(n => n !== "pending").sort();
    assert.deepEqual(names(pend), [cid(2) + ".json", cid(2) + ".wav"], "only the fresh pending clip stays");
    assert.deepEqual(names(clips), [10, 11, 12].flatMap(n => [cid(n) + ".json", cid(n) + ".wav"]), "the newest 3, nothing over 7 days");
    tr.sweep(T + KEEP_MS - 1.5 * 3600e3);
    assert.deepEqual(names(clips), [cid(10) + ".json", cid(10) + ".wav"], "age-out after 7 days");
    const off = createTranscribe({dir, bin: null, model: "/x", vadModel: "/x", keep: 0, log: () => {}, now: () => T});
    off.sweep(T);
    assert.deepEqual(names(pend), [], "keep off: no pending clip waits");
  } finally { rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("transcribe: the sweep runs at bridge start (old clips, stale pending and temp leftovers go)", async t => {
  const now = Date.now();
  const b = await bridge(t, {BRIDGE_TRANSCRIBE_KEEP: "50"}, {setup: tdir => {
    seed(path.join(tdir, "clips"), cid(1), now - KEEP_MS - 60e3);
    seed(path.join(tdir, "clips"), cid(2), now - 60e3);
    seed(path.join(tdir, "clips", "pending"), cid(3), now - PENDING_MS - 60e3);
    mkdirSync(path.join(tdir, "tmp"), {recursive: true}); writeFileSync(path.join(tdir, "tmp", "x.m4a"), "left from a crash");
  }});
  assert.deepEqual(b.files("clips").filter(f => f !== "pending"), [cid(2) + ".json", cid(2) + ".wav"]);
  assert.deepEqual(b.files("clips/pending"), []);
  assert.deepEqual(b.files("tmp"), []);
});

test("transcribe: an engine a dead bridge left behind is killed at the next start", async t => {
  const dir = tempDir(t, "nr-tr-orphan-"), model = path.join(dir, "model.bin");
  writeFileSync(model, "m");
  const orphan = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", "-m", model], {detached: true, stdio: "ignore"});
  stopFirst(t, () => { try { process.kill(orphan.pid, "SIGKILL"); } catch (err) { /* gone */ } });
  writeFileSync(path.join(dir, "server.json"), JSON.stringify({pid: orphan.pid, model}));
  const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {detached: true, stdio: "ignore"});
  stopFirst(t, () => { try { process.kill(stranger.pid, "SIGKILL"); } catch (err) { /* gone */ } });
  const tr = createTranscribe({dir, bin: null, model, vadModel: model, log: () => {}});
  tr.startupCleanup();
  assert.ok(await waitFor(() => !alive(orphan.pid) || spawnSync("/bin/ps", ["-o", "stat=", "-p", String(orphan.pid)], {encoding: "utf8"}).stdout.includes("Z")), "the orphan is gone");
  writeFileSync(path.join(dir, "server.json"), JSON.stringify({pid: stranger.pid, model}));
  tr.startupCleanup();
  await sleep(100);
  assert.ok(alive(stranger.pid), "a pid that is not running our model is left alone");
});

test("transcribe: the real /usr/bin/afconvert turns a silent m4a into WAV for the engine (no sound)", {skip: !existsSync("/usr/bin/afconvert") && "no afconvert"}, async t => {
  const dir = tempDir(t, "nr-tr-afc-");
  const silent = Buffer.concat([wav().subarray(0, 40), Buffer.alloc(4), Buffer.alloc(16000 * 2)]); // 1 s of 16 kHz mono silence
  silent.writeUInt32LE(36 + 32000, 4); silent.writeUInt32LE(32000, 40);
  writeFileSync(path.join(dir, "s.wav"), silent);
  const mk = spawnSync("/usr/bin/afconvert", ["-f", "m4af", "-d", "aac", "-b", "32000", path.join(dir, "s.wav"), path.join(dir, "s.m4a")], {encoding: "utf8"});
  assert.equal(mk.status, 0, mk.stderr);
  const b = await bridge(t, {BRIDGE_TRANSCRIBE_CONVERT: "/usr/bin/afconvert"});
  const r = await b.post(body({...META, seconds: 1}, readFileSync(path.join(dir, "s.m4a"))));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.text, "", "silence → the fake's \"Thank you.\" → dropped");
  assert.deepEqual(b.files("tmp"), []);
});

test("dictation-bench: word error rate and vocabulary hits", () => {
  assert.equal(wer("open kubernetes in blue moon", "open kubernetes in blue moon"), 0);
  assert.equal(wer("Open Kubernetes, in Blue Moon.", "open cooper netties in blue moon"), 2 / 5, "one substitution + one insertion over five words");
  assert.equal(wer("a b c d", "a c d"), 1 / 4);
  assert.equal(wer("", ""), 0);
  assert.deepEqual(vocabHits("Push Kubernetes to TestFlight", "push cooper netties to test flight", ["Kubernetes", "TestFlight", "GitHub"]), {hits: [], misses: ["Kubernetes", "TestFlight"]});
  assert.deepEqual(vocabHits("Blue Moon in F sharp minor", "Blue Moon in F sharp minor.", ["Blue Moon", "F sharp minor"]), {hits: ["Blue Moon", "F sharp minor"], misses: []});
});
