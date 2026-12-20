// bridge/plan-usage.mjs — how much of the Claude plan is used, read for free (story #364, docs/plans/2026-12-21-plan-usage.md).
// Two feeds write ONE file, <bridge state>/plan-usage.json:
//   - the status line (tools/statusline-usage.mjs, `from: "statusline"`): Claude Code pipes its status JSON to it after
//     each API response of an interactive session; `rate_limits.five_hour` / `seven_day` {used_percentage 0-100,
//     resets_at Unix s} on Pro/Max/Ultra, and behind a Claude apps gateway `rate_limits.spend_limit` {used_percentage
//     (can pass 100), resets_at, used_usd?, limit_usd?, period?};
//   - the bridge's own `claude -p` turns (`from: "bridge"`): stream-json `rate_limit_event`,
//     `rate_limit_info.unifiedWindows.<key>` {utilization 0-1, resetsAt Unix s}. They run on this bridge's own login,
//     set up for this profile; the status line's numbers win for a window both send.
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
const SAME_RESET_MS = 60000; // two readings of one window whose resets are this close are the same window
const KEY = /^(five_hour|seven_day|seven_day_[a-z]{1,20}|spend_limit)$/;
export const PACED = ["seven_day", "five_hour", "spend_limit"]; // only these size the worker cap (seven_day_opus etc. are shown only)
const PERIODS = {daily: DAY_MS, weekly: 7 * DAY_MS, monthly: 31 * DAY_MS}; // a month counts as 31 days: never an even share too big
const FROM = ["statusline", "bridge"];

const num = v => typeof v === "number" && Number.isFinite(v) ? v : null;
const pctOk = v => num(v) != null && v >= 0 && v <= 1000;
const secs = v => num(v) != null && v > 1e9 && v < 1e11 ? Math.round(v * 1000) : null; // Unix seconds -> ms
const round1 = n => Math.round(n * 10) / 10;

/** One window, cleaned: {used, resetsAt (ms), at, from, usedUsd?, limitUsd?, period?} or null. */
function cleanWindow(w, at, from) {
  if (!w || typeof w !== "object") return null;
  if (!pctOk(w.used) || !(num(w.resetsAt) > 0) || !(num(at) > 0) || !FROM.includes(from)) return null;
  const out = {used: round1(w.used), resetsAt: w.resetsAt, at, from};
  if (num(w.usedUsd) != null && w.usedUsd >= 0) out.usedUsd = Math.round(w.usedUsd * 100) / 100;
  if (num(w.limitUsd) != null && w.limitUsd > 0) out.limitUsd = Math.round(w.limitUsd * 100) / 100;
  if (PERIODS[w.period]) out.period = w.period;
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

/** stream-json rate_limit_event's rate_limit_info -> {windows} or null. utilization is a 0-1 fraction. */
export function fromRateLimitEvent(info, now) {
  const u = info && typeof info === "object" ? info.unifiedWindows : null;
  if (!u || typeof u !== "object") return null;
  const windows = {};
  for (const [k, w] of Object.entries(u)) {
    if (!KEY.test(k) || !w || typeof w !== "object" || num(w.utilization) == null) continue;
    const c = cleanWindow({used: w.utilization * 100, resetsAt: secs(w.resetsAt)}, now, "bridge");
    if (c) windows[k] = c;
  }
  return Object.keys(windows).length ? {windows} : null;
}

/**
 * cur + next, window by window. Every session's status line re-sends ITS last response's numbers, so an idle session
 * can run late with an old, lower figure: within one window (the same reset) the higher `used` wins, whenever it was
 * read. A later reset is a new window and replaces it; an earlier one is an old window and is ignored. The status
 * line's figure wins over the bridge's for the same window unless the bridge saw more used.
 */
export function mergeOne(cur, next) {
  if (!cur) return next;
  if (!next) return cur;
  if (next.resetsAt > cur.resetsAt + SAME_RESET_MS) return next;
  if (next.resetsAt < cur.resetsAt - SAME_RESET_MS) return cur;
  const hi = next.used > cur.used ? next : next.used < cur.used ? cur : (cur.from === "statusline" && next.from !== "statusline" ? cur : next);
  const out = {...hi, at: next.used >= cur.used ? Math.max(cur.at, next.at) : cur.at}; // a lower re-send is an old figure: it never makes the reading look fresh
  if (out.usedUsd == null && (next.usedUsd != null || cur.usedUsd != null)) { const d = next.usedUsd != null ? next : cur; out.usedUsd = d.usedUsd; if (d.limitUsd != null) out.limitUsd = d.limitUsd; if (d.period) out.period = d.period; }
  return out;
}
export function mergeUsage(cur, next) {
  const windows = {...(cur && cur.windows || {})};
  for (const [k, w] of Object.entries(next && next.windows || {})) windows[k] = mergeOne(windows[k], w);
  return {windows};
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
const sig = r => JSON.stringify(Object.entries(r.windows).sort().map(([k, w]) => [k, w.used, w.resetsAt, w.from, w.usedUsd, w.limitUsd, w.period]));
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

/** How long a window runs: five_hour 5 h, seven_day 7 days, a spend limit its period; null: unknown (not paced). */
export function windowMs(key, w) {
  if (key === "five_hour") return 5 * HOUR_MS;
  if (key === "seven_day") return 7 * DAY_MS;
  if (key === "spend_limit" && w && PERIODS[w.period]) return PERIODS[w.period];
  return null;
}
const LABELS = {five_hour: "5-hour", seven_day: "This week", spend_limit: "Spend limit"};
export const windowLabel = k => LABELS[k] || (/^seven_day_/.test(k) ? "This week, " + k.slice(10).replace(/^./, c => c.toUpperCase()) : k);
const ORDER = ["seven_day", "five_hour", "spend_limit"];
const rank = k => { const i = ORDER.indexOf(k); return i < 0 ? ORDER.length : i; };

/**
 * For the board and GET /v1/status: {windows: [{key, label, used, left, resetsAt, at, from, usedUsd?, limitUsd?,
 * period?}], at (newest), old (newest over 6 h)}. Week first, then 5-hour, spend limit, the rest.
 */
export function usageView(reading, now) {
  const live = liveWindows(reading, now);
  const windows = Object.entries(live).sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([key, w]) => ({key, label: windowLabel(key), used: w.used, left: Math.max(0, round1(100 - w.used)), resetsAt: w.resetsAt, at: w.at, from: w.from, ...(w.usedUsd != null ? {usedUsd: w.usedUsd} : {}), ...(w.limitUsd != null ? {limitUsd: w.limitUsd} : {}), ...(w.period ? {period: w.period} : {})}));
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

/** The status line's own text: "plan: week 41% · 5h 12%" ("" with no reading). */
export function shortLine(view) {
  const name = w => w.key === "seven_day" ? "week" : w.key === "five_hour" ? "5h" : w.key === "spend_limit" ? "spend" : w.label.toLowerCase();
  return view.windows.length ? "plan: " + view.windows.map(w => `${name(w)} ${Math.round(w.used)}%`).join(" · ") : "";
}
