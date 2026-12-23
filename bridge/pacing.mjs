// bridge/pacing.mjs — the pacing rules (to-do #1952, msg #1891): how many workers may run when the week's plan use is on
// pace and when it is ahead of pace, and the weekly use at which no new work starts. Set from the usage chip's popover
// (the board's "Pacing" section), stored by this bridge in <state>/pacing.json as {onPace, ahead, pauseAt} and nothing
// else, and read by the queue (QUEUE READY, the Stop hook's WORK AVAILABLE) on every count: no restart.
// Until a value is saved, each is what the queue used before: the counts the coordinator.md `## Limits` `- workers: N`
// line (else QUEUE_LIMIT_DEFAULT), the pause its `- pause new work at: N%` line, else never (send-back on PR #498: a
// bridge that has not opted in, such as the work one, #2162, is never newly limited). Once saved, the file decides.
// Pure but for readPacing / writePacing.
import fs from "node:fs";
import path from "node:path";

export const PACING_FILE = "pacing.json";
export const PACING_BODY_MAX = 512;
export const PAUSE_DEFAULT = 95; // the board's suggestion only: unsaved and with no coordinator line, never
export const PAUSE_NEVER = 100; // 100: never paused by these rules (a used-up plan still stops work: pace.mjs "spent")
// Each value's range: workers from 1 (on pace) or 0 (ahead: 0 = no new workers while ahead), the pause in steps of 5.
export const PACING_RANGE = {onPace: [1, 9], ahead: [0, 9], pauseAt: [50, PAUSE_NEVER]};
const KEYS = Object.keys(PACING_RANGE);

const okInt = (k, v) => Number.isInteger(v) && v >= PACING_RANGE[k][0] && v <= PACING_RANGE[k][1];

/**
 * The rules now. base: the queue's count without them (coordinator.md, else the default); pause: coordinator.md's pause
 * line (null: never). Each value missing from the file falls back alone. Never throws.
 */
export function readPacing(stateDir, base = 1, pause = null) {
  const b = Math.max(1, Math.min(PACING_RANGE.onPace[1], Math.round(+base) || 1));
  const p = Number.isInteger(pause) && pause >= PACING_RANGE.pauseAt[0] && pause <= PAUSE_NEVER ? pause : PAUSE_NEVER;
  const def = {onPace: b, ahead: b, pauseAt: p, saved: false};
  let j; try { j = JSON.parse(fs.readFileSync(path.join(stateDir, PACING_FILE), "utf8")); } catch { return def; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return def;
  const onPace = okInt("onPace", j.onPace) ? j.onPace : def.onPace;
  const ahead = okInt("ahead", j.ahead) ? j.ahead : def.ahead;
  const pauseAt = okInt("pauseAt", j.pauseAt) ? j.pauseAt : def.pauseAt;
  return {onPace, ahead, pauseAt, saved: true};
}
export function writePacing(stateDir, r) {
  fs.mkdirSync(stateDir, {recursive: true});
  const out = {onPace: r.onPace, ahead: r.ahead, pauseAt: r.pauseAt};
  const file = path.join(stateDir, PACING_FILE), tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(out) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
}

/**
 * A change from the board: any of {onPace, ahead, pauseAt}, whole numbers in range. Answers {pacing} or {error, status}.
 * Each is its own: changing one never moves another (UI review: a silent second change confused).
 */
export function pacingChange(cur, body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) return {error: "A change is any of onPace, ahead, pauseAt.", status: 400};
  for (const k of Object.keys(body)) if (!KEYS.includes(k)) return {error: "Pacing takes only onPace, ahead and pauseAt: " + String(k).slice(0, 40), status: 400};
  for (const k of Object.keys(body)) if (!okInt(k, body[k])) return {error: `${k} must be a whole number from ${PACING_RANGE[k][0]} to ${PACING_RANGE[k][1]}.`, status: 400};
  const next = {onPace: cur.onPace, ahead: cur.ahead, pauseAt: cur.pauseAt};
  Object.assign(next, body);
  return {pacing: next};
}

/**
 * The count the rules allow now. week: {status, usedNow} from pace.mjs pacePlan (the week's reading; usedNow null when
 * there is none). Answers {limit, rule}: rule "paused" (weekly use at or over pauseAt), "ahead" (ahead of pace) or
 * "on pace" (on pace, behind, or no weekly reading).
 */
export function pacingLimit(rules, week) {
  const used = week && typeof week.usedNow === "number" ? week.usedNow : null;
  if (used != null && rules.pauseAt < PAUSE_NEVER && used >= rules.pauseAt) return {limit: 0, rule: "paused"};
  if (week && week.status === "ahead") return {limit: rules.ahead, rule: "ahead"};
  return {limit: rules.onPace, rule: "on pace"};
}
