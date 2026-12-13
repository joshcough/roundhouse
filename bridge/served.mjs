// bridge/served.mjs: words the bridge decides once and serves, so the board, the app and the terminal never build their
// own (docs/plans/2026-12-12-convention-audit.md B1; to-do #179). tests/contract/served.json holds every value (made by
// tools/served-contract.mjs); the board's ServedContractSpec.purs and the app's ServedContractTests.swift draw it.

// The AI state (server.mjs aiStateOf: live, busy, deaf, offline), served as `aiText` beside `aiState`:
//   label    the short words beside the connection dot ("" when Claude is listening)
//   tip      the dot's tooltip (a client may add when it last checked)
//   warning  the line over the chat (null when Claude is listening)
// A client that gets a state with no aiText (an older bridge) or a state it does not know shows UNKNOWN, never "offline".
export const AI_STATES = ["live", "busy", "deaf", "offline"];
const AI_TEXT = {
  live: {label: "", tip: "Connected · Claude is listening", warning: null},
  busy: {label: "Claude busy", tip: "Connected · Claude is busy and will see messages shortly", warning: "Claude is busy and will see it shortly"},
  deaf: {label: "Claude not listening", tip: "Connected · Claude is not listening right now; it gets messages at its next turn", warning: "Claude is not listening right now; it gets your message at its next turn"},
  offline: {label: "Claude not running", tip: "Connected · Claude is not running on the Mac; messages wait for it", warning: "Claude is not running on the Mac; your message waits for it"},
};
export const AI_TEXT_UNKNOWN = {label: "Claude: state unknown", tip: "Connected · the bridge sent an AI state this client does not know", warning: "Claude's state is unknown"};
export const aiText = state => AI_TEXT[state] || AI_TEXT_UNKNOWN;

// Who a quote strip names (replyTo `who`; to-do #179): "You" (his message), "Claude" (a note), "To-do #3", "Agent" /
// "Job" / "Service" (a Work row by its work kind), "<one> <ref>" for a change ("MR !69", with the coordinator's
// --changes-names word; "Change" when none is set). Stored with the quote when the bridge makes it.
export function replyWho(r, names = null) {
  if (!r || typeof r !== "object") return "";
  switch (r.kind) {
    case "msg": return "You";
    case "note": return "Claude";
    case "todo": return r.id > 0 ? "To-do #" + r.id : "To do";
    case "agent": return r.work === "job" ? "Job" : r.work === "service" ? "Service" : "Agent";
    case "change": { const one = names && names.one ? String(names.one) : "Change"; return r.ref ? one + " " + r.ref : one; }
    default: return "Unknown";
  }
}

// ---- times (to-do #195; convention audit B3): ONE spec for how long ago, which every client's formatter must match.
// The bridge serves the time (epoch ms) and the clients format it locally (it ticks), each through these rules;
// tests/contract/served.json `times` holds cases from these functions that the board, the app and the terminal board run.
//   span        "under 1m", "42m", "1h 05m" (under 48 h), "3d"
//   ago         "just now" (under a minute), else span + " ago"
//   secondsAgo  "5 s ago" (under a minute), else ago: a "checked …" line, where seconds matter
export function spanText(ms) {
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m < 1) return "under 1m";
  if (m < 60) return m + "m";
  if (m < 48 * 60) return Math.floor(m / 60) + "h " + String(m % 60).padStart(2, "0") + "m";
  return Math.floor(m / 1440) + "d";
}
export const agoText = ms => ms < 60000 ? "just now" : spanText(ms) + " ago";
export const secondsAgoText = ms => { const s = Math.floor(Math.max(0, ms) / 1000); return s < 60 ? s + " s ago" : agoText(ms); };
export const TIME_CASES_MS = [0, 999, 5000, 59999, 60000, 61000, 119999, 42 * 60000, 59 * 60000 + 59999, 3600000, 65 * 60000, 47 * 3600000 + 59 * 60000, 48 * 3600000, 3 * 86400000 + 5000, -5000];

// ---- errors (to-do #195; convention audit B4): every error answer is {error: {message, code}}. A client switches on the
// code (a word that never changes) and shows the message; it never searches the message. A route may name its own
// code (ERROR_CODES_NAMED); otherwise the status's.
export const ERROR_CODES = {400: "bad-request", 401: "unauthorized", 403: "forbidden", 404: "not-found", 405: "bad-method", 408: "timeout", 409: "conflict", 410: "gone", 413: "too-large", 415: "bad-type", 429: "slow-down", 500: "bridge-error", 502: "upstream", 503: "unavailable", 504: "timeout"};
// Named codes a client acts on: already-open (a Mac confirmation is open: answer it first), bad-reply (a replyTo the
// bridge does not take: the message is not sent).
export const ERROR_CODES_NAMED = ["already-open", "bad-reply"];
export const errorCode = status => ERROR_CODES[status] || (status >= 500 ? "bridge-error" : "error");
// The body as sent: an error without a code gets its status's.
export function withErrorCode(status, body) {
  if (status < 400 || !body || typeof body !== "object" || !body.error || typeof body.error !== "object" || Array.isArray(body.error) || body.error.code) return body;
  return {...body, error: {...body.error, code: errorCode(status)}};
}

// ---- his words as shown (to-do #195; convention audit B3): an app's message is stored as sent ("<context>…</context>"
// block and a "[App] " or "[App · label] " tag first, for the AI); every client draws it without them. The bridge strips
// them once, here, and serves `text` already stripped on the thread and tick rows. The board's own rows (device "board")
// carry no tag: a "[x] " he typed there stays. The tag: "[", 1 to 40 characters with no "]" or line break, "] ".
export const APP_TAG_RE = /^\[[^\]\n]{1,40}\] /;
export function shownText(text, device = null) {
  let s = String(text == null ? "" : text);
  if (device === "board") return s.trim();
  if (s.startsWith("<context>")) { const i = s.indexOf("</context>"); if (i >= 0) s = s.slice(i + "</context>".length); }
  s = s.trim();
  return s.replace(APP_TAG_RE, "").trim();
}
export const SHOWN_TEXT_CASES = [
  ["[Piano] play it again", null], ["[Piano · Song 3] slower please", null], ["<context>song: x</context>\n[Piano] louder", null],
  ["[a]b] text", null], ["[not closed text", null], ["[" + "x".repeat(41) + "] too long a tag", null], ["[x] typed on the board", "board"],
  ["  plain words  ", null], ["[Piano]no space", null],
];
