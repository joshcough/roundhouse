// tests/parts.test.mjs — /v1/parts/* (Write part, optional) against a real bridge process with the fake note-model
// runner (tests/helpers/fake-parts.mjs under node) and a fake Claude CLI (tests/helpers/fake-claude-parts.mjs). Codes,
// the request bounds, progress, takes, the Agents row, cancel/timeout group kills, one heavy job at a time (busyOther),
// the Claude child's flags and the four-field strip, kept, sweep, restart cleanup. Never a real model, never a real claude.
// The relay's side (the same routes through /relay) is in tests/app-relay.test.mjs and tests/phone-relay.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {createParts, partRowLabel, cleanRequest, claudeNotes, claudeArgs, claudeFailure, modelMismatch, ID_RE, NOT_INSTALLED, NO_CLAUDE, OTHER_BUSY, CLAUDE_BUSY, RESTARTED, WRITER_SYS, DRUMS_SYS, LOUD_SYS, SETTINGS_HEAD, DECIDES_LINE, NOTES_SCHEMA, promptFor, schemaFor, writerSysFor, SAID_RULES, VARY_HEAD} from "../bridge/addons/write-part/addon.mjs";
import http from "node:http";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {stopFirst, stopProc, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const FAKE = new URL("./helpers/fake-parts.mjs", import.meta.url).pathname;
const FAKE_CLAUDE = new URL("./helpers/fake-claude-parts.mjs", import.meta.url).pathname;
const ID = (n = "a1b2") => "20261204-141502-" + n;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === "EPERM"; } };

const REQ = (over = {}) => ({writer: "amt", takes: 1, seed: 0, name: "triangle, bars 5 through 12", system: "nes",
  span: {start: 2, end: 6, bars: 4}, barStarts: [0, 1, 2, 3, 4, 5, 6], target: {index: 1, lo: 21, hi: 96},
  tracks: [{name: "pulse1", chip: "pulse", voice: "square", drums: false, notes: [[0, 0.24, 69], [0.25, 0.24, 72]]},
    {name: "triangle", chip: "triangle", voice: "triangle", drums: false, notes: [[0, 0.5, 45]]},
    {name: "noise", chip: "noise", voice: "auto", drums: true, notes: [[0, 0.1, 38]]}], ...over});
const CLAUDE = (writer, text, over = {}) => REQ({writer, text: "pulse1: bar 5 …\nWRITE: triangle, bars 5 through 8\nRANGE: A0 to C7\nONE VOICE: yes\n" + text, ...over});

function startBridge(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, ...args], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, ...env}});
    let out = "";
    child.stdout.on("data", d => { out += d; if (/roundhouse-test:/.test(out) && /parts:/.test(out)) resolve({child, out}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
// A wait's cap: generous, since a wait ends as soon as its condition holds (only a loaded runner ever reaches it).
const WAIT_MS = 30000;
const waitUntil = async (fn, ms = WAIT_MS) => { const end = Date.now() + ms; for (;;) { if (await fn() || Date.now() > end) return; await sleep(50); } };
// A job's runner leads its own process group (detached), so killing the bridge leaves it running: one still writing into
// the test's folder made its removal fail (ENOTEMPTY). Every group a job recorded goes first.
function killJobs(dir, sub = "parts") {
  for (const kind of [sub]) {
    let ids = []; try { ids = readdirSync(path.join(dir, kind)); } catch { continue; }
    for (const id of ids) {
      let job; try { job = JSON.parse(readFileSync(path.join(dir, kind, id, "job.json"), "utf8")); } catch { continue; }
      if (job.status !== "running") continue; // an ended job's group is gone (its number may be someone else's now)
      for (const pid of [job.pgid, job.pid]) if (pid > 1) try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
    }
  }
}
async function bridge(t, extraEnv = {}, {claude = true} = {}) {
  const dir = tempDir(t, "nr-parts-"), port = testPort(), profileDir = path.join(dir, "profile");
  mkdirSync(profileDir); // the bridge's own Claude profile (to-do #2228): its writers must get it
  const {child, out} = await startBridge([...(claude ? [] : ["--no-claude"]), "--port", String(port), "--jobs-dir", path.join(dir, "jobs")],
    {BRIDGE_PARTS_DIR: path.join(dir, "parts"), BRIDGE_PARTS_PY: "node", BRIDGE_PARTS_SCRIPT: FAKE, BRIDGE_PARTS_NO_TASKPOLICY: "1", BRIDGE_PARTS_TAKE_MS: "4000", BRIDGE_PARTS_CLAUDE_MS: "3000",
      CLAUDE_BIN: FAKE_CLAUDE, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", CLAUDE_CONFIG_DIR: profileDir, ...extraEnv});
  stopFirst(t, async () => { await stopProc(child); killJobs(dir); });
  const B = "http://127.0.0.1:" + port, H = {"x-nr-app": "music"};
  const req = async (method, p, body, headers = {}) => { const r = await fetch(B + p, {method, headers: {...H, ...(body ? {"content-type": "application/json"} : {}), ...headers}, body: body == null ? undefined : typeof body === "string" ? body : JSON.stringify(body)}); return {status: r.status, body: await r.json()}; };
  const poll = async (id, until, ms = WAIT_MS) => { const end = Date.now() + ms; for (;;) { const j = (await req("GET", "/v1/parts/" + id)).body; if (until(j) || Date.now() > end) return j; await sleep(50); } };
  return {B, H, dir, out, req, poll, partsDir: path.join(dir, "parts"), profileDir};
}

test("parts: pure helpers — the request bounds, the Claude answer reduced to four fields, the child's flags", () => {
  const ok = cleanRequest(REQ({extra: "dropped", hint: "bass\u0007 please", takes: 9, seed: -1, system: "c64"}));
  assert.ok(ok.req, JSON.stringify(ok));
  assert.equal(ok.req.extra, undefined); assert.equal(ok.req.takes, 3); assert.equal(ok.req.seed, 0); assert.equal(ok.req.system, "other");
  assert.equal(ok.req.hint, "bass  please"); assert.equal(ok.req.text, undefined, "no text kept for the note model");
  const field = b => cleanRequest(b).field;
  assert.equal(field(REQ({writer: "gpt"})), "writer");
  assert.equal(field(REQ({span: {start: 50, end: 96, bars: 4}})), "span");
  assert.equal(field(REQ({span: {start: 0, end: 61, bars: 4}})), "span");
  assert.equal(field(REQ({span: {start: 5, end: 4}})), "span");
  assert.equal(field(REQ({target: {index: 7}})), "target");
  assert.equal(field(REQ({target: {index: 2}})), "target", "a drum track is never the note model's target");
  assert.equal(field(REQ({target: {index: 1, lo: 90, hi: 30}})), "target");
  assert.equal(field(REQ({tracks: Array.from({length: 33}, () => ({notes: []}))})), "tracks");
  assert.equal(field(REQ({tracks: [{notes: [[0, 0, 60]]}, {notes: []}]})), "tracks[0].notes", "d must be > 0");
  assert.equal(field(REQ({tracks: [{notes: [[101, 1, 60]]}, {notes: []}]})), "tracks[0].notes");
  assert.equal(field(REQ({tracks: [{notes: [[1, 1, 128]]}, {notes: []}]})), "tracks[0].notes");
  assert.equal(field(REQ({tracks: [{notes: Array.from({length: 4001}, () => [1, 1, 60])}, {notes: []}]})), "notes");
  assert.equal(field(REQ({writer: "claude-sonnet"})), "text", "a Claude writer needs the bars as text");
  assert.equal(field(REQ({writer: "claude-sonnet", text: "x".repeat(60001)})), "text");
  assert.equal(cleanRequest(REQ({tracks: [{name: "../../etc", chip: "Pulse!", voice: "sf-piano; rm", notes: []}, {notes: []}]})).req.tracks[0].chip, "pulse");
  // Claude's answer: structured_output, or the first JSON object in result; four fields; a bad pitch dropped
  const so = claudeNotes(JSON.stringify({result: "", structured_output: {notes: [{bar: 5, beat: 1, dur_beats: 1, pitch: "A2", key: "A minor"}, {bar: 5, beat: 1, dur_beats: 1, pitch: "H2"}, {bar: 5.5, beat: 1, dur_beats: 1, pitch: "C3"}], key: "A minor"}}));
  assert.deepEqual(so, [{bar: 5, beat: 1, dur_beats: 1, pitch: "A2"}]);
  assert.deepEqual(claudeNotes(JSON.stringify({result: "sure " + JSON.stringify({notes: [{bar: 1, beat: 2.5, dur_beats: 0.5, pitch: "F#4"}]}) + " bye"})), [{bar: 1, beat: 2.5, dur_beats: 0.5, pitch: "F#4"}]);
  assert.equal(claudeNotes(JSON.stringify({result: "a lovely line in A minor"})), null);
  assert.equal(claudeNotes("not json"), null);
  assert.deepEqual(claudeNotes(JSON.stringify({structured_output: {notes: []}})), [], "an empty answer is an (empty) answer");
  const a = claudeArgs("sonnet");
  assert.equal(a[a.indexOf("--tools") + 1], "", "--tools \"\" = no tools");
  for (const f of ["-p", "--safe-mode", "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands", "--json-schema"]) assert.ok(a.includes(f), f);
  assert.ok(!a.includes("--bare"), "never --bare (it drops the login)");
  assert.equal(a[a.indexOf("--model") + 1], "sonnet"); assert.equal(a[a.indexOf("--system-prompt") + 1], WRITER_SYS);
  const own = claudeArgs("opus", "an app's own rules"); assert.equal(own[own.indexOf("--system-prompt") + 1], "an app's own rules", "profile.sys.part replaces the default");
  assert.ok(ID_RE.test(ID())); assert.ok(!ID_RE.test("../x"));
  // failures: is_error's line as it came; a non-error result (the model's own words) never shown; else the exit code
  assert.equal(claudeFailure(JSON.stringify({is_error: true, result: "usage limit reached"}), "", 1), "usage limit reached");
  assert.equal(claudeFailure(JSON.stringify({is_error: false, result: "a lovely line in some key"}), "", 1), "Claude exited 1");
  assert.equal(claudeFailure("", "warn\nError: boom\n", 2), "warn\nError: boom");
  // the family asked for must be among the models that answered (a helper model beside it is fine)
  assert.equal(modelMismatch(JSON.stringify({modelUsage: {"claude-sonnet-4-5": {}, "claude-haiku-4-5": {}}}), "sonnet"), null);
  assert.equal(modelMismatch(JSON.stringify({modelUsage: {"claude-haiku-4-5": {}}}), "opus"), "claude-haiku-4-5");
  assert.equal(modelMismatch(JSON.stringify({result: ""}), "fable"), null, "nothing to check");
});

// drums, a loudness per note, the person's settings as requirements, or none of them (decides): all added, a plain request stays what it was
test("parts: drums, loudness, settings and decides — bounds, the prompt, the shape, the answer; a plain request is unchanged", () => {
  const D = (over = {}) => CLAUDE("claude-opus", "", {target: {index: 2}, loudness: true, ...over}), clean = b => cleanRequest(b).req, field = b => cleanRequest(b).field;
  const before = clean(CLAUDE("claude-sonnet", "x"));
  assert.deepEqual(Object.keys(before).filter(k => ["drums", "loudness", "settings", "decides"].includes(k)), []);
  assert.equal(promptFor(before), before.text); assert.equal(schemaFor(before), NOTES_SCHEMA); assert.equal(writerSysFor(before), WRITER_SYS); assert.equal(writerSysFor(before, "own"), "own");
  assert.equal(field(REQ({target: {index: 2}, settings: ["x"]})), "target", "the note model still writes no drums");
  const s = clean(D({settings: ["Busy 5 of 5: as many hits as the style allows.", "Hard 5 of 5: loud\u0007 throughout."]}));
  assert.ok(s.drums && s.loudness); assert.equal(s.decides, undefined);
  assert.ok(promptFor(s).endsWith(SETTINGS_HEAD + "\n- Busy 5 of 5: as many hits as the style allows.\n- Hard 5 of 5: loud  throughout."), promptFor(s));
  assert.match(SETTINGS_HEAD, /requirements, not suggestions/);
  const free = clean(D({decides: true}));
  assert.equal(promptFor(free), free.text + "\n\n" + DECIDES_LINE); assert.ok(!promptFor(free).includes("REQUIREMENTS"));
  assert.equal(field(D({decides: true, settings: ["x"]})), "settings", "never both");
  for (const bad of [[], "x", [1], [" "], ["x".repeat(301)], Array(25).fill("x")]) assert.equal(field(D({settings: bad})), "settings");
  assert.equal(writerSysFor(s, "own"), DRUMS_SYS + LOUD_SYS);
  const item = schemaFor(s).properties.notes.items;
  assert.deepEqual(item.required, ["bar", "beat", "pitch", "vel"]); assert.ok(item.properties.pitch.enum.includes("closed hat"));
  const bass = clean(CLAUDE("claude-opus", "", {loudness: true, settings: ["x"]}));
  assert.deepEqual(schemaFor(bass).properties.notes.items.required, ["bar", "beat", "dur_beats", "pitch", "vel"]);
  const ans = notes => JSON.stringify({structured_output: {notes}});
  assert.deepEqual(claudeNotes(ans([{bar: 5, beat: 1, pitch: "Kick", vel: 200, why: "x"}, {bar: 5, beat: 2, pitch: "C3", vel: 9}, {bar: 5, beat: 2.5, pitch: "snare"}]), s), [{bar: 5, beat: 1, pitch: "kick", vel: 127}, {bar: 5, beat: 2.5, pitch: "snare"}]);
  assert.deepEqual(claudeNotes(ans([{bar: 5, beat: 1, dur_beats: 1, pitch: "A2", vel: 70}]), bass), [{bar: 5, beat: 1, dur_beats: 1, pitch: "A2", vel: 70}]);
  assert.deepEqual(claudeNotes(ans([{bar: 5, beat: 1, dur_beats: 1, pitch: "A2", vel: 70}])), [{bar: 5, beat: 1, dur_beats: 1, pitch: "A2"}], "four fields without the ask");
  assert.equal(claudeNotes(ans(Array(1000).fill({bar: 5, beat: 1, pitch: "kick", vel: 9})), s).length, 1000, "16 busy bars fit");
});

test("parts: words about a take and a variation — bounds, the prompt, never cut, only Claude", () => {
  const clean = b => cleanRequest(b).req, field = b => cleanRequest(b).field, C = (over = {}) => CLAUDE("claude-opus", "", over);
  const words = "too busy,\nleave room on beat 4", earlier = [{notes: "5|1 C3/1 90\n6|1 D3/1 90"}, {notes: "5|1 E3/1 90", said: words}, {notes: ""}];
  const r = clean(C({earlier, settings: ["Busy 5 of 5: all of it."]})), p = promptFor(r);
  assert.equal(r.earlier[1].said, "too busy, leave room on beat 4"); assert.equal(r.earlier[0].notes, "5|1 C3/1 90\n6|1 D3/1 90", "rows stay rows");
  assert.ok(p.startsWith(r.text) && p.indexOf(SETTINGS_HEAD) < p.indexOf("Take 1:") && p.indexOf("Take 1:") < p.indexOf("Take 2:"), p);
  assert.ok(p.includes('The person said about take 2: "too busy, leave room on beat 4"') && p.includes("Take 1:\n5|1 C3/1 90\n6|1 D3/1 90\nThe person said nothing about this take."), p);
  assert.ok(p.includes("left out here, for room") && p.includes(SAID_RULES) && p.includes("the words win") && p.includes("always hold, whatever the words say"), p);
  assert.ok(promptFor(clean(C({earlier: [{n: 4, notes: "a", said: "no"}]}))).includes("Take 4:\na\nThe person said about take 4"), "the number the person sees");
  const silent = promptFor(clean(C({earlier: [{notes: "5|1 C3/1 90"}]})));
  assert.ok(silent.includes("Write a different take from these.") && !silent.includes(SAID_RULES) && !silent.includes("words win"), silent);
  for (const bad of [[], "x", [null], [{said: "x"}], [{notes: "a", said: 3}], [{notes: "a", said: "x".repeat(1001)}], Array(17).fill({notes: "a"}), [{notes: "a".repeat(60001)}]]) assert.equal(field(C({earlier: bad})), "earlier");
  assert.equal(clean(C({earlier: [{notes: "a", said: "x".repeat(1000)}]})).earlier[0].said.length, 1000);
  const v = clean(C({vary: {notes: "5|1 C3/1 90", keep: ["Keep the rhythm."]}})), q = promptFor(v);
  assert.ok(q.includes(VARY_HEAD + "\n5|1 C3/1 90\nKEEP:\n- Keep the rhythm."), q); assert.ok(!q.includes("EARLIER"), q);
  for (const bad of [{}, {notes: " ", keep: ["x"]}, {notes: "a", keep: []}, {notes: "a"}, {notes: "a".repeat(20001), keep: ["x"]}, {notes: "a", keep: ["x".repeat(301)]}]) assert.equal(field(C({vary: bad})), "vary");
  assert.equal(field(REQ({vary: {notes: "a", keep: ["x"]}})), "vary", "the note model can't read it"); assert.equal(field(REQ({earlier})), "earlier");
  assert.equal(promptFor(clean(C())), clean(C()).text, "a plain request is what it was"); assert.deepEqual(schemaFor(clean(C())), NOTES_SCHEMA);
});

test("parts: two takes with words — the second sees the first in the same list, and the words", async t => {
  const b = await bridge(t);
  assert.equal((await b.req("POST", "/v1/parts/" + ID("word"), CLAUDE("claude-opus", "", {takes: 2, loudness: true, earlier: [{n: 3, notes: "5|1 C3/1 90", said: "too busy"}]}))).status, 200);
  const j = await b.poll(ID("word"), x => x.status !== "running");
  assert.equal(j.status, "done", JSON.stringify(j)); assert.equal(j.done.length, 2);
  const call = n => JSON.parse(readFileSync(path.join(b.partsDir, ID("word"), `call-${n}.json`), "utf8")).stdin;
  assert.ok(call(1).includes('about take 3: "too busy"') && !call(1).includes("Take 4:"), call(1));
  assert.ok(call(2).includes("Take 4:") && call(2).indexOf("Take 4:") < call(2).indexOf(SAID_RULES) && !call(2).includes("Write a different take"), call(2));
});

test("parts: a drum job end to end — the child gets the drum words, the shape and the requirements; names and loudness come back", async t => {
  const b = await bridge(t, {BRIDGE_PARTS_CLAUDE_MS: "30000"});
  assert.equal((await b.req("POST", "/v1/parts/" + ID("drum"), CLAUDE("claude-opus", "DRUMS", {target: {index: 2}, loudness: true, settings: ["Busy 5 of 5: all of it."], name: "drums, bars 5 through 8"}))).status, 200);
  const j = await b.poll(ID("drum"), x => x.status !== "running");
  assert.equal(j.status, "done", JSON.stringify(j));
  assert.deepEqual(j.done[0].notes, [{bar: 5, beat: 1, pitch: "kick", vel: 112}, {bar: 5, beat: 1.5, pitch: "closed hat", vel: 40}]);
  const c = JSON.parse(readFileSync(path.join(b.partsDir, ID("drum"), "call-1.json"), "utf8")), arg = f => c.args[c.args.indexOf(f) + 1];
  assert.equal(arg("--model"), "opus"); assert.equal(arg("--system-prompt"), DRUMS_SYS + LOUD_SYS); assert.match(arg("--json-schema"), /"closed hat"/);
  assert.match(c.stdin, /requirements, not suggestions[^\n]*\n- Busy 5 of 5: all of it\.$/);
});

test("parts: routes — x-nr-app, bad id, bad body naming the field, GET /v1/parts, /v1/jobs and the banner", async t => {
  const b = await bridge(t);
  assert.match(b.out, /parts:\s+.*note model installed; Claude writers yes/);
  assert.equal((await fetch(b.B + "/v1/parts")).status, 400, "x-nr-app required");
  assert.equal((await b.req("POST", "/v1/parts/not-an-id", REQ())).status, 400);
  const bad = await b.req("POST", "/v1/parts/" + ID(), REQ({span: {start: 0, end: 99}}));
  assert.equal(bad.status, 400); assert.equal(bad.body.field, "span"); assert.match(bad.body.error.message, /span/);
  assert.equal((await b.req("POST", "/v1/parts/" + ID(), "{nope")).status, 400);
  assert.equal((await b.req("POST", "/v1/parts/" + ID(), "x".repeat(257 * 1024))).status, 413);
  assert.equal((await b.req("GET", "/v1/parts/" + ID())).status, 404, "a refused POST leaves no job");
  const g = await b.req("GET", "/v1/parts");
  assert.deepEqual(g.body, {installed: true, claude: true, writers: ["amt", "claude-sonnet", "claude-opus", "claude-fable"], can: ["drums", "loudness", "settings", "decides", "feedback", "vary"], running: []});
  assert.equal((await (await fetch(b.B + "/v1/jobs")).json()).parts, true);
  assert.equal((await b.req("PUT", "/v1/parts/" + ID())).status, 405);
});

test("parts: a note-model job — progress, takes land one by one, the Agents row counts bars, 409 while running, id used once", async t => {
  const b = await bridge(t);
  const start = await b.req("POST", "/v1/parts/" + ID(), REQ({name: "slow triangle", takes: 2}));
  assert.deepEqual(start.body, {id: ID(), status: "running"});
  const again = await b.req("POST", "/v1/parts/" + ID(), REQ());
  assert.equal(again.status, 409); assert.match(again.body.error.message, /already used/);
  const other = await b.req("POST", "/v1/parts/" + ID("two0"), REQ({name: "other"}));
  assert.equal(other.status, 409); assert.match(other.body.error.message, /^the note model is writing another part: slow triangle; about \d+ s left$/); assert.equal(other.body.running, ID());
  const running = (await b.req("GET", "/v1/parts")).body.running;
  assert.equal(running.length, 1); assert.equal(running[0].id, ID()); assert.equal(running[0].name, "slow triangle"); assert.equal(running[0].writer, "amt");
  let row = null; // the Agents row counts bars while the job runs (the nr-progress event shape, applied in process)
  for (let i = 0; i < 60 && !(row && row.progress); i++) { row = (await (await fetch(b.B + "/v1/agents")).json()).agents.find(a => a.id === "part-" + ID()); if (!(row && row.progress)) await sleep(25); }
  assert.ok(row && row.progress, JSON.stringify(row)); assert.equal(row.progress.total, 4); assert.equal(row.progress.unit, "bars"); assert.equal(row.progress.item, "Free note model writing slow triangle");
  assert.match(JSON.stringify(row), /of 4 bars/, "the row's line reads N of 4 bars");
  // a Claude take may run beside the note model
  assert.equal((await b.req("POST", "/v1/parts/" + ID("cl01"), CLAUDE("claude-sonnet", ""))).status, 200);
  const mid = await b.poll(ID(), j => j.done.length === 1);
  assert.equal(mid.status, "running", "take 1 is in the view while take 2 is still being written"); assert.equal(mid.done[0].n, 1);
  const j = await b.poll(ID(), x => x.status !== "running");
  assert.equal(j.status, "done", JSON.stringify(j)); assert.equal(j.stage, "done"); assert.equal(j.pct, 1); assert.equal(j.writer, "amt"); assert.equal(j.app, "music");
  assert.equal(j.done.length, 2); assert.equal(j.done[1].notes.length, 8); assert.deepEqual(j.done[1].notes[0], [2, 0.5, 22]); assert.equal(j.done[0].kept, null);
  assert.equal(j.bars, 4); assert.equal(j.bar, 4); assert.equal(j.error, null);
  assert.equal(j.pid, undefined, "pids stay on the Mac"); assert.equal(j.stderr, undefined);
  const rec = JSON.parse(readFileSync(path.join(b.partsDir, ID(), "job.json"), "utf8"));
  assert.equal(rec.status, "done"); assert.ok(Array.isArray(rec.stderr)); assert.ok(!rec.stderr.some(l => /it\/s/.test(l)), "tqdm is not kept as an error line");
  const stored = JSON.parse(readFileSync(path.join(b.partsDir, ID(), "request.json"), "utf8"));
  assert.equal(stored.text, undefined); assert.equal(stored.writer, "amt");
  const env = JSON.parse(readFileSync(path.join(b.partsDir, ID(), "env.json"), "utf8"));
  assert.equal(env.OMP_NUM_THREADS, "4"); assert.equal(env.HF_HUB_OFFLINE, "1"); assert.equal(env.BRIDGE_TOKEN, null, "a minimal env");
  const ag = (await (await fetch(b.B + "/v1/agents")).json()).agents.find(a => a.id === "part-" + ID());
  assert.ok(ag, "the Agents row exists"); assert.equal(ag.label, "Free note model writing slow triangle", "titled in plain words, not by its id"); assert.equal(ag.state, "done");
  assert.equal((await b.req("POST", "/v1/parts/" + ID("two1"), REQ())).status, 200, "the slot is free again");
});

// busyOther (the server's other heavy job, if it names one) and waitMax (the relay's shorter long-poll), in process
async function inProcess(t, opts) {
  const dir = tempDir(t, "nr-parts-ip-");
  const p = createParts({dir, py: process.execPath, script: FAKE, noTaskpolicy: true, log: () => {}, ...opts});
  const json = (res, code, o) => { res.writeHead(code, {"content-type": "application/json"}); res.end(JSON.stringify(o)); };
  const srv = http.createServer(async (req, res) => { const url = new URL(req.url, "http://x"); if (!await p.handle(req, res, url, {json, waitMax: 1})) json(res, 404, {}); });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  stopFirst(t, async () => { srv.close(); killJobs(path.dirname(dir), path.basename(dir)); });
  const B = "http://127.0.0.1:" + srv.address().port;
  return async (method, p2, body) => { const r = await fetch(B + p2, {method, headers: {"x-nr-app": "music", ...(body ? {"content-type": "application/json"} : {})}, body: body == null ? undefined : JSON.stringify(body)}); return {status: r.status, body: await r.json()}; };
}
test("parts: one heavy job on the Mac — the note model waits while the server names another (busyOther); a Claude take does not", async t => {
  let other = {id: "x1"};
  const req = await inProcess(t, {busyOther: () => other, claudeOk: () => true, claudeBin: FAKE_CLAUDE});
  const r = await req("POST", "/v1/parts/" + ID(), REQ());
  assert.equal(r.status, 409); assert.equal(r.body.error.message, OTHER_BUSY); assert.equal(r.body.running, "x1");
  assert.equal((await req("POST", "/v1/parts/" + ID("cl01"), CLAUDE("claude-sonnet", ""))).status, 200, "a Claude take does not wait");
  other = null;
  assert.equal((await req("POST", "/v1/parts/" + ID("pt02"), REQ({name: "hang part"}))).status, 200);
  const t0 = Date.now(), w = await req("GET", "/v1/parts/" + ID("pt02") + "?wait=30");
  assert.ok(Date.now() - t0 < 5000, "waitMax caps the long-poll"); assert.equal(w.status, 200);
  assert.equal((await req("DELETE", "/v1/parts/" + ID("pt02"))).status, 200);
});

test("parts: DELETE kills the whole process group → cancelled; the timeout does the same with its sentence; a failing runner's stderr", async t => {
  const b = await bridge(t);
  assert.equal((await b.req("POST", "/v1/parts/" + ID("hang"), REQ({name: "hang one"}))).status, 200);
  const pidFile = path.join(b.partsDir, ID("hang"), "grandchild.pid");
  await waitUntil(() => existsSync(pidFile));
  const kid = +readFileSync(pidFile, "utf8"), rec = JSON.parse(readFileSync(path.join(b.partsDir, ID("hang"), "job.json"), "utf8"));
  assert.ok(alive(kid)); assert.equal(rec.pgid, rec.pid, "detached: the child leads its own group");
  const del = await b.req("DELETE", "/v1/parts/" + ID("hang"));
  assert.equal(del.status, 200); assert.equal(del.body.status, "cancelling");
  assert.equal((await b.poll(ID("hang"), x => x.status !== "running")).status, "cancelled");
  // The group got its signal before "cancelled"; the leader's pipes close first, so the grandchild may still be exiting
  // (or not yet reaped after it was reparented) on a busy Mac: wait for it to go rather than a fixed sleep.
  await waitUntil(() => !alive(rec.pid) && !alive(kid));
  assert.ok(!alive(rec.pid)); assert.ok(!alive(kid), "grandchild gone with the group");
  const row = (await (await fetch(b.B + "/v1/agents")).json()).agents.find(a => a.id === "part-" + ID("hang"));
  assert.equal(row.state, "stopped", "no row reads Working after a cancel");
  assert.equal((await b.req("POST", "/v1/parts/" + ID("hng2"), REQ({name: "hang two"}))).status, 200);
  const j2 = await b.poll(ID("hng2"), x => x.status !== "running");
  assert.equal(j2.status, "error"); assert.equal(j2.error, "the note model took longer than 0 min — try fewer bars");
  assert.equal((await b.req("POST", "/v1/parts/" + ID("fail"), REQ({name: "fail please"}))).status, 200);
  const j3 = await b.poll(ID("fail"), x => x.status !== "running");
  assert.equal(j3.status, "error"); assert.match(j3.error, /RuntimeError: the fake was told to fail/);
  const failed = (await (await fetch(b.B + "/v1/agents")).json()).agents.find(a => a.id === "part-" + ID("fail"));
  assert.equal(failed.state, "failed"); assert.match(JSON.stringify(failed), /Failed: RuntimeError: the fake was told to fail/, "the Failed row says why: the last stderr line");
  assert.equal((await b.req("POST", "/v1/parts/" + ID("junk"), REQ({name: "junk lines"}))).status, 200);
  assert.equal((await b.poll(ID("junk"), x => x.status !== "running")).status, "done", "junk on stdout is shrugged off");
});

// to-do #2228: a writer's env comes from the bridge's childEnv at each take (its Claude profile); a refused profile is the take's error
test("parts: a Claude writer runs under the bridge's profile; a refused profile ends the job with its words and starts nothing", async t => {
  let refuse = false;
  const childEnv = () => { if (refuse) { const e = new Error("This Mac has more than one Claude profile (~/.claude, ~/.claude-home) and this bridge has none set"); e.code = "CLAUDE_PROFILE"; throw e; } return {...process.env, CLAUDE_CONFIG_DIR: "/profiles/home"}; };
  const req = await inProcess(t, {claudeOk: () => true, claudeBin: FAKE_CLAUDE, childEnv});
  const done = async id => { for (let i = 0; i < 100; i++) { const r = await req("GET", "/v1/parts/" + id + "?wait=1"); if (r.body.status !== "running") return r.body; } throw new Error("still running"); };
  assert.equal((await req("POST", "/v1/parts/" + ID("pf01"), CLAUDE("claude-sonnet", ""))).status, 200);
  assert.equal((await done(ID("pf01"))).status, "done");
  refuse = true;
  assert.equal((await req("POST", "/v1/parts/" + ID("pf02"), CLAUDE("claude-sonnet", ""))).status, 200);
  const r = await done(ID("pf02"));
  assert.equal(r.status, "error"); assert.match(r.error, /^could not start Claude: This Mac has more than one Claude profile/);
});

test("parts: the Claude writer — flags, marked child, prompt on stdin, four fields kept, take 2 asks for a different take", async t => {
  // this test is about answers, not the time limit (the next one is): the limit is far off, so a stall of this Mac (it
  // slept 12 s mid-suite, to-do #2145) does not turn a usage limit into "took longer". Nothing here waits for it.
  const b = await bridge(t, {BRIDGE_PARTS_CLAUDE_MS: "30000"});
  assert.equal((await b.req("POST", "/v1/parts/" + ID(), CLAUDE("claude-sonnet", "ASKED FOR: bass", {takes: 2}))).status, 200);
  const j = await b.poll(ID(), x => x.status !== "running");
  assert.equal(j.status, "done", JSON.stringify(j)); assert.equal(j.writer, "claude-sonnet"); assert.equal(j.stage, "done");
  assert.equal(j.bar, null); assert.equal(j.pct, null);
  assert.equal(j.done.length, 2);
  assert.deepEqual(j.done[0].notes, [{bar: 5, beat: 1, dur_beats: 1, pitch: "A2"}, {bar: 5, beat: 2.5, dur_beats: 0.5, pitch: "E3"}], "extra fields and a bad pitch are gone");
  assert.ok(!/minor|chord|because|walking/.test(readFileSync(path.join(b.partsDir, ID(), "job.json"), "utf8")), "nothing but notes is stored");
  assert.equal(j.done[0].usage.in, 1200);
  const c1 = JSON.parse(readFileSync(path.join(b.partsDir, ID(), "call-1.json"), "utf8")), c2 = JSON.parse(readFileSync(path.join(b.partsDir, ID(), "call-2.json"), "utf8"));
  assert.equal(c1.env.NR_BRIDGE_CHILD, "1"); assert.equal(c1.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  assert.equal(c1.env.CLAUDE_CONFIG_DIR, b.profileDir, "the bridge's Claude profile (to-do #2228)");
  assert.equal(c1.args[c1.args.indexOf("--tools") + 1], ""); assert.ok(c1.args.includes("--no-session-persistence")); assert.ok(c1.args.includes("--safe-mode")); assert.ok(!c1.args.includes("--bare"));
  assert.ok(!c1.args.some(a => /WRITE:/.test(a)), "the prompt is never an argument"); assert.match(c1.stdin, /WRITE: triangle/); assert.match(c1.stdin, /ASKED FOR: bass/);
  assert.match(c2.stdin, /Write a different take from these:\n\[\{"bar":5/);
  const crow = (await b.req("GET", "/v1/agents")).body.agents.find(a => a.id === "part-" + ID());
  assert.equal(crow && crow.label, "Claude Sonnet writing a triangle part, bars 5 through 12", "a Claude take has a plain-words row too"); assert.equal(crow.state, "done");
  // RESULTONLY: the notes inside `result`; ONCEBAD: one silent retry; GARBAGE: the error after the retry
  assert.equal((await b.req("POST", "/v1/parts/" + ID("res0"), CLAUDE("claude-opus", "RESULTONLY"))).status, 200);
  assert.equal((await b.poll(ID("res0"), x => x.status !== "running")).done[0].notes.length, 2);
  assert.equal((await b.req("POST", "/v1/parts/" + ID("once"), CLAUDE("claude-sonnet", "ONCEBAD"))).status, 200);
  const once = await b.poll(ID("once"), x => x.status !== "running");
  assert.equal(once.status, "done"); assert.equal(readdirSync(path.join(b.partsDir, ID("once"))).filter(f => /^call-/.test(f)).length, 2);
  assert.equal((await b.req("POST", "/v1/parts/" + ID("garb"), CLAUDE("claude-sonnet", "GARBAGE"))).status, 200);
  const garb = await b.poll(ID("garb"), x => x.status !== "running");
  assert.equal(garb.status, "error"); assert.equal(garb.error, "Claude Sonnet did not answer with notes");
  assert.equal(readdirSync(path.join(b.partsDir, ID("garb"))).filter(f => /^call-/.test(f)).length, 2, "exactly one retry");
  // a usage limit passes through as it came, never swapped for another model
  assert.equal((await b.req("POST", "/v1/parts/" + ID("lim0"), CLAUDE("claude-fable", "LIMIT"))).status, 200);
  const lim = await b.poll(ID("lim0"), x => x.status !== "running");
  assert.equal(lim.status, "error"); assert.equal(lim.error, "Claude AI usage limit reached for Fable. Resets 5pm");
  assert.equal(readdirSync(path.join(b.partsDir, ID("lim0"))).filter(f => /^call-/.test(f)).length, 1);
  assert.equal((await b.req("POST", "/v1/parts/" + ID("lim1"), CLAUDE("claude-opus", "SOFTLIMIT"))).status, 200);
  const lim1 = await b.poll(ID("lim1"), x => x.status !== "running");
  assert.equal(lim1.error, "Claude AI usage limit reached for Opus. Resets 6pm", "is_error with exit 0 is the error, as it came");
  assert.equal(readdirSync(path.join(b.partsDir, ID("lim1"))).filter(f => /^call-/.test(f)).length, 1, "no retry on a limit");
  assert.equal((await b.req("POST", "/v1/parts/" + ID("oth0"), CLAUDE("claude-fable", "OTHERMODEL"))).status, 200);
  const oth = await b.poll(ID("oth0"), x => x.status !== "running");
  assert.equal(oth.status, "error"); assert.equal(oth.error, "Claude Fable was asked, but claude-haiku-9-9 answered"); assert.deepEqual(oth.done, [], "never stored under the wrong label");
});

test("parts: Claude limits — two at once, a third is 409; timeout text; cancel; --no-claude is 503 while the note model works", async t => {
  const b = await bridge(t);
  assert.equal((await b.req("POST", "/v1/parts/" + ID("h001"), CLAUDE("claude-opus", "HANG"))).status, 200);
  assert.equal((await b.req("POST", "/v1/parts/" + ID("h002"), CLAUDE("claude-sonnet", "HANG"))).status, 200);
  const third = await b.req("POST", "/v1/parts/" + ID("h003"), CLAUDE("claude-sonnet", ""));
  assert.equal(third.status, 409); assert.equal(third.body.error.message, CLAUDE_BUSY);
  assert.equal((await b.req("DELETE", "/v1/parts/" + ID("h002"))).status, 200);
  assert.equal((await b.poll(ID("h002"), x => x.status !== "running")).status, "cancelled");
  const t1 = await b.poll(ID("h001"), x => x.status !== "running");
  assert.equal(t1.status, "error"); assert.equal(t1.error, "Claude Opus took longer than 0 min");
  const b2 = await bridge(t, {}, {claude: false});
  assert.match(b2.out, /Claude writers no/);
  const r = await b2.req("POST", "/v1/parts/" + ID(), CLAUDE("claude-sonnet", ""));
  assert.equal(r.status, 503); assert.equal(r.body.error.message, NO_CLAUDE);
  assert.equal((await b2.req("GET", "/v1/parts")).body.claude, false);
  assert.equal((await b2.req("POST", "/v1/parts/" + ID("amt1"), REQ())).status, 200);
});

test("parts: not installed → 503 {install: true}; the Claude take still runs; engine.json is read on each use", async t => {
  const b = await bridge(t, {BRIDGE_PARTS_PY: ""});
  assert.match(b.out, /note model NOT installed/);
  const r = await b.req("POST", "/v1/parts/" + ID(), REQ());
  assert.equal(r.status, 503); assert.equal(r.body.install, true); assert.equal(r.body.error.message, NOT_INSTALLED);
  assert.equal((await (await fetch(b.B + "/v1/jobs")).json()).parts, false);
  assert.equal((await b.req("POST", "/v1/parts/" + ID("cl01"), CLAUDE("claude-sonnet", ""))).status, 200);
  assert.equal((await b.poll(ID("cl01"), x => x.status !== "running")).status, "done");
  // install.sh --link writes engine.json: the next GET sees it without a restart
  const fakeRoot = path.join(b.dir, "engine"); mkdirSync(path.join(fakeRoot, "weights"), {recursive: true});
  writeFileSync(path.join(b.partsDir, "engine.json"), JSON.stringify({py: process.execPath, repo: fakeRoot, weights: path.join(fakeRoot, "weights")}));
  assert.equal((await b.req("GET", "/v1/parts")).body.installed, true);
});

test("parts: kept — the vote is written on each take in job.json", async t => {
  const b = await bridge(t);
  assert.equal((await b.req("POST", "/v1/parts/" + ID(), REQ({takes: 2, name: "slow kept"}))).status, 200);
  const early = await b.req("POST", "/v1/parts/" + ID() + "/kept", {take: 1});
  assert.equal(early.status, 409, "no vote on a job still running"); assert.match(early.body.error.message, /running/);
  await b.poll(ID(), x => x.status !== "running");
  assert.equal((await b.req("POST", "/v1/parts/" + ID("none") + "/kept", {take: 1})).status, 404);
  assert.equal((await b.req("POST", "/v1/parts/" + ID() + "/kept", {take: "two"})).status, 400);
  assert.deepEqual((await b.req("POST", "/v1/parts/" + ID() + "/kept", {take: 2})).body, {ok: true, id: ID(), take: 2});
  let rec = JSON.parse(readFileSync(path.join(b.partsDir, ID(), "job.json"), "utf8"));
  assert.deepEqual(rec.done.map(x => x.kept), [false, true]);
  await b.req("POST", "/v1/parts/" + ID() + "/kept", {take: 0});
  rec = JSON.parse(readFileSync(path.join(b.partsDir, ID(), "job.json"), "utf8"));
  assert.deepEqual(rec.done.map(x => x.kept), [false, false], "0 = none kept (mine)");
});

test("parts: a bridge restart kills a running job's group and marks it 'bridge restarted'", async t => {
  const dir = tempDir(t, "nr-parts-rs-"), partsDir = path.join(dir, "parts"), id = ID("rest");
  const orphan = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", path.join(partsDir, id, "request.json")], {detached: true, stdio: "ignore"}); orphan.unref(); // its command line carries the job folder, as the runner's does
  const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {detached: true, stdio: "ignore"}); stranger.unref(); // a pgid reused by someone else after a reboot
  stopFirst(t, () => { for (const p of [orphan, stranger]) try { process.kill(-p.pid, "SIGKILL"); } catch (err) { /* gone */ } });
  mkdirSync(path.join(partsDir, id), {recursive: true});
  writeFileSync(path.join(partsDir, id, "job.json"), JSON.stringify({id, writer: "amt", name: "left running", status: "running", started: Date.now() - 60000, done: [], pid: orphan.pid, pgid: orphan.pid}));
  mkdirSync(path.join(partsDir, ID("strg")), {recursive: true});
  writeFileSync(path.join(partsDir, ID("strg"), "job.json"), JSON.stringify({id: ID("strg"), writer: "amt", name: "reused pgid", status: "running", started: 1, done: [], pid: stranger.pid, pgid: stranger.pid}));
  const port = testPort();
  const {child} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {BRIDGE_PARTS_DIR: partsDir, BRIDGE_PARTS_PY: "node", BRIDGE_PARTS_SCRIPT: FAKE, BRIDGE_PARTS_NO_TASKPOLICY: "1"});
  stopFirst(t, child);
  await waitUntil(() => !alive(orphan.pid)); // startBridge returns once it listens; the kill and the reap may land just after
  assert.ok(!alive(orphan.pid), "the recorded group was killed at startup");
  assert.ok(alive(stranger.pid), "a pgid whose command is not this job's is left alone");
  assert.equal((await (await fetch(`http://127.0.0.1:${port}/v1/parts/${ID("strg")}`, {headers: {"x-nr-app": "t"}})).json()).error, RESTARTED);
  const j = await (await fetch(`http://127.0.0.1:${port}/v1/parts/${id}`, {headers: {"x-nr-app": "t"}})).json();
  assert.equal(j.status, "error"); assert.equal(j.error, RESTARTED); assert.ok(j.ended > 0);
});

test("parts: sweep(now) — job folders older than 7 days go, a running one and anything not id-shaped stay", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-parts-sw-"));
  const DAY = 86400e3, T0 = 1_800_000_000_000;
  const mk = (id, agoDays, status = "done") => { const d = path.join(dir, id); mkdirSync(d, {recursive: true}); writeFileSync(path.join(d, "job.json"), JSON.stringify({id, status, started: T0 - agoDays * DAY - 1000, ended: T0 - agoDays * DAY})); writeFileSync(path.join(d, "request.json"), "{}"); return d; };
  const fresh = mk(ID("frsh"), 1), old = mk(ID("old1"), 8);
  mkdirSync(path.join(dir, "engine-stuff")); writeFileSync(path.join(dir, "engine.json"), "{}");
  const p = createParts({dir, log: () => {}, now: () => T0});
  assert.deepEqual(p.sweep(T0), {removed: 1});
  assert.ok(existsSync(fresh)); assert.ok(!existsSync(old)); assert.ok(existsSync(path.join(dir, "engine.json"))); assert.ok(existsSync(path.join(dir, "engine-stuff")));
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

test("parts: a job whose folder cannot be written ends as an error (never stuck running); a multi-byte body reads whole", async t => {
  const b = await bridge(t);
  writeFileSync(path.join(b.partsDir, ID("blok")), "a file where the job folder goes");
  const r = await b.req("POST", "/v1/parts/" + ID("blok"), REQ());
  assert.equal(r.status, 500); assert.match(r.body.error.message, /could not start/);
  assert.equal((await b.req("GET", "/v1/parts")).body.running.length, 0, "no stuck running job");
  assert.equal((await b.req("POST", "/v1/parts/" + ID("next"), REQ())).status, 200, "the note-model slot is free");
  await b.poll(ID("next"), x => x.status !== "running");
  // ~200 KB with multi-byte characters throughout: chunk edges fall inside characters
  const name = "triangle — bars ♪ five through twelve ☃".slice(0, 60);
  const tracks = REQ().tracks.map(tr => ({...tr, name: "voice ♪☃—é", notes: Array.from({length: 600}, (_, i) => [i * 0.1, 0.05, 60])}));
  const big = REQ({name, hint: "é".repeat(120), tracks, writer: "claude-sonnet", text: "♪☃é—".repeat(14000)});
  assert.ok(Buffer.byteLength(JSON.stringify(big)) > 150000);
  assert.equal((await b.req("POST", "/v1/parts/" + ID("utf8"), big)).status, 200);
  const stored = JSON.parse(readFileSync(path.join(b.partsDir, ID("utf8"), "request.json"), "utf8"));
  assert.equal(stored.name, name); assert.equal(stored.text, big.text); assert.ok(!stored.text.includes("\ufffd"), "no replacement characters");
  await b.poll(ID("utf8"), x => x.status !== "running");
});

test("parts: the Agents row says who writes what, in plain words", () => {
  assert.equal(partRowLabel({writer: "amt", name: "triangle, bars 9 through 16", song: "Prelude"}), "Free note model writing a triangle part, bars 9 through 16 (Prelude)");
  assert.equal(partRowLabel({writer: "claude-sonnet", name: "pulse2, bar 3", song: ""}), "Claude Sonnet writing a pulse2 part, bar 3");
  assert.equal(partRowLabel({writer: "claude-fable", name: "part"}), "Claude Fable writing a part");
});
