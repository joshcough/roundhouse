// bridge/pace.mjs — pace workers by the plan's weekly usage (story #191). Off by default, turned on per bridge in
// Settings > Tokens; stored by this bridge in <state>/pace.json as {on, used, resetAt, at} (and, after a
// reset partway through the week, restartedAt and restartedFrom) and nothing else.
// The usage reading is two numbers the user types in from Claude's own usage page: the percent of the weekly plan used
// so far and when it resets. No token, cookie or account secret is read or stored, and nothing is fetched: the only
// other input is the token report (bridge/tokens.mjs), counts from this Mac's own transcripts.
//
// The math (pacePlan), all of it in the week that ends at the reset:
//   used now   the reading, plus what this Mac spent since it: the report's cost per hour since the reading, turned into
//              percent at the rate the week so far went (the reading's percent over the cost from the week's start to
//              the reading). Without that rate (a reading under 1%, or nothing counted before it): the reading alone.
//   even pace  the share of the week gone by: 100% spread evenly over 7 days.
//   a reset    partway through the week (a free usage reset: the figure falls to about 0, the end stays; noticed by
//              plan-usage.mjs, from a typed reading here, or marked by hand): until the week ends, "the week" in all of
//              this is only the time from that reset to the end, and use from before the reset is never counted.
//   status     ahead (over pace: views/plan-usage.mjs paceTone, the rule that colours the board's number), behind (under
//              pace), on track (neither), spent (100% or more), stale (the reset has passed: a new reading is needed),
//              none (pacing on, no reading yet).
//   limit      remaining share over remaining days, against an even day's share (100/7), times the base limit (the
//              coordinator's `## Limits` workers, else 3), rounded, at least 1 and at most the base; 0 when spent. No
//              limit (null) when there is no usable reading: the base applies.
// Story #364: the reading can also come by itself, from Claude Code (bridge/plan-usage.mjs, `auto`): its seven-day
// window is the reading when it is newer than the typed one (same math, the token report moves it forward); the
// 5-hour window and a gateway's spend limit can lower the limit further (plan-usage.mjs usageLimit). Who turns pacing
// on: a `- pace by plan: on|off` line under `## Limits` in coordinator.md when there is one (`forced`), else the
// board's switch.
// Pure but for readPace / writePace (no clock: callers pass now).
import {paceWords, paceTone} from "../views/plan-usage.mjs"; // the pace's words and its one over / under rule (the board's too)
import fs from "node:fs";
import path from "node:path";
import {liveWindows, usageLimit, fellToStart, STILL_MS} from "./plan-usage.mjs";

export const PACE_FILE = "pace.json";
export const PACE_BODY_MAX = 1024;
export const WEEK_MS = 7 * 86400000;
export const HOUR_MS = 3600000;
const KEYS = ["on", "used", "resetAt", "at", "restartedAt", "restartedFrom"]; // everything the file may hold
const SAME_END_MS = 10 * 60000; // two ends this close are the same week's

const okUsed = v => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
const okTime = v => typeof v === "number" && Number.isFinite(v) && v > 0;

/** The file -> {on, reading: {used, resetAt, at} | null}. No file or a bad one: off, no reading. Never throws. */
export function readPace(stateDir) {
  let j; try { j = JSON.parse(fs.readFileSync(path.join(stateDir, PACE_FILE), "utf8")); } catch { return {on: false, reading: null}; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return {on: false, reading: null};
  const reading = okUsed(j.used) && okTime(j.resetAt) && okTime(j.at) ? {used: j.used, resetAt: j.resetAt, at: j.at, ...(okTime(j.restartedAt) && j.restartedAt < j.resetAt ? {restartedAt: j.restartedAt, restartedFrom: okUsed(j.restartedFrom) ? j.restartedFrom : 100} : {})} : null;
  return {on: j.on === true, reading};
}
export function writePace(stateDir, p) {
  fs.mkdirSync(stateDir, {recursive: true});
  const out = {on: !!p.on, ...(p.reading ? {used: p.reading.used, resetAt: p.reading.resetAt, at: p.reading.at, ...(p.reading.restartedAt ? {restartedAt: p.reading.restartedAt, restartedFrom: p.reading.restartedFrom} : {})} : {})};
  const file = path.join(stateDir, PACE_FILE), tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(out) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
}

/** "2026-12-20T14:00" (the board's date-and-time field, this Mac's time zone), an ISO time, or ms -> ms; NaN if none. */
export function resetTime(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  const s = String(v == null ? "" : v).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.test(s)) return NaN;
  return Date.parse(s); // without a zone: local time
}
/** ms -> "2026-12-20T14:00" in this Mac's time zone (fills the board's field with the reset already saved). */
export function localField(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * A change from the board: {on: bool} and/or a reading {used: 0..100, reset: time}. Answers {pace (the new state)} or
 * {error, status}. Any other key is refused: the file holds only the switch and the two numbers.
 */
export function paceChange(cur, body, now) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) return {error: "A change is {on} or a reading {used, reset}.", status: 400};
  for (const k of Object.keys(body)) if (!["on", "used", "reset"].includes(k)) return {error: "Pacing takes only on, used and reset (no account details): " + String(k).slice(0, 40), status: 400};
  const next = {on: cur.on, reading: cur.reading};
  if ("on" in body) { if (typeof body.on !== "boolean") return {error: "On must be true or false.", status: 400}; next.on = body.on; }
  if ("used" in body || "reset" in body) {
    if (!("used" in body) || !("reset" in body)) return {error: "A reading needs both the percent used and the reset time.", status: 400};
    const used = typeof body.used === "string" && body.used.trim() !== "" ? Number(body.used.trim().replace(/%$/, "")) : body.used;
    if (!okUsed(used)) return {error: "Used so far must be a number from 0 to 100.", status: 400};
    const resetAt = resetTime(body.reset);
    if (!Number.isFinite(resetAt)) return {error: "Resets must be a date and time.", status: 400};
    if (resetAt <= now) return {error: "That reset time has passed: enter the next one.", status: 400};
    if (resetAt > now + WEEK_MS + HOUR_MS) return {error: "That reset is more than a week away: a weekly plan resets within 7 days.", status: 400};
    const was = cur.reading && cur.reading.resetAt > now && Math.abs(cur.reading.resetAt - resetAt) <= SAME_END_MS ? cur.reading : null; // the same week's last reading
    const mark = !was ? {} : fellToStart(was.used, used) ? {restartedAt: now, restartedFrom: was.used} : was.restartedAt ? {restartedAt: was.restartedAt, restartedFrom: was.restartedFrom} : {};
    next.reading = {used: Math.round(used * 10) / 10, resetAt, at: now, ...mark};
  }
  return {pace: next};
}
/** "I reset it now" on a typed reading (no figure from Claude Code), and its undo. null: nothing to mark or take back. */
export function paceRestart(cur, on, now) {
  const r = cur.reading;
  if (!r || r.resetAt <= now || (!on && !r.restartedAt)) return null;
  return {on: cur.on, reading: on ? {used: 0, resetAt: r.resetAt, at: now, restartedAt: now, restartedFrom: r.used} : {used: r.restartedFrom, resetAt: r.resetAt, at: now}};
}

// The report's cost per hour ({at, tokens, usd}, bridge/tokens.mjs summarize byHour): what was spent in [from, to).
// An hour counts when it starts in the span (the hour holding `from` counts in full: "about").
function spent(byHour, from, to) {
  let tokens = 0, usd = 0;
  for (const h of byHour || []) if (h && h.at + HOUR_MS > from && h.at < to) { tokens += +h.tokens || 0; usd += +h.usd || 0; }
  return {tokens, usd};
}

/** The time the person must be done by, when it counts now: still ahead, before the week's end, and set in this same week
 *  (finish: {by, weekEnd}, bridge/pacing.mjs). null: the week's own end counts. */
export const finishEnd = (finish, resetAt, now) => finish && finish.by > now && finish.by < resetAt && Math.abs(finish.weekEnd - resetAt) <= SAME_END_MS ? finish.by : null;

/**
 * The pace now. pace: readPace's; report: the token report (or null); base: the worker limit without pacing; now: ms.
 * finish: {by, weekEnd} (or null): while it counts (finishEnd), "the week" ends then: even pace is 100% by that time, and
 * status, limit and words follow; `finishBy` is answered and endsAt is that time. weekEnd: the week's own end, always.
 * auto: bridge/plan-usage.mjs's reading (or null); forced: the coordinator.md line (true/false), null when it has none.
 * Answers {on, set (board|coordinator), source (typed|auto), status, limit, by (the window that lowered it), window
 * ({period, left, resetsAt} of `by`), base, at (now), line, facts[], reading (the typed one), usedNow, evenNow, since,
 * resetField, restartedAt and endsAt (after a reset partway: when, and the week's end)}: `limit` is what the queue uses (null: the base applies). `line` and `facts` are the words the board shows:
 * views/plan-usage.mjs paceWords makes them from the rest (the board does the same from what is served).
 */
export function pacePlan(args) {
  const out = paceNumbers(args);
  return Object.assign(out, paceWords(out));
}
function paceNumbers({pace, report = null, base = 3, now, auto = null, forced = null, finish = null}) {
  const typed = pace && pace.reading || null;
  const out = {on: forced == null ? !!(pace && pace.on) : !!forced, set: forced == null ? "board" : "coordinator", source: "typed", status: "off", limit: null, by: null, window: null, base, at: now, line: "", facts: [], reading: typed, usedNow: null, evenNow: null, since: null, resetField: typed ? localField(typed.resetAt) : ""};
  if (!out.on) return out;
  const live = liveWindows(auto, now), week = live.seven_day;
  const useAuto = week && (!typed || week.at >= typed.at || typed.resetAt <= now);
  const r = useAuto ? {used: week.used, resetAt: week.resetsAt, at: week.at, restartedAt: week.restartedAt} : typed;
  if (useAuto) out.source = "auto";
  const other = usageLimit(auto, base, now, ["five_hour", "spend_limit"]); // the 5-hour window, a spend limit: only ever lower it
  const setBy = () => { out.by = other.by; out.window = {...(live[other.by].period ? {period: live[other.by].period} : {}), left: other.left, resetsAt: live[other.by].resetsAt}; };
  if (!r || r.resetAt - now <= 0) {
    out.status = r ? "stale" : "none";
    if (other) { // no weekly figure, but a 5-hour window or a spend limit came: pace on that alone
      out.status = other.limit === 0 ? "spent" : "on track"; out.limit = other.limit; setBy();
      if (other.by === "spend_limit") out.source = "auto"; // a spend limit is the account's limit: no weekly form. Only a 5-hour window: the weekly form is still wanted
    }
    return out;
  }
  if (!useAuto) { out.reading = r; out.resetField = localField(r.resetAt); } // `reading` stays the typed one: the board's form shows it
  // Claude Code's figure already holds this Mac's use: no token-report projection on top. Read over 30 min ago, it is
  // paced as of its reading (time left from then), so the limit never rises while nothing new is read.
  const by = finishEnd(finish, r.resetAt, now), end = by || r.resetAt;
  out.weekEnd = r.resetAt; if (by) out.finishBy = by;
  const left = useAuto && now - r.at > STILL_MS ? end - r.at : end - now;
  // after a reset partway, the week is only what runs from it to the end (whichever feed noticed it)
  const twin = useAuto ? typed && {end: typed.resetAt, at: typed.restartedAt} : week && {end: week.resetsAt, at: week.restartedAt};
  const restarted = r.restartedAt || (twin && twin.at && Math.abs(twin.end - r.resetAt) <= SAME_END_MS ? twin.at : 0);
  const span = restarted ? Math.max(HOUR_MS, end - restarted) : WEEK_MS - (r.resetAt - end), spanStart = restarted ? Math.ceil(restarted / HOUR_MS) * HOUR_MS : r.resetAt - WEEK_MS; // the reset's own hour holds use from before it: left out
  if (restarted) { out.restartedAt = restarted; out.endsAt = end; }
  const byHour = !useAuto && report && Array.isArray(report.byHour) ? report.byHour : null;
  const since = byHour ? spent(byHour, restarted ? Math.max(r.at, spanStart) : r.at, now) : null;
  const before = byHour ? spent(byHour, spanStart, r.at - HOUR_MS + 1) : null;
  const rate = before && r.used >= 1 && before.usd > 0 ? r.used / before.usd : null; // percent per dollar of list price, this week so far
  const add = since && rate ? since.usd * rate : 0;
  const usedNow = Math.min(100, r.used + add);
  const evenNow = Math.min(100, Math.max(0, (1 - left / span) * 100));
  out.usedNow = usedNow; out.evenNow = evenNow; // unrounded: the words round them once (views/plan-usage.mjs paceWords); a figure rounded here first could read a point higher
  out.since = since ? {tokens: Math.round(since.tokens), usd: Math.round(since.usd * 100) / 100, pct: rate ? Math.round(add * 10) / 10 : null} : null;
  const remDays = left / 86400000, ratio = ((100 - usedNow) / remDays) / (100 / (span / 86400000));
  const {word} = paceTone({used: usedNow, gone: evenNow});
  out.status = usedNow >= 100 ? "spent" : word === "over pace" ? "ahead" : word === "under pace" ? "behind" : "on track";
  out.limit = out.status === "spent" ? 0 : Math.max(1, Math.min(base, Math.round(base * ratio)));
  if (other && other.limit < base && other.limit <= out.limit) { out.limit = other.limit; setBy(); } // it sets (or shares) the limit: say so
  return out;
}

/** The queue's limit: the base, or the paced limit when pacing is on with a usable reading. paced: pacing set it. */
export function pacedLimit(plan, base) {
  if (!plan || !plan.on || plan.limit == null) return {limit: base, paced: false};
  return {limit: Math.min(base, plan.limit), paced: true};
}
export const PACE_KEYS = KEYS;
