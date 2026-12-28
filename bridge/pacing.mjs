// bridge/pacing.mjs — the pacing rules (to-do #1952, msg #1891; story #505, msg #2231): how many workers may start, set
// from the usage chip's popover (the board's "Pacing" section), stored by this bridge in <state>/pacing.json and read by
// the queue (QUEUE READY, the Stop hook's WORK AVAILABLE, the work order) on every count: no restart.
// Three modes (story #505):
//   auto    (the default) the count follows the week: autoCount, from the share of the week used against the share of
//           the week gone, between 1 and `max`.
//   manual  PR #498's fixed counts: `onPace` while the week keeps to time, `ahead` while it is used too fast.
//   pin     `pin.count` until `pin.until` (ms), then auto again by itself.
// In every mode no new work starts at `pauseAt` % of the week (100 = never).
// A bridge that has not opted in (no pacing.json and no `- pause new work at:` line in coordinator.md, such as the work
// bridge, #2162) is "off": never limited, the coordinator's count as before. A saved file, or the coordinator's pause
// line, opts in; a PR #498 file (no `mode`) reads as auto, with `max` the coordinator's `workers` line until he sets one.
// finishBy (ms, optional; to-do #3388): "I must be done by then", before the week's own end. While it counts, the week's
// pace runs to it instead (pace.mjs pacePlan: even pace is 100% by then, whatever pauseAt is). finishWeek: the week's end
// when it was set; past its time, or in another week, the bridge drops both by itself (finishOver).
// Pure but for readPacing / writePacing.
import fs from "node:fs";
import path from "node:path";

export const PACING_FILE = "pacing.json";
export const PACING_BODY_MAX = 512;
export const PAUSE_DEFAULT = 95; // the board's suggestion only: unsaved and with no coordinator line, never
export const PAUSE_NEVER = 100; // 100: never paused by these rules (a used-up plan still stops work: pace.mjs "spent")
export const PACING_MODES = ["auto", "manual", "pin"]; // what may be saved; "off" is only ever the unsaved state
export const PIN_MAX_MS = 7 * 86400000; // a pin lasts at most a week (the plan's own window)
// Auto's hysteresis: the count moves off the last one only when the unrounded count is this far past the halfway point
// (a worker's 0.5), so a week sitting on a boundary does not flap 1-2-1 between checks.
export const AUTO_HYSTERESIS = 0.15;
// Each value's range: workers from 1 (on pace) or 0 (ahead: 0 = no new workers while ahead; a pin: 0 = none until then),
// the pause any whole percent from 50 (the board's buttons pick which ones: PlanPopover pauseStep).
export const PACING_RANGE = {onPace: [1, 9], ahead: [0, 9], pauseAt: [50, PAUSE_NEVER], max: [1, 9], pinCount: [0, 9]};
const NUM_KEYS = ["max", "onPace", "ahead", "pauseAt"];
const KEYS = ["mode", ...NUM_KEYS, "pin", "finishBy"];
const SAME_WEEK_MS = 10 * 60000; // two week ends this close are the same week's (the end jitters a little)

const okInt = (k, v) => Number.isInteger(v) && v >= PACING_RANGE[k][0] && v <= PACING_RANGE[k][1];
const okTime = v => typeof v === "number" && Number.isFinite(v) && v > 0;
const finishOf = r => okTime(r.finishBy) && okTime(r.finishWeek) && r.finishBy < r.finishWeek ? {finishBy: r.finishBy, finishWeek: r.finishWeek} : {};
/** Is the saved finish time over: its time came, or the week is another one (weekEnd: the end now, null when not known)? */
export const finishOver = (r, weekEnd, now) => !!r.finishBy && (r.finishBy <= now || (weekEnd != null && Math.abs(weekEnd - r.finishWeek) > SAME_WEEK_MS));
const okPin = p => !!p && typeof p === "object" && okInt("pinCount", p.count) && typeof p.until === "number" && Number.isFinite(p.until) && p.until > 0;

/**
 * The rules now. base: the queue's count without them (coordinator.md's workers line, else the default); pause:
 * coordinator.md's pause line (null: never). Each value missing from the file falls back alone. Never throws.
 * → {mode (off|auto|manual|pin, as saved), max, onPace, ahead, pauseAt, pin ({count, until} | null), saved}
 */
export function readPacing(stateDir, base = 1, pause = null) {
  const b = Math.max(1, Math.min(PACING_RANGE.onPace[1], Math.round(+base) || 1));
  const p = Number.isInteger(pause) && pause >= PACING_RANGE.pauseAt[0] && pause <= PAUSE_NEVER ? pause : PAUSE_NEVER;
  const def = {mode: p < PAUSE_NEVER ? "auto" : "off", max: b, onPace: b, ahead: b, pauseAt: p, pin: null, saved: false};
  let j; try { j = JSON.parse(fs.readFileSync(path.join(stateDir, PACING_FILE), "utf8")); } catch { return def; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return def;
  const pin = okPin(j.pin) ? {count: j.pin.count, until: j.pin.until} : null;
  let mode = PACING_MODES.includes(j.mode) ? j.mode : "auto";
  if (mode === "pin" && !pin) mode = "auto";
  const pick = k => okInt(k, j[k]) ? j[k] : def[k];
  return {mode, max: pick("max"), onPace: pick("onPace"), ahead: pick("ahead"), pauseAt: pick("pauseAt"), pin: mode === "pin" ? pin : null, saved: true, ...finishOf(j)};
}
export function writePacing(stateDir, r) {
  fs.mkdirSync(stateDir, {recursive: true});
  const out = {mode: PACING_MODES.includes(r.mode) ? r.mode : "auto", max: r.max, onPace: r.onPace, ahead: r.ahead, pauseAt: r.pauseAt, ...(r.mode === "pin" && r.pin ? {pin: {count: r.pin.count, until: r.pin.until}} : {}), ...finishOf(r)};
  const file = path.join(stateDir, PACING_FILE), tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(out) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
}

/**
 * A change from the board: any of {mode ("auto" | "manual"), max, onPace, ahead, pauseAt} and {pin: {count, until}}
 * (a pin sets mode pin; mode auto or manual ends one). Answers {pacing} or {error, status}. Each is its own: changing
 * one value never moves another (UI review on #498: a silent second change confused). An "off" bridge needs a mode
 * first: a count alone would opt it in without saying so. {finishBy: ms} (before weekEnd, the week's own end) or
 * {finishBy: null}: the week's end counts again.
 */
export function pacingChange(cur, body, now = Date.now(), weekEnd = null) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) return {error: "A change is any of mode, max, onPace, ahead, pauseAt, pin, finishBy.", status: 400};
  for (const k of Object.keys(body)) if (!KEYS.includes(k)) return {error: "Pacing takes only mode, max, onPace, ahead, pauseAt, pin and finishBy: " + String(k).slice(0, 40), status: 400};
  for (const k of NUM_KEYS) if (k in body && !okInt(k, body[k])) return {error: `${k} must be a whole number from ${PACING_RANGE[k][0]} to ${PACING_RANGE[k][1]}.`, status: 400};
  if ("mode" in body && !["auto", "manual"].includes(body.mode)) return {error: "Mode is auto or manual (a pin is set with pin).", status: 400};
  if ("mode" in body && "pin" in body) return {error: "Send a mode or a pin, not both.", status: 400};
  if ("pin" in body) {
    const p = body.pin;
    if (!p || typeof p !== "object" || !okInt("pinCount", p.count)) return {error: `A pin's count must be a whole number from 0 to ${PACING_RANGE.pinCount[1]}.`, status: 400};
    if (typeof p.until !== "number" || !Number.isFinite(p.until) || p.until <= now) return {error: "A pin needs a time still ahead.", status: 400};
    if (p.until > now + PIN_MAX_MS) return {error: "A pin lasts at most a week.", status: 400};
  }
  if ("finishBy" in body && body.finishBy !== null) {
    if (!okTime(body.finishBy)) return {error: "A finish time is a time, or null for the week's end.", status: 400};
    if (weekEnd == null) return {error: "There is no weekly figure yet, so no week to finish.", status: 409};
    if (body.finishBy <= now) return {error: "That time has passed: pick one still ahead.", status: 400};
    if (body.finishBy >= weekEnd) return {error: "Pick a time before the week ends.", status: 400};
  }
  if (cur.mode === "off" && !("mode" in body) && !("pin" in body)) return {error: "Pick Auto or Manual first: this bridge is not paced yet.", status: 400};
  const next = {mode: cur.mode === "off" ? "auto" : cur.mode, max: cur.max, onPace: cur.onPace, ahead: cur.ahead, pauseAt: cur.pauseAt, pin: cur.pin || null, ...finishOf(cur)};
  for (const k of NUM_KEYS) if (k in body) next[k] = body[k];
  if ("mode" in body) { next.mode = body.mode; next.pin = null; }
  if ("pin" in body) { next.mode = "pin"; next.pin = {count: body.pin.count, until: body.pin.until}; }
  if ("finishBy" in body) {
    delete next.finishBy; delete next.finishWeek;
    if (body.finishBy !== null) Object.assign(next, {finishBy: body.finishBy, finishWeek: weekEnd});
  }
  return {pacing: next};
}

/**
 * Auto's count. max: the most workers; usedNow / evenNow: percent of the week used and percent of its time gone
 * (pace.mjs pacePlan), usedNow null when there is no reading; prev: the last count auto gave (hysteresis), or null.
 * headroom = (share of the week left to spend / share of its time left) / 2, from 0 to 1: under pace it rises to 1
 * (max), on pace it is 1/2 (about half of max), over pace it falls toward 0. count = round(max × headroom), at least 1
 * and at most max: Auto alone never stops work (#1967, never idle); the pause % and a used-up week (0) do.
 * After a reset partway through the week both figures count from that reset to the week's end (pace.mjs), so a fresh
 * reset starts as a fresh week does: on pace, about half of max.
 * → {count, raw (max × headroom, unrounded; null without a reading), headroom}
 */
export function autoCount({max, usedNow = null, evenNow = null, prev = null}) {
  const m = Math.max(1, Math.round(+max) || 1);
  if (typeof usedNow !== "number" || !Number.isFinite(usedNow)) return {count: m, raw: null, headroom: null};
  if (usedNow >= 100) return {count: 0, raw: 0, headroom: 0};
  const gone = typeof evenNow === "number" && Number.isFinite(evenNow) ? Math.max(0, Math.min(100, evenNow)) : 0;
  const timeLeft = 1 - gone / 100, spendLeft = 1 - Math.max(0, usedNow) / 100;
  const headroom = timeLeft <= 0.001 ? 1 : Math.max(0, Math.min(1, spendLeft / timeLeft / 2)); // the week's last minutes: spend what is left
  const raw = m * headroom;
  let count = Math.max(1, Math.min(m, Math.round(raw)));
  if (Number.isInteger(prev) && prev >= 1 && prev <= m && prev !== count && Math.abs(raw - prev) < 0.5 + AUTO_HYSTERESIS) count = prev;
  return {count, raw, headroom};
}

/** Do two rule sets differ in what sets the worker count (not the pause)? */
export const countChanged = (a, b) => ["mode", "max", "onPace", "ahead"].some(k => a[k] !== b[k]) || (a.pin ? a.pin.count : null) !== (b.pin ? b.pin.count : null);
/**
 * The line that wakes the coordinator when the person changes the worker numbers on the board: the count in force before
 * and after, how many run, how many to start. from === to: the setting moved but the pace holds the count where it was
 * (most: Auto's most workers, said then).
 */
export function workersLine({from, to, running, most = null}) {
  const act = running < to ? `start ${to - running} now` : running === to || to <= 0 ? "start none" : `start none until ${to} run`;
  return `Workers changed on the board: ${from === to ? `still ${to} for now${most ? ` (at most ${most})` : ""}` : `${from} to ${to}`}. ${running} running: ${act}.`;
}

/**
 * The count the rules allow now. week: {status, usedNow, evenNow} from pace.mjs pacePlan (usedNow null when there is no
 * reading); opts: {now (ms), prev (auto's last count)}. Answers {limit, rule, mode, raw?, until?}: mode the one in force
 * (an expired pin is auto); rule "paused" (weekly use at or over pauseAt, any mode), "off" (not opted in), "pin",
 * "auto", "ahead" or "on pace" (manual).
 */
export function pacingLimit(rules, week, {now = Date.now(), prev = null} = {}) {
  const used = week && typeof week.usedNow === "number" ? week.usedNow : null;
  const mode = rules.mode === "pin" && !(rules.pin && rules.pin.until > now) ? "auto" : (rules.mode || "manual");
  if (used != null && rules.pauseAt < PAUSE_NEVER && used >= rules.pauseAt) return {limit: 0, rule: "paused", mode};
  if (mode === "off") return {limit: rules.onPace, rule: "off", mode};
  if (mode === "pin") return {limit: rules.pin.count, rule: "pin", mode, until: rules.pin.until};
  if (mode === "auto") {
    const a = autoCount({max: rules.max, usedNow: used, evenNow: week ? week.evenNow : null, prev});
    return {limit: a.count, rule: "auto", mode, raw: a.raw};
  }
  if (week && week.status === "ahead") return {limit: rules.ahead, rule: "ahead", mode};
  return {limit: rules.onPace, rule: "on pace", mode};
}
