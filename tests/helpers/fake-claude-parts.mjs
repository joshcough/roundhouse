#!/usr/bin/env node
// tests/helpers/fake-claude-parts.mjs — CLAUDE_BIN for tests/parts.test.mjs: answers `--version`, and for a
// Write part child prints what the real CLI prints with --output-format json. It records its argv, env markers and
// stdin in its cwd (the job folder) as call-<n>.json. Behaviour by a word in the prompt:
//   GARBAGE → a result with no notes, every time         ONCEBAD → no notes the first call, notes after
//   LIMIT   → is_error with a usage-limit line, exit 1   HANG    → never answers
//   RESULTONLY → the notes as JSON inside `result` (no structured_output)
//   SOFTLIMIT → is_error with a usage-limit line, exit 0     OTHERMODEL → modelUsage names another model
//   DRUMS → drum hits by name with a loudness (and one the bridge must drop)
//   anything else → structured_output with notes, each with extra fields (a key, a chord) the bridge must drop
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("9.9.9 (fake)"); process.exit(0); }
let stdin = "";
process.stdin.on("data", d => { stdin += d; });
process.stdin.on("end", () => {
  const n = fs.readdirSync(process.cwd()).filter(f => /^call-\d+\.json$/.test(f)).length + 1;
  fs.writeFileSync(path.join(process.cwd(), `call-${n}.json`), JSON.stringify({args, stdin, env: {NR_BRIDGE_CHILD: process.env.NR_BRIDGE_CHILD || null, CLAUDE_CODE_DISABLE_AUTO_MEMORY: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY || null, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR || null}}));
  const notes = /DRUMS/.test(stdin) ? [{bar: 5, beat: 1, pitch: "kick", vel: 112, why: "x"}, {bar: 5, beat: 1.5, pitch: "closed hat", vel: 40}, {bar: 5, beat: 2, pitch: "gong", vel: 40}]
    : [{bar: 5, beat: 1, dur_beats: 1, pitch: "A2", key: "A minor", chord: "Am"}, {bar: 5, beat: 2.5, dur_beats: 0.5, pitch: "E3", why: "because"}, {bar: 6, beat: 1, dur_beats: 2, pitch: "H9"}];
  const usage = {input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0};
  const model = args[args.indexOf("--model") + 1];
  const modelUsage = {[/OTHERMODEL/.test(stdin) ? "claude-haiku-9-9" : `claude-${model}-9-9`]: {outputTokens: 300}, "claude-haiku-9-9": {outputTokens: 5}};
  if (/HANG/.test(stdin)) { setInterval(() => {}, 1000); return; }
  if (/SOFTLIMIT/.test(stdin)) { console.log(JSON.stringify({type: "result", is_error: true, result: "Claude AI usage limit reached for Opus. Resets 6pm"})); return; }
  if (/OTHERMODEL/.test(stdin)) { console.log(JSON.stringify({type: "result", is_error: false, result: "", structured_output: {notes}, usage, modelUsage: {"claude-haiku-9-9": {outputTokens: 300}}})); return; }
  if (/LIMIT/.test(stdin)) { console.log(JSON.stringify({type: "result", is_error: true, result: "Claude AI usage limit reached for Fable. Resets 5pm"})); process.exit(1); }
  if (/GARBAGE/.test(stdin) || (/ONCEBAD/.test(stdin) && n === 1)) { console.log(JSON.stringify({type: "result", is_error: false, result: "Here is a lovely bass line in A minor!", usage})); return; }
  if (/RESULTONLY/.test(stdin)) { console.log(JSON.stringify({type: "result", is_error: false, result: "Sure: " + JSON.stringify({notes}) + " enjoy", usage})); return; }
  console.log(JSON.stringify({type: "result", is_error: false, result: "", structured_output: {notes, key: "A minor", explanation: "a walking line"}, usage, modelUsage}));
});
