// views/plan-usage.mjs: how plan usage is worded and ordered (thin bridge, audit M10). Pure functions of a window's key
// and numbers, so the board (Bridge/Types/PlanUsage.js, by FFI), the status line tool (tools/statusline-usage.mjs) and
// the bridge's pace words (bridge/pace.mjs) say the same thing. The bridge serves the facts (bridge/plan-usage.mjs usageView);
// the label and the order are made here. The Plan pace words (paceWords) too: the bridge works out the numbers.
import {spanText} from "./words.mjs";
const LABELS = {five_hour: "5-hour", seven_day: "This week", spend_limit: "Spend limit"};
// period: a spend limit's own (daily, weekly, monthly), when known: a monthly one reads like the week does
export const windowLabel = (k, period) => k === "spend_limit" && period === "monthly" ? "This month" : LABELS[k] || (/^seven_day_/.test(k) ? "This week, " + k.slice(10).replace(/^./, c => c.toUpperCase()) : k);
const ORDER = ["seven_day", "five_hour", "spend_limit"]; // week first, then 5-hour, spend limit, the rest
export const windowRank = k => { const i = ORDER.indexOf(k); return i < 0 ? ORDER.length : i; };
export const sortWindows = ws => [...ws].sort((a, b) => windowRank(a.key) - windowRank(b.key) || a.key.localeCompare(b.key));

/** The status line's own text: "plan: week 41% · 5h 12%" ("" with no reading). view: {windows: [{key, used}]} */
export function shortLine(view) {
  const name = w => w.key === "seven_day" ? "week" : w.key === "five_hour" ? "5h" : w.key === "spend_limit" ? "spend" : windowLabel(w.key).toLowerCase();
  const ws = sortWindows(view.windows);
  return ws.length ? "plan: " + ws.map(w => `${name(w)} ${Math.round(w.used)}%`).join(" · ") : "";
}

// The one rule for a usage colour and for over / under pace (to-do #3110). The board (the number at the top, the bars, the
// words, the pacing line, Settings > Tokens) and the bridge (bridge/pace.mjs, Manual pacing's "over pace") all ask it.
//   used     percent of the window used, as shown
//   gone     percent of the window's time gone: the tick on the bar (after a reset partway: of the time from that reset to the end)
//   stopAt   the percent at which new work is paused (the week's Pacing setting; 100, 0 or none: never)
// -> {tone: "" | "warn" | "bad", ahead (points ahead of the tick; negative: behind), word}
// Orange: ahead by more than 7 points AND by more than a fifth of the bar to the right of the tick (early in a window one
// busy morning is enough for a lead; late in it there is less time to make one up). Red: 14 points and two fifths.
// Used up or paused before the window ends: at least orange. Whole percents first: the colour follows from what is shown.
const WARN_POINTS = 7, BAD_POINTS = 14; // of a week: about half a day and a day
const WARN_SHARE = 1 / 5, BAD_SHARE = 2 / 5; // of the time left
const stopOf = stopAt => stopAt > 0 && stopAt < 100 ? stopAt : 100;
const whole = n => Math.round(Math.max(0, Math.min(100, n)));
export function paceTone({used, gone, stopAt = 100}) {
  if (!Number.isFinite(used) || !Number.isFinite(gone)) return {tone: "", ahead: 0, word: "on pace"};
  const u = whole(used), g = whole(gone), ahead = u - g, right = 100 - g;
  const tone = ahead > BAD_POINTS && ahead > BAD_SHARE * right ? "bad" : ahead > WARN_POINTS && ahead > WARN_SHARE * right ? "warn" : "";
  if (tone === "" && g < 100 && u >= stopOf(stopAt)) return {tone: "warn", ahead, word: u >= 100 ? "used up" : "paused"};
  return {tone, ahead, word: tone !== "" ? "over pace" : ahead < -WARN_POINTS ? "under pace" : "on pace"};
}
const spanAbout = ms => { const h = Math.round(ms / 3600000); return h < 1 ? `${Math.max(1, Math.round(ms / 60000))} min` : h < 24 ? `${h} h` : `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ""}`; };
/** paceTone for a window, with the line under its bar ("" when there is nothing to say). lenMs: its length; leftMs: until it
 * resets, or until the time it must be used by (then resetMs: until it resets); spend: a spend limit (never "under pace"). An unknown length or a reset that has passed: no colour. */
export function paceSays({used, leftMs, lenMs, stopAt = 100, spend = false, resetMs = leftMs}) {
  if (!(lenMs > 0) || !(leftMs > 0)) return {tone: "", ahead: 0, word: "on pace", line: ""};
  const t = paceTone({used, gone: (1 - Math.min(leftMs, lenMs) / lenMs) * 100, stopAt}), stop = stopOf(stopAt), u = whole(used);
  const word = spend && t.word === "under pace" ? "on pace" : t.word;
  const line = u >= 100 ? `Used up; resets in ${spanAbout(resetMs)}`
    : u >= stop ? `New work ${used >= stop ? "paused" : "pauses"} at ${stop}%; resets in ${spanAbout(resetMs)}` // 94.6 shows as 95%, and the pause comes at 95
    : t.tone !== "" ? `${t.ahead} points ahead of the time gone: about ${spanAbout(t.ahead / 100 * lenMs)} early at an even pace`
    : word === "under pace" ? `${100 - u}% left for the ${resetMs === leftMs ? "last " + spanAbout(leftMs) : spanAbout(leftMs) + " to your finish time"}` : "";
  return {...t, word, line};
}

// The Plan pace sentence and the facts under it (Settings > Tokens > Plan pace; thin bridge M10). bridge/pace.mjs
// pacePlan works out the numbers and serves them; the board words them from the served pace (Bridge/Types/Tokens.js),
// and the bridge still serves `line` and `facts`, made here, for an older board.
// p: {on, base, status, limit, by, window: {period, left, resetsAt} | null, source, usedNow, evenNow, since, reading, at}
// (at: the bridge's clock when the numbers were worked out: "resets in" and "entered … ago" count from it).
const HOUR = 3600000;
const pct1 = n => Math.round(n);
const daysText = ms => { const h = Math.max(0, Math.round(ms / HOUR)); return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d ${h % 24} h`; };
const workers = n => `${n} worker${n === 1 ? "" : "s"}`;
const tokenWords = n => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(Math.round(n));
const AUTO_FACT = "From Claude Code's own figures: see Plan usage above.";
const HEADS = {spent: "Plan used up", ahead: "Using it faster than an even pace", behind: "Using it slower than an even pace", "on track": "On an even pace"};

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const localTime = (ms, tz) => new Date(ms - (tz == null ? new Date(ms).getTimezoneOffset() : tz) * 60000); // read with the UTC getters
/** "Sunday 9:00 AM", "today 9:00 AM", a week or more off "Sunday Jan 3, 9:00 AM". tz as in restartWords. */
export function dayClock({ms, now, tz}) {
  const at = localTime(Math.round(ms / 60000) * 60000, tz), h = at.getUTCHours(), day = d => Math.floor(d.getTime() / 86400000);
  const off = day(at) - day(localTime(now, tz)), clock = `${h % 12 || 12}:${String(at.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  if (off === 0) return "today " + clock;
  return WEEKDAYS[at.getUTCDay()] + (off > 6 ? " " + at.toLocaleDateString("en-US", {month: "short", day: "numeric", timeZone: "UTC"}) + ", " : " ") + clock;
}
/**
 * After a reset partway through the week: "Reset Friday. 100% to use by Sunday 2 PM." (the bridge and the board).
 * tz: minutes west of UTC (JS getTimezoneOffset); left out: this device's own.
 */
export function restartWords({restartedAt, endsAt, usedNow, now, tz}) {
  const local = ms => localTime(ms, tz);
  const day = ms => Math.floor(local(ms).getTime() / 86400000), at = local(Math.round(endsAt / 60000) * 60000), h = at.getUTCHours(), m = at.getUTCMinutes();
  const clock = `${h % 12 || 12}${m ? ":" + String(m).padStart(2, "0") : ""} ${h < 12 ? "AM" : "PM"}`;
  const by = day(endsAt) === day(now) ? `${clock} today` : `${WEEKDAYS[at.getUTCDay()]} ${clock}`;
  return `Reset ${day(restartedAt) === day(now) ? "today" : WEEKDAYS[local(restartedAt).getUTCDay()]}. ${Math.max(0, 100 - pct1(usedNow))}% to use by ${by}.`;
}

/** {line, facts[]} for a pace (bridge/pace.mjs pacePlan's numbers, as served). */
export function paceWords(p) {
  const base = p.base, now = p.at, w = p.window, facts = [];
  const normally = p.limit === base || p.limit === 0 ? "" : ` (normally ${base})`;
  if (!p.on) return {line: `Pacing is off: up to ${workers(base)} at once.`, facts};
  if (p.usedNow == null) { // no usable weekly figure
    if (p.by && w) { // paced on the 5-hour window or a spend limit alone
      const line = `${windowLabel(p.by, w.period)}: ${pct1(w.left)}% left, resets in ${spanText(w.resetsAt - now)}. Limit now: ${p.limit === 0 ? "no new workers until the reset" : workers(p.limit) + " at once"}${normally}.`;
      return {line, facts: [AUTO_FACT]};
    }
    return {line: p.status === "stale" ? `The reset has passed: enter this week's reading. Until then: up to ${workers(base)} at once.` : `Enter how much of your weekly plan is used and when it resets. Until then: up to ${workers(base)} at once.`, facts};
  }
  const setBy = p.by && w ? `, set by the ${windowLabel(p.by).toLowerCase()} limit: ${pct1(w.left)}% left, resets in ${spanText(w.resetsAt - now)}` : "";
  const line = `${HEADS[p.status]}: about ${pct1(p.usedNow)}% used, an even pace is ${pct1(p.evenNow)}% by now. Limit now: ${p.limit === 0 ? "no new workers" + (p.by ? "" : " until the reset") : workers(p.limit) + " at once"}${normally}${setBy}.`;
  if (p.restartedAt && p.endsAt) facts.push(restartWords({restartedAt: p.restartedAt, endsAt: p.endsAt, usedNow: p.usedNow, now}));
  if (p.finishBy) facts.push(`Counting to ${dayClock({ms: p.finishBy, now})}, the finish time you set, not the week's end.`);
  if (p.source === "auto") return {line, facts: [...facts, AUTO_FACT]}; // Claude Code's figure already holds this Mac's use
  const r = p.reading, since = p.since;
  facts.push(`Your reading: ${pct1(r.used)}% used, entered ${now - r.at < HOUR ? "just now" : daysText(now - r.at) + " ago"}. Resets in ${daysText(r.resetAt - now)}.`);
  if (since && since.tokens <= 0) facts.push("No use on this Mac since the reading.");
  else if (since) facts.push(`Since the reading this Mac used ${tokenWords(since.tokens)} tokens${since.pct != null ? `, about ${since.pct}% more of the plan` : ""}.`);
  else facts.push("Tokens since the reading are counted once the token report has run.");
  if (since && since.tokens > 0 && since.pct == null) facts.push("Not enough use counted before the reading to turn tokens into a percent: the reading is used as it is.");
  facts.push("Use on other computers is not counted here: enter a new reading to catch it up.");
  return {line, facts};
}
