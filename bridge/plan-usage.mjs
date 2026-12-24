// bridge/plan-usage.mjs — how much of the Claude plan is used, read for free (story #364, docs/plans/2026-12-21-plan-usage.md).
// Three feeds write ONE file, <bridge state>/plan-usage.json:
//   - the status line (tools/statusline-usage.mjs, `from: "statusline"`): Claude Code pipes its status JSON to it after
//     each API response of an interactive session; `rate_limits.five_hour` / `seven_day` {used_percentage 0-100,
//     resets_at Unix s} on Pro/Max/Ultra, and behind a Claude apps gateway `rate_limits.spend_limit` {used_percentage
//     (can pass 100), resets_at, used_usd?, limit_usd?, period?};
//   - the bridge's own `claude -p` turns (`from: "bridge"`): stream-json `rate_limit_event`,
//     `rate_limit_info.unifiedWindows.<key>` {utilization 0-1, resetsAt Unix s}. They run on this bridge's own login,
//     set up for this profile; the status line's numbers win for a window both send. An Enterprise login with a monthly
//     allotment sends no unifiedWindows (and its status line no rate_limits): its one figure is the event's own
//     `utilization` + `resetsAt` with rateLimitType "overage", kept as a monthly spend_limit window, with no dollars
//     (docs/plans/2026-12-21-month-usage.md);
//   - the Plan usage watcher (tools/watch-plan.mjs, `from: "watcher"`): Claude Code's answer to a get_usage control
//     request, no model turn, with a monthly allotment's dollars (docs/plans/2026-12-21-usage-watcher.md).
// A reset partway through a window (a free usage reset: the figure falls to about 0, the end stays): the window keeps
// `restartedAt` (when it was noticed, or marked by hand), `restartedFrom` (the figure before) and, until a live reading
// agrees, `byHand`. They live and go with the window. Only the watcher's answer can show a reset: it asks for the
// figure as it is now, while a status line also re-sends an idle session's old, lower one, which looks the same.
// Only the windows named in KEY are kept, and of each only its numbers, when they were read and which feed sent them:
// no session, path, model or account data, never usageScopes.
// Pure but for readUsage / writeUsage / recordUsage (no clock: callers pass now).
import fs from "node:fs";
import path from "node:path";

export const USAGE_FILE = "plan-usage.json";
export const HOUR_MS = 3600000;
export const DAY_MS = 24 * HOUR_MS;
export const OLD_MS = 6 * HOUR_MS; // a reading older than this is shown as old
export const STILL_MS = 30 * 60000; // a 5-hour or spend window read longer ago than this is paced as of its reading (no drift up)
const SAME_RESET_MS = 10 * 60000; // two readings of one window whose resets are this close are the same window (the end jitters a little)
export const RESTART_DROP = 10; // a reset partway: the figure falls by this many points at least, and to half or less
export const HAND_GRACE_MS = HOUR_MS; // after a reset marked by hand, a live figure still at the old height is late for this long
const KEY = /^(five_hour|seven_day|seven_day_[a-z]{1,20}|spend_limit)$/;
export const PACED = ["seven_day", "five_hour", "spend_limit"]; // only these size the worker cap (seven_day_opus etc. are shown only)
const PERIODS = {daily: DAY_MS, weekly: 7 * DAY_MS, monthly: 31 * DAY_MS}; // a month counts as 31 days: never an even share too big
const FROM = ["statusline", "bridge", "watcher", "hand"];

const num = v => typeof v === "number" && Number.isFinite(v) ? v : null;
const pctOk = v => num(v) != null && v >= 0 && v <= 1000;
const secs = v => num(v) != null && v > 1e9 && v < 1e11 ? Math.round(v * 1000) : null; // Unix seconds -> ms
const round1 = n => Math.round(n * 10) / 10;

const markOf = w => w.restartedAt ? {restartedAt: w.restartedAt, restartedFrom: w.restartedFrom, ...(w.byHand ? {byHand: true} : {})} : {};
/** Did the use start again from about 0 between these two figures of one window? A small dip is not a reset. */
export const fellToStart = (before, after) => before - after >= RESTART_DROP && after <= before / 2;

/** One window, cleaned: {used, resetsAt (ms), at, from, usedUsd?, limitUsd?, period?} or null. */
function cleanWindow(w, at, from) {
  if (!w || typeof w !== "object") return null;
  if (!pctOk(w.used) || !(num(w.resetsAt) > 0) || !(num(at) > 0) || !FROM.includes(from)) return null;
  const out = {used: round1(w.used), resetsAt: w.resetsAt, at, from};
  if (num(w.usedUsd) != null && w.usedUsd >= 0) out.usedUsd = Math.round(w.usedUsd * 100) / 100;
  if (num(w.limitUsd) != null && w.limitUsd > 0) out.limitUsd = Math.round(w.limitUsd * 100) / 100;
  if (PERIODS[w.period]) out.period = w.period;
  if (num(w.restartedAt) > 0 && w.restartedAt < w.resetsAt) Object.assign(out, markOf({restartedAt: w.restartedAt, restartedFrom: pctOk(w.restartedFrom) ? w.restartedFrom : 100, byHand: w.byHand === true}));
  return out;
}

/** The status line's JSON (an object) -> {windows} or null when it has no rate_limits. */
export function fromStatusLine(j, now) {
  const r = j && typeof j === "object" ? j.rate_limits : null;
  if (!r || typeof r !== "object") return null;
  const windows = {};
  for (const [k, w] of Object.entries(r)) {
    if (!KEY.test(k) || !w || typeof w !== "object") continue;
    const c = cleanWindow({used: w.used_percentage, resetsAt: secs(w.resets_at), usedUsd: w.used_usd, limitUsd: w.limit_usd, period: w.period}, now, "statusline");
    if (c) windows[k] = c;
  }
  return Object.keys(windows).length ? {windows} : null;
}

// rateLimitTypes whose top-level figure is a monthly spend window. The others Claude Code names (five_hour, seven_day,
// seven_day_*) are windows of their own, sent in unifiedWindows; a type not listed here is ignored, never guessed at.
const MONTHLY_TYPES = ["overage"];
const MONTH_MAX_MS = 32 * DAY_MS; // a reset further off than a month (and a day of slack) is no monthly window
function monthlyFigure(info, now) {
  if (!MONTHLY_TYPES.includes(info.rateLimitType) || num(info.utilization) == null) return null;
  const c = cleanWindow({used: info.utilization * 100, resetsAt: secs(info.resetsAt), period: "monthly"}, now, "bridge");
  return c && c.resetsAt > now && c.resetsAt - now <= MONTH_MAX_MS ? {windows: {spend_limit: c}} : null;
}

/** stream-json rate_limit_event's rate_limit_info -> {windows} or null. utilization is a 0-1 fraction. */
export function fromRateLimitEvent(info, now) {
  if (!info || typeof info !== "object") return null;
  const u = info.unifiedWindows;
  if (u == null) return monthlyFigure(info, now); // unifiedWindows win whenever they are sent
  if (typeof u !== "object") return null;
  const windows = {};
  for (const [k, w] of Object.entries(u)) {
    if (!KEY.test(k) || !w || typeof w !== "object" || num(w.utilization) == null) continue;
    const c = cleanWindow({used: w.utilization * 100, resetsAt: secs(w.resetsAt)}, now, "bridge");
    if (c) windows[k] = c;
  }
  return Object.keys(windows).length ? {windows} : null;
}

// get_usage's windows: utilization is 0-100 there, the reset an ISO time.
const PLAN_WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];
const isoMs = v => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
const usd = (minor, exponent, currency) => currency === "USD" && num(minor) != null && Number.isInteger(exponent) && exponent >= 0 && exponent <= 6 ? minor / 10 ** exponent : null;
const nextMonth = now => { const d = new Date(now); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };
function spendFigure(r, now) {
  const s = r.spend, x = r.extra_usage && typeof r.extra_usage === "object" ? r.extra_usage : {};
  const f = s && typeof s === "object" && s.used && s.limit
    ? {pct: s.percent, on: s.enabled, used: s.used.amount_minor, limit: s.limit.amount_minor, usedUsd: usd(s.used.amount_minor, s.used.exponent, s.used.currency), limitUsd: usd(s.limit.amount_minor, s.limit.exponent, s.limit.currency)}
    : {pct: x.utilization, on: x.is_enabled, used: x.used_credits, limit: x.monthly_limit, usedUsd: usd(x.used_credits, x.decimal_places, x.currency), limitUsd: usd(x.monthly_limit, x.decimal_places, x.currency)};
  if (!(num(f.limit) > 0) || !(f.on === true || x.spend_limit_reached === true || num(f.used) > 0)) return null;
  const both = f.usedUsd != null && f.limitUsd != null;
  return cleanWindow({used: num(f.pct) != null ? f.pct : both ? f.usedUsd / f.limitUsd * 100 : null, resetsAt: nextMonth(now), period: "monthly", ...(both ? {usedUsd: f.usedUsd, limitUsd: f.limitUsd} : {})}, now, "watcher");
}
/**
 * Claude Code's get_usage answer (a control response's `response`) -> {windows} or null. The month's spend is the plan
 * only on an account with no 5-hour or weekly window; elsewhere it is an optional top-up and is left out. Its answer
 * has no reset for the month: the first of next month, 00:00 UTC, as rate_limit_event says it.
 */
export function fromGetUsage(answer, now) {
  const r = answer && typeof answer === "object" ? answer.rate_limits : null;
  if (!r || typeof r !== "object") return null;
  const windows = {};
  for (const k of PLAN_WINDOWS) {
    const w = r[k], resetsAt = w && typeof w === "object" ? isoMs(w.resets_at) : null;
    if (!resetsAt || resetsAt <= now) continue;
    const c = cleanWindow({used: num(w.utilization_precise) != null ? w.utilization_precise : w.utilization, resetsAt}, now, "watcher");
    if (c) windows[k] = c;
  }
  if (!r.five_hour && !r.seven_day) { const s = spendFigure(r, now); if (s) windows.spend_limit = s; }
  return Object.keys(windows).length ? {windows} : null;
}

/**
 * cur + next, window by window. Every session's status line re-sends ITS last response's numbers, so an idle session
 * can run late with an old, lower figure: within one window (the same reset) the higher `used` wins, whenever it was
 * read. A later reset is a new window and replaces it; an earlier one is an old window and is ignored. The status
 * line's figure wins over the bridge's for the same window unless the bridge saw more used. A spend window read
 * twice by the bridge or its watcher takes the newer figure even when lower: each is a live answer, never a re-send, and
 * an allotment raised mid-month must not stay at the old percent until the reset. The bridge's own has no dollars: the
 * last ones stay while the whole percent is the same.
 */
export function mergeOne(cur, next) {
  if (!cur) return next;
  if (!next) return cur;
  if (next.resetsAt > cur.resetsAt + SAME_RESET_MS) return next;
  if (next.resetsAt < cur.resetsAt - SAME_RESET_MS) return cur;
  if (next.period && cur.from !== "statusline" && next.from !== "statusline") {
    const [a, b] = next.at >= cur.at ? [next, cur] : [cur, next];
    return a.usedUsd == null && b.usedUsd != null && Math.round(a.used) === Math.round(b.used) ? {...a, usedUsd: b.usedUsd, ...(b.limitUsd != null ? {limitUsd: b.limitUsd} : {})} : a;
  }
  const live = next.from === "watcher" && !next.period;
  // after a reset the status line's own climb can read a little high (another session's old figure): below half, a live fall from it is no second reset
  if (live && next.at >= cur.at && fellToStart(cur.used, next.used) && !(cur.restartedAt && cur.from === "statusline" && cur.used < 50)) return {...next, restartedAt: next.at, restartedFrom: cur.used};
  if (cur.restartedAt) return mergeRestarted(cur, next, live);
  const hi = next.used > cur.used ? next : next.used < cur.used ? cur : (cur.from === "statusline" && next.from !== "statusline" ? cur : next);
  const out = {...hi, at: next.used >= cur.used ? Math.max(cur.at, next.at) : cur.at}; // a lower re-send is an old figure: it never makes the reading look fresh
  if (out.usedUsd == null && (next.usedUsd != null || cur.usedUsd != null)) { const d = next.usedUsd != null ? next : cur; out.usedUsd = d.usedUsd; if (d.limitUsd != null) out.limitUsd = d.limitUsd; if (d.period) out.period = d.period; }
  return out;
}
// After a reset partway "the higher figure wins" would bring the old one back. The watcher's answer wins as it is; any
// other feed counts only for a small step up. Marked by hand and the live figure still at the old height: late for HAND_GRACE_MS,
// after that the mark was wrong and goes.
function mergeRestarted(cur, next, live) {
  if (next.at < cur.at) return cur;
  if (!live) return next.used >= cur.used && next.used - cur.used < RESTART_DROP ? {...next, ...markOf(cur)} : cur;
  const old = cur.byHand && next.used - cur.used >= RESTART_DROP && next.used > cur.restartedFrom / 2;
  if (!old) return {...next, ...markOf({...cur, byHand: false})};
  return next.at - cur.restartedAt < HAND_GRACE_MS ? cur : next;
}
export function mergeUsage(cur, next) {
  const had = cur && cur.windows || {}, got = next && next.windows || {}, windows = {...had};
  for (const [k, w] of Object.entries(got)) windows[k] = mergeOne(windows[k], w);
  // the watcher's answer holds every window: at a reset, one it no longer names (a 5-hour window not started again) is gone
  const week = windows.seven_day;
  if (got.seven_day && got.seven_day.from === "watcher" && week.restartedAt && week.restartedAt === got.seven_day.at)
    for (const k of Object.keys(windows)) if (/^(five_hour|seven_day)/.test(k) && !got[k]) delete windows[k];
  return {windows};
}

/** "I reset it now", by hand: the week counts from 0 from now to its end. null: no weekly window to mark. */
export function markRestart(reading, now) {
  const w = liveWindows(reading, now).seven_day;
  if (!w) return null;
  return {windows: {...reading.windows, seven_day: {used: 0, resetsAt: w.resetsAt, at: now, from: "hand", restartedAt: now, restartedFrom: w.used, byHand: true}}};
}
/** Takes back a mark made by hand that no live reading has confirmed: the figure before it. null: there is none. */
export function undoRestart(reading, now) {
  const w = liveWindows(reading, now).seven_day;
  if (!w || !w.byHand) return null;
  return {windows: {...reading.windows, seven_day: {used: w.restartedFrom, resetsAt: w.resetsAt, at: now, from: "hand"}}};
}

/** Windows whose reset has passed are gone (Claude Code drops them too). */
export function liveWindows(reading, now) {
  const out = {};
  for (const [k, w] of Object.entries(reading && reading.windows || {})) if (w.resetsAt > now) out[k] = w;
  return out;
}

export function readUsage(stateDir) {
  let j; try { j = JSON.parse(fs.readFileSync(path.join(stateDir, USAGE_FILE), "utf8")); } catch { return {windows: {}}; }
  const windows = {};
  for (const [k, w] of Object.entries(j && typeof j === "object" && j.windows && typeof j.windows === "object" ? j.windows : {})) {
    if (!KEY.test(k)) continue;
    const c = w && cleanWindow(w, w.at, w.from);
    if (c) windows[k] = c;
  }
  return {windows};
}
/**
 * Atomic, through ONE temp name opened exclusively (read-merge-write with no lock: two writers at the same moment can
 * drop one window's update; the next response brings it again, and the higher figure always wins the merge): Claude Code cancels a status line script that is still running
 * when the next update comes, so a per-run temp name would pile up. A temp file left by a cancelled run is removed
 * once it is a minute old; while another writer holds it this write is skipped (the next response brings it again).
 * Answers true when written.
 */
export function writeUsage(stateDir, reading, now = Date.now()) {
  fs.mkdirSync(stateDir, {recursive: true});
  const file = path.join(stateDir, USAGE_FILE), tmp = file + ".tmp";
  let fd;
  try { fd = fs.openSync(tmp, "wx", 0o600); } catch (err) {
    if (err && err.code === "EEXIST") { try { if (now - fs.statSync(tmp).mtimeMs > 60000) fs.unlinkSync(tmp); } catch { /* gone already */ } return false; }
    throw err;
  }
  try { fs.writeSync(fd, JSON.stringify({windows: reading.windows}) + "\n"); } finally { fs.closeSync(fd); }
  try { fs.renameSync(tmp, file); } catch (err) { try { fs.unlinkSync(tmp); } catch { /* */ } throw err; }
  return true;
}
const sig = r => JSON.stringify(Object.entries(r.windows).sort().map(([k, w]) => [k, w.used, w.resetsAt, w.from, w.usedUsd, w.limitUsd, w.period, w.restartedAt, w.byHand]));
/**
 * Merge a new reading into the file. Unchanged numbers are written again only to move `at` on, at most once a
 * minute (the status line runs after every response). Answers the reading as it now stands.
 */
export function recordUsage(stateDir, next, now) {
  const cur = readUsage(stateDir);
  if (!next) return cur;
  const merged = {windows: liveWindows(mergeUsage(cur, next), now)};
  const ats = r => JSON.stringify(Object.entries(r.windows).sort().map(([k, w]) => [k, w.at]));
  if (sig(merged) === sig(cur) && (ats(merged) === ats(cur) || Object.values(cur.windows).every(w => now - w.at < 60000))) return cur;
  writeUsage(stateDir, merged, now);
  return merged;
}

/** How long a window runs: five_hour 5 h, seven_day 7 days, a spend limit its period; after a reset partway, from that
 *  reset to its end. null: unknown (not paced). */
export function windowMs(key, w) {
  if (w && w.restartedAt) return Math.max(60000, w.resetsAt - w.restartedAt);
  if (key === "five_hour") return 5 * HOUR_MS;
  if (key === "seven_day") return 7 * DAY_MS;
  if (key === "spend_limit" && w && PERIODS[w.period]) return PERIODS[w.period];
  return null;
}
// The words and the order of a window (its label, the status line text) live in views/plan-usage.mjs: the board makes them.
export {windowLabel} from "../views/plan-usage.mjs"; // bridge/pace.mjs words its own line with it

/**
 * For the board and GET /v1/status: {windows: [{key, used, left, resetsAt, at, from, usedUsd?, limitUsd?, period?}],
 * at (newest), old (newest over 6 h)}. Facts only: the label and the order are made by the board (views/plan-usage.mjs).
 */
export function usageView(reading, now) {
  const live = liveWindows(reading, now);
  const windows = Object.entries(live)
    .map(([key, w]) => ({key, used: w.used, left: Math.max(0, round1(100 - w.used)), resetsAt: w.resetsAt, at: w.at, from: w.from, ...(w.usedUsd != null ? {usedUsd: w.usedUsd} : {}), ...(w.limitUsd != null ? {limitUsd: w.limitUsd} : {}), ...(w.period ? {period: w.period} : {}), ...(w.restartedAt ? {restartedAt: w.restartedAt} : {})}));
  const at = windows.reduce((m, w) => Math.max(m, w.at), 0) || null;
  return {windows, at, old: at != null && now - at > OLD_MS};
}

/** GET /v1/status `quota`, the shape older clients read: {fiveHour:{pct,resetsAt (s)}, sevenDay, at} or null. */
export function quotaCompat(reading, now) {
  const live = liveWindows(reading, now);
  const one = w => w ? {pct: Math.round(w.used), resetsAt: Math.round(w.resetsAt / 1000)} : null;
  if (!live.five_hour && !live.seven_day) return null;
  return {fiveHour: one(live.five_hour), sevenDay: one(live.seven_day), at: Math.max(live.five_hour ? live.five_hour.at : 0, live.seven_day ? live.seven_day.at : 0)};
}

/**
 * The worker limit a window allows (story #364 AC3): share left over time left, against an even share (100% over the
 * window), times the base cap; rounded, 1..base; 0 when used up (until its reset: then the window is gone). A window
 * read more than STILL_MS ago is taken as of its reading, so the limit never rises while nothing new is read.
 * keys: which windows to use (the week goes through bridge/pace.mjs, which also counts this Mac's use since).
 * Answers the smallest {limit, by, left, resetsAt} or null when no window can be used.
 */
export function usageLimit(reading, base, now, keys = PACED) {
  const live = liveWindows(reading, now);
  let best = null;
  for (const k of keys) {
    const w = live[k], len = w && windowMs(k, w);
    if (!len) continue;
    const t = now - w.at > STILL_MS ? w.at : now;
    const left = Math.max(0, 100 - w.used), msLeft = Math.max(60000, Math.min(len, w.resetsAt - t));
    const limit = left <= 0 ? 0 : Math.max(1, Math.min(base, Math.round(base * (left / msLeft) / (100 / len))));
    if (!best || limit < best.limit) best = {limit, by: k, left: round1(left), resetsAt: w.resetsAt};
  }
  return best;
}
