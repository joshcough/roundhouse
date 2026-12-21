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
// --changes-names word; "Change" when none is set), "Story owner/repo#14", "Ticket ABC-12" (a Work card). Stored with the quote when the bridge makes it.
export function replyWho(r, names = null) {
  if (!r || typeof r !== "object") return "";
  switch (r.kind) {
    case "msg": return "You";
    case "note": return "Claude";
    case "todo": return r.id > 0 ? "To-do #" + r.id : "To do";
    case "agent": return r.work === "job" ? "Job" : r.work === "service" ? "Service" : "Agent";
    case "change": { const one = names && names.one ? String(names.one) : "Change"; return r.ref ? one + " " + r.ref : one; }
    case "story": return "Story " + r.ref;
    case "ticket": return "Ticket " + r.ref;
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

// ---- notices (to-do #309): one list of what is wrong or worth knowing, served as /v1/status `notices`, which every
// client draws in ONE place (the board: a line in its header that opens to the whole list) instead of a bar each.
//   {id, level, text, since, action?}
//   id      a word that never changes for the same condition (a client may remember one he hid)
//   level   "info" | "warning" | "error" (a level a client does not know is drawn as info, never dropped)
//   text    the words, decided here
//   since   epoch ms the condition began (as near as the bridge knows; the server stamps first sight)
//   action  optional {kind, label}: kind "settings" opens Settings; a kind a client does not know gets no button
// A client adds its own (a newer board to reload, a refused Settings request) in the same shape; the bridge never sees them.
export const NOTICE_LEVELS = ["info", "warning", "error"];
export const NOTICE_ACTIONS = ["settings"];
export const APPROVALS_OFF_TEXT = "Approvals are off on this bridge, so refused commands can't be allowed from here. Fix: run ~/bin/update-bridges.sh";
// The relay's usage numbers in words (the board's pctText and grouped draw the same).
export const pctText = p => { const t = Math.round(p * 10); return Math.trunc(t / 10) + (t % 10 === 0 ? "" : "." + Math.abs(t % 10)); };
export const groupedText = n => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const meterPct = (n, limit) => limit <= 0 ? 0 : Math.max(0, Math.min(100, n / limit * 100));
// The fuller of the relay's two free limits (Worker requests, Durable Object requests), in percent (the board's usagePeak).
export const usagePeak = u => Math.max(meterPct(+u.today || 0, +u.limit || 0), u.durableObjects == null ? 0 : meterPct(+u.durableObjects || 0, +u.limit || 0));
// The relay usage's 80% / 95% words (the board's usageWarning says the same under the usage bar in Settings).
export function usageWarningText(u) {
  if (!u || (u.level !== "warn" && u.level !== "error")) return null;
  const head = "The relay has used " + pctText(usagePeak(u)) + "% of Cloudflare's free " + groupedText(+u.limit || 0) + " requests for today.";
  return u.level === "error" ? head + " When they run out, the app's board and device approvals stop until 00:00 UTC; prompts stay on the Mac." : head + " The count resets at 00:00 UTC.";
}
const LEVEL_RANK = {error: 0, warning: 1, info: 2};
// What the bridge knows: the AI state (aiStateOf), the watcher (watcherInfo), whether a refusal has no card because
// approvals are off, and the relay's usage (phonerelay status().usage, or null). Errors first, then warnings, then info.
export function noticesOf({aiState = "live", watcher = null, approvalsOffRefusal = false, usage = null} = {}) {
  const out = [];
  if (approvalsOffRefusal) out.push({id: "approvals-off", level: "error", text: APPROVALS_OFF_TEXT});
  const budget = usageWarningText(usage);
  if (budget) out.push({id: "relay-budget", level: usage.level === "error" ? "error" : "warning", text: budget, action: {kind: "settings", label: "Settings"}});
  if (watcher && watcher.notListening && watcher.notice) out.push({id: "not-listening", level: "warning", text: watcher.notice, ...(watcher.downSince ? {since: watcher.downSince} : {})});
  else if (aiState === "offline" || aiState === "deaf") out.push({id: "ai-" + aiState, level: "warning", text: aiText(aiState).warning});
  else if (!AI_STATES.includes(aiState)) out.push({id: "ai-unknown", level: "warning", text: AI_TEXT_UNKNOWN.warning});
  // story #362: the ear guard woke Claude and its watcher runs again (the bridge serves this for 15 min)
  if (watcher && !watcher.notListening && watcher.restarted && watcher.restartedNotice) out.push({id: "watcher-restarted", level: "info", text: watcher.restartedNotice, ...(watcher.restarted.at ? {since: watcher.restarted.at} : {})});
  return out.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
}
// The server's memory of when each notice was first served: stamp(list, now) gives every notice a `since` (its own, or
// when it was first seen) and forgets the ones that are gone, so a notice that comes back starts again.
export function noticeClock() {
  const seen = new Map();
  return (list, now = Date.now()) => {
    const ids = new Set(list.map(n => n.id));
    for (const k of [...seen.keys()]) if (!ids.has(k)) seen.delete(k);
    return list.map(n => { if (!seen.has(n.id)) seen.set(n.id, n.since || now); return {...n, since: n.since || seen.get(n.id)}; });
  };
}
