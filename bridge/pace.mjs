// bridge/pace.mjs — pace workers by the plan's weekly usage (story #191). Off by default, turned on per bridge in
// Settings > Tokens; stored by this bridge in <state>/pace.json as {on, used, resetAt, at} and nothing else.
// The usage reading is two numbers the user types in from Claude's own usage page: the percent of the weekly plan used
// so far and when it resets. No token, cookie or account secret is read or stored, and nothing is fetched: the only
// other input is the token report (bridge/tokens.mjs), counts from this Mac's own transcripts.
//
// The math (pacePlan), all of it in the week that ends at the reset:
//   used now   the reading, plus what this Mac spent since it: the report's cost per hour since the reading, turned into
//              percent at the rate the week so far went (the reading's percent over the cost from the week's start to
//              the reading). Without that rate (a reading under 1%, or nothing counted before it): the reading alone.
//   even pace  the share of the week gone by: 100% spread evenly over 7 days.
//   status     ahead (used more than the even pace by over PACE_SLACK points), behind (less by over PACE_SLACK),
//              on track (within it), spent (100% or more), stale (the reset has passed: a new reading is needed),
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
import fs from "node:fs";
import path from "node:path";
import {liveWindows, usageLimit, windowLabel, STILL_MS} from "./plan-usage.mjs";

export const PACE_FILE = "pace.json";
export const PACE_BODY_MAX = 1024;
export const WEEK_MS = 7 * 86400000;
export const HOUR_MS = 3600000;
export const PACE_SLACK = 5; // percentage points either side of the even pace that still count as on track
const KEYS = ["on", "used", "resetAt", "at"]; // everything the file may hold

const okUsed = v => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
const okTime = v => typeof v === "number" && Number.isFinite(v) && v > 0;

/** The file -> {on, reading: {used, resetAt, at} | null}. No file or a bad one: off, no reading. Never throws. */
export function readPace(stateDir) {
  let j; try { j = JSON.parse(fs.readFileSync(path.join(stateDir, PACE_FILE), "utf8")); } catch { return {on: false, reading: null}; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return {on: false, reading: null};
  const reading = okUsed(j.used) && okTime(j.resetAt) && okTime(j.at) ? {used: j.used, resetAt: j.resetAt, at: j.at} : null;
  return {on: j.on === true, reading};
}
export function writePace(stateDir, p) {
  fs.mkdirSync(stateDir, {recursive: true});
  const out = {on: !!p.on, ...(p.reading ? {used: p.reading.used, resetAt: p.reading.resetAt, at: p.reading.at} : {})};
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
    next.reading = {used: Math.round(used * 10) / 10, resetAt, at: now};
  }
  return {pace: next};
}

// The report's cost per hour ({at, tokens, usd}, bridge/tokens.mjs summarize byHour): what was spent in [from, to).
// An hour counts when it starts in the span (the hour holding `from` counts in full: "about").
function spent(byHour, from, to) {
  let tokens = 0, usd = 0;
  for (const h of byHour || []) if (h && h.at + HOUR_MS > from && h.at < to) { tokens += +h.tokens || 0; usd += +h.usd || 0; }
  return {tokens, usd};
}

const pct1 = n => Math.round(n);
const daysText = ms => { const h = Math.max(0, Math.round(ms / HOUR_MS)); return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d ${h % 24} h`; };
// the board's own way to say a span (Utils.Time.span), so the two cards read the same: "42m", "1h 05m", "3d"
const spanText = ms => { const m = Math.floor(Math.max(0, ms) / 60000); return m < 1 ? "under 1m" : m < 60 ? m + "m" : m < 48 * 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : Math.floor(m / 1440) + "d"; };
const workers = n => `${n} worker${n === 1 ? "" : "s"}`;

/**
 * The pace now. pace: readPace's; report: the token report (or null); base: the worker limit without pacing; now: ms.
 * auto: bridge/plan-usage.mjs's reading (or null); forced: the coordinator.md line (true/false), null when it has none.
 * Answers {on, set (board|coordinator), source (typed|auto), status, limit, by (the window that lowered it), base, line,
 * facts[], reading (the typed one), usedNow, evenNow, since, resetField}: `limit` is what the queue uses (null: the
 * base applies), `line` the one sentence the board and the queue show.
 */
export function pacePlan({pace, report = null, base = 3, now, auto = null, forced = null}) {
  const typed = pace && pace.reading || null;
  const out = {on: forced == null ? !!(pace && pace.on) : !!forced, set: forced == null ? "board" : "coordinator", source: "typed", status: "off", limit: null, by: null, base, line: "", facts: [], reading: typed, usedNow: null, evenNow: null, since: null, resetField: typed ? localField(typed.resetAt) : ""};
  if (!out.on) { out.line = `Pacing is off: up to ${workers(base)} at once.`; return out; }
  const live = liveWindows(auto, now), week = live.seven_day;
  const useAuto = week && (!typed || week.at >= typed.at || typed.resetAt <= now);
  const r = useAuto ? {used: week.used, resetAt: week.resetsAt, at: week.at} : typed;
  if (useAuto) out.source = "auto";
  const other = usageLimit(auto, base, now, ["five_hour", "spend_limit"]); // the 5-hour window, a spend limit: only ever lower it
  const lower = () => {
    if (!other || other.limit >= base || (out.limit != null && other.limit > out.limit)) return; // it sets (or shares) the limit: say so
    out.limit = other.limit; out.by = other.by;
    const w = live[other.by], name = windowLabel(other.by).toLowerCase();
    out.line += ` The ${name} limit has ${pct1(other.left)}% left (resets in ${spanText(w.resetsAt - now)}): ${other.limit === 0 ? "no new workers until then" : workers(other.limit) + " at once"}.`;
  };
  const autoFact = () => out.facts.push("From Claude Code's own figures: see Plan usage above.");
  if (!r || r.resetAt - now <= 0) {
    out.status = r ? "stale" : "none";
    if (other) { // no weekly figure, but a 5-hour window or a spend limit came: pace on that alone
      const w = live[other.by];
      out.status = other.limit === 0 ? "spent" : "on track"; out.limit = other.limit; out.by = other.by;
      if (other.by === "spend_limit") out.source = "auto"; // a spend limit is the account's limit: no weekly form. Only a 5-hour window: the weekly form is still wanted
      out.line = `${windowLabel(other.by)}: ${pct1(other.left)}% left, resets in ${spanText(w.resetsAt - now)}. Limit now: ${other.limit === 0 ? "no new workers until the reset" : workers(other.limit) + " at once"}${other.limit === base || other.limit === 0 ? "" : ` (normally ${base})`}.`;
      autoFact(); return out;
    }
    out.line = r ? `The reset has passed: enter this week's reading. Until then: up to ${workers(base)} at once.` : `Enter how much of your weekly plan is used and when it resets. Until then: up to ${workers(base)} at once.`;
    return out;
  }
  if (!useAuto) { out.reading = r; out.resetField = localField(r.resetAt); } // `reading` stays the typed one: the board's form shows it
  // Claude Code's figure already holds this Mac's use: no token-report projection on top. Read over 30 min ago, it is
  // paced as of its reading (time left from then), so the limit never rises while nothing new is read.
  const left = useAuto && now - r.at > STILL_MS ? r.resetAt - r.at : r.resetAt - now;
  const byHour = !useAuto && report && Array.isArray(report.byHour) ? report.byHour : null;
  const since = byHour ? spent(byHour, r.at, now) : null;
  const before = byHour ? spent(byHour, r.resetAt - WEEK_MS, r.at - HOUR_MS + 1) : null;
  const rate = before && r.used >= 1 && before.usd > 0 ? r.used / before.usd : null; // percent per dollar of list price, this week so far
  const add = since && rate ? since.usd * rate : 0;
  const usedNow = Math.min(100, r.used + add);
  const evenNow = Math.min(100, Math.max(0, (1 - left / WEEK_MS) * 100));
  out.usedNow = Math.round(usedNow * 10) / 10; out.evenNow = Math.round(evenNow * 10) / 10;
  out.since = since ? {tokens: Math.round(since.tokens), usd: Math.round(since.usd * 100) / 100, pct: rate ? Math.round(add * 10) / 10 : null} : null;
  const remDays = left / 86400000, ratio = ((100 - usedNow) / remDays) / (100 / 7);
  const d = usedNow - evenNow;
  out.status = usedNow >= 100 ? "spent" : d > PACE_SLACK ? "ahead" : d < -PACE_SLACK ? "behind" : "on track";
  out.limit = out.status === "spent" ? 0 : Math.max(1, Math.min(base, Math.round(base * ratio)));
  const head = {spent: "Plan used up", ahead: "Using it faster than an even pace", behind: "Using it slower than an even pace", "on track": "On an even pace"}[out.status];
  out.line = `${head}: about ${pct1(usedNow)}% used, an even pace is ${pct1(evenNow)}% by now. Limit now: ${out.limit === 0 ? "no new workers until the reset" : workers(out.limit) + " at once"}${out.limit === base ? "" : ` (normally ${base})`}.`;
  if (useAuto) autoFact();
  else out.facts.push(`Your reading: ${pct1(r.used)}% used, entered ${now - r.at < HOUR_MS ? "just now" : daysText(now - r.at) + " ago"}. Resets in ${daysText(left)}.`);
  if (useAuto) { /* no token count on top of Claude Code's own figure */ }
  else if (since && since.tokens <= 0) out.facts.push("No use on this Mac since the reading.");
  else if (since) out.facts.push(`Since the reading this Mac used ${tokenWords(since.tokens)} tokens${rate ? `, about ${Math.round(add * 10) / 10}% more of the plan` : ""}.`);
  else out.facts.push("Tokens since the reading are counted once the token report has run.");
  if (since && since.tokens > 0 && !rate) out.facts.push("Not enough use counted before the reading to turn tokens into a percent: the reading is used as it is.");
  if (!useAuto) out.facts.push("Use on other computers is not counted here: enter a new reading to catch it up.");
  lower();
  return out;
}
const tokenWords = n => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(Math.round(n));

/** The queue's limit: the base, or the paced limit when pacing is on with a usable reading. paced: pacing set it. */
export function pacedLimit(plan, base) {
  if (!plan || !plan.on || plan.limit == null) return {limit: base, paced: false};
  return {limit: Math.min(base, plan.limit), paced: true};
}
export const PACE_KEYS = KEYS;
