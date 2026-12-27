// bridge/addons/write-part/addon.mjs — the Write part add-on (docs/add-ons.md, docs/parts.md): takes of ONE part of a piece of music, written on the Mac by the note model
// (note_model.py beside this file) or by a one-shot Claude child, as bridge jobs (docs/parts.md). Routes under /v1/parts/*
// (mounted by the add-on loader, bridge/addons.mjs): an app POSTs one request for ONE writer, polls the job, and reads the
// finished takes inline; "Both" is two POSTs. A bridge without the note model still answers: GET says installed: false,
// a note-model POST is 503 {install: true}, and the Claude writers work whenever Claude Code does.
//
// Rules this file keeps:
// - Auth is the bridge's (the token, on the direct road and through the relay alike). Every /v1/parts route also wants
//   x-nr-app (400 without it).
// - The client never names a path. <id> is /^\d{8}-\d{6}-[a-z0-9]{4}$/; the request body is bounded field by field
//   (cleanRequest) and stored as <id>/request.json — the user's notes, on this Mac only, swept after 7 days.
// - One note-model job at a time, and never beside another heavy job the server names (busyOther): one torch process
//   on the Mac. At most two Claude jobs at once.
// - Every child is spawned detached (its own process group); EVERY kill (cancel, timeout, startup cleanup) is a group
//   kill. The note model runs under taskpolicy -c utility (-b crawls) with a minimal env.
// - A Claude child is the "no bare claude -p" rule applied: NR_BRIDGE_CHILD=1 (childEnv), no tools (--tools ""),
//   --safe-mode (no CLAUDE.md, hooks, skills, MCP; keeps the login — never --bare, which drops it), no auto-memory,
//   --no-session-persistence (no transcript of the notes under ~/.claude/projects), cwd = the job's own folder, the
//   prompt on stdin and stdin closed. Its answer keeps four fields per note (bar, beat, dur_beats, pitch); anything
//   else it says — words, names, labels — is dropped before the take is stored: notes only, enforced on the Mac.
// - A usage-limit failure on Opus or Fable is shown as it came, never rewritten by another model: the row's writer
//   label is the vote.
import fs from "node:fs";
import path from "node:path";
import {spawn, spawnSync} from "node:child_process";
import {onText} from "../../whole-text.mjs";

export const ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
export const WRITERS = ["amt", "claude-sonnet", "claude-opus", "claude-fable"];
export const SYSTEMS = ["nes", "gb", "snes", "other"];
export const BODY_MAX = 256 * 1024;
export const AMT_TAKE_MS = 240 * 1000; // per take; measured 36-64 s for 8 bars on the M1 Max under -c utility
export const CLAUDE_MS = {sonnet: 120 * 1000, opus: 180 * 1000, fable: 180 * 1000}; // per take
export const KEEP_MS = 7 * 86400e3;
export const NOT_INSTALLED = "note model not installed — run bridge/parts/install.sh on the Mac";
export const NO_CLAUDE = "Claude Code isn't available on the Mac — the note model still works";
export const OTHER_BUSY = "the Mac is running another heavy job — the note model waits for it";
export const CLAUDE_BUSY = "two Claude takes are already being written";
export const RESTARTED = "bridge restarted";
const TASKPOLICY = "/usr/sbin/taskpolicy";
const MODEL_NAME = {sonnet: "Sonnet", opus: "Opus", fable: "Fable"};
// The Agents row says what the job is in plain words ("triangle, bars 9 through 16" alone meant nothing):
// "Free note model writing a triangle part, bars 9 through 16 (Prelude)". name is the app's "<track>, bars …".
export function partRowLabel({writer, name, song}) {
  const who = writer === "amt" ? "Free note model" : "Claude " + (MODEL_NAME[String(writer).replace(/^claude-/, "")] || writer);
  const m = String(name || "").match(/^(.+?),\s*(bars?\s.+)$/);
  const what = m ? `a ${m[1]} part, ${m[2]}` : (name && name !== "part" ? name : "a part");
  return `${who} writing ${what}${song ? ` (${song})` : ""}`;
}
// What a Claude writer can do beyond the plain request: an app reads it from GET /v1/parts before it offers any of it (a bridge without `can` is an older one).
export const CAN = ["drums", "loudness", "settings", "decides", "feedback", "vary"];
export const DRUMS = ["kick", "snare", "side stick", "clap", "electric snare", "closed hat", "pedal hat", "open hat", "low floor tom", "high floor tom", "low tom", "low-mid tom", "high-mid tom", "high tom",
  "crash", "crash 2", "ride", "ride 2", "ride bell", "china", "splash", "tambourine", "cowbell"];
const PITCH_RE = /^[A-Ga-g][#b]?-?\d{1,2}$/;

// The Claude writer's default system prompt and answer shape (docs/parts.md "the Claude writer"). An app's own rules
// for what the writer must never say come from its profile (profile.sys.part replaces this), not from the library.
export const WRITER_SYS = "You write ONE instrument part for an existing piece. You get the other parts for some bars as text and the bars to fill. Answer with the notes only, in the given JSON shape: bar (whole number), beat (1 = the bar's first beat, fractions allowed), dur_beats, pitch like C3 or F#4 (C4 = middle C). Stay inside the bars asked for and inside the pitch range given. One note at a time when the prompt says the part is one voice. Name no key, time signature, harmony, scale or other theory term, and write no explanation.";
export const NOTES_SCHEMA = {type: "object", required: ["notes"], additionalProperties: false, properties: {notes: {type: "array", maxItems: 400, items: {type: "object", required: ["bar", "beat", "dur_beats", "pitch"], additionalProperties: false, properties: {bar: {type: "integer"}, beat: {type: "number"}, dur_beats: {type: "number"}, pitch: {type: "string"}}}}}};

// The drum writer, the loudness of each note, and how the person's settings bind (docs/parts.md "Drums, loudness and settings").
export const DRUMS_SYS = "You write ONE drum part for an existing piece. You get the other parts for some bars as text and the bars to fill. Answer with the hits only, in the given JSON shape: bar (whole number), beat (1 = the bar's first beat, fractions allowed), pitch = the drum's name from the list in the shape. Stay inside the bars, beats and drums asked for. Hits that the text says stay are already there: write around them, never again. Write a part a good drummer would play with these other parts, not one bar copied over and over. Name no key, time signature, harmony, scale or other theory term, and write no explanation.";
export const LOUD_SYS = " Give every note its loudness as vel, 1 to 127 (about 30 a ghost note, 64 medium, 100 loud, 120 an accent), and vary it as a player does.";
export const SETTINGS_HEAD = "REQUIREMENTS. The person chose these settings. They are requirements, not suggestions: follow every one in every bar, also where you would have chosen otherwise.";
export const DECIDES_LINE = "The person leaves how it is played to you: write whatever you think is best for these bars.";
const DRUM_NOTES_MAX = 1200; // 16 busy bars are about 450 hits
// What the person said about earlier takes, and the part to vary (docs/parts.md "Words about a take, and a variation").
export const SAID_MAX = 1000, EARLIER_MAX = 16, EARLIER_CHARS = 60000, VARY_CHARS = 20000;
export const VARY_HEAD = "VARY THIS PART. These notes are in the bars to write now. Write a variation of them, not a new part: someone who knows this part must still recognise it, and must hear that something changed.";
export const EARLIER_HEAD = "EARLIER TAKES for these bars, oldest first.";
export const SAID_RULES = "What the person said is what matters most for the new take. Start from the take the words are about, change everything they ask for, in every bar, and keep what they do not mention. Where the person said different things, the later words count more.";
export const plain = req => !req || !(req.drums || req.loudness || req.settings || req.decides || req.earlier || req.vary);
function varyFor(v) { return "\n\n" + VARY_HEAD + "\n" + v.notes + "\nKEEP:\n" + v.keep.map(s => "- " + s).join("\n"); }
function earlierFor(req) {
  const said = req.earlier.some(t => t.said);
  const no = (t, i) => t.n || i + 1; // the number the person sees, so "like take 2" means take 2
  const takes = req.earlier.map((t, i) => `Take ${no(t, i)}:\n${t.notes || "(its notes are left out here, for room)"}\n${t.said ? "The person said about take " + no(t, i) + ": " + JSON.stringify(t.said) : "The person said nothing about this take."}`);
  const clash = req.settings ? " Where the person's words clash with one of the REQUIREMENTS above, the words win: they are about this take. Every requirement the words do not touch still holds." : req.decides ? " Where the person's words say how it is played, follow the words." : "";
  return "\n\n" + EARLIER_HEAD + "\n\n" + takes.join("\n\n") + "\n\n" + (said ? SAID_RULES + clash : "Write a different take from these.")
    + (req.vary ? " The KEEP lines above still hold, unless the words say otherwise." : "") + " The bars, the beats, the instrument and the pitches or drums that may be written always hold, whatever the words say.";
}
export function writerSysFor(req, sys = WRITER_SYS) { return plain(req) ? sys : (req.drums ? DRUMS_SYS : sys) + (req.loudness ? LOUD_SYS : ""); }
export function schemaFor(req) {
  if (plain(req)) return NOTES_SCHEMA;
  const p = {bar: {type: "integer"}, beat: {type: "number"}, ...(req.drums ? {} : {dur_beats: {type: "number"}}), pitch: req.drums ? {type: "string", enum: DRUMS} : {type: "string"}, ...(req.loudness ? {vel: {type: "integer"}} : {})};
  return {type: "object", required: ["notes"], additionalProperties: false, properties: {notes: {type: "array", maxItems: req.drums ? DRUM_NOTES_MAX : 400, items: {type: "object", required: Object.keys(p), additionalProperties: false, properties: p}}}};
}
export function promptFor(req) {
  const how = req.decides ? "\n\n" + DECIDES_LINE : req.settings ? "\n\n" + SETTINGS_HEAD + "\n" + req.settings.map(s => "- " + s).join("\n") : "";
  return req.text + (req.vary ? varyFor(req.vary) : "") + how + (req.earlier ? earlierFor(req) : ""); // the person's words come last
}

export function claudeArgs(model, sys = WRITER_SYS, schema = NOTES_SCHEMA) {
  return ["-p", "--model", model, "--output-format", "json", "--tools", "", "--safe-mode", "--no-session-persistence",
    "--settings", '{"autoMemoryEnabled":false}', "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--disable-slash-commands", "--json-schema", JSON.stringify(schema), "--system-prompt", sys];
}

const rows = v => v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim(); // lines stay lines
const text = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
const fin = v => typeof v === "number" && Number.isFinite(v);

// The request every writer gets (web and native send it identically). Bounds everything, drops the rest. system is
// a hint for the note model's instrument choice (note_model.py CHIP_PROGRAMS); any other value reads as "other".
// Returns {req} or {field, message} — a 400 names the field.
export function cleanRequest(b) {
  const bad = (field, why) => ({field, message: "bad request: " + field + (why ? " (" + why + ")" : "")});
  if (!b || typeof b !== "object" || Array.isArray(b)) return bad("body", "a JSON object");
  if (!WRITERS.includes(b.writer)) return bad("writer", WRITERS.join(", "));
  const takes = Number.isInteger(b.takes) ? Math.min(3, Math.max(1, b.takes)) : 1;
  const seed = Number.isInteger(b.seed) && b.seed >= 0 && b.seed <= 0xFFFFFFFF ? b.seed : 0;
  const s = b.span;
  if (!s || !fin(s.start) || !fin(s.end) || s.start < 0 || s.end <= s.start) return bad("span", "start < end, seconds");
  if (s.end > 95) return bad("span", "ends after 95 s of window");
  if (s.end - s.start > 60) return bad("span", "longer than 60 s");
  const bars = Number.isInteger(s.bars) && s.bars > 0 && s.bars <= 64 ? s.bars : null;
  if (!Array.isArray(b.barStarts) || b.barStarts.length > 200) return bad("barStarts", "at most 200 numbers");
  const barStarts = b.barStarts.filter(x => fin(x) && x >= 0 && x <= 100);
  if (!Array.isArray(b.tracks) || !b.tracks.length || b.tracks.length > 32) return bad("tracks", "1 to 32");
  const tracks = [];
  let total = 0;
  for (let i = 0; i < b.tracks.length; i++) {
    const t = b.tracks[i];
    if (!t || typeof t !== "object") return bad(`tracks[${i}]`);
    if (!Array.isArray(t.notes)) return bad(`tracks[${i}].notes`, "an array");
    total += t.notes.length;
    if (total > 4000) return bad("notes", "at most 4000 in all");
    const notes = [];
    for (const n of t.notes) {
      if (!Array.isArray(n) || n.length !== 3 || !n.every(fin) || n[0] < 0 || n[0] > 100 || n[1] <= 0 || n[1] > 100 || n[2] < 0 || n[2] > 127) return bad(`tracks[${i}].notes`, "[t, d, p] with 0 ≤ t ≤ 100, 0 < d ≤ 100, 0 ≤ p ≤ 127");
      notes.push([n[0], n[1], Math.round(n[2])]);
    }
    tracks.push({name: text(t.name, 60), chip: text(t.chip, 20).toLowerCase().replace(/[^a-z0-9]/g, ""), voice: text(t.voice, 40).replace(/[^\w-]/g, ""), drums: t.drums === true, notes});
  }
  const g = b.target;
  if (!g || !Number.isInteger(g.index) || g.index < 0 || g.index >= tracks.length) return bad("target", "index of a track");
  const lo = Number.isInteger(g.lo) ? Math.min(127, Math.max(0, g.lo)) : 0, hi = Number.isInteger(g.hi) ? Math.min(127, Math.max(0, g.hi)) : 127;
  if (lo > hi) return bad("target", "lo ≤ hi");
  const drums = tracks[g.index].drums;
  if (drums && b.writer === "amt") return bad("target", "a drum track");
  const req = {writer: b.writer, takes, seed, name: text(b.name, 120) || "part", song: text(b.song, 80), system: SYSTEMS.includes(b.system) ? b.system : "other",
    span: {start: s.start, end: s.end, bars}, barStarts, target: {index: g.index, lo, hi}, tracks, hint: text(b.hint, 120)};
  if (b.writer !== "amt") {
    if (typeof b.text !== "string" || !b.text.trim()) return bad("text", "the bars as text, for a Claude writer");
    if (b.text.length > 60000) return bad("text", "at most 60,000 characters");
    req.text = b.text;
    if (drums) req.drums = true;
    if (b.loudness === true) req.loudness = true;
    if (b.settings != null) {
      if (!Array.isArray(b.settings) || !b.settings.length || b.settings.length > 24 || !b.settings.every(x => typeof x === "string" && x.trim() && x.length <= 300)) return bad("settings", "1 to 24 lines of at most 300 characters");
      if (b.decides === true) return bad("settings", "none beside decides");
      req.settings = b.settings.map(x => text(x, 300));
    }
    if (b.decides === true) req.decides = true;
    if (b.earlier != null) { // over a limit is refused, never cut: these are the person's own words
      const e = b.earlier;
      if (!Array.isArray(e) || !e.length || e.length > EARLIER_MAX || !e.every(t => t && typeof t === "object" && typeof t.notes === "string" && (t.said == null || (typeof t.said === "string" && t.said.length <= SAID_MAX)))) return bad("earlier", `1 to ${EARLIER_MAX} takes, each {notes, said} with at most ${SAID_MAX} characters said`);
      if (e.reduce((n, t) => n + t.notes.length + (t.said || "").length, 0) > EARLIER_CHARS) return bad("earlier", `at most ${EARLIER_CHARS} characters in all`);
      req.earlier = e.map(t => { const said = text(t.said, SAID_MAX); return {...(Number.isInteger(t.n) && t.n > 0 && t.n < 1000 ? {n: t.n} : {}), notes: rows(t.notes), ...(said ? {said} : {})}; });
    }
    if (b.vary != null) {
      const v = b.vary;
      if (!v || typeof v !== "object" || typeof v.notes !== "string" || !v.notes.trim() || v.notes.length > VARY_CHARS) return bad("vary", `notes, at most ${VARY_CHARS} characters`);
      if (!Array.isArray(v.keep) || !v.keep.length || v.keep.length > 4 || !v.keep.every(x => typeof x === "string" && x.trim() && x.length <= 300)) return bad("vary", "keep: 1 to 4 lines of at most 300 characters");
      req.vary = {notes: rows(v.notes), keep: v.keep.map(x => text(x, 300))};
    }
  }
  else if (b.earlier != null || b.vary != null) return bad(b.vary != null ? "vary" : "earlier", "only a Claude writer reads it");
  return {req};
}

// A Claude answer → its notes, four fields each (drums: a name from DRUMS and no length; vel when loudness was asked for). Reads the CLI's json result: `structured_output` (where --json-schema
// puts it), else the first JSON object in `result`. null = no usable answer (the caller retries once, then errors).
export function claudeNotes(stdout, req = null) {
  let r; try { r = JSON.parse(String(stdout).trim()); } catch (err) { return null; }
  if (!r || typeof r !== "object") return null;
  let ans = r.structured_output && typeof r.structured_output === "object" ? r.structured_output : null;
  if (!ans && typeof r.result === "string") {
    const s = r.result, i = s.indexOf("{");
    for (let j = s.lastIndexOf("}"); i >= 0 && j > i && !ans; j = s.lastIndexOf("}", j - 1)) { try { ans = JSON.parse(s.slice(i, j + 1)); } catch (err) { /* shorter */ } }
  }
  if (!ans || !Array.isArray(ans.notes)) return null;
  const notes = [];
  const drums = !!(req && req.drums), loud = !!(req && req.loudness);
  for (const n of ans.notes.slice(0, drums ? DRUM_NOTES_MAX : 400)) {
    if (!n || typeof n !== "object") continue;
    const p = String(n.pitch == null ? "" : n.pitch).trim();
    const vel = loud && fin(n.vel) ? {vel: Math.min(127, Math.max(1, Math.round(n.vel)))} : {};
    if (!Number.isInteger(n.bar) || !fin(n.beat)) continue;
    if (drums) { if (DRUMS.includes(p.toLowerCase())) notes.push({bar: n.bar, beat: n.beat, pitch: p.toLowerCase(), ...vel}); continue; }
    if (!fin(n.dur_beats) || !PITCH_RE.test(p)) continue;
    notes.push({bar: n.bar, beat: n.beat, dur_beats: n.dur_beats, pitch: p, ...vel});
  }
  return notes;
}
// A failed CLI run → the sentence the app shows: is_error's result (a usage-limit line passes through as it came),
// else the last stderr lines, else the exit code. A result that is not an error (the model's own words) is never shown.
export function claudeFailure(stdout, stderr, code) {
  let r = null; try { r = JSON.parse(String(stdout).trim()); } catch (err) { /* not json */ }
  if (r && r.is_error && r.result) return text(r.result, 500);
  const tail = String(stderr).split("\n").map(l => l.trim()).filter(Boolean).slice(-6).join("\n");
  return tail || "Claude exited " + code;
}
// The models that answered (the result's modelUsage keys) must include the family asked for: a reply from another
// model would carry the wrong writer label, and the label is the vote. Absent modelUsage = nothing to check.
export function modelMismatch(stdout, family) {
  let r = null; try { r = JSON.parse(String(stdout).trim()); } catch (err) { return null; }
  const keys = r && r.modelUsage && typeof r.modelUsage === "object" ? Object.keys(r.modelUsage) : [];
  if (!keys.length || keys.some(k => k.toLowerCase().includes(family))) return null;
  return keys.join(", ");
}

export function createParts({dir, engineFile, py: pyOverride, script, claudeBin = "claude", childEnv = () => ({...process.env, NR_BRIDGE_CHILD: "1"}),
  claudeOk = () => false, busyOther = () => null, agentEvent = () => {}, noTaskpolicy = false, amtTakeMs = AMT_TAKE_MS, claudeMs = CLAUDE_MS,
  writerSys = WRITER_SYS, log = console.log, now = Date.now}) {
  fs.mkdirSync(dir, {recursive: true});
  const jobs = new Map();
  const jobDir = id => path.join(dir, id);
  const jobFile = id => path.join(jobDir(id), "job.json");
  const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (err) { return null; } };
  // The engine: an override (tests: node + a fake runner), else <state>/parts/engine.json from install.sh, read on
  // each use so an install needs no restart to be seen (the banner still says what it found at startup).
  function engine() {
    if (pyOverride) return {py: pyOverride, script, repo: "", weights: ""};
    const e = engineFile && readJson(engineFile);
    return e && e.py ? {py: e.py, script, repo: e.repo || "", weights: e.weights || ""} : null;
  }
  const installed = () => { const e = engine(); return !!(e && e.py && e.script && fs.existsSync(e.py) && fs.existsSync(e.script) && (pyOverride || (fs.existsSync(e.repo) && fs.existsSync(e.weights)))); };

  function save(job) {
    const f = jobFile(job.id), {child, subs, timer, ...rec} = job;
    try { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f + ".tmp", JSON.stringify(rec)); fs.renameSync(f + ".tmp", f); } catch (err) { log("parts job.json " + job.id + ": " + err.message); }
    for (const s of job.subs || []) { try { s(); } catch (err) { /* a poller that went away */ } }
  }
  function load(id) {
    let job = jobs.get(id);
    if (job) return job;
    const rec = readJson(jobFile(id));
    if (!rec) return null;
    job = {...rec, subs: new Set(), child: null, timer: null};
    jobs.set(id, job);
    return job;
  }
  const view = job => { const {child, subs, timer, pid, pgid, stderr, cancelling, lastBar, ...v} = job; return v; };
  const runningOf = pred => [...jobs.values()].filter(j => j.status === "running" && pred(j));
  const amtRunning = () => runningOf(j => j.writer === "amt")[0] || null;
  const agent = body => { try { agentEvent(body); } catch (err) { log("parts agents row: " + err.message); } }; // a failed row never fails a job

  function killGroup(job, sig) {
    if (!job.pgid) return false;
    try { process.kill(-job.pgid, sig); return true; } catch (err) { if (err.code !== "ESRCH") log("parts kill " + job.id + ": " + err.message); return false; }
  }
  function end(job, status, error) {
    if (job.status !== "running") return;
    if (job.timer) { clearTimeout(job.timer); job.timer = null; }
    job.status = status; job.ended = now(); job.error = error || null; job.stage = status === "done" ? "done" : job.stage;
    if (status === "done" && job.writer === "amt") job.pct = 1;
    job.child = null; job.pid = null; job.pgid = null;
    save(job);
    {
      if (status === "error") agent({id: "part-" + job.id, event: "status", text: String(error).trim().split("\n").pop().slice(0, 200)}); // the Failed row says why: the last line (a traceback's own error)
      agent({id: "part-" + job.id, event: "done", state: status === "done" ? "done" : status === "cancelled" ? "stopped" : "failed"});
    }
    log(`parts ${job.id} ${job.writer} ${status}${error ? ": " + String(error).split("\n")[0].slice(0, 120) : ""}`);
  }

  // A recorded pgid is killed only while its leader is still our child: after a reboot the number may belong to
  // someone else's group. The note model's command line carries the job's folder (its id); a Claude child's carries
  // the writer's own flags.
  function ownsGroup(job) {
    let cmd = ""; try { cmd = spawnSync("/bin/ps", ["-o", "command=", "-p", String(job.pgid)], {encoding: "utf8", timeout: 3000}).stdout || ""; } catch (err) { return false; }
    return cmd.includes(job.id) || (job.writer !== "amt" && cmd.includes("--no-session-persistence") && cmd.includes("--json-schema"));
  }
  function startupCleanup() {
    let ids = []; try { ids = fs.readdirSync(dir).filter(n => ID_RE.test(n)); } catch (err) { /* empty */ }
    for (const id of ids) {
      const job = load(id);
      if (!job || job.status !== "running") continue;
      if (job.pgid && ownsGroup(job)) killGroup(job, "SIGKILL"); else if (job.pgid) log(`parts ${id}: pgid ${job.pgid} is not this job's any more; not killed`);
      job.status = "error"; job.error = RESTARTED; job.ended = now(); job.pid = null; job.pgid = null;
      save(job);
      agent({id: "part-" + job.id, event: "done", state: "failed"});
    }
  }

  function spawnGroup(job, cmd, args, opts) {
    const child = spawn(cmd, args, {detached: true, ...opts});
    job.child = child; job.pid = child.pid; job.pgid = child.pid;
    return child;
  }

  // The note model: one process for all the takes of the job.
  function startAmt(job) {
    const e = engine();
    const base = [e.py, ...(/^python/.test(path.basename(e.py)) ? ["-I"] : []), e.script, "--request", path.join(jobDir(job.id), "request.json"), "--out", jobDir(job.id), "--json"];
    const [cmd, ...args] = !noTaskpolicy && fs.existsSync(TASKPOLICY) ? [TASKPOLICY, "-c", "utility", ...base] : base;
    const env = {OMP_NUM_THREADS: "4", PYTORCH_ENABLE_MPS_FALLBACK: "1", HF_HUB_OFFLINE: "1", NR_PARTS_REPO: e.repo, NR_PARTS_WEIGHTS: e.weights}; // minimal: no tokens or secrets
    for (const k of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL"]) if (process.env[k]) env[k] = process.env[k];
    const child = spawnGroup(job, cmd, args, {stdio: ["ignore", "pipe", "pipe"], env});
    save(job);
    agent({id: "part-" + job.id, event: "start", label: job.label || job.name, model: "note model"});
    let buf = "";
    onText(child.stdout, s => {
      buf += s;
      const lines = buf.split("\n"); buf = lines.pop();
      for (const l of lines) {
        let m; try { m = JSON.parse(l); } catch (err) { continue; }
        if (!m || typeof m !== "object" || Array.isArray(m)) continue;
        if (m.stage === "load") { job.stage = "load"; save(job); continue; }
        if (m.stage === "write") {
          job.stage = "write";
          for (const k of ["take", "bar", "bars", "notes"]) if (Number.isInteger(m[k]) && m[k] >= 0) job[k] = m[k];
          if (fin(m.pct)) job.pct = Math.min(1, Math.max(0, m.pct));
          save(job);
          const key = job.take + ":" + job.bar;
          if (job.bars && job.lastBar !== key) { job.lastBar = key; agent({id: "part-" + job.id, event: "progress", done: Math.min(job.bar || 0, job.bars), total: job.bars, item: job.label || job.name, unit: "bars"}); } // at most one event per bar
          continue;
        }
        if (Number.isInteger(m.take) && typeof m.file === "string" && /^take-[123]\.json$/.test(m.file)) {
          const t = readJson(path.join(jobDir(job.id), m.file));
          if (t && Array.isArray(t.notes)) {
            const notes = t.notes.filter(n => Array.isArray(n) && n.length === 3 && n.every(fin)).map(n => [n[0], n[1], Math.round(n[2])]);
            job.done = job.done.filter(x => x.n !== m.take).concat([{n: m.take, seed: Number.isInteger(t.seed) ? t.seed : null, secs: fin(t.secs) ? t.secs : null, notes, kept: null}]);
            save(job);
          }
        }
      }
    });
    onText(child.stderr, s => { job.stderr.push(...s.split(/[\n\r]/).filter(l => l.trim() && !/it\/s\]/.test(l))); if (job.stderr.length > 40) job.stderr = job.stderr.slice(-40); }); // tqdm bars are not errors
    child.on("error", err => end(job, "error", "could not start the note model: " + err.message));
    child.on("close", (code, sig) => { // close, not exit: the last stdout line (the final take) is read first
      if (job.status !== "running") return;
      if (job.cancelling) return end(job, "cancelled");
      if (code === 0) return end(job, "done");
      end(job, "error", (job.stderr.slice(-6).join("\n") || ("the note model exited " + (sig || code))).trim());
    });
    const ms = amtTakeMs * job.takes;
    job.timer = setTimeout(() => { if (job.status !== "running") return; killGroup(job, "SIGKILL"); end(job, "error", "the note model took longer than " + Math.round(ms / 60000) + " min — try fewer bars"); }, ms);
    job.timer.unref && job.timer.unref();
  }

  // A Claude writer: one child per take, in turn; ONE silent retry of the same prompt when the answer has no notes.
  function startClaude(job, req) {
    const model = job.writer.replace(/^claude-/, ""), label = "Claude " + MODEL_NAME[model], ms = (claudeMs[model] || 120000) * (plain(req) ? 1 : 2); // drums with a loudness each are several times the answer of a line
    const runOnce = prompt => new Promise(resolve => {
      if (job.status !== "running" || job.cancelling) return resolve({stop: true});
      // childEnv: the bridge's profile (to-do #2228); it throws when none is set on a Mac with two, and that is this take's error
      let child; try { const env = {...childEnv(), NR_BRIDGE_CHILD: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1"}; child = spawnGroup(job, claudeBin, claudeArgs(model, writerSysFor(req, writerSys), schemaFor(req)), {cwd: jobDir(job.id), stdio: ["pipe", "pipe", "pipe"], env}); } catch (err) { return resolve({error: "could not start Claude: " + err.message}); }
      save(job);
      let out = "", errText = "", settled = false;
      const t0 = now();
      const finish = r => { if (settled) return; settled = true; clearTimeout(timer); resolve({...r, secs: Math.round((now() - t0) / 100) / 10}); };
      const timer = setTimeout(() => { killGroup(job, "SIGKILL"); finish({error: label + " took longer than " + Math.round(ms / 60000) + " min"}); }, ms);
      timer.unref && timer.unref();
      onText(child.stdout, s => { out += s; if (out.length > 4e6) out = out.slice(-4e6); });
      onText(child.stderr, s => { errText += s; if (errText.length > 64e3) errText = errText.slice(-64e3); });
      child.stdin.on("error", () => { /* a child that died before reading */ });
      child.stdin.end(prompt);
      child.on("error", err => finish({error: "could not start Claude: " + err.message}));
      child.on("close", code => { // close, not exit: all of stdout is in
        if (job.cancelling) return finish({stop: true});
        let r = null; try { r = JSON.parse(out.trim()); } catch (err) { /* counted as no answer below */ }
        if (code !== 0 || (r && r.is_error)) return finish({error: claudeFailure(out, errText, code)}); // a limit is not retried
        const other = modelMismatch(out, model);
        if (other) return finish({error: `${label} was asked, but ${other} answered`});
        const usage = r && r.usage ? {in: r.usage.input_tokens, out: r.usage.output_tokens, cacheRead: r.usage.cache_read_input_tokens, cacheWrite: r.usage.cache_creation_input_tokens} : null;
        log(`parts ${job.id}: ${label} answered in ${r && r.structured_output && typeof r.structured_output === "object" ? "structured_output" : r ? "result" : "no json"}`); // where the CLI put the schema answer (docs/parts.md)
        finish({notes: claudeNotes(out, req), usage});
      });
    });
    job.stage = "write";
    save(job);
    agent({id: "part-" + job.id, event: "start", label: job.label || job.name, model: model});
    (async () => {
      for (let k = 1; k <= job.takes; k++) {
        job.take = k; save(job);
        const last = req.earlier ? req.earlier.reduce((n, t, i) => Math.max(n, t.n || i + 1), 0) : 0;
        const more = req.earlier && job.done.length ? {...req, earlier: req.earlier.concat(job.done.map((t, i) => ({n: last + 1 + i, notes: JSON.stringify(t.notes)})))} : null; // one list of takes, the words still about the ones the person heard
        const earlier = more ? "" : job.done.map(t => JSON.stringify(t.notes)).join("\n");
        const prompt = promptFor(more || req) + (earlier ? "\n\nWrite a different take from these:\n" + earlier : "");
        let r = await runOnce(prompt), secs = r.secs || 0;
        if (!r.stop && !r.error && !r.notes) { log(`parts ${job.id}: ${label} answered without notes; one retry`); r = await runOnce(prompt); secs += r.secs || 0; }
        if (r.stop || job.status !== "running") return job.status === "running" && end(job, "cancelled");
        if (r.error) return end(job, "error", r.error);
        if (!r.notes) return end(job, "error", label + " did not answer with notes");
        job.done = job.done.concat([{n: k, seed: null, secs: Math.round(secs * 10) / 10, notes: r.notes, kept: null, ...(r.usage ? {usage: r.usage} : {})}]);
        save(job);
      }
      end(job, "done");
    })().catch(err => end(job, "error", "Claude writer: " + err.message));
  }

  function cancel(job) {
    if (job.status !== "running") return;
    job.cancelling = true;
    if (!killGroup(job, "SIGTERM") && !job.child) return end(job, "cancelled");
    const hard = setTimeout(() => { if (job.status === "running") { killGroup(job, "SIGKILL"); end(job, "cancelled"); } }, 5000);
    hard.unref && hard.unref();
  }

  const secsLeft = job => {
    const el = (now() - (job.started || now())) / 1000;
    return job.pct > 0.05 ? Math.max(1, Math.round(el * (1 - job.pct) / job.pct)) : Math.max(1, Math.round(45 * job.takes - el));
  };
  function statusField() {
    const r = amtRunning();
    return {running: runningOf(() => true).length, ...(r ? {id: r.id, name: r.name, pct: r.pct || 0} : {})};
  }
  // Job folders older than 7 days go (hourly); a running job never.
  function sweep(at = now()) {
    let ids = []; try { ids = fs.readdirSync(dir).filter(n => ID_RE.test(n)); } catch (err) { return {removed: 0}; }
    let removed = 0;
    for (const id of ids) {
      const live = jobs.get(id) && jobs.get(id).status === "running" && jobs.get(id).child;
      const rec = readJson(jobFile(id)), t = (rec && (rec.ended || rec.started)) || 0;
      if (live || (t && at - t <= KEEP_MS)) continue;
      if (!t) { let st; try { st = fs.statSync(jobDir(id)); } catch (err) { continue; } if (at - st.mtimeMs <= KEEP_MS) continue; }
      try { fs.rmSync(jobDir(id), {recursive: true, force: true}); removed++; } catch (err) { log("parts sweep " + id + ": " + err.message); }
      jobs.delete(id);
    }
    return {removed};
  }

  async function handle(req, res, url, ctx) {
    try { return await route(req, res, url, ctx); } catch (err) { // never let a parts request take the bridge down
      log("parts: " + (err.stack || err.message));
      if (!res.headersSent) ctx.json(res, 500, {error: {message: "parts: " + err.message}}); else try { res.end(); } catch (e) { /* gone */ }
      return true;
    }
  }
  async function readBody(req, max) { // bytes, then one utf8 decode: a character split across chunks stays whole
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > max) return {tooBig: true}; chunks.push(c); }
    return {raw: Buffer.concat(chunks).toString("utf8")};
  }
  async function route(req, res, url, {json, waitMax = 30}) { // waitMax: the server lowers it for a call through the relay (its loopback gives up at 15 s)
    const m = url.pathname.match(/^\/v1\/parts(?:\/([^/]+))?(?:\/(kept))?$/);
    if (!m) return false;
    if (!String(req.headers["x-nr-app"] || "").trim()) { json(res, 400, {error: {message: "x-nr-app header is required"}}); return true; }
    const [, id, sub] = m;
    if (!id) {
      if (req.method !== "GET") { json(res, 405, {error: {message: "GET only"}}); return true; }
      json(res, 200, {installed: installed(), claude: !!claudeOk(), writers: WRITERS, can: CAN, running: runningOf(() => true).map(j => ({id: j.id, writer: j.writer, name: j.name, label: j.label || j.name, pct: j.pct == null ? null : j.pct}))});
      return true;
    }
    if (!ID_RE.test(id)) { json(res, 400, {error: {message: "bad id (yyyymmdd-hhmmss-xxxx)"}}); return true; }
    const job = load(id);
    if (sub === "kept") {
      if (req.method !== "POST") { json(res, 405, {error: {message: "POST only"}}); return true; }
      if (!job) { json(res, 404, {error: {message: "no such job"}}); return true; }
      if (job.status !== "done") { json(res, 409, {error: {message: "the job is " + job.status + "; a take is kept only from a finished job"}}); return true; }
      const {raw, tooBig} = await readBody(req, 4096);
      if (tooBig) { json(res, 413, {error: {message: "too big"}}); return true; }
      let b; try { b = JSON.parse(raw || "{}"); } catch (err) { json(res, 400, {error: {message: "bad JSON"}}); return true; }
      if (!b || !Number.isInteger(b.take) || b.take < 0 || b.take > 3) { json(res, 400, {error: {message: "bad request: take (0 = none kept, else the take's n)"}}); return true; }
      for (const t of job.done || []) t.kept = t.n === b.take;
      save(job);
      json(res, 200, {ok: true, id, take: b.take});
      return true;
    }
    if (req.method === "GET") {
      if (!job) { json(res, 404, {error: {message: "no such job"}}); return true; }
      const wait = Math.min(waitMax, 30, Math.max(0, +url.searchParams.get("wait") || 0));
      if (wait && job.status === "running") {
        await new Promise(r => { const s = () => { job.subs.delete(s); clearTimeout(t); r(); }; const t = setTimeout(s, wait * 1000); job.subs.add(s); req.on("close", s); });
      }
      json(res, 200, view(job));
      return true;
    }
    if (req.method === "DELETE") {
      if (!job) { json(res, 404, {error: {message: "no such job"}}); return true; }
      cancel(job);
      json(res, 200, {ok: true, status: job.status === "running" ? "cancelling" : job.status});
      return true;
    }
    if (req.method !== "POST") { json(res, 405, {error: {message: "GET, POST or DELETE"}}); return true; }
    if (job || jobs.has(id)) { json(res, 409, {error: {message: "this id is already used — start under a new id"}}); return true; }
    jobs.set(id, {id, status: "starting", subs: new Set()}); // holds the id (and, for amt, the one slot) while the body streams in
    try {
      const {raw, tooBig} = await readBody(req, BODY_MAX);
      if (tooBig) { jobs.delete(id); json(res, 413, {error: {message: "request too big (256 KB is the most)"}}); return true; }
      let b; try { b = JSON.parse(raw); } catch (err) { jobs.delete(id); json(res, 400, {error: {message: "bad JSON"}}); return true; }
      const c = cleanRequest(b);
      if (!c.req) { jobs.delete(id); json(res, 400, {error: {message: c.message}, field: c.field}); return true; }
      const r = c.req;
      if (r.writer === "amt") {
        if (!installed()) { jobs.delete(id); json(res, 503, {error: {message: NOT_INSTALLED}, install: true}); return true; }
        const other = busyOther();
        if (other) { jobs.delete(id); json(res, 409, {error: {message: OTHER_BUSY}, running: other.id || null}); return true; }
        const a = amtRunning(); // no await between this check and jobs.set below: two bodies finishing together cannot both pass
        if (a) { jobs.delete(id); json(res, 409, {error: {message: `the note model is writing another part: ${a.name}; about ${secsLeft(a)} s left`}, running: a.id}); return true; }
      } else {
        if (!claudeOk()) { jobs.delete(id); json(res, 503, {error: {message: NO_CLAUDE}}); return true; }
        if (runningOf(j => j.writer !== "amt").length >= 2) { jobs.delete(id); json(res, 409, {error: {message: CLAUDE_BUSY}}); return true; }
      }
      const app = text(req.headers["x-nr-app"], 40).replace(/[^\w.-]/g, "") || "app";
      const job = {id, app, writer: r.writer, name: r.name, label: partRowLabel(r), status: "running", stage: r.writer === "amt" ? "load" : "write", take: 1, takes: r.takes,
        bar: r.writer === "amt" ? 0 : null, bars: r.writer === "amt" ? r.span.bars : null, notes: r.writer === "amt" ? 0 : null, pct: r.writer === "amt" ? 0 : null,
        started: now(), ended: null, error: null, done: [], pid: null, pgid: null, stderr: [], subs: new Set(), child: null, timer: null};
      jobs.set(id, job);
      try {
        fs.mkdirSync(jobDir(id), {recursive: true});
        fs.writeFileSync(path.join(jobDir(id), "request.json"), JSON.stringify(r));
        if (r.writer === "amt") startAmt(job); else startClaude(job, r);
      } catch (err) { end(job, "error", "could not start: " + err.message); json(res, 500, {error: {message: "could not start: " + err.message}}); return true; }
      log(`parts ${id} start ${r.writer} (${r.name})`);
      json(res, 200, {id, status: "running"});
      return true;
    } catch (err) {
      const j = jobs.get(id); if (j && j.status === "starting") jobs.delete(id);
      throw err;
    }
  }

  return {handle, installed, statusField, sweep, startupCleanup, running: () => amtRunning(), jobsDir: dir};
}

// The add-on (docs/add-ons.md). ctx.dataDir is <state>/parts (BRIDGE_PARTS_DIR moves it: the manifest's dataDirEnv);
// BRIDGE_PARTS_PY=node + BRIDGE_PARTS_SCRIPT is the tests' fake runner. The Claude program, the child env, the Work
// rows, the heavy slot and the host's own writer text (ctx.sys) all come from ctx.
export default function create(ctx, env = process.env) {
  const dir = ctx.dataDir, engineFile = path.join(dir, "engine.json"), claudeMs = +env.BRIDGE_PARTS_CLAUDE_MS || 0;
  const script = env.BRIDGE_PARTS_SCRIPT || path.join(ctx.dir, "note_model.py"), pyOverride = env.BRIDGE_PARTS_PY === "node" ? process.execPath : env.BRIDGE_PARTS_PY || null;
  const parts = createParts({dir, engineFile, py: pyOverride, script, claudeBin: ctx.claude.bin, childEnv: ctx.claude.childEnv, claudeOk: ctx.claude.ok, busyOther: () => ctx.heavy.busy(),
    agentEvent: ctx.agentEvent, writerSys: ctx.sys || undefined, noTaskpolicy: !!env.BRIDGE_PARTS_NO_TASKPOLICY, amtTakeMs: +env.BRIDGE_PARTS_TAKE_MS || undefined,
    claudeMs: claudeMs ? {sonnet: claudeMs, opus: claudeMs, fable: claudeMs} : undefined});
  const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (err) { return null; } };
  const asset = (id, label, f, linked) => ({id, label, path: f || "", present: !!f && fs.existsSync(f), ...(linked ? {linked: true} : {})});
  const under = f => !!f && path.resolve(f).startsWith(path.resolve(dir) + path.sep);
  return {handle: parts.handle, startupCleanup: parts.startupCleanup, sweep: () => parts.sweep(),
    status() {
      const e = (!pyOverride && readJson(engineFile)) || {};
      const venv = e.py ? path.dirname(path.dirname(e.py)) : "";
      return {installed: parts.installed(), assets: pyOverride ? [asset("engine", "Python environment", pyOverride)]
        : [asset("model", "Note model", e.weights, !!e.weights && !under(e.weights)), asset("engine", "Python environment", venv, !!venv && !under(venv)), asset("code", "Model code", e.repo, !!e.repo && !under(e.repo))], extra: parts.statusField()};
    },
    banner: () => ["parts", `${dir} (note model ${parts.installed() ? "installed" : "NOT installed: bridge/parts/install.sh"}; Claude writers ${ctx.claude.ok() ? "yes" : "no"})`]};
}
