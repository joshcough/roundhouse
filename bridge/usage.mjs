// bridge/usage.mjs — token counts for the apps' Settings line (plan 2026-12-09-competitors-and-improvements item 11).
// The source is the improve miner's history (claude-skills tools/improve/mine.mjs): one numbers-only line per finished day,
// {date: "YYYY-MM-DD", coord: {<model>: {input, output, cache_write_5m, cache_write_1h, cache_read, replies}}, helper: {...}}.
// GET /v1/usage serves counts only: per model, the tokens of the newest recorded day and of the 7 days ending today. No
// percentage of any plan (there is no reliable source for one), no text from the transcripts. The file is only read.
// No file, or no usable line in it: {available: false}, and the apps hide the line.
import fs from "node:fs";

export const USAGE_MAX_BYTES = 4 * 1024 * 1024;
const DAY = /^\d{4}-\d{2}-\d{2}$/, MODEL = /^[a-z0-9][a-z0-9.\-_]{0,63}$/i;
const KINDS = ["input", "output", "cache_write_5m", "cache_write_1h", "cache_read"];

/** YYYY-MM-DD of `d` in this Mac's time zone (the miner's localDay). */
export function usageDay(d) {
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addDays(day, n) {
  const [y, m, d] = day.split("-").map(Number), t = new Date(y, m - 1, d + n);
  return usageDay(t);
}

const COUNT_MAX = 1e13; // far past any real day; keeps every served sum a whole number a client can read
const count = v => (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= COUNT_MAX ? Math.floor(v) : 0);

// One day's tokens per model: the coordinator's and the helpers' summed. Tokens = every kind the transcripts count.
function dayModels(row) {
  const out = Object.create(null); // a model named "constructor" or "toString" is a name like any other, never Object's own member
  for (const side of [row.coord, row.helper]) {
    if (!side || typeof side !== "object") continue;
    for (const [model, u] of Object.entries(side)) {
      if (!MODEL.test(model) || !u || typeof u !== "object" || Array.isArray(u)) continue;
      const n = KINDS.reduce((s, k) => s + count(u[k]), 0);
      if (n > 0) out[model] = (out[model] || 0) + n;
    }
  }
  return out;
}

function sum(into, models) { for (const [m, n] of Object.entries(models)) into[m] = (into[m] || 0) + n; return into; }

const sorted = models => Object.entries(models).sort((a, b) => b[1] - a[1]).map(([model, tokens]) => ({model, tokens}));

/** The served answer from the history file's text. `today` is YYYY-MM-DD (this Mac's day). */
export function usageFromHistory(text, today) {
  const days = new Map();
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== "object" || typeof o.date !== "string" || !DAY.test(o.date) || o.date > today) continue;
    days.set(o.date, dayModels(o));
  }
  if (!days.size) return {available: false};
  const latest = [...days.keys()].sort().at(-1), since = addDays(today, -6), week = Object.create(null);
  for (const [d, m] of days) if (d >= since) sum(week, m);
  return {available: true, today, day: {date: latest, models: sorted(days.get(latest))}, week: {since, until: today, models: sorted(week)}};
}

/** Reads `file` (at most USAGE_MAX_BYTES); a missing or unreadable file is {available: false}. */
export function usageRead(file, now = new Date()) {
  let text;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > USAGE_MAX_BYTES) return {available: false};
    text = fs.readFileSync(file, "utf8");
  } catch { return {available: false}; }
  return usageFromHistory(text, usageDay(now));
}
