// bridge/addons/dictation/addon.mjs — the Dictation add-on (docs/add-ons.md): dictation on the Mac: Roundhouse uploads the clip it recorded, Whisper (whisper.cpp's
// whisper-server, large-v3-turbo + Silero VAD) answers the text (docs/transcribe.md).
//
// POST /v1/transcribe            body: one UTF-8 JSON line {words, apple, app, seconds}, "\n", then the audio (m4a or wav)
// GET  /v1/transcribe/words      the person's own words (words.txt, ownWords below): the app gives them to its live engine too
// POST /v1/transcribe/<id>/sent  {final, engine: "mac"|"ipad"} — only with BRIDGE_TRANSCRIBE_KEEP: keeps that clip
//
// Rules this file keeps:
// - Auth is the bridge's; every route also wants x-nr-app (400 without it).
// - No GET route serves audio. Clips are kept only when keep > 0 (BRIDGE_TRANSCRIBE_KEEP), only once their text was
//   sent, folder 0700 / files 0600, under <dir>/clips — never in backups. Otherwise the temp audio is deleted as soon
//   as Whisper answers, on error too.
// - One clip at a time through the engine (FIFO); more than QUEUE_MAX waiting is 503 busy. Stems and parts never
//   block it: dictation is small and urgent, so the engine runs at normal priority unless `policy` says otherwise.
// - The engine is started lazily on 127.0.0.1 (a free port), kept warm, stopped after idleMs without a request. It
//   is spawned detached (its own process group) and recorded in <dir>/server.json, so a bridge that died hard has its
//   orphan killed at the next start (only while that pid's command line still carries our model path).
// - The prompt is cut HERE (~600 chars, whole words, host words first): Whisper keeps the END of an over-long
//   prompt, which would drop exactly the host's words. carry_initial_prompt keeps it past the first 30 s window.
// - sweep(at) takes the clock as an argument so a test drives it without waiting.
// - As an add-on (the default export, at the end): its data folder is <state>/transcribe, every BRIDGE_TRANSCRIBE_*
//   knob still works, and "Recordings kept for accuracy tests" is a setting (BRIDGE_TRANSCRIBE_KEEP locks it). The model files
//   and the engine are looked for at each use, so an install needs no bridge restart.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {spawn, spawnSync} from "node:child_process";
import {onText} from "../../whole-text.mjs";

// The audio container a clip's first bytes name (wav, flac, ogg, m4a, mp3), or null.
export function audioExt(head) {
  if (head.length < 12) return null;
  const s = (a, b) => head.toString("latin1", a, b);
  if (s(0, 4) === "RIFF" && s(8, 12) === "WAVE") return "wav";
  if (s(0, 4) === "fLaC") return "flac";
  if (s(0, 4) === "OggS") return "ogg";
  if (s(4, 8) === "ftyp") return "m4a";
  if (s(0, 3) === "ID3" || (head[0] === 0xFF && (head[1] & 0xE6) === 0xE2)) return "mp3"; // ID3 tag, or an MPEG-1/2 layer-3 frame sync
  return null;
}


export const ENGINE = "whisper-large-v3-turbo";
export const MODEL_FILE = "ggml-large-v3-turbo.bin", MODEL_Q5_FILE = "ggml-large-v3-turbo-q5_0.bin", VAD_FILE = "ggml-silero-v5.1.2.bin";
export const TRANSCRIBE_MAX = 25 * 1024 * 1024; // 600 s of 16 kHz mono WAV is ~19 MB; AAC is a tenth of that
export const IDLE_MS = 10 * 60 * 1000;
export const START_MS = 120 * 1000; // a cold start loads the 1.6 GB model
export const QUEUE_MAX = 4;
export const PROMPT_CAP = 600;
export const PENDING_MS = 15 * 60 * 1000, KEEP_MS = 7 * 86400e3;
export const CLIP_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
export const CONTENT_TYPE = "application/x-nr-dictation";
export const NOT_INSTALLED = "dictation engine not installed — run bridge/transcribe/install.sh on the Mac";
const META_MAX = 64 * 1024;
const TASKPOLICY = "/usr/sbin/taskpolicy";
const AFCONVERT = "/usr/bin/afconvert";

// The engine's time for one clip: 20 s plus half the clip length, at most 5 min.
export function timeoutFor(seconds) { const s = Number(seconds); return Math.round(Math.min(300e3, 20e3 + 500 * (Number.isFinite(s) && s > 0 ? Math.min(s, 600) : 0))); } // whole ms: a timer refuses a fraction (the bench found it)

// Host words first, then the bridge's own list; deduped ignoring case; joined ", "; cut to `cap` characters keeping
// whole words from the FRONT (a word that does not fit ends the list — later words are lower priority).
export function promptOf(words, extra = [], cap = PROMPT_CAP) {
  const seen = new Set(), out = [];
  let len = 0;
  for (const w of [...(Array.isArray(words) ? words : []), ...(Array.isArray(extra) ? extra : [])]) {
    if (typeof w !== "string") continue;
    const t = w.replace(/[\s,]+/g, " ").trim();
    if (!t || t.length > 80) continue; // a sentence is not vocabulary
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    const add = (out.length ? 2 : 0) + t.length;
    if (len + add > cap) break;
    seen.add(k); out.push(t); len += add;
  }
  return out.join(", ");
}

// The person's own words, from <dir>/words.txt: private to this Mac, and the one list behind both the app's live words and
// Whisper's prompt. One a line, `#` a comment:
//   Acme Notes                    a word or name to expect
//   Acme Notes /{ k m i n oU t s/ and how it is said (X-SAMPA, sounds apart), for the app's older engine
//   ack me notes => Acme Notes    what dictation writes for it, and what is meant (whole words, any case)
// → {own, words, said: [{word, sounds}], fixUps: [{heard, meant}]}. own false: there is no file, so the app keeps what it has.
// At most OWN_WORDS_MAX words: a long hint list once made the live words late (#1875).
export const OWN_WORDS_MAX = 60, OWN_FIXUPS_MAX = 200, OWN_WORD_CHARS = 40;
export function ownWordsOf(text) {
  const words = [], said = [], fixUps = [], seen = new Set(), heardSeen = new Set();
  const tidy = s => s.replace(/[\s,]+/g, " ").trim(), fits = s => s && s.length <= OWN_WORD_CHARS;
  for (const line of String(text || "").split("\n").map(l => l.trim())) {
    if (!line || line.startsWith("#")) continue;
    if (line.includes("=>")) {
      const [heard, meant, more] = line.split("=>").map(tidy);
      if (more !== undefined || !fits(heard) || !fits(meant) || heardSeen.has(heard.toLowerCase()) || fixUps.length >= OWN_FIXUPS_MAX) continue;
      heardSeen.add(heard.toLowerCase()); fixUps.push({heard, meant});
      continue;
    }
    const m = /^(.*\S)\s+\/(.+)\/$/.exec(line), word = tidy(m ? m[1] : line), k = word.toLowerCase();
    if (!fits(word) || (!seen.has(k) && words.length >= OWN_WORDS_MAX)) continue;
    if (!seen.has(k)) { seen.add(k); words.push(word); }
    if (m && !said.some(x => x.word.toLowerCase() === k)) said.push({word, sounds: m[2].trim().split(/\s+/).slice(0, 40)});
  }
  return {own: true, words, said, fixUps};
}

// What Whisper says over silence or noise. Compared after dropping [tags], (tags), punctuation and case.
export const SILENCE_PHRASES = ["thank you", "thank you very much", "thanks", "thanks for watching", "thank you for watching", "thank you so much for watching",
  "please subscribe", "like and subscribe", "you", "bye", "bye bye", "subtitles by the amaraorg community", "music", "blank audio", "silence"];
const SILENCE_SET = new Set(SILENCE_PHRASES);
export function normalizeText(s) { return String(s || "").toLowerCase().replace(/[^\p{L}\p{N}'\s]+/gu, " ").replace(/'/g, "").replace(/\s+/g, " ").trim(); }
export function isSilence(text) {
  const s = String(text || "").replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ");
  const n = normalizeText(s);
  return !n || SILENCE_SET.has(n);
}

// The wire format: one JSON line, "\n", the audio. Throws {status, message}.
export function parseBody(buf) {
  const fail = message => { const e = new Error(message); e.status = 400; throw e; };
  const nl = buf.indexOf(10);
  if (nl < 0 || nl > META_MAX) fail("the body starts with one JSON line (words, apple, app, seconds) and a newline");
  let meta; try { meta = JSON.parse(buf.subarray(0, nl).toString("utf8")); } catch (err) { fail("the first line is not JSON"); }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) fail("the first line must be a JSON object");
  const audio = buf.subarray(nl + 1);
  const ext = audioExt(audio.subarray(0, 16));
  if (ext !== "wav" && ext !== "m4a") fail("not audio after the JSON line (m4a or wav)");
  const words = (Array.isArray(meta.words) ? meta.words : []).filter(w => typeof w === "string").slice(0, 500).map(w => w.slice(0, 200));
  const seconds = Number.isFinite(Number(meta.seconds)) ? Math.max(0, Math.min(3600, Number(meta.seconds))) : 0;
  return {meta: {words, apple: typeof meta.apple === "string" ? meta.apple.slice(0, 100000) : "", app: typeof meta.app === "string" ? meta.app.slice(0, 80) : "", seconds}, audio, ext};
}

// Raw bytes, capped: like the server's readBodyCapped, but a Buffer (that one decodes utf8). err.code 413 past max.
export async function readBufferCapped(req, max) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) { const e = new Error("too large"); e.code = 413; throw e; } chunks.push(c); }
  return Buffer.concat(chunks);
}

// whisper-server on PATH, else Homebrew's places.
export function findWhisperServer(env = process.env) {
  for (const d of [...String(env.PATH || "").split(":").filter(Boolean), "/opt/homebrew/bin", "/usr/local/bin"]) {
    const f = path.join(d, "whisper-server");
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch (err) { /* next */ }
  }
  return null;
}

export function clipId(at = Date.now()) {
  const d = new Date(at), p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
}

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.unref(); s.on("error", reject); s.listen(0, "127.0.0.1", () => { const {port} = s.address(); s.close(() => resolve(port)); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function createTranscribe({dir, bin, model, vadModel, keep = 0, idleMs = IDLE_MS, timeoutMs = 0, startMs = START_MS, max = TRANSCRIBE_MAX, convert = AFCONVERT,
  noTaskpolicy = false, policy = null, script = null, queueMax = QUEUE_MAX, log = console.log, now = Date.now}) {
  dir = dir || path.join(os.homedir(), ".roundhouse-bridge", "transcribe");
  // Looked for at each use while nothing was given (an install after the bridge started is found without a restart);
  // once found, the same one is kept.
  const given = {model, bin};
  const findModel = () => [MODEL_FILE, MODEL_Q5_FILE].map(f => path.join(dir, f)).find(f => fs.existsSync(f));
  model = given.model || findModel() || path.join(dir, MODEL_FILE);
  if (!vadModel) vadModel = path.join(dir, VAD_FILE);
  if (bin === undefined) bin = findWhisperServer();
  const refresh = () => { if (!given.model && !fs.existsSync(model)) model = findModel() || model; if (given.bin === undefined && !bin) bin = findWhisperServer(); };
  const engineNameOf = () => /q5_0/.test(path.basename(model)) ? ENGINE + "-q5_0" : ENGINE;
  // keep: a number, or a function read at each use (the add-on's setting, changed on the board without a restart)
  const keepOf = typeof keep === "function" ? keep : () => keep;
  const keepN = () => Math.max(0, Math.floor(Number(keepOf()) || 0));
  const tmpDir = path.join(dir, "tmp"), clipsDir = path.join(dir, "clips"), pendingDir = path.join(clipsDir, "pending"), serverFile = path.join(dir, "server.json");
  const private_ = d => { fs.mkdirSync(d, {recursive: true, mode: 0o700}); try { fs.chmodSync(d, 0o700); } catch (err) { /* not ours */ } };
  private_(dir);
  const writePrivate = (f, data) => { fs.writeFileSync(f, data, {mode: 0o600}); fs.chmodSync(f, 0o600); };
  const rm = f => { try { fs.unlinkSync(f); return true; } catch (err) { return false; } };
  const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (err) { return null; } };
  const installed = () => { refresh(); return installedNow(); };
  const installedNow = () => !!(bin && model && vadModel && fs.existsSync(bin) && fs.existsSync(model) && fs.existsSync(vadModel) && (!script || fs.existsSync(script)));

  // ---- the warm engine
  let eng = null; // {child, port, pgid, ready: Promise}
  let idleTimer = null;
  function killGroup(pgid, sig) { try { process.kill(-pgid, sig); return true; } catch (err) { return false; } }
  function stop(why = "idle") {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (!eng) return;
    const {pgid, child} = eng; eng = null;
    rm(serverFile);
    killGroup(pgid, "SIGTERM");
    const hard = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) killGroup(pgid, "SIGKILL"); }, 3000);
    hard.unref && hard.unref();
    log(`transcribe: engine stopped (${why})`);
  }
  function touch() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { idleTimer = null; if (!active) stop("idle " + Math.round(idleMs / 1000) + " s"); else touch(); }, idleMs);
    idleTimer.unref && idleTimer.unref();
  }
  async function ensure() {
    if (eng) return eng.ready;
    const port = await freePort();
    const base = [bin, ...(script ? [script] : []), "--host", "127.0.0.1", "--port", String(port), "-m", model, "--vad", "-vm", vadModel, "-l", "en", "--carry-initial-prompt"];
    const useTp = policy && !noTaskpolicy && fs.existsSync(TASKPOLICY);
    const [cmd, ...args] = useTp ? [TASKPOLICY, "-c", policy, ...base] : base;
    const env = {}; // a minimal env, not the bridge's: the engine needs no tokens
    for (const k of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "FAKE_WHISPER_LOG", "FAKE_WHISPER_START_MS"]) if (process.env[k]) env[k] = process.env[k];
    const child = spawn(cmd, args, {detached: true, stdio: ["ignore", "ignore", "pipe"], env});
    const e = {child, port, pgid: child.pid, stderr: []};
    eng = e;
    onText(child.stderr, s => { e.stderr.push(...s.split("\n").filter(Boolean)); if (e.stderr.length > 30) e.stderr = e.stderr.slice(-30); });
    child.on("exit", (code, sig) => { if (eng === e) { eng = null; rm(serverFile); log(`transcribe: engine exited ${sig || code}`); } });
    try { writePrivate(serverFile, JSON.stringify({pid: child.pid, port, model, at: now()})); } catch (err) { log("transcribe server.json: " + err.message); }
    log(`transcribe: starting engine on 127.0.0.1:${port}`);
    e.ready = (async () => {
      const t0 = Date.now();
      while (Date.now() - t0 < startMs) {
        if (eng !== e) throw Object.assign(new Error("the engine exited while loading: " + (e.stderr.slice(-3).join(" | ") || "no output")), {status: 502});
        try { // any answer but 503 (whisper-server's "Loading model") means it is up; GET / may 404 without a public folder
          const r = await fetch(`http://127.0.0.1:${port}/`, {signal: AbortSignal.timeout(1000)}); await r.arrayBuffer().catch(() => {});
          if (r.status !== 503) return e;
        } catch (err) { /* not up yet */ }
        await sleep(150);
      }
      stop("did not start");
      throw Object.assign(new Error("the engine did not start in " + Math.round(startMs / 1000) + " s"), {status: 504});
    })();
    e.ready.catch(() => {});
    return e.ready;
  }

  // ---- one at a time
  let active = 0;
  const waiting = [];
  function slot() {
    if (!active) { active = 1; return Promise.resolve(); }
    if (waiting.length >= queueMax) return null;
    return new Promise(r => waiting.push(r));
  }
  function release() { const next = waiting.shift(); if (next) next(); else active = 0; }

  function convertToWav(input, output) {
    return new Promise((resolve, reject) => {
      const [cmd, ...pre] = /\.m?js$/.test(convert) ? [process.execPath, convert] : [convert];
      const child = spawn(cmd, [...pre, "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", input, output], {stdio: ["ignore", "ignore", "pipe"]});
      let err = "";
      const t = setTimeout(() => { child.kill("SIGKILL"); }, 60e3);
      onText(child.stderr, s => { err += s; });
      child.on("error", e => { clearTimeout(t); reject(Object.assign(new Error("could not convert the audio: " + e.message), {status: 502})); });
      child.on("exit", code => { clearTimeout(t); if (code === 0 && fs.existsSync(output)) resolve(); else reject(Object.assign(new Error("could not convert the audio: " + (err.trim().split("\n").pop() || "exit " + code)), {status: 400})); });
    });
  }

  async function infer(e, wavPath, prompt, ms) {
    const fd = new FormData();
    fd.append("file", new Blob([fs.readFileSync(wavPath)], {type: "audio/wav"}), "clip.wav");
    fd.append("prompt", prompt);
    fd.append("carry_initial_prompt", "true");
    fd.append("vad", "true");
    fd.append("language", "en");
    fd.append("response_format", "json");
    fd.append("temperature", "0");
    let r;
    try { r = await fetch(`http://127.0.0.1:${e.port}/inference`, {method: "POST", body: fd, signal: AbortSignal.timeout(ms)}); }
    catch (err) {
      if (err.name === "TimeoutError" || err.name === "AbortError") { stop("timeout"); throw Object.assign(new Error("the engine took longer than " + Math.round(ms / 1000) + " s"), {status: 504}); }
      throw Object.assign(new Error("the engine failed: " + err.message), {status: 502});
    }
    const body = await r.text();
    if (!r.ok) throw Object.assign(new Error("the engine answered " + r.status + ": " + body.slice(0, 200)), {status: 502});
    let j; try { j = JSON.parse(body); } catch (err) { throw Object.assign(new Error("the engine answered no JSON"), {status: 502}); }
    if (j && j.error) throw Object.assign(new Error("the engine: " + String(j.error).slice(0, 200)), {status: 502});
    return String((j && j.text) || "").replace(/\s+/g, " ").trim();
  }

  function ownWords() { // read at each use: an edit counts from the next dictation, no restart
    try { return ownWordsOf(fs.readFileSync(path.join(dir, "words.txt"), "utf8")); } catch (err) { return {own: false, words: [], said: [], fixUps: []}; }
  }

  // The core, without HTTP: the bench's --direct mode and the server route both call it. → {status, body}
  async function transcribe(audio, meta, ext) {
    if (!installed()) return {status: 503, body: {error: {message: NOT_INSTALLED}, install: true}};
    const got = slot();
    if (!got) return {status: 503, body: {error: {message: "busy"}}};
    await got;
    const keep = keepN(), engineName = engineNameOf();
    const t0 = now(), id = clipId(t0);
    const input = path.join(tmpDir, id + "." + ext), wav = keep ? path.join(pendingDir, id + ".wav") : path.join(tmpDir, id + ".wav");
    let kept = false;
    try {
      private_(tmpDir); if (keep) private_(pendingDir);
      writePrivate(input, audio);
      if (ext === "wav") fs.renameSync(input, wav);
      else { await convertToWav(input, wav); fs.chmodSync(wav, 0o600); }
      const prompt = promptOf(meta.words, ownWords().words);
      const e = await ensure();
      const raw = await infer(e, wav, prompt, timeoutMs || timeoutFor(meta.seconds));
      const text = isSilence(raw) ? "" : raw;
      const ms = now() - t0;
      const body = {text, engine: engineName, ms};
      if (keep) {
        writePrivate(path.join(pendingDir, id + ".json"), JSON.stringify({id, at: t0, app: meta.app, seconds: meta.seconds, apple: meta.apple, whisper: raw, text, words: meta.words, prompt, ms, engine: engineName}));
        kept = true; body.clip = id;
      }
      log(`transcribe: ${meta.seconds || "?"} s clip (${meta.app || "?"}) in ${ms} ms${raw && !text ? " — silence phrase dropped" : ""}`);
      return {status: 200, body};
    } catch (err) {
      log("transcribe: " + err.message);
      return {status: err.status || 500, body: {error: {message: err.message}}};
    } finally {
      rm(input);
      if (!kept) rm(wav);
      if (eng || active) touch();
      release();
    }
  }

  function sent(id, b) {
    const pj = path.join(pendingDir, id + ".json"), pw = path.join(pendingDir, id + ".wav");
    const rec = readJson(pj);
    if (!rec || !fs.existsSync(pw)) return {status: 404, body: {error: {message: "no such clip waiting"}}};
    const engine = b && (b.engine === "mac" || b.engine === "ipad") ? b.engine : null;
    if (!engine || typeof b.final !== "string") return {status: 400, body: {error: {message: "{final: string, engine: \"mac\"|\"ipad\"}"}}};
    private_(clipsDir);
    writePrivate(path.join(clipsDir, id + ".json"), JSON.stringify({...rec, final: b.final.slice(0, 100000), engine, sentAt: now()}));
    fs.renameSync(pw, path.join(clipsDir, id + ".wav"));
    fs.chmodSync(path.join(clipsDir, id + ".wav"), 0o600);
    rm(pj);
    sweep();
    return {status: 200, body: {ok: true, kept: id}};
  }

  // Unsent clips go after 15 min; kept ones after 7 days, and only the newest `keep` stay. Leftover temp files go.
  function sweep(at = now()) {
    const keep = keepN();
    let removed = 0;
    const del = f => { if (rm(f)) removed++; };
    const ls = d => { try { return fs.readdirSync(d); } catch (err) { return []; } };
    const atOf = (d, id) => { const r = readJson(path.join(d, id + ".json")); if (r && Number.isFinite(r.at)) return r.at; try { return fs.statSync(path.join(d, id + ".wav")).mtimeMs; } catch (err) { return 0; } };
    const ids = d => [...new Set(ls(d).map(n => n.replace(/\.(wav|json)$/, "")).filter(n => CLIP_RE.test(n)))];
    for (const id of ids(pendingDir)) if (!keep || at - atOf(pendingDir, id) > PENDING_MS) { del(path.join(pendingDir, id + ".wav")); del(path.join(pendingDir, id + ".json")); }
    const kept = ids(clipsDir).map(id => ({id, t: atOf(clipsDir, id)})).sort((a, b) => b.t - a.t);
    kept.forEach((c, i) => { if (i >= keep || at - c.t > KEEP_MS) { del(path.join(clipsDir, c.id + ".wav")); del(path.join(clipsDir, c.id + ".json")); } });
    if (!active) for (const n of ls(tmpDir)) { try { if (at - fs.statSync(path.join(tmpDir, n)).mtimeMs > 60e3) del(path.join(tmpDir, n)); } catch (err) { /* gone */ } }
    return {removed};
  }

  // At bridge start: an engine left by a bridge that died hard is killed (only while it still runs our model), the temp
  // folder is emptied, and the clip sweep runs.
  function startupCleanup() {
    const rec = readJson(serverFile);
    if (rec && rec.pid) {
      let cmd = ""; try { cmd = spawnSync("/bin/ps", ["-o", "command=", "-p", String(rec.pid)], {encoding: "utf8", timeout: 3000}).stdout || ""; } catch (err) { /* unknown */ }
      if (rec.model && cmd.includes(rec.model)) { killGroup(rec.pid, "SIGKILL"); log(`transcribe: killed the engine a previous bridge left (pid ${rec.pid})`); }
    }
    rm(serverFile);
    for (const n of (() => { try { return fs.readdirSync(tmpDir); } catch (err) { return []; } })()) rm(path.join(tmpDir, n));
    return sweep();
  }

  function statusField() { return {installed: installed(), warm: !!eng, busy: active, queued: waiting.length, keep: keepN()}; }

  async function handle(req, res, url, ctx) {
    try { return await route(req, res, url, ctx); } catch (err) {
      log("transcribe: " + (err.stack || err.message));
      if (!res.headersSent) ctx.json(res, 500, {error: {message: "transcribe: " + err.message}}); else try { res.end(); } catch (e) { /* gone */ }
      return true;
    }
  }
  async function route(req, res, url, {json}) {
    const m = url.pathname.match(/^\/v1\/transcribe(?:\/([^/]+)\/(sent))?\/?$/);
    if (url.pathname !== "/v1/transcribe/words" && !m) { if (/^\/v1\/transcribe(\/|$)/.test(url.pathname)) { json(res, 404, {error: {message: "not found"}}); return true; } return false; }
    if (!String(req.headers["x-nr-app"] || "").trim()) { json(res, 400, {error: {message: "x-nr-app header is required"}}); return true; }
    if (url.pathname === "/v1/transcribe/words") { if (req.method === "GET") json(res, 200, ownWords()); else json(res, 405, {error: {message: "GET only"}}); return true; }
    if (req.method !== "POST") { json(res, 405, {error: {message: "POST only"}}); return true; }
    const id = m[1];
    if (id) {
      if (!CLIP_RE.test(id)) { json(res, 400, {error: {message: "bad clip id"}}); return true; }
      if (!keepN()) { json(res, 404, {error: {message: "this bridge keeps no clips"}}); return true; }
      let b; try { b = JSON.parse((await readBufferCapped(req, 256 * 1024)).toString("utf8") || "{}"); } catch (err) { json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); return true; }
      const r = sent(id, b); json(res, r.status, r.body); return true;
    }
    const ct = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (ct !== CONTENT_TYPE) { json(res, 415, {error: {message: "content-type must be " + CONTENT_TYPE}}); return true; }
    if (+req.headers["content-length"] > max) { json(res, 413, {error: {message: "clip too big (" + Math.round(max / 1048576) + " MB is the most)"}}); req.resume(); return true; }
    if (!installed()) { json(res, 503, {error: {message: NOT_INSTALLED}, install: true}); req.resume(); return true; }
    let buf; try { buf = await readBufferCapped(req, max); } catch (err) { json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "clip too big (" + Math.round(max / 1048576) + " MB is the most)" : "upload broke off"}}); return true; }
    let p; try { p = parseBody(buf); } catch (err) { json(res, err.status || 400, {error: {message: err.message}}); return true; }
    const r = await transcribe(p.audio, p.meta, p.ext);
    json(res, r.status, r.body);
    return true;
  }

  return {handle, installed, statusField, sweep, startupCleanup, stop, transcribe, dir, get engineName() { return engineNameOf(); }, get paths() { refresh(); return {bin, model, vadModel}; }};
}

// The add-on (docs/add-ons.md). ctx.dataDir is <state>/transcribe (BRIDGE_TRANSCRIBE_DIR moves it: the manifest's
// dataDirEnv). BRIDGE_TRANSCRIBE_BIN=node + BRIDGE_TRANSCRIBE_SCRIPT is the tests' fake engine.
export default function create(ctx, env = process.env) {
  const tr = createTranscribe({dir: ctx.dataDir, bin: env.BRIDGE_TRANSCRIBE_BIN === "node" ? process.execPath : env.BRIDGE_TRANSCRIBE_BIN || undefined,
    script: env.BRIDGE_TRANSCRIBE_SCRIPT || null, model: env.BRIDGE_TRANSCRIBE_MODEL || undefined, vadModel: env.BRIDGE_TRANSCRIBE_VAD || undefined,
    keep: () => ctx.settings().keep, idleMs: +env.BRIDGE_TRANSCRIBE_IDLE_MS || undefined, timeoutMs: +env.BRIDGE_TRANSCRIBE_TIMEOUT_MS || 0,
    max: +env.BRIDGE_TRANSCRIBE_MAX || undefined, convert: env.BRIDGE_TRANSCRIBE_CONVERT || undefined, policy: env.BRIDGE_TRANSCRIBE_POLICY || null});
  const asset = (id, label, f) => ({id, label, path: f || "", present: !!f && fs.existsSync(f)});
  return {handle: tr.handle, startupCleanup: tr.startupCleanup, sweep: () => tr.sweep(), stop: tr.stop,
    status() { const p = tr.paths; return {installed: tr.installed(), assets: [asset("engine", "Whisper engine", p.bin), asset("model", "Speech model", p.model), asset("vad", "Voice detection model", p.vadModel)], extra: tr.statusField()}; },
    banner() { const s = tr.statusField(); return ["transcribe", `${tr.dir} (${s.installed ? "engine installed" + (s.keep ? ", keeps " + s.keep + " clips" : "") : "NOT installed: bridge/transcribe/install.sh"})`]; }};
}
