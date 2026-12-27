// bridge/served.mjs: words the bridge decides once and serves, so the board, the app and the terminal never build their
// own (docs/plans/2026-12-12-convention-audit.md B1; to-do #179). tests/contract/served.json holds every value (made by
// tools/served-contract.mjs); the board's ServedContractSpec.purs and the app's ServedContractTests.swift draw it.

// Thin bridge M5 (docs/plans/2026-12-22-thin-m5-served-words.md): the AI state's words, the time spec and the relay
// usage's words live in views/words.mjs, which the board runs itself. Re-exported here: the bridge still serves `aiText`
// beside `aiState` (the legacy Swift panels read it) and the notices' words, made by the same file.
import {AI_STATES, AI_TEXT_UNKNOWN, aiText, spanText, agoText, secondsAgoText, TIME_CASES_MS, APPROVALS_OFF_TEXT, pctText, groupedText, usagePeak, usageWarningText} from "../views/words.mjs";
export {AI_STATES, AI_TEXT_UNKNOWN, aiText, spanText, agoText, secondsAgoText, TIME_CASES_MS, APPROVALS_OFF_TEXT, pctText, groupedText, usagePeak, usageWarningText};

// Who a quote strip names (replyTo `who`; to-do #179): "You" (his message), "Claude" (a note), "To-do #3", "Agent" /
// "Job" / "Service" (a Work row by its work kind), "<one> <ref>" for a change ("MR !69", with the coordinator's
// --changes-names word; "Change" when none is set), "Process" (a row of Work's Processes list), "Story owner/repo#14", "Ticket ABC-12" (a Work card). Stored with the quote when the bridge makes it.
export function replyWho(r, names = null) {
  if (!r || typeof r !== "object") return "";
  switch (r.kind) {
    case "msg": return "You";
    case "note": return "Claude";
    case "todo": return r.id > 0 ? "To-do #" + r.id : "To do";
    case "agent": return r.work === "job" ? "Job" : r.work === "service" ? "Service" : "Agent";
    case "change": { const one = names && names.one ? String(names.one) : "Change"; return r.ref ? one + " " + r.ref : one; }
    case "process": return "Process";
    case "story": return "Story " + r.ref;
    case "ticket": return "Ticket " + r.ref;
    default: return "Unknown";
  }
}

// ---- times (to-do #195; convention audit B3): the bridge serves the time (epoch ms) and every client formats it
// locally (it ticks) by views/words.mjs spanText / agoText / secondsAgoText (re-exported above); tests/contract/served.json
// `times` holds cases the board, the app and the terminal board run.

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
export const NOTICE_ACTIONS = ["settings", "approve"]; // approve (to-do #3653): the app asks for its approval now
// The words in a notice (APPROVALS_OFF_TEXT, usageWarningText, aiText's warning) are views/words.mjs's, which the board
// also draws the usage line in Settings and an older bridge's approvals line with. The list stays the bridge's: `since` is its
// memory (noticeClock), the relay usage is served only to the Mac's board, the watcher's words are server.mjs's.
const LEVEL_RANK = {error: 0, warning: 1, info: 2};
// What the bridge knows: the AI state (aiStateOf), the watcher (watcherInfo), whether a refusal has no card because
// approvals are off, and the relay's usage (phonerelay status().usage, or null). Errors first, then warnings, then info.
export function noticesOf({aiState = "live", watcher = null, approvalsOffRefusal = false, usage = null, unapproved = null} = {}) {
  const out = [];
  if (unapproved) out.push({id: "not-approved", level: "warning", text: `This ${unapproved.device} is not approved on your Mac: stars, ticks and answers from it are not saved.`, since: unapproved.since, action: {kind: "approve", label: "Ask for approval"}});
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
