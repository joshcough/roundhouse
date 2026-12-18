// tools/token-gate.mjs — the token switches at the spawn (story #194, bridge/token-switches.mjs). tools/bridge-hook.mjs
// asks it on every Agent/Task call (PreToolUse); it reads the bridge's switches file itself, so a bridge that is down
// never blocks a spawn, and a switch changed on the board applies to the next spawn with no restart.
//   tokenGate({switches, input, parent, rounds}) -> {deny: <reason>} | {allow: true, review: <kind> | ""}
//     switches: tokenSwitchValues(...); input: the Agent call's tool_input; parent: the spawning agent's id ("" for the
//     main session); rounds: readRounds(state, parent), that worker's review rounds so far; live: liveHelpers(state,
//     parent, ...), the helpers that worker has running now; running: runningAgents(state, ...), every agent running on
//     this bridge; maxRunning: hook.json `maxRunning` (the machine-wide cap, below)
// One classifier (tools/helper-kind.mjs) for this and the token report, so "a UI review" means the same in both.
//
// Review rounds (reviewRounds): counted per worker and kind of review. Several reviewers started together (a review
// loop's finders, its triage) are ONE round; a new round opens only when the worker has edited a file since its last
// review of that kind. A spawn by the main session is never limited (one session reviews many jobs).
// <state>/review-rounds/<worker id>.json: {<kind>: {round, edited}}, one file per worker so parallel hooks never race.
//
// One helper at a time (to-do #997): a worker (any spawn with a parent) that has a helper of its own still running is
// refused its next spawn, reviewers included, with what to do instead. "Workers may start helpers" off: no helpers but
// reviewers; on: at most one at a time. The main session is never limited here. Running = the bridge's agents.json rows
// whose parent is that worker and whose state is not finished, plus the hook's own claims (<state>/helper-claims/<worker
// id>/<tool use id>, made under a lock as a spawn is let through, counted for HELPER_CLAIM_MS or until the bridge has the
// row), so two spawns in one message, whose hooks run side by side before either row exists, cannot both pass.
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

export function tokenGate(o = {}) {
  const r = switchGate(o), live = Array.isArray(o.live) ? o.live : [];
  if (r.allow && o.parent && live.length) return {deny: oneHelperText(live[0])};
  const max = maxRunningOf(o.maxRunning), running = Array.isArray(o.running) ? o.running.length : 0;
  if (r.allow && max > 0 && running >= max) return {deny: capText(running, max)};
  return r;
}
// The machine-wide cap (to-do #1476): at most maxRunning agents (workers and their helpers, foreground or background)
// running at once on this bridge, counted from the rows it shows as running (runningAgents). hook.json `maxRunning`: a
// whole number, 0 = no cap; anything else = MAX_RUNNING_DEFAULT. The main session's spawns count too: it is the same machine.
export const MAX_RUNNING_DEFAULT = 8;
export const maxRunningOf = v => Number.isInteger(v) && v >= 0 ? v : MAX_RUNNING_DEFAULT;
export const capText = (n, max) => `Refused: ${n} agents are running on this machine and the limit is ${max} at once. Wait for one to finish (its report comes back), or do this step yourself instead of starting a helper.`;
export const oneHelperText = h => `Refused: you already have a helper running (${h && h.label ? JSON.stringify(String(h.label).slice(0, 60)) : "started a moment ago"}). A worker runs one helper at a time. Wait for that helper to finish (its report comes back to you), or do this step yourself.`;
function switchGate({switches = {}, input = {}, parent = "", rounds = {}} = {}) {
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

// ---- one helper at a time (to-do #997)
export const HELPER_CLAIM_MS = 2 * 60 * 1000;
const FINISHED = new Set(["done", "failed", "stopped"]); // bridge/agents.mjs AGENT_FINISHED_STATES (not imported: the hook stays light)
const claimDir = (stateDir, parent) => ID.test(parent) ? path.join(stateDir, "helper-claims", parent) : "";
function agentRows(stateDir) {
  try { const j = JSON.parse(fs.readFileSync(path.join(stateDir, "agents.json"), "utf8")); return [...(Array.isArray(j.agents) ? j.agents : []), ...(Array.isArray(j.young) ? j.young : [])].filter(a => a && typeof a === "object" && !a.task); } catch { return []; }
}
// The helpers this worker has running: [{id, label}]. except: the spawn being asked about (its own claim or row never
// counts). Never throws; a missing or broken agents.json leaves only the claims.
export function liveHelpers(stateDir, parent, {except = "", now = Date.now()} = {}) {
  if (!parent || !ID.test(parent)) return [];
  const rows = agentRows(stateDir), known = new Set(rows.map(a => a.toolUseId).filter(Boolean)), out = [];
  for (const a of rows) if (a.parent === parent && !FINISHED.has(a.state) && a.toolUseId !== except && a.id !== except) out.push({id: String(a.id), label: String(a.label || "")});
  for (const n of freshClaims(claimDir(stateDir, parent), {except, now})) if (!known.has(n)) out.push({id: n, label: ""});
  return out;
}
// ---- the machine-wide cap (to-do #1476): every agent row the bridge shows as running (state running or waiting; not
// queued, paused, finished, nor a background job), anyone's, plus the hook's own spawn claims (<state>/spawn-claims/<tool
// use id>) the bridge has no row for yet. Same claim rules as above, so side-by-side spawns cannot all pass.
const RUNNING = new Set(["running", "waiting"]);
const spawnClaimDir = stateDir => path.join(stateDir, "spawn-claims");
export function runningAgents(stateDir, {except = "", now = Date.now()} = {}) {
  const rows = agentRows(stateDir), known = new Set(rows.map(a => a.toolUseId).filter(Boolean)), out = [];
  for (const a of rows) if (RUNNING.has(a.state) && a.toolUseId !== except && a.id !== except) out.push({id: String(a.id), label: String(a.label || "")});
  return [...out, ...freshClaims(spawnClaimDir(stateDir), {except, now}).filter(n => !known.has(n)).map(id => ({id, label: ""}))];
}
function freshClaims(dir, {except, now}) {
  let names = []; try { names = fs.readdirSync(dir); } catch {}
  const out = [];
  for (const n of names) {
    if (n === except || n.endsWith(".tmp")) continue;
    let at = 0; try { at = fs.statSync(path.join(dir, n)).mtimeMs; } catch { continue; }
    if (now - at > HELPER_CLAIM_MS) { try { fs.unlinkSync(path.join(dir, n)); } catch {} continue; }
    out.push(n);
  }
  return out;
}
export const withSpawnLock = (stateDir, fn) => withLock(spawnClaimDir(stateDir) + ".lock", fn);
export function claimSpawn(stateDir, toolUseId) {
  if (!ID.test(String(toolUseId || ""))) return;
  const dir = spawnClaimDir(stateDir);
  try { fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(path.join(dir, toolUseId), String(Date.now()), {mode: 0o600}); } catch {}
}

// Runs fn() under this worker's lock (a directory: mkdir is atomic), so a check and its claim are one step. A lock left by
// a killed hook is taken over after 5 s; no lock within ~1.5 s: fn runs anyway (never a hang, never a crash).
export function withHelperLock(stateDir, parent, fn) {
  const dir = claimDir(stateDir, parent);
  return dir ? withLock(dir + ".lock", fn) : fn();
}
function withLock(lock, fn) {
  const end = Date.now() + 1500;
  let held = false;
  try { fs.mkdirSync(path.dirname(lock), {recursive: true}); } catch {}
  while (!held) {
    try { fs.mkdirSync(lock); held = true; } catch (err) {
      if (!err || err.code !== "EEXIST") break;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) { fs.rmdirSync(lock); continue; } } catch { continue; }
      if (Date.now() > end) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try { return fn(); } finally { if (held) try { fs.rmdirSync(lock); } catch {} }
}
// A spawn let through: its claim, until the bridge's row for it takes over (or HELPER_CLAIM_MS).
export function claimHelper(stateDir, parent, toolUseId) {
  const dir = claimDir(stateDir, parent);
  if (!dir || !ID.test(String(toolUseId || ""))) return;
  try { fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(path.join(dir, toolUseId), String(Date.now()), {mode: 0o600}); } catch {}
}
