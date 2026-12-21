// views/words.mjs: the words the board draws for the bridge's state, made by the board itself (thin bridge M5,
// docs/plans/2026-12-22-thin-m5-served-words.md). The board runs these by FFI; bridge/served.mjs re-exports them, so the
// fields it still serves for its other clients (aiText for the legacy Swift panels, the notices' words) come from the
// same file. tests/contract/served.json holds their values (tools/served-contract.mjs).

// The AI state (server.mjs aiStateOf: live, busy, deaf, offline) in words:
//   label    the short words beside the connection dot ("" when Claude is listening)
//   tip      the dot's tooltip (a client may add when it last checked)
//   warning  the line over the chat (null when Claude is listening)
// A state this file does not know (a newer bridge's) is UNKNOWN, never "offline".
export const AI_STATES = ["live", "busy", "deaf", "offline"];
const AI_TEXT = {
  live: {label: "", tip: "Connected · Claude is listening", warning: null},
  busy: {label: "Claude busy", tip: "Connected · Claude is busy and will see messages shortly", warning: "Claude is busy and will see it shortly"},
  deaf: {label: "Claude not listening", tip: "Connected · Claude is not listening right now; it gets messages at its next turn", warning: "Claude is not listening right now; it gets your message at its next turn"},
  offline: {label: "Claude not running", tip: "Connected · Claude is not running on the Mac; messages wait for it", warning: "Claude is not running on the Mac; your message waits for it"},
};
export const AI_TEXT_UNKNOWN = {label: "Claude: state unknown", tip: "Connected · the bridge sent an AI state this client does not know", warning: "Claude's state is unknown"};
export const aiText = state => Object.prototype.hasOwnProperty.call(AI_TEXT, state) ? AI_TEXT[state] : AI_TEXT_UNKNOWN;

// ---- times (to-do #195; convention audit B3): ONE spec for how long ago, which every client's formatter follows.
//   span        "under 1m", "42m", "1h 05m" (under 48 h), "3d"
//   ago         "just now" (under a minute), else span + " ago"
//   secondsAgo  "5 s ago" (under a minute), else ago: a "checked …" line, where seconds matter
export function spanText(ms) {
  const m = Number.isFinite(+ms) ? Math.floor(Math.max(0, +ms) / 60000) : 0; // a time not known reads "under 1m", never "NaNd"
  if (m < 1) return "under 1m";
  if (m < 60) return m + "m";
  if (m < 48 * 60) return Math.floor(m / 60) + "h " + String(m % 60).padStart(2, "0") + "m";
  return Math.floor(m / 1440) + "d";
}
export const agoText = ms => ms < 60000 ? "just now" : spanText(ms) + " ago";
export const secondsAgoText = ms => { const s = Number.isFinite(+ms) ? Math.floor(Math.max(0, +ms) / 1000) : 0; return s < 60 ? s + " s ago" : agoText(ms); };
export const TIME_CASES_MS = [0, 999, 5000, 59999, 60000, 61000, 119999, 42 * 60000, 59 * 60000 + 59999, 3600000, 65 * 60000, 47 * 3600000 + 59 * 60000, 48 * 3600000, 3 * 86400000 + 5000, -5000];

// ---- the relay's usage in words (the usage line in Settings and the relay-budget notice say the same)
export const APPROVALS_OFF_TEXT = "Approvals are off on this bridge, so refused commands can't be allowed from here. Fix: run ~/bin/update-bridges.sh";
export const pctText = p => { const t = Math.round(p * 10); return Math.trunc(t / 10) + (t % 10 === 0 ? "" : "." + Math.abs(t % 10)); };
export const groupedText = n => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const meterPct = (n, limit) => limit <= 0 ? 0 : Math.max(0, Math.min(100, n / limit * 100));
// The fuller of the relay's two free limits (Worker requests, Durable Object requests), in percent.
export const usagePeak = u => Math.max(meterPct(+u.today || 0, +u.limit || 0), u.durableObjects == null ? 0 : meterPct(+u.durableObjects || 0, +u.limit || 0));
// The 80% / 95% words ({level: "warn" | "error", today, limit, durableObjects?}); null below them.
export function usageWarningText(u) {
  if (!u || (u.level !== "warn" && u.level !== "error")) return null;
  const head = "The relay has used " + pctText(usagePeak(u)) + "% of Cloudflare's free " + groupedText(+u.limit || 0) + " requests for today.";
  return u.level === "error" ? head + " When they run out, the app's board and device approvals stop until 00:00 UTC; prompts stay on the Mac." : head + " The count resets at 00:00 UTC.";
}
