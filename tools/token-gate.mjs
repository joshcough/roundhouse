// tools/token-gate.mjs — the token switches at the spawn (story #194, bridge/token-switches.mjs). tools/bridge-hook.mjs
// asks it on every Agent/Task call (PreToolUse); it reads the bridge's switches file itself, so a bridge that is down
// never blocks a spawn, and a switch changed on the board applies to the next spawn with no restart.
//   tokenGate({switches, input, parent, rounds}) -> {deny: <reason>} | {allow: true, review: <kind> | ""}
//     switches: tokenSwitchValues(...); input: the Agent call's tool_input; parent: the spawning agent's id ("" for the
//     main session); rounds: readRounds(state, parent), that worker's review rounds so far
// One classifier (tools/helper-kind.mjs) for this and the token report, so "a UI review" means the same in both.
//
// Review rounds (reviewRounds): counted per worker and kind of review. Several reviewers started together (a review
// loop's finders, its triage) are ONE round; a new round opens only when the worker has edited a file since its last
// review of that kind. A spawn by the main session is never limited (one session reviews many jobs).
// <state>/review-rounds/<worker id>.json: {<kind>: {round, edited}}, one file per worker so parallel hooks never race.
import fs from "node:fs";
import path from "node:path";
import {helperKind, isFableModel} from "./helper-kind.mjs";

const WHERE = "Turn it back on in Settings > Tokens on the board.";
const ID = /^[\w.:-]{1,64}$/;

// The round this spawn would be in: 1 for the first review of its kind, the same round while the worker has not edited
// since, the next once it has; at least the round its description names ("round 2").
export function roundFor(rounds, kind, named = 1) {
  const r = rounds && rounds[kind];
  const n = !r ? 1 : r.edited ? r.round + 1 : r.round;
  return Math.max(n, named);
}

export function tokenGate({switches = {}, input = {}, parent = "", rounds = {}} = {}) {
  const k = helperKind({description: input.description, agentType: input.subagent_type, prompt: input.prompt});
  if (k.role === "reviewer") {
    if (k.review === "plan" && switches.planReview === false) return {deny: `Refused: plan reviews are off on this bridge (token switch "Plan review"). Build from the plan as it is and say in your report that it was not reviewed. ${WHERE}`};
    if (k.review === "ui" && switches.uiReview === false) return {deny: `Refused: UI reviews are off on this bridge (token switch "UI review"). Finish without it and say in your report that the screen was not reviewed. ${WHERE}`};
    if (switches.fableReviewers === false) {
      const m = String(input.model || "");
      if (isFableModel(m) || !m || input.subagent_type === "fork") return {deny: `Refused: Fable reviewers are off on this bridge (token switch "Fable for reviewers"). Spawn the reviewer again with model "opus" named (a reviewer with no model, or a fork, runs on your own model, which may be Fable). ${WHERE}`};
    }
    const max = Number.isInteger(switches.reviewRounds) ? switches.reviewRounds : 0;
    if (max > 0 && parent) {
      const round = roundFor(rounds, k.review, k.round);
      if (round > max) return {deny: `Refused: this would be ${k.review} review round ${round}; this bridge allows ${max} (token switch "Review rounds per job"). Do not review again: fix what the last review found if it is clear, then finish and list in your report what was left unreviewed. ${WHERE}`};
    }
    return {allow: true, review: parent ? k.review : ""};
  }
  if (parent && switches.extraHelpers === false) return {deny: `Refused: workers may not start helpers on this bridge (token switch "Workers may start helpers"); only reviewers. Do this part yourself. ${WHERE}`};
  return {allow: true, review: ""};
}

const fileOf = (stateDir, parent) => ID.test(parent) ? path.join(stateDir, "review-rounds", parent + ".json") : "";
export function readRounds(stateDir, parent) {
  const f = fileOf(stateDir, parent); if (!f) return {};
  try { const j = JSON.parse(fs.readFileSync(f, "utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : {}; } catch { return {}; }
}
function writeRounds(stateDir, parent, j) {
  const f = fileOf(stateDir, parent); if (!f) return;
  try { fs.mkdirSync(path.dirname(f), {recursive: true}); const tmp = f + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(j), {mode: 0o600}); fs.renameSync(tmp, f); } catch {}
}
// After a review spawn is let through (every other refusal passed): the worker's round of that kind.
export function noteReview(stateDir, parent, kind, named = 1) {
  if (!parent || !kind) return;
  const j = readRounds(stateDir, parent);
  j[kind] = {round: roundFor(j, kind, named), edited: false, at: Date.now()};
  writeRounds(stateDir, parent, j);
}
// A worker that has had a review edited a file: its next review of any kind is a new round.
export function noteEdit(stateDir, parent) {
  const f = fileOf(stateDir, parent); if (!f || !fs.existsSync(f)) return;
  const j = readRounds(stateDir, parent);
  let changed = false;
  for (const v of Object.values(j)) if (v && typeof v === "object" && !v.edited) { v.edited = true; changed = true; }
  if (changed) writeRounds(stateDir, parent, j);
}
