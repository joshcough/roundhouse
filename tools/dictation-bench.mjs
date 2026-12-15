#!/usr/bin/env node
// tools/dictation-bench.mjs — step 0 of docs/plans/2026-12-04-better-dictation.md: how well and how fast the Mac
// transcribes. Makes a synthetic corpus with `say -o` (a file only: nothing is played), converts each clip to the
// m4a the apps send (16 kHz mono AAC ~32 kbps, afconvert), POSTs it to a bridge's /v1/transcribe (or, with --direct,
// to an engine this script starts itself through bridge/addons/dictation/addon.mjs), and prints one row per clip: seconds,
// end-to-end ms, word error rate against the script, vocabulary hits and misses.
//
//   node tools/dictation-bench.mjs [--bridge http://127.0.0.1:<port>, default this profile's] [--token T] [--direct] [--voice Samantha]
//                                  [--out <dir>] [--only <name,…>] [--no-long] [--keep-corpus] [--json]
//   --direct      no bridge: createTranscribe() with its defaults (whisper-server + ~/.roundhouse-bridge/transcribe)
//   --throttle    prints how to run once over a slow link: turn on Network Link Conditioner (Xcode → Additional
//                 Tools → Hardware) with a "3G" or "Edge"-like profile, or bench from the iPad over a hotel/phone
//                 hotspot through Tailscale, then run again without --direct. The upload is the part that changes.
//
// Pure helpers (wer, vocabHits, corpus) are exported for tests/transcribe.test.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import { resolveOrExit } from "./bridge-target.mjs";

export const VOCAB = ["Kubernetes", "Blue Moon", "GitHub", "TestFlight", "Claude Code", "Front Desk", "F sharp minor", "Tailscale", "Worker", "Media Player", "NR Chat", "Xcode", "B flat major", "iPad"];
export const SENTENCES = [
  "Open Kubernetes and show me the chord chart for this song.",
  "Push the Blue Moon build to TestFlight when the tests pass.",
  "Check GitHub for the failing run on the main branch.",
  "Ask Claude Code to look at the Kubernetes tuner screen.",
  "Send this to the Front Desk and tell the Worker to start.",
  "The bridge is in F sharp minor, then it moves to A major.",
  "Is Tailscale up on the Mac, or is the laptop asleep again?",
  "Blue Moon should reopen the AI panel where I left it.",
  "In Kubernetes the fretboard labels are too small on the iPad.",
  "Make the Media Player loop start two bars earlier.",
  "Tell the Front Desk that TestFlight build forty two is broken.",
  "Claude Code keeps asking me the same question in NR Chat.",
  "The second verse sits in B flat major, not in F sharp minor.",
  "Open the GitHub pull request and read the review comments.",
  "When I dictate into NR Chat the words come out wrong.",
  "Kubernetes needs a capo setting next to the tuning menu.",
  "Build Blue Moon in Xcode and install it on my iPad.",
  "Have the Worker check Tailscale before it starts the upload.",
  "I want the Media Player and Blue Moon to share one library.",
  "Play the melody slower so I can hear the F sharp minor chord.",
];
const FILLER = [
  "The weather was mild and the train ran a little late this morning.",
  "We walked along the river and talked about nothing in particular.",
  "After lunch the market filled up with people buying fruit and bread.",
  "She said the old bridge would be closed for repairs until spring.",
  "A small dog followed us for a while and then went home on its own.",
];

const toks = s => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}'\s]+/gu, " ").replace(/'/g, "").split(/\s+/).filter(Boolean);
// Word error rate: (substitutions + deletions + insertions) / words in the reference.
export function wer(ref, hyp) {
  const r = toks(ref), h = toks(hyp);
  if (!r.length) return h.length ? 1 : 0;
  let prev = Array.from({length: h.length + 1}, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[h.length] / r.length;
}
// The vocabulary words the script says, and whether the transcript has each (as whole words, ignoring case/punct).
export function vocabHits(ref, hyp, vocab = VOCAB) {
  const has = (s, w) => (" " + toks(s).join(" ") + " ").includes(" " + toks(w).join(" ") + " ");
  const said = vocab.filter(w => has(ref, w));
  return {hits: said.filter(w => has(hyp, w)), misses: said.filter(w => !has(hyp, w))};
}

// [{name, text, target?}]: the 20 sentences, long clips built from them, and a 90 s clip with Kubernetes at ~70 s.
export function corpus({long = true, wps = 2.7} = {}) {
  const out = SENTENCES.map((text, i) => ({name: "s" + String(i + 1).padStart(2, "0"), text}));
  if (!long) return out;
  const fill = (secs, pool) => { const w = []; let i = 0; while (w.join(" ").split(/\s+/).length < secs * wps) w.push(pool[i++ % pool.length]); return w.join(" "); };
  for (const s of [10, 60, 180, 600]) out.push({name: "long" + s, text: fill(s, SENTENCES), target: s});
  out.push({name: "late90", text: fill(70, FILLER) + " Then open Kubernetes and check the tuning. " + fill(18, FILLER.slice().reverse()), target: 90, late: "Kubernetes"});
  return out;
}

const THROTTLE = `Run the bench once over a slow link (he dictates from hotel Wi-Fi through a relayed Tailscale link):
  1. On the Mac: Xcode → Open Developer Tool → More Developer Tools → "Additional Tools for Xcode" → Hardware →
     Network Link Conditioner; pick "3G" (or a custom 1 Mbps up / 300 ms) and turn it on.
  2. Run against the bridge's tailnet address, not 127.0.0.1 (loopback is not throttled):
     tools/dictation-bench.sh --bridge http://<mac>.<tailnet>.ts.net:<port> --token "$TOKEN"
  3. Turn the conditioner off. Compare the ms column with an unthrottled run; the upload is the part that changes.`;
const arg = (a, k, d) => { const i = a.indexOf(k); return i >= 0 && i + 1 < a.length ? a[i + 1] : d; };
function run(cmd, args) { const r = spawnSync(cmd, args, {encoding: "utf8"}); if (r.status !== 0) throw new Error(cmd + " " + args.join(" ") + ": " + (r.stderr || r.error || r.status)); return r.stdout; }
function seconds(file) { const m = run("/usr/bin/afinfo", [file]).match(/estimated duration:\s*([\d.]+)/); return m ? +m[1] : 0; }

async function main(argv) {
  if (argv.includes("--throttle")) { console.log(THROTTLE); return; }
  const t = resolveOrExit({url: arg(argv, "--bridge", null), token: arg(argv, "--token", null)}, {who: "dictation-bench"}); // this profile's bridge (bridge-target.mjs)
  const bridge = t.url, token = t.token;
  const voice = arg(argv, "--voice", "Samantha"), only = arg(argv, "--only", ""), out = arg(argv, "--out", path.join(os.tmpdir(), "nr-dictation-bench"));
  const direct = argv.includes("--direct"), asJson = argv.includes("--json");
  fs.mkdirSync(out, {recursive: true});
  let clips = corpus({long: !argv.includes("--no-long")});
  if (only) clips = clips.filter(c => only.split(",").includes(c.name));
  let tr = null;
  if (direct) { const {createTranscribe} = await import("../bridge/addons/dictation/addon.mjs"); tr = createTranscribe({log: () => {}}); if (!tr.installed()) throw new Error("--direct: engine not installed (bridge/transcribe/install.sh)"); }
  const rows = [];
  try {
    for (const c of clips) {
      const aiff = path.join(out, c.name + ".aiff"), m4a = path.join(out, c.name + ".m4a");
      if (!fs.existsSync(m4a)) {
        run("/usr/bin/say", ["-v", voice, "-o", aiff, c.text]); // -o: into a file, never out loud
        run("/usr/bin/afconvert", ["-f", "m4af", "-d", "aac@16000", "-c", "1", "-b", "32000", aiff, m4a]);
        if (!argv.includes("--keep-corpus")) fs.rmSync(aiff, {force: true});
      }
      const secs = seconds(m4a), audio = fs.readFileSync(m4a), meta = {words: VOCAB, apple: "", app: "dictation-bench", seconds: secs};
      const t0 = Date.now();
      let status, body;
      if (tr) ({status, body} = await tr.transcribe(audio, meta, "m4a"));
      else {
        const r = await fetch(bridge + "/v1/transcribe", {method: "POST", headers: {"content-type": "application/x-nr-dictation", "x-nr-app": "dictation-bench", ...(token ? {authorization: "Bearer " + token} : {})},
          body: Buffer.concat([Buffer.from(JSON.stringify(meta) + "\n"), audio])});
        status = r.status; body = await r.json().catch(() => ({}));
      }
      const ms = Date.now() - t0, text = body.text || "", v = vocabHits(c.text, text);
      const row = {clip: c.name, seconds: +secs.toFixed(1), kb: Math.round(audio.length / 1024), status, ms, engineMs: body.ms, wer: status === 200 ? +wer(c.text, text).toFixed(3) : null, hits: v.hits, misses: v.misses, ...(c.late ? {late: vocabHits(c.text, text, [c.late]).hits.length ? "hit" : "MISS"} : {}), text: status === 200 ? text : (body.error && body.error.message)};
      rows.push(row);
      if (!asJson) console.log(`${row.clip.padEnd(8)} ${String(row.seconds).padStart(6)} s ${String(row.kb).padStart(5)} KB ${String(row.ms).padStart(7)} ms  WER ${row.wer === null ? "  -  " : (row.wer * 100).toFixed(1).padStart(5) + "%"}  vocab ${row.hits.length}/${row.hits.length + row.misses.length}${row.misses.length ? " missed: " + row.misses.join(", ") : ""}${row.late ? "  Kubernetes@70s: " + row.late : ""}${status !== 200 ? "  HTTP " + status + " " + row.text : ""}`);
    }
  } finally { if (tr) tr.stop("bench done"); }
  const ok = rows.filter(r => r.wer !== null), words = rows.reduce((n, r) => n + r.hits.length + r.misses.length, 0), hits = rows.reduce((n, r) => n + r.hits.length, 0);
  if (asJson) console.log(JSON.stringify({engine: direct ? "direct" : bridge, voice, rows}, null, 2));
  else console.log(`\n${ok.length}/${rows.length} answered · mean WER ${ok.length ? (ok.reduce((s, r) => s + r.wer, 0) / ok.length * 100).toFixed(1) : "-"}% · vocabulary ${hits}/${words} · corpus in ${out}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) main(process.argv.slice(2)).catch(err => { console.error(err.message); process.exit(1); });
