// Story #326: search everything (docs/plans/2026-12-18-search.md). GET /v1/board/search?q=<words> answers one search box
// across the chat (the caller's own thread only: server.mjs gives this module the rows of boardAppFor(req) and nothing
// else), the to-dos, the workers (labels, briefs, reports) and the MRs. No index: a lowercased scan over what the bridge
// holds; 10,000 chat rows take a few milliseconds (tests/search.test.mjs times it over HTTP). Pure: no reads, no writes.
//   query: trimmed, at most QUERY_MAX characters, split on white space into at most WORDS_MAX words (lowercased, no
//   repeats); every word must be somewhere in the row (case-insensitive substring). No operators.
//   answer: {q, words, groups: [{kind, total, hits}]}, kinds in KINDS order, a kind with no hits left out, hits newest
//   first, at most `limit` a kind (total: all of them). A hit: {key, t, title, sub, field, snippet: {text, marks}};
//   key is the board's own row key (note:<id>, msg:<id>, todo:<n>, agent:<id>, change:<id>).
import {DEFAULT_APP, currentApp} from "../tools/apps.mjs";
import {shownText} from "./served.mjs";
import {changeRef} from "./changes.mjs";
import {plainWords} from "./stars.mjs";

export const QUERY_MAX = 200, WORDS_MAX = 8, QUERY_MIN = 2, HITS_MAX = 20, SNIPPET_MAX = 160;
export const KINDS = ["chat", "todos", "workers", "changes"];

// {words} or {error: [status, message]}.
export function parseQuery(raw) {
  const q = String(raw == null ? "" : raw).trim();
  if (q.length > QUERY_MAX) return {error: [400, `a search is at most ${QUERY_MAX} characters`]};
  const words = [...new Set(q.toLowerCase().split(/\s+/).filter(Boolean))];
  if (words.join("").length < QUERY_MIN) return {error: [400, "type at least 2 letters"]};
  if (words.length > WORDS_MAX) return {error: [400, `a search is at most ${WORDS_MAX} words`]};
  return {q, words};
}

const flat = s => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const hasAll = (lower, words) => { for (const w of words) if (!lower.includes(w)) return false; return true; };

// The words' places in `text` (already cut), non-overlapping, in order: [[start, length], ...].
export function marksIn(text, words) {
  const lower = text.toLowerCase(), found = [];
  for (const w of words) for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + w.length)) found.push([i, w.length]);
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  for (const [s, n] of found) {
    const last = out[out.length - 1];
    if (last && s < last[0] + last[1]) { if (s + n > last[0] + last[1]) last[1] = s + n - last[0]; continue; } // overlapping words: one run
    out.push([s, n]);
  }
  return out;
}

// At most `max` characters of `text` (white space collapsed) around the first word found, "…" where cut, and the marks.
export function snippetOf(text, words, max = SNIPPET_MAX) {
  const t = flat(text);
  if (t.length <= max) return {text: t, marks: marksIn(t, words)};
  const lower = t.toLowerCase();
  let at = -1;
  for (const w of words) { const i = lower.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
  let start = Math.max(0, at - Math.floor(max / 3));
  if (start + max > t.length) start = Math.max(0, t.length - max);
  const end = Math.min(t.length, start + max);
  let cut = t.slice(start, end);
  if (start > 0) cut = "\u2026" + cut.slice(1);
  if (end < t.length) cut = cut.slice(0, -1) + "\u2026";
  return {text: cut, marks: marksIn(cut, words)};
}

// The row matches when every word is somewhere in its fields (review 3: "relay parity" finds the worker labelled relay
// whose brief says parity). [fieldName, text] of the field holding the most of the words (a tie: the earlier field), or null.
// Code review: the match is on the raw text (plainWords drops "<...>" and "__", so "Map<String, Int>" must still find
// "string"); plainWords only draws the snippet (snippetText).
function firstMatch(fields, words) {
  const fs = [];
  for (const [name, text] of fields) if (text != null && text !== "") { const s = String(text); fs.push([name, s, s.toLowerCase()]); }
  if (!hasAll(fs.map(f => f[2]).join("\n"), words)) return null;
  let best = null, most = 0;
  for (const [name, s, lower] of fs) {
    const n = words.reduce((k, w) => k + (lower.includes(w) ? 1 : 0), 0);
    if (n > most) { best = [name, s]; most = n; }
  }
  return best;
}

// What a snippet shows: the field as the chat draws it (no Markdown marks or tags), unless that lost a matched word.
function snippetText(raw, words) {
  const p = plainWords(raw), lower = p.toLowerCase(), rawLower = String(raw).toLowerCase();
  return words.every(w => !rawLower.includes(w) || lower.includes(w)) ? p : flat(raw);
}

const appOf = v => currentApp(String(v == null || v === "" ? DEFAULT_APP : v).replace(/[^\w.-]/g, "_").slice(0, 40) || DEFAULT_APP);
// Who wrote a note, as the board names it (transcript.mjs noteWho).
const noteWho = from => { const f = String(from == null ? "" : from).trim(); return !f || f === "terminal" || f === "claude" ? "Claude" : f.slice(0, 60); };

// The chat rows of app `app` the thread shows (bridge/board.mjs boardThread: his acked rows that are not a hand-off, and
// every note), from the archive (history.mjs createArchive, or null) and the live boxes; a row in both is the live one.
// → [{kind: "msg"|"note", id, t, who, text}]
export function chatRows(archive, terminalBox, inboxBox, app) {
  const msgs = new Map(), notes = new Map();
  if (archive) for (const month of [...archive.months()].reverse()) {
    for (const m of archive.rows("terminal", month)) msgs.set(m.id, m);
    for (const n of archive.rows("inbox", month)) notes.set(n.id, n);
  }
  for (const m of (terminalBox && Array.isArray(terminalBox.msgs) ? terminalBox.msgs : [])) if (m) msgs.set(m.id, m);
  for (const n of (inboxBox && Array.isArray(inboxBox.notes) ? inboxBox.notes : [])) if (n) notes.set(n.id, n);
  const rows = [];
  for (const m of msgs.values()) {
    if (!m || !m.acked || m.fwd || m.kind === "reaction" || !Number.isFinite(+m.t) || appOf(m.app) !== app) continue;
    rows.push({kind: "msg", id: +m.id, t: +m.t, who: "You", text: shownText(m.text, m.device)});
  }
  for (const n of notes.values()) {
    if (!n || n.routine || !Number.isFinite(+n.t) || appOf(n.app) !== app) continue; // review 2: a routine note has no bubble to scroll to
    rows.push({kind: "note", id: +n.id, t: +n.t, who: noteWho(n.from), text: String(n.text == null ? "" : n.text)});
  }
  return rows;
}

const stepText = s => typeof s === "string" ? s : s && typeof s === "object" ? String(s.text || "") : "";
const todoSub = t => t.done ? "Done" : t.later ? "Later" : t.kind === "for-you" ? "For you" : "For Claude";
const agentEnd = a => +a.finishedAt || +a.endedAt || 0;
const agentT = a => agentEnd(a) || +a.stateAt || +a.lastAt || +a.startedAt || 0;
const stateWord = {running: "Running", queued: "Queued", done: "Done", failed: "Failed", stopped: "Stopped", paused: "Paused", waiting: "Waiting"};

// One kind's hits, newest first: {kind, total, hits}.
function groupOf(kind, hits, limit) {
  hits.sort((a, b) => b.t - a.t || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
  return {kind, total: hits.length, hits: hits.slice(0, limit)};
}

// The search: data = {chat: chatRows(...), todos: [row], agents: [row], changes: [row]}.
export function searchAll(data, words, {limit = HITS_MAX} = {}) {
  const d = data || {}, out = [];
  // The snippet is made only for the hits kept (code review: never for every match of a short word).
  const hit = (key, t, title, sub, m) => ({key, t, title, sub, field: m[0], raw: m[1]});
  const group = (kind, hits) => {
    const g = groupOf(kind, hits, limit);
    return {...g, hits: g.hits.map(({raw, ...x}) => ({...x, snippet: snippetOf(snippetText(raw, words), words)}))};
  };

  const chat = [];
  for (const r of d.chat || []) {
    const m = firstMatch([["text", r.text]], words);
    if (m) chat.push(hit((r.kind === "msg" ? "msg:" : "note:") + r.id, r.t, r.who, "", m));
  }
  out.push(group("chat", chat));

  const todos = [];
  for (const t of d.todos || []) {
    if (!t || t.id == null) continue;
    const m = firstMatch([["id", "#" + t.id], ["title", t.title], ["detail", t.detail], ["why", t.why], ["doneWhen", t.doneWhen], ["steps", Array.isArray(t.steps) ? t.steps.map(stepText).join("\n") : ""]], words);
    if (m) todos.push(hit("todo:" + t.id, +t.doneAt || +t.created || 0, "#" + t.id + " " + plainWords(t.title), todoSub(t), m));
  }
  out.push(group("todos", todos));

  const workers = [], seen = new Set();
  for (const a of d.agents || []) {
    if (!a || !a.id || a.task || seen.has(a.id)) continue; // a job (a background command) is not a worker; a row in both lists: the first (live) one
    seen.add(a.id);
    const m = firstMatch([["label", a.label], ["brief", a.brief], ["report", a.report]], words);
    if (m) workers.push(hit("agent:" + a.id, agentT(a), plainWords(a.label || "") || a.id, stateWord[a.state] || String(a.state || ""), m));
  }
  out.push(group("workers", workers));

  const changes = [];
  for (const c of d.changes || []) {
    if (!c || !c.id) continue;
    const m = firstMatch([["title", c.title], ["ref", changeRef(c)], ["changeId", c.id], ["branch", c.source]], words);
    if (m) changes.push(hit("change:" + c.id, +c.updated || +c.created || 0, plainWords(c.title || ""), [c.repo, changeRef(c), c.state].filter(Boolean).join(" \u00b7 "), m));
  }
  out.push(group("changes", changes));

  return {words, groups: out.filter(g => g.total > 0)};
}
