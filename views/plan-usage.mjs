// views/plan-usage.mjs: how plan usage is worded and ordered (thin bridge, audit M10). Pure functions of a window's key
// and numbers, so the board (Bridge/Types/PlanUsage.js, by FFI), the status line tool (tools/statusline-usage.mjs) and
// the bridge's pace words (bridge/pace.mjs) say the same thing. The bridge serves the facts (bridge/plan-usage.mjs usageView);
// the label and the order are made here.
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
