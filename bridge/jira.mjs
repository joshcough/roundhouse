// bridge/jira.mjs — the web board's Jira lane (docs/plans/2026-12-10-jira.md): his Jira lists (a name + a JQL query each,
// from the poll's config), as a snapshot the poll (tools/todo-sources-poll.mjs) sends. The bridge only stores and serves:
// it holds no Jira login, makes no outgoing call and never runs the poll. This file is pure: its imports are node:fs and
// node:path only (tests/jira.test.mjs holds the allow-list).
//   - written only from a process on this Mac: --jira-sync-file <file> → POST /v1/jira {host, lists}; --jira-clear →
//     POST /v1/jira {clear: true} (server.mjs localCallerError)
//   - read: GET /v1/jira[?since=last] → {configured: true, last, checkedAt, host, lists} or {last, unchanged: true}, or
//     {configured: false, last: 0} with no file. The web board reads it (BOARD_ROUTES).
// jira.json: {last, checkedAt, host, lists: [{name, jql, group?, rows: [row], total?, more?, error?, at?}]}. A row is
// {key, summary, status, cat, assignee?, type?, url, links?}; cat is Jira's status category (new, indeterminate, done or "").
// links (story #363): the row's blocks / blockedBy / parent tickets, for the Jira tab's graph.
// A post replaces the snapshot (the lists in the order sent). A list sent as {name, jql, error} keeps the rows (and `at`)
// the stored list of that name had, and shows the error: a failed fetch never empties a list. `last` goes up only on a
// real change. Bounded: 20 lists, 200 rows a list; a bad field refuses the whole post (400, naming the list and row).
import fs from "node:fs";
import path from "node:path";

export const JIRA_LISTS_MAX = 20, JIRA_ROWS_MAX = 200;
export const JIRA_NAME_MAX = 60, JIRA_JQL_MAX = 1000, JIRA_SUMMARY_MAX = 300, JIRA_FIELD_MAX = 80, JIRA_ERROR_MAX = 200;
export const JIRA_BODY_MAX = 4 * 1024 * 1024; // story #363: rows carry their links now (the poll drops them past 3 MB)
export const JIRA_CATS = ["new", "indeterminate", "done", ""];
export const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,19}-[1-9][0-9]{0,8}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}(:\d{1,5})?$/;
const URL_RX = /^https?:\/\/[A-Za-z0-9._~:\/?#\[\]@!&'()*+,;=%-]{1,490}$/;
const hasUserinfo = u => /^https?:\/\/[^\/?#]*@/.test(u);

const fail = (code, message) => Object.assign(new Error(message), {code});
// One line, at most max characters (an ellipsis marks the cut).
function text(v, max) {
  const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim(), chars = [...s];
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : s;
}

// jira.json → the box; no file → null (not configured); a file that does not parse → {bad: true}; after --jira-clear a
// tombstone {cleared: true, last} (not configured), so `last` never goes back and a board's ?since never matches a new snapshot.
export function jiraLoad(file) {
  let raw; try { raw = fs.readFileSync(file, "utf8"); } catch (err) { return null; }
  try {
    const j = JSON.parse(raw);
    if (j && j.cleared === true) return {cleared: true, last: +j.last || 0, lists: []};
    if (j && Array.isArray(j.lists)) return {last: +j.last || 0, checkedAt: +j.checkedAt || 0, host: String(j.host || ""), lists: j.lists.filter(l => l && typeof l.name === "string" && Array.isArray(l.rows))};
  } catch (err) { /* below */ }
  return {bad: true, last: 0, lists: []};
}

export function jiraSave(file, box) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(box, null, 1), {mode: 0o600});
  fs.renameSync(tmp, file);
}

// One row, checked. Throws a 400 naming where.
function jiraRow(r, where) {
  if (!r || typeof r !== "object" || Array.isArray(r)) throw fail(400, where + "not an object");
  const key = String(r.key == null ? "" : r.key);
  if (!JIRA_KEY.test(key)) throw fail(400, where + "key is like ABC-123");
  const summary = text(r.summary, JIRA_SUMMARY_MAX);
  if (!summary) throw fail(400, where + "needs a summary");
  const cat = r.cat == null ? "" : String(r.cat);
  if (!JIRA_CATS.includes(cat)) throw fail(400, where + "cat is new, indeterminate or done");
  const url = String(r.url == null ? "" : r.url);
  if (!URL_RX.test(url) || hasUserinfo(url)) throw fail(400, where + "url is not an http(s) link");
  const out = {key, summary, status: text(r.status, JIRA_FIELD_MAX), cat, url};
  for (const k of ["assignee", "type"]) { const v = text(r[k], JIRA_FIELD_MAX); if (v) out[k] = v; }
  if (r.links != null) { const links = jiraLinksCheck(r.links, where).filter(l => l.key !== key); if (links.length) out.links = links; } // a link to itself is dropped
  return out;
}

// Story #363 (docs/plans/2026-12-21-jira-graph.md): a row's blocks links and parent, for the Jira tab's graph:
// [{key, rel: blocks | blockedBy | parent, summary, status, cat}], at most JIRA_LINKS_MAX. Throws a 400 naming where.
export const JIRA_LINKS_MAX = 10, JIRA_LINK_SUMMARY_MAX = 120, JIRA_RELS = ["blocks", "blockedBy", "parent"];
function jiraLinksCheck(ls, where) {
  if (!Array.isArray(ls) || ls.length > JIRA_LINKS_MAX) throw fail(400, where + "links is a list of at most " + JIRA_LINKS_MAX);
  const seen = new Set();
  return ls.map((l, i) => {
    const at = where + "link " + (i + 1) + ": ";
    if (!l || typeof l !== "object" || Array.isArray(l)) throw fail(400, at + "not an object");
    const key = String(l.key == null ? "" : l.key);
    if (!JIRA_KEY.test(key)) throw fail(400, at + "key is like ABC-123");
    if (!JIRA_RELS.includes(l.rel)) throw fail(400, at + "rel is blocks, blockedBy or parent");
    const cat = l.cat == null ? "" : String(l.cat);
    if (!JIRA_CATS.includes(cat)) throw fail(400, at + "cat is new, indeterminate or done");
    return {key, rel: l.rel, summary: text(l.summary, JIRA_LINK_SUMMARY_MAX) || key, status: text(l.status, JIRA_FIELD_MAX), cat};
  }).filter(l => { const k = l.rel + " " + l.key; if (seen.has(k)) return false; seen.add(k); return true; });
}

// POST /v1/jira's body → the new snapshot's lists (all checked), or throws a 400.
export function jiraParse(b, old) {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw fail(400, "a Jira sync is {host, lists}");
  const host = String(b.host == null ? "" : b.host);
  if (!HOST.test(host)) throw fail(400, "host is the Jira host (acme.atlassian.net)");
  if (!Array.isArray(b.lists)) throw fail(400, "lists is a list");
  if (b.lists.length > JIRA_LISTS_MAX) throw fail(400, "at most " + JIRA_LISTS_MAX + " lists");
  const names = new Set(), oldBy = new Map(((old && old.host === host && old.lists) || []).map(l => [l.name, l]));
  const lists = b.lists.map((l, i) => {
    const where = "list " + (i + 1) + ": ";
    if (!l || typeof l !== "object" || Array.isArray(l)) throw fail(400, where + "not an object");
    const name = text(l.name, JIRA_NAME_MAX);
    if (!name) throw fail(400, where + "needs a name");
    if (names.has(name)) throw fail(400, where + "the name " + JSON.stringify(name) + " is used twice");
    names.add(name);
    const jql = String(l.jql == null ? "" : l.jql).replace(/\s+/g, " ").trim();
    if (!jql || jql.length > JIRA_JQL_MAX) throw fail(400, where + "jql is a query of at most " + JIRA_JQL_MAX + " characters");
    if (l.group != null && l.group !== "" && l.group !== "status") throw fail(400, where + "group is status or nothing");
    const out = {name, jql, ...(l.group === "status" ? {group: "status"} : {})};
    if (l.error != null && l.error !== "") {
      const prev = oldBy.get(name);
      out.rows = prev && prev.jql === jql ? prev.rows : [];
      if (prev && prev.jql === jql && prev.total != null) out.total = prev.total;
      if (prev && prev.jql === jql && prev.more) out.more = true;
      if (prev && prev.jql === jql && prev.at) out.at = prev.at;
      out.error = text(l.error, JIRA_ERROR_MAX);
      return out;
    }
    if (!Array.isArray(l.rows)) throw fail(400, where + "rows is a list");
    if (l.rows.length > JIRA_ROWS_MAX) throw fail(400, where + "at most " + JIRA_ROWS_MAX + " rows");
    const keys = new Set();
    out.rows = l.rows.map((r, k) => {
      const row = jiraRow(r, where + "row " + (k + 1) + ": ");
      if (keys.has(row.key)) throw fail(400, where + "row " + (k + 1) + ": " + row.key + " is listed twice");
      keys.add(row.key);
      return row;
    });
    if (l.more === true) out.more = true; // Jira Cloud's search gives no total: there are more than the rows
    if (l.total != null) { const n = +l.total; if (!Number.isInteger(n) || n < 0 || n > 1e7) throw fail(400, where + "total is a whole number"); if (n > out.rows.length) out.total = n; }
    return out;
  });
  return {host, lists};
}

// Apply a post to the box (mutates; answers whether anything changed). {clear: true} empties it (the caller deletes the file).
export function jiraSync(box, b, now = Date.now()) {
  const next = jiraParse(b, box);
  const stamp = l => (l.error ? l : {...l, at: now});
  const shape = x => JSON.stringify({host: x.host, lists: (x.lists || []).map(l => ({...l, at: undefined}))});
  const changed = shape(box) !== shape(next);
  box.host = next.host;
  box.lists = next.lists.map(stamp);
  box.checkedAt = now;
  if (changed) box.last = (+box.last || 0) + 1;
  return changed;
}

// GET /v1/jira: the snapshot, or {last, unchanged} when the caller's since is the current last.
export function jiraView(box, since) {
  if (box && box.cleared) return {configured: false, last: box.last};
  if (!box || box.bad) return {configured: false, last: 0, ...(box && box.bad ? {error: "jira.json does not parse; the next poll round rewrites it"} : {})};
  if (since != null && since !== "" && String(box.last) === String(since)) return {last: box.last, unchanged: true, checkedAt: box.checkedAt};
  return {configured: true, last: box.last, checkedAt: box.checkedAt, host: box.host, lists: box.lists};
}

// The CLI's one line for a sync answer.
export const jiraText = j => "jira: " + (j.lists || []).map(l => l.name + " " + (l.rows || []).length + (l.error ? " (not updated: " + l.error + ")" : "")).join(", ") + (j.changed === false ? " (no change)" : "");
