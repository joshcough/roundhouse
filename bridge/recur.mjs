// bridge/recur.mjs — the schedule of a recurring to-do (story #324, docs/plans/2026-12-18-recurring.md): the one closed
// grammar that reads `--every`, and the next-time maths. Pure, and it imports nothing on purpose: a schedule is numbers
// that make a row ready at a time, never something the bridge runs (AC5; tests/todo-recurring.test.mjs reads this file).
//   span   "30m", "24h", "2d", "1w" (units m, min, h, d, w): {kind: "span", ms, text}. Absolute milliseconds, so a 24h row
//          moves an hour on the wall clock across a daylight-saving change. 15 minutes at least, 366 days at most.
//   at     "daily 07:00", "mon 09:00", "mon,wed,fri 09:00", "weekdays 09:00", "weekends 10:00": {kind: "at", min, days?,
//          text}. min: minutes after local midnight; days: sorted 0-6 (Sunday 0), absent = every day. Wall time in the
//          bridge's own time zone: a 07:00 row stays 07:00 across daylight saving.
// `text` is always rebuilt from the numbers (everyText), never the string typed.
export const EVERY_MIN_MS = 15 * 60e3;
export const EVERY_MAX_MS = 366 * 86400e3;
const fail = (code, message) => Object.assign(new Error(message), {code});
const SPAN_MS = {m: 60e3, min: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3};
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // how a list of days is written: Monday first
const FORMS = "a span (30m, 24h, 2d, 1w; at least 15m), daily HH:MM, a weekday list and a time (mon 09:00, mon,wed,fri 09:00), weekdays HH:MM or weekends HH:MM";
const p2 = n => String(n).padStart(2, "0");
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// The canonical words for a parsed schedule.
export function everyText(e) {
  if (!e || typeof e !== "object") return "";
  if (e.kind === "span") {
    const ms = +e.ms;
    for (const [u, k] of [["w", 7 * 86400e3], ["d", 86400e3], ["h", 3600e3], ["m", 60e3]]) if (ms % k === 0 && (u !== "d" || ms >= 2 * k)) return ms / k + u; // one day reads 24h, as typed most
    return Math.round(ms / 60e3) + "m";
  }
  const time = p2(Math.floor(e.min / 60)) + ":" + p2(e.min % 60);
  const days = Array.isArray(e.days) ? e.days : null;
  if (!days) return "daily " + time;
  if (same(days, [1, 2, 3, 4, 5])) return "weekdays " + time;
  if (same(days, [0, 6])) return "weekends " + time;
  return WEEK_ORDER.filter(d => days.includes(d)).map(d => DAY_NAMES[d]).join(",") + " " + time;
}

// "daily 07:00" (any case, spaces trimmed) → the stored schedule. Throws {code: 400} on anything else, a non-string too.
export function parseEvery(v) {
  if (typeof v !== "string") throw fail(400, "every is " + FORMS);
  const s = v.trim().toLowerCase().replace(/\s+/g, " ");
  const shown = JSON.stringify(v.trim().slice(0, 40));
  const span = /^(\d{1,6})\s?(m|min|h|d|w)$/.exec(s);
  if (span) {
    const ms = +span[1] * SPAN_MS[span[2]];
    if (ms < EVERY_MIN_MS) throw fail(400, "every " + shown + " is too often: at least 15m");
    if (ms > EVERY_MAX_MS) throw fail(400, "every " + shown + " is more than a year");
    const e = {kind: "span", ms};
    return {...e, text: everyText(e)};
  }
  const at = /^(daily|weekdays|weekends|[a-z]{3}(?:,[a-z]{3})*) (\d{1,2}):(\d{2})$/.exec(s);
  if (!at) throw fail(400, "every is " + FORMS + "; not " + shown);
  const h = +at[2], m = +at[3];
  if (h > 23 || m > 59) throw fail(400, "every " + shown + ": the time is HH:MM on a 24-hour clock (00:00 to 23:59)");
  let days = null;
  if (at[1] === "weekdays") days = [1, 2, 3, 4, 5];
  else if (at[1] === "weekends") days = [0, 6];
  else if (at[1] !== "daily") {
    const set = new Set();
    for (const name of at[1].split(",")) {
      const d = DAY_NAMES.indexOf(name);
      if (d < 0) throw fail(400, "every " + shown + ": days are mon tue wed thu fri sat sun");
      set.add(d);
    }
    days = [...set].sort((a, b) => a - b);
    if (days.length === 7) days = null;
  }
  const e = {kind: "at", min: h * 60 + m, ...(days ? {days} : {})};
  return {...e, text: everyText(e)};
}

// The first due time strictly after `from` (epoch ms), in the bridge's local time. A span: from + ms. A wall time: built
// per calendar day with the Date constructor (never by adding 24 h), so it keeps its wall time across daylight saving.
// A time that does not exist that day (spring forward) is what the constructor answers: the gap's length later, once. A
// time that happens twice (fall back) is the first of the two; the second is never a slot.
export function nextDue(e, from) {
  if (!e || typeof e !== "object") return 0;
  if (e.kind === "span") return Math.floor(from + +e.ms);
  const f = new Date(from), H = Math.floor(e.min / 60), M = e.min % 60;
  const days = Array.isArray(e.days) && e.days.length ? e.days : null;
  for (let i = 0; i <= 8; i++) {
    const day = new Date(f.getFullYear(), f.getMonth(), f.getDate() + i, 12).getDay(); // noon: never a skipped hour
    if (days && !days.includes(day)) continue;
    const t = new Date(f.getFullYear(), f.getMonth(), f.getDate() + i, H, M).getTime();
    if (t > from) return t;
  }
  return 0; // unreachable for a schedule parseEvery made
}

// A stored schedule read back (todos.json written by hand or an older build): the same shape parseEvery makes, or null.
export function everyStored(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  if (e.kind === "span") return Number.isInteger(e.ms) && e.ms >= EVERY_MIN_MS && e.ms <= EVERY_MAX_MS ? e : null;
  if (e.kind !== "at" || !Number.isInteger(e.min) || e.min < 0 || e.min >= 1440) return null;
  if (e.days != null && !(Array.isArray(e.days) && e.days.length && e.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6))) return null;
  return e;
}
