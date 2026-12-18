// bridge/changes.mjs — the Changes panel (#1977, docs/plans/2026-12-09-changes-panel.md): one row per merge request or pull
// request, written by the coordinator (its CLI calls, or the poll script it starts) and read by the apps. The bridge only
// stores and serves: it holds no forge login, makes no outgoing call and never runs the poll. This file is pure: its
// imports are node:fs and node:path only (tests/changes.test.mjs holds the allow-list), so a way out cannot be added
// without that test being edited.
//   - written only from a process on this Mac: --change-upsert / --change-sync-file / --changes-names → POST /v1/changes,
//     --change-remove → POST /v1/changes/<id>/action {action: "remove"} (server.mjs localCallerError)
//   - read: GET /v1/changes[?since=last] → {last, changes, checkedAt?, names?} or {last, unchanged: true, checkedAt?}
// changes.json: {last, checkedAt?, names?: {one, many, review?}, changes: [row]}. Absent until the first write. A row is
// {id, ref?, repo?, title, url?, source?, target?, parent?, base?, state, role?, pipeline?, conflicts?, approvals?,
// comments?, agent?, agentLabel?, author?, updated?, created, endedAt?, rev}.
// role (#1997): whose change it is to him. mine (his or his agents'; stored as no role, so an old poll's rows and an old
// file read the same), review (someone asked him to review it), watch (open in a repo he watches). Served on every row.
// `last` goes up only on a real change (a write that changes nothing leaves it alone; checkedAt still moves), so
// ?since=last is the apps' cheap "anything new?". Upsert is a merge: a field left out keeps its value; `comments` given
// replaces the whole object; parent: null and agent: null clear. Bounded: 100 draft or open rows (a 101st is 409),
// merged and closed rows kept 30 days after endedAt and at most 100 (the oldest go): they are a copy of the forge's data.
// Served (changesView), decided once for every client: one flat list in tree order with depth, kids, orphan, then,
// retarget and look (see changesView). Forge text (titles, branches, comments) lives here and in GET /v1/changes only:
// a to-do wait keeps the id and the ref, the log the id and the state.
// Filters (#1998, the plan's "Filters" and "Review (Filters)"): changes.json may hold filters: {ignoreRepos, maxAgeDays}
// (absent = CHANGE_FILTER_DEFAULTS) and hidden: {repo?, age?} (counts only), and swept: [{row, at, why}] (a swept row's
// tombstone for 24 h, never served: changesRestore brings it back when a to-do waits on it again). A change a filter matches is not stored: a
// write skips a new one (changesUpsertMany) and changesSweep removes a stored one, unless it is pinned (changePins: a to-do
// waits on it, an agent is on it, the coordinator kept it, a hand-set stack, or a kept live change is drawn under it).
import fs from "node:fs";
import path from "node:path";

export const CHANGE_STATES = ["draft", "open", "merged", "closed"];
export const CHANGE_PIPELINES = ["running", "passed", "failed", "canceled", "none"];
export const CHANGE_ROLES = ["mine", "review", "watch"];
const ROLE_RANK = {mine: 0, review: 1, watch: 2};
export const CHANGES_OPEN_MAX = 100;
export const CHANGES_ENDED_MAX = 100;
export const CHANGES_ENDED_KEEP_MS = 30 * 24 * 3600 * 1000;
export const CHANGE_COMMENTS_MAX = 10;
export const CHANGE_BATCH_MAX = 100;
export const CHANGE_ID = /^[A-Za-z0-9._!#/-]{1,80}$/;
const LIVE = s => s === "draft" || s === "open";
export const CHANGE_FILTER_DEFAULTS = Object.freeze({ignoreRepos: Object.freeze([]), maxAgeDays: 365});
export const CHANGE_IGNORE_MAX = 50;
export const CHANGE_AGE_DAYS_MAX = 3650;
export const CHANGE_SWEPT_KEEP_MS = 24 * 3600 * 1000; // a swept row's tombstone (should-fix 2): a to-do that waits on it again in this time gets it back
export const CHANGE_SWEPT_MAX = 100;
export const CHANGE_AGENT_PIN_MS = 7 * 24 * 3600 * 1000; // an agent pin holds while its agent row is live, or finished less than this long ago
const IGNORE_ENTRY = /^[A-Za-z0-9._\/-]{1,100}$/;
const DAY_MS = 24 * 3600 * 1000;

const fail = (code, message) => Object.assign(new Error(message), {code});
// One line, at most max characters (an ellipsis marks the cut). Multi: newlines kept (comment text).
function text(v, max, multi = false) {
  let s = String(v == null ? "" : v);
  s = multi ? s.replace(/\r\n?/g, "\n").trim() : s.replace(/\s+/g, " ").trim();
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : s;
}
function when(v, name) { // ms, or an ISO time
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return Math.floor(v);
  const s = String(v == null ? "" : v).trim();
  if (/^\d+$/.test(s)) return +s;
  const t = Date.parse(s);
  if (!s || Number.isNaN(t)) throw fail(400, name + " is a time (ms or ISO)");
  return t;
}
const count = (v, name) => { const n = typeof v === "number" ? v : /^\s*\d+\s*$/.test(String(v)) ? +v : NaN; if (!Number.isInteger(n) || n < 0 || n > 99999) throw fail(400, name + " is a whole number"); return n; };

// The short name on screen: the stored ref, else the id's trailing !<n> or #<n>, else the id.
export const changeRef = row => row.ref || ((/[!#]\d+$/.exec(row.id) || [])[0]) || row.id;
// The repo a change belongs to, as auto-fix keys it (story #327, bridge/autofix.mjs): the lowercased path of its link before
// /pull/<n> or /-/merge_requests/<n> (owner/name, or group/sub/name); no such link: its lowercased repo.
// "" when neither gives a key of the ignore entries' alphabet.
export function changeRepoKey(row) {
  let p = ""; try { p = row && row.url ? new URL(String(row.url)).pathname : ""; } catch (err) { p = ""; }
  const m = /^\/(.+?)\/(?:-\/merge_requests|pull)\/\d+(?:\/.*)?$/.exec(p);
  const k = (m ? m[1] : String((row && row.repo) || "")).trim().toLowerCase();
  return IGNORE_ENTRY.test(k) && !k.includes("..") && !/\/\//.test(k) && !/^\/|\/$/.test(k) ? k : "";
}

// changes.json → the box; no file → an empty box; a file that does not parse → null ("not loaded": callers leave change
// waits alone and refuse writes rather than overwrite it).
export function changesLoad(file) {
  let raw; try { raw = fs.readFileSync(file, "utf8"); } catch (err) { return {last: 0, changes: []}; }
  try {
    const j = JSON.parse(raw);
    if (j && Array.isArray(j.changes)) {
      const box = {last: +j.last || 0, changes: j.changes.filter(c => c && typeof c.id === "string")};
      for (const c of box.changes) if (c.role != null && (c.role === "mine" || !CHANGE_ROLES.includes(c.role))) delete c.role; // an unknown role reads as mine (should-fix 8)
      const swept = sweptFrom(j.swept); if (swept) box.swept = swept;
      if (j.checkedAt) box.checkedAt = +j.checkedAt;
      if (j.names && j.names.one && j.names.many) box.names = {one: String(j.names.one), many: String(j.names.many), ...(j.names.review ? {review: String(j.names.review)} : {})};
      const f = filtersFrom(j.filters); if (f) box.filters = f; // kept by every writer (review R6): a bad entry is dropped, not the key
      const h = hiddenFrom(j.hidden); if (h) box.hidden = h;
      return box;
    }
  } catch (err) { /* not loaded */ }
  return null;
}
export function changesSave(file, box) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(box, null, 1));
  fs.renameSync(tmp, file);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Upsert one row from a body. findAgent(id) answers the agents row (own id or aka) or null. Answers {row, changed}.
// Throws {code: 400} on a bad body, {code: 409} past 100 draft or open rows. Mutates box only when it does not throw.
export function changesUpsert(box, b, now = Date.now(), findAgent = () => null) {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw fail(400, "a change is an object with an id");
  const id = String(b.id == null ? "" : b.id).trim();
  if (!CHANGE_ID.test(id)) throw fail(400, "a change id is 1 to 80 of A-Z a-z 0-9 . _ ! # / -, not " + JSON.stringify(id));
  const i = box.changes.findIndex(c => c.id === id), old = i >= 0 ? box.changes[i] : null;
  const r = old ? {...old} : {id};
  const has = k => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
  const str = (k, max) => { if (!has(k)) return; if (b[k] === null || b[k] === "") { delete r[k]; return; } r[k] = text(b[k], max); };
  if (has("title")) { const t = text(b.title, 300); if (!t) throw fail(400, "a change needs a title"); r.title = t; }
  if (has("state")) { if (!CHANGE_STATES.includes(b.state)) throw fail(400, "state is " + CHANGE_STATES.join(", ")); r.state = b.state; }
  if (!r.title || !r.state) throw fail(400, "a new change needs a title and a state");
  str("ref", 40); str("repo", 60); str("source", 200); str("target", 200); str("base", 200); str("author", 60);
  if (has("url")) {
    if (b.url === null || b.url === "") delete r.url;
    else {
      const u = String(b.url).trim(); let p; try { p = new URL(u); } catch (err) { p = null; }
      if (!p || !["https:", "http:"].includes(p.protocol) || u.length > 2000) throw fail(400, "url must be an https: or http: link");
      r.url = u;
    }
  }
  if (has("parent")) {
    if (b.parent === null || b.parent === "" || b.parent === "none") delete r.parent;
    else {
      const p = String(b.parent).trim();
      if (!CHANGE_ID.test(p)) throw fail(400, "parent is a change id, not " + JSON.stringify(p));
      if (p === id) throw fail(400, "a change cannot target itself");
      const byId = new Map(box.changes.map(c => [c.id, c])), seen = new Set();
      for (let at = p; at && !seen.has(at); at = (byId.get(at) || {}).parent) { // walk the stored parents from the new one
        if (at === id) throw fail(400, id + " targeting " + p + " would be a loop: " + p + " already targets " + id);
        seen.add(at);
      }
      r.parent = p;
    }
  }
  if (has("pipeline")) {
    if (b.pipeline === null || b.pipeline === "") delete r.pipeline;
    else { if (!CHANGE_PIPELINES.includes(b.pipeline)) throw fail(400, "pipeline is " + CHANGE_PIPELINES.join(", ")); r.pipeline = b.pipeline; }
  }
  if (has("role")) { // the value is never echoed: a refusal must not carry forge text
    if (b.role === null || b.role === "" || b.role === "mine") delete r.role;
    else { if (!CHANGE_ROLES.includes(b.role)) throw fail(400, "role is " + CHANGE_ROLES.join(", ")); r.role = b.role; }
  }
  if (has("conflicts")) { if (b.conflicts === true || b.conflicts === "yes") r.conflicts = true; else delete r.conflicts; }
  if (has("keep")) { if (b.keep === true || b.keep === "yes") r.keep = true; else delete r.keep; } // the coordinator's pin (#1998): kept despite the filters
  if (has("approvals")) {
    if (b.approvals === null) delete r.approvals;
    else {
      const a = b.approvals; if (!a || typeof a !== "object") throw fail(400, "approvals is {have, need?}");
      r.approvals = {have: count(a.have, "approvals.have"), ...(a.need != null && a.need !== "" ? {need: count(a.need, "approvals.need")} : {})};
    }
  }
  if (has("comments")) {
    if (b.comments === null) delete r.comments;
    else {
      const c = b.comments; if (!c || typeof c !== "object") throw fail(400, "comments is {open, total, latest?}");
      const latest = Array.isArray(c.latest) ? c.latest.slice(0, CHANGE_COMMENTS_MAX).map(x => {
        if (!x || typeof x !== "object") throw fail(400, "a comment is {author, text, at?, where?, resolved?}");
        const o = {author: text(x.author, 60), text: text(x.text, 500, true)};
        if (x.at != null && x.at !== "") o.at = when(x.at, "a comment's at");
        if (x.where) o.where = text(x.where, 200);
        if (x.resolved === true) o.resolved = true;
        return o;
      }) : [];
      r.comments = {open: count(c.open == null ? 0 : c.open, "comments.open"), total: count(c.total == null ? latest.length : c.total, "comments.total"), ...(latest.length ? {latest} : {})};
    }
  }
  if (has("agent")) {
    if (b.agent === null || b.agent === "" || b.agent === "none") { delete r.agent; delete r.agentLabel; }
    else {
      const given = text(b.agent, 80), a = findAgent(given);
      r.agent = a ? a.id : given;
      if (a) r.agentLabel = text(a.label || a.id, 120);
      else if (has("agentLabel") && b.agentLabel) r.agentLabel = text(b.agentLabel, 120); // the writer's word for an agent this bridge does not know
      else delete r.agentLabel;
    }
  }
  if (has("updated")) { if (b.updated === null) delete r.updated; else r.updated = when(b.updated, "updated"); }
  if (LIVE(r.state)) delete r.endedAt; else if (!r.endedAt || (old && LIVE(old.state))) r.endedAt = now;
  if (!old) r.created = now;
  const {rev: _r, ...rest} = r, {rev: _o, ...was} = old || {};
  if (old && same(rest, was)) return {row: old, changed: false};
  if (LIVE(r.state) && !(old && LIVE(old.state)) && box.changes.filter(c => LIVE(c.state)).length >= CHANGES_OPEN_MAX) throw fail(409, "already " + CHANGES_OPEN_MAX + " draft or open changes; mark some merged or closed, or remove them");
  r.rev = ++box.last;
  if (old) box.changes[i] = r; else box.changes.push(r);
  return {row: r, changed: true};
}
// Several rows in one request (--change-sync-file): all or none (a refusal names the row and leaves the box as it was).
// A row a filter matches is skipped (not stored, counted in out.skipped by reason) when its id is not stored and its body
// gives none of agent, keep, parent, base (review R3). The check comes before the row is validated, so a filtered row is
// never validated, never named in a refusal and never logged. A stored row is always updated: it is pinned, or the
// caller's changesSweep takes it.
export function changesUpsertMany(box, rows, now = Date.now(), findAgent = () => null) {
  if (!Array.isArray(rows)) throw fail(400, "changes is a list of rows");
  if (rows.length > CHANGE_BATCH_MAX) throw fail(400, "at most " + CHANGE_BATCH_MAX + " changes in one request");
  const work = structuredClone(box), out = [], skipped = {}, f = changesFilters(box);
  const stored = new Set(box.changes.map(c => c.id));
  const pinsItself = b => ["agent", "keep", "parent", "base"].some(k => b[k] != null && b[k] !== "" && b[k] !== false && b[k] !== "none" && b[k] !== "no");
  rows.forEach((b, k) => {
    if (b && typeof b === "object" && !Array.isArray(b) && !stored.has(String(b.id == null ? "" : b.id).trim()) && !pinsItself(b)) {
      const why = changeFilterMatch(b, f, now);
      if (why) { skipped[why] = (skipped[why] || 0) + 1; return; }
    }
    try { out.push(changesUpsert(work, b, now, findAgent)); }
    catch (err) { throw fail(err.code || 400, "change " + (k + 1) + (b && b.id ? " (" + String(b.id).slice(0, 80) + ")" : "") + ": " + err.message); }
  });
  if (work.swept) { const w = new Set(out.map(o => o.row.id)); work.swept = work.swept.filter(t => !w.has(t.row.id)); if (!work.swept.length) delete work.swept; } // written again: the tombstone is stale
  Object.assign(box, work);
  if (!work.swept) delete box.swept;
  out.skipped = skipped;
  return out;
}
// Drops one row. Throws {code: 404} for an unknown id.
export function changesRemove(box, id) {
  const i = box.changes.findIndex(c => c.id === id);
  if (i < 0) throw fail(404, "no change " + id);
  const [row] = box.changes.splice(i, 1);
  box.last++;
  return row;
}
// The words on screen: {one: "MR", many: "MRs"} (12 characters each), and optionally review: the header over the rows he
// is asked to review (24 characters; default "To review"). null goes back to Change / Changes.
export function changesNames(box, names) {
  if (names === null) { if (!box.names) return false; delete box.names; box.last++; return true; }
  if (!names || typeof names !== "object") throw fail(400, "names is {one, many, review?}");
  const one = text(names.one, 12), many = text(names.many, 12);
  if (!one || !many || [...String(names.one).trim()].length > 12 || [...String(names.many).trim()].length > 12) throw fail(400, "names are {one, many}, 1 to 12 characters each");
  const n = {one, many};
  if (names.review != null && names.review !== "") {
    const rv = text(names.review, 24);
    if (!rv || [...String(names.review).trim()].length > 24) throw fail(400, "names.review is 1 to 24 characters");
    n.review = rv;
  }
  if (same(box.names, n)) return false;
  box.names = n; box.last++;
  return true;
}
// Merged and closed rows past 30 days after endedAt go, then the oldest past 100. Answers how many went.
export function changesPrune(box, now = Date.now()) {
  const ended = box.changes.filter(c => !LIVE(c.state)).sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
  const drop = new Set(ended.filter((c, k) => k >= CHANGES_ENDED_MAX || now - (c.endedAt || 0) > CHANGES_ENDED_KEEP_MS).map(c => c.id));
  if (!drop.size) return 0;
  box.changes = box.changes.filter(c => !drop.has(c.id));
  box.last++;
  return drop.size;
}

// ---- Filters (#1998)
// filters: {ignoreRepos: [entry], maxAgeDays}. An entry with no "/" matches a row's repo (without case), or, for a row with
// no repo, the id's part before its last ! or # (or that part's last path segment). An entry with a "/" (owner/name,
// group/sub/name) matches when the row's url path starts with /<entry>/, or the id's part is exactly it. maxAgeDays 0 is
// off; else a row whose `updated` (the forge's last-updated time, ms or ISO) is more than that many days before now is
// old; a row with no `updated` is never old. Answers "repo", "age" or null. The poll template in claude-skills holds a
// copy of this rule; tests/fixtures/change-filters.json is run against both so they cannot drift.
export function changeFilterMatch(row, filters, now = Date.now()) {
  const f = filters || CHANGE_FILTER_DEFAULTS, lc = v => String(v == null ? "" : v).toLowerCase();
  const repo = lc(row.repo), idPart = row.repo ? "" : lc((/^(.+)[!#][^!#]*$/.exec(String(row.id || "")) || [])[1]);
  let urlPath = ""; try { urlPath = row.url ? lc(new URL(String(row.url)).pathname) : ""; } catch (err) { urlPath = ""; }
  for (const e0 of f.ignoreRepos || []) {
    const e = lc(e0);
    if (!e) continue;
    if (e.includes("/") ? urlPath.startsWith("/" + e + "/") || idPart === e : repo === e || idPart === e || idPart.endsWith("/" + e)) return "repo";
  }
  const days = +f.maxAgeDays || 0, u = typeof row.updated === "number" ? row.updated : Date.parse(String(row.updated == null ? "" : row.updated));
  if (days > 0 && Number.isFinite(u) && now - u > days * DAY_MS) return "age";
  return null;
}
const ignoreEntry = v => { const e = String(v == null ? "" : v).trim().replace(/^\/+|\/+$/g, ""); return IGNORE_ENTRY.test(e) && !/\/\//.test(e) ? e : null; };
const ageDays = v => { const n = typeof v === "number" ? v : /^\s*\d+\s*$/.test(String(v)) ? +v : NaN; return Number.isInteger(n) && n >= 0 && n <= CHANGE_AGE_DAYS_MAX ? n : null; };
// A stored filters object, validated (bad entries dropped, duplicates without case dropped, 50 at most), or null.
function filtersFrom(j) {
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const list = [], seen = new Set();
  for (const v of Array.isArray(j.ignoreRepos) ? j.ignoreRepos : []) { const e = ignoreEntry(v); if (e && !seen.has(e.toLowerCase()) && list.length < CHANGE_IGNORE_MAX) { seen.add(e.toLowerCase()); list.push(e); } }
  const age = ageDays(j.maxAgeDays);
  return {ignoreRepos: list, maxAgeDays: age == null ? CHANGE_FILTER_DEFAULTS.maxAgeDays : age};
}
function hiddenFrom(j) {
  if (!j || typeof j !== "object") return null;
  const h = {};
  for (const k of ["repo", "age"]) { const n = Math.floor(+j[k]); if (n > 0 && n <= 99999) h[k] = n; }
  return Object.keys(h).length ? h : null;
}
// The effective filters (a copy): the stored ones, else the defaults.
export const changesFilters = box => box.filters ? {ignoreRepos: [...box.filters.ignoreRepos], maxAgeDays: box.filters.maxAgeDays} : {ignoreRepos: [], maxAgeDays: CHANGE_FILTER_DEFAULTS.maxAgeDays};
export const changesHiddenCount = box => box.hidden ? (box.hidden.repo || 0) + (box.hidden.age || 0) : 0;
// A patch: {ignoreRemove?: [..], ignoreAdd?: [..], maxAgeDays?: n} (combined, applied in that order) or {reset: true}
// alone (allowReset only: the CLI on this Mac; it would wipe another device's entries). Entries keep the spelling first
// given and are de-duplicated without case; 50 at most after that. Refusals are fixed words: a value is never echoed.
// Answers whether the filters changed (last moves once when they did). Throws {code: 400}; the box is left as it was.
export function changesFiltersPatch(box, patch, {allowReset = false} = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw fail(400, "a filters patch is {ignoreAdd, ignoreRemove, maxAgeDays} or {reset: true}");
  const keys = Object.keys(patch).filter(k => patch[k] !== undefined);
  if (!keys.length || keys.some(k => !["ignoreAdd", "ignoreRemove", "maxAgeDays", "reset"].includes(k))) throw fail(400, "a filters patch is {ignoreAdd, ignoreRemove, maxAgeDays} or {reset: true}");
  if (keys.includes("reset")) {
    if (keys.length > 1 || patch.reset !== true) throw fail(400, "reset is {reset: true}, alone");
    if (!allowReset) throw fail(403, "reset is taken only from the CLI on the Mac");
    if (!box.filters) return false;
    delete box.filters; box.last++;
    return true;
  }
  const list = k => { if (patch[k] == null) return []; const a = Array.isArray(patch[k]) ? patch[k] : [patch[k]]; if (a.length > CHANGE_IGNORE_MAX) throw fail(400, "at most " + CHANGE_IGNORE_MAX + " ignored repos"); return a.map(v => { const e = ignoreEntry(v); if (!e) throw fail(400, "an ignored repo is 1 to 100 of A-Z a-z 0-9 . _ - /"); return e; }); };
  const add = list("ignoreAdd"), remove = new Set(list("ignoreRemove").map(e => e.toLowerCase()));
  const cur = changesFilters(box);
  let age = cur.maxAgeDays;
  if (patch.maxAgeDays !== undefined) { age = ageDays(patch.maxAgeDays); if (age == null) throw fail(400, "maxAgeDays is 0 (off) or a whole number of days, 1 to " + CHANGE_AGE_DAYS_MAX); }
  const next = cur.ignoreRepos.filter(e => !remove.has(e.toLowerCase()));
  for (const e of add) if (!next.some(x => x.toLowerCase() === e.toLowerCase())) next.push(e);
  if (next.length > CHANGE_IGNORE_MAX) throw fail(400, "at most " + CHANGE_IGNORE_MAX + " ignored repos");
  const f = {ignoreRepos: next, maxAgeDays: age};
  if (box.filters && same(box.filters, f)) return false;
  if (!box.filters && same(changesFilters(box), f) && patch.maxAgeDays === undefined && !add.length) return false; // nothing to store: still the defaults
  // a loosened filter's count is stale (should-fix 1): the age limit off or raised drops hidden.age; a repo un-ignored (or
  // none left) drops hidden.repo. The counts are per reason, not per repo, so the next poll round counts them again.
  const h = {...(box.hidden || {})};
  if (age === 0 || (cur.maxAgeDays && age > cur.maxAgeDays)) h.age = 0;
  if (!next.length || cur.ignoreRepos.some(e => remove.has(e.toLowerCase()))) h.repo = 0;
  changesHiddenSet(box, h, false);
  box.filters = f; box.last++;
  return true;
}
// For each stored row a filter matches: {filtered: "repo"|"age", pin: reason|null}. waited: a Set of change ids an open to-do
// waits on. The first pin that holds: wait (any state), then, while draft or open, agent, keep, stack (a hand-set parent or
// base: the forge cannot give those back), kids (a draft or open row drawn under it stays: it is not matched, or kept).
// agentHolds(agent id) (optional): whether an agent still pins its change (should-fix 4: false once its row is finished
// more than CHANGE_AGENT_PIN_MS or gone). Left out, every agent pins. The row's agent field is never erased here.
export function changePins(box, waited, now = Date.now(), agentHolds = null) {
  const f = changesFilters(box), out = new Map(), match = new Map();
  for (const c of box.changes) { const m = changeFilterMatch(c, f, now); if (m) match.set(c.id, m); }
  if (!match.size) return out;
  const {kids} = changesParents(box.changes), memo = new Map();
  const own = c => waited && waited.has(c.id) ? "wait" : !LIVE(c.state) ? null : c.agent && (!agentHolds || agentHolds(c.agent)) ? "agent" : c.keep ? "keep" : c.parent || c.base ? "stack" : null;
  const pinOf = c => {
    if (memo.has(c.id)) return memo.get(c.id);
    memo.set(c.id, null); // the tree has no loops (changesParents cuts them); this guards a hand-edited file anyway
    const p = own(c) || ((kids.get(c.id) || []).some(k => LIVE(k.state) && (!match.has(k.id) || pinOf(k))) ? "kids" : null);
    memo.set(c.id, p);
    return p;
  };
  for (const c of box.changes) if (match.has(c.id)) out.set(c.id, {filtered: match.get(c.id), pin: pinOf(c)});
  return out;
}
// The filters' dry run (convention audit B2, to-do #195): what each patch WOULD take out of the list, decided by the same
// rule and pins as the sweep, so a client shows "3 leave" without a copy of either. patches: 1 to CHANGE_IGNORE_MAX
// filter patches (changesFiltersPatch's shape; reset is refused); each is tried alone on a copy of the box. Answers
// [{leave, repo, age, ids}] in the patches' order: how many stored rows the sweep would take (and by which filter), and
// their ids. waited: the change ids open to-dos wait on (null: none). The box is never changed. Throws {code: 400}.
export function changesFiltersDryRun(box, patches, waited = null, now = Date.now(), agentHolds = null) {
  if (!Array.isArray(patches) || !patches.length || patches.length > CHANGE_IGNORE_MAX) throw fail(400, "a dry run is {patches: [1 to " + CHANGE_IGNORE_MAX + " filter patches]}");
  return patches.map(p => {
    if (p && typeof p === "object" && p.reset !== undefined) throw fail(400, "a dry run takes no reset");
    const copy = {...box, changes: box.changes.slice(), ...(box.filters ? {filters: {...box.filters, ignoreRepos: [...box.filters.ignoreRepos]}} : {}), ...(box.hidden ? {hidden: {...box.hidden}} : {})};
    changesFiltersPatch(copy, p);
    const out = {leave: 0, repo: 0, age: 0, ids: []};
    for (const [id, x] of changePins(copy, waited || new Set(), now, agentHolds)) if (!x.pin) { out.leave++; out[x.filtered]++; out.ids.push(id); }
    return out;
  });
}
// Removes every stored row a filter matches that has no pin, and adds the counts to hidden (review R4). waited null (the
// to-dos could not be read) sweeps nothing (review R2). A swept draft or open row holds nothing the forge cannot give back:
// agent, keep, parent and base are pins. Answers {repo, age} removed (both 0 when nothing went); last moves once.
// Each swept row leaves a tombstone ({row, at, why}) for CHANGE_SWEPT_KEEP_MS (should-fix 2): a to-do that waits on it
// again (an undone tick) gets it back through changesRestore instead of a "gone" wait.
export function changesSweep(box, waited, now = Date.now(), agentHolds = null) {
  const gone = {repo: 0, age: 0};
  if (!waited) return gone;
  const pins = changePins(box, waited, now, agentHolds), drop = new Set();
  for (const [id, p] of pins) if (!p.pin) { drop.add(id); gone[p.filtered]++; }
  if (!drop.size) return gone;
  const tomb = box.changes.filter(c => drop.has(c.id)).map(row => ({row, at: now, why: pins.get(row.id).filtered}));
  box.swept = [...(box.swept || []).filter(t => !drop.has(t.row.id) && now - t.at < CHANGE_SWEPT_KEEP_MS), ...tomb].slice(-CHANGE_SWEPT_MAX);
  box.changes = box.changes.filter(c => !drop.has(c.id));
  changesHiddenSet(box, {repo: ((box.hidden || {}).repo || 0) + gone.repo, age: ((box.hidden || {}).age || 0) + gone.age}, false);
  box.last++;
  return gone;
}
// Brings back swept rows (should-fix 2) whose ids are in `ids` (the changes a to-do waits on again), when the tombstone is
// younger than CHANGE_SWEPT_KEEP_MS and the row is not stored. A draft or open row past the open cap stays a tombstone.
// Each one taken back comes off hidden. Old tombstones go. Answers how many came back; last moves when anything changed.
export function changesRestore(box, ids, now = Date.now()) {
  const want = new Set(ids || []);
  const before = (box.swept || []).length;
  let swept = (box.swept || []).filter(t => now - t.at < CHANGE_SWEPT_KEEP_MS), n = 0;
  const h = {...(box.hidden || {})};
  for (const t of [...swept]) {
    if (!want.has(t.row.id) || box.changes.some(c => c.id === t.row.id)) continue;
    if (LIVE(t.row.state) && box.changes.filter(c => LIVE(c.state)).length >= CHANGES_OPEN_MAX) continue;
    swept = swept.filter(x => x !== t);
    box.changes.push({...t.row, rev: box.last + 1});
    box.last++;
    if (h[t.why]) h[t.why]--;
    n++;
  }
  if (swept.length !== before) { if (swept.length) box.swept = swept; else delete box.swept; }
  if (n) changesHiddenSet(box, h, false);
  return n;
}
// Drops the tombstones past CHANGE_SWEPT_KEEP_MS (they can no longer come back): the timer's call, so a swept row's text
// leaves the file on time even when nothing else is swept or restored. Answers how many went; last does not move (a
// tombstone is never served).
export function changesSweptExpire(box, now = Date.now()) {
  const had = (box.swept || []).length;
  if (!had) return 0;
  const keep = box.swept.filter(t => now - t.at < CHANGE_SWEPT_KEEP_MS);
  if (keep.length) box.swept = keep; else delete box.swept;
  return had - keep.length;
}
function sweptFrom(j) {
  if (!Array.isArray(j)) return null;
  const out = j.filter(t => t && t.row && typeof t.row.id === "string" && Number.isFinite(+t.at) && (t.why === "repo" || t.why === "age")).slice(-CHANGE_SWEPT_MAX).map(t => ({row: t.row, at: +t.at, why: t.why}));
  return out.length ? out : null;
}
// Sets hidden ({repo, age}; zeros drop out, all zero drops the key). Answers whether it changed; last moves when it did.
export function changesHiddenSet(box, h, bump = true) {
  const n = hiddenFrom(h);
  if (same(box.hidden || null, n)) return false;
  if (n) box.hidden = n; else delete box.hidden;
  if (bump) box.last++;
  return true;
}

// The parent each row is drawn under (see changesView), loops cut: {byId, parentOf: Map(id → parent id), kids: Map(id → rows)}.
function changesParents(rows) {
  const byId = new Map(rows.map(c => [c.id, c]));
  const parentOf = new Map();
  for (const c of rows) {
    if (c.parent) { if (byId.has(c.parent) && c.parent !== c.id) parentOf.set(c.id, c.parent); continue; }
    if (!c.target) continue;
    const cand = rows.filter(x => x.id !== c.id && x.source === c.target && x.source !== x.target && (x.repo || "") === (c.repo || "")); // source = target: a fork's change (its main into main), never a branch to stack on
    const pick = cand.filter(x => LIVE(x.state)).sort(newestFirst)[0] || cand.filter(x => x.state === "merged").sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))[0];
    if (pick) parentOf.set(c.id, pick.id);
  }
  for (const c of rows) { // cut every loop: walk up; the first row seen twice loses its parent
    const seen = new Set();
    for (let at = c.id; parentOf.has(at);) {
      seen.add(at);
      const up = parentOf.get(at);
      if (seen.has(up)) { parentOf.delete(at); break; }
      at = up;
    }
  }
  const kids = new Map();
  for (const [k, p] of parentOf) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(byId.get(k)); }
  return {byId, parentOf, kids};
}

// GET /v1/changes[?since=n]. Each served row is the stored row plus ref (always), and:
//   depth   its place under its tracked ancestors (0 = a root)
//   kids    tracked rows drawn under it (served order)
//   orphan  its stored parent's id when that parent is not tracked (drawn as a root)
//   then    where it lands once its tracked parents are in: base, else the parent's own landing, else its target
//   retarget {to?}  its tracked parent is merged and it is still draft or open
//   look    why it needs a look (draft and open rows only): comments, pipeline, conflicts, retarget, parent-closed
//   role    mine, review or watch (#1997; a row stored with none is mine)
//   fix     {text}: the "Fix it" message for his own live row with a failed pipeline or open comments (changeFix)
//   pin, filtered  (#1998) only on a row a filter matches that a pin keeps: why it is still here (changePins)
// The answer carries filters (the effective ones) and hidden (when not zero) only while the store holds a row, stored
// filters or a hidden count, so a bridge that never had a change answers exactly as before. opts.waited: the change ids
// open to-dos wait on (for the pins; the caller reads the to-dos only when some row matches a filter).
// The parent: the stored one when tracked; with none stored, the tracked row in the same repo whose source is this row's
// target (an open one first, else the newest merged one; never a row whose own source is its target, which is a fork's
// change: with watched repos (#1997) a fork's main into main would take every change into main as its kid). A loop (a hand-edited file, two rows whose branches name each
// other) is cut: the row reached again is drawn as a root. Order: roots with a look in their subtree first, then newest
// (updated, else created); roots with nothing draft or open in their subtree last, newest endedAt first. Kids the same way.
// Live roots come grouped by role first (mine, then review, then watch), so a client draws one header per group: a row
// belongs to its root's group (a kid of another role stays in its tree).
export function changesView(box, since, {waited = null, now = Date.now(), agentHolds = null} = {}) {
  const head = {last: box.last, ...(box.checkedAt ? {checkedAt: box.checkedAt} : {})};
  if (since != null && since !== "" && +since === box.last) return {...head, unchanged: true};
  const rows = box.changes, {byId, parentOf, kids} = changesParents(rows), pins = changePins(box, waited, now, agentHolds);
  const lookOf = new Map();
  const landing = (c, seen = new Set()) => { // where c's work ends up once its tracked parents are in
    if (seen.has(c.id)) return c.target;
    seen.add(c.id);
    const p = parentOf.has(c.id) ? byId.get(parentOf.get(c.id)) : null;
    return p ? c.base || landing(p, seen) : c.target;
  };
  for (const c of rows) {
    const look = [], p = parentOf.has(c.id) ? byId.get(parentOf.get(c.id)) : null;
    if (LIVE(c.state)) {
      if (c.comments && c.comments.open > 0) look.push("comments");
      if (c.pipeline === "failed") look.push("pipeline");
      if (c.conflicts) look.push("conflicts");
      if (p && p.state === "merged") look.push("retarget");
      if (p && p.state === "closed") look.push("parent-closed");
    }
    lookOf.set(c.id, look);
  }
  const sub = new Map(); // id → {look, live} over its subtree
  const subOf = c => {
    if (sub.has(c.id)) return sub.get(c.id);
    const s = {look: lookOf.get(c.id).length > 0, live: LIVE(c.state)};
    sub.set(c.id, s);
    for (const k of kids.get(c.id) || []) { const t = subOf(k); s.look = s.look || t.look; s.live = s.live || t.live; }
    return s;
  };
  const order = (a, b) => {
    const sa = subOf(a), sb = subOf(b);
    if (sa.live !== sb.live) return sa.live ? -1 : 1;
    if (!sa.live) return (b.endedAt || 0) - (a.endedAt || 0) || newestFirst(a, b);
    const ra = ROLE_RANK[a.role] || 0, rb = ROLE_RANK[b.role] || 0;
    if (ra !== rb) return ra - rb;
    if (sa.look !== sb.look) return sa.look ? -1 : 1;
    return newestFirst(a, b);
  };
  const out = [], placed = new Set();
  const place = (c, depth) => {
    if (placed.has(c.id)) return;
    placed.add(c.id);
    const {...r} = c;
    r.ref = changeRef(c);
    r.role = c.role || "mine";
    r.depth = depth;
    const ks = (kids.get(c.id) || []).slice().sort(order);
    if (ks.length) r.kids = ks.map(k => k.id);
    if (c.parent && !byId.has(c.parent)) r.orphan = c.parent;
    const p = parentOf.has(c.id) ? byId.get(parentOf.get(c.id)) : null;
    if (p) { const then = landing(c); if (then) r.then = then; }
    if (p && p.state === "merged" && LIVE(c.state)) { const to = c.base || landing(p); r.retarget = to ? {to} : {}; }
    const look = lookOf.get(c.id);
    if (look.length) r.look = look;
    const fix = changeFix(c);
    if (fix) r.fix = fix;
    const pin = pins.get(c.id);
    if (pin && pin.pin) { r.pin = pin.pin; r.filtered = pin.filtered; }
    out.push(r);
    for (const k of ks) place(k, depth + 1);
  };
  for (const root of rows.filter(c => !parentOf.has(c.id)).sort(order)) place(root, 0);
  const filtered = rows.length || box.filters || changesHiddenCount(box) ? {filters: changesFilters(box), ...(changesHiddenCount(box) ? {hidden: {...box.hidden}} : {})} : {};
  return {...head, changes: out, ...(box.names ? {names: box.names} : {}), ...filtered};
}
// "Fix it" (#2006; convention audit B2, to-do #195): the one chat message a client sends for a row, decided here and served
// as `fix: {text}` ("Fix change shop-api!41: pipeline failed, 3 new comments"). Only his own (mine) draft or open rows, and
// only for a failed pipeline or open review comments; never forge text. Clients draw the button only when `fix` is served.
export function changeFix(c) {
  if (!LIVE(c.state) || (c.role || "mine") !== "mine") return null;
  const why = [];
  if (c.pipeline === "failed") why.push("pipeline failed");
  const n = c.comments && Number.isInteger(c.comments.open) ? c.comments.open : 0;
  if (n > 0) why.push(n + " new comment" + (n === 1 ? "" : "s"));
  return why.length ? {text: "Fix change " + c.id + ": " + why.join(", ")} : null;
}
const newestFirst = (a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// The CLI's --change-list lines, one a row, two spaces of indent a level (rows in the view's order):
//   shop-api!41 [open] Add rate limiter · → !40, then main · pipeline failed · comments 3/7 · agent "Rate limiter build"
// all: merged and closed rows too (by default only draft and open rows, and the merged or closed parents above them).
export function changesText(rows, {all = false} = {}) {
  const byId = new Map(rows.map(c => [c.id, c]));
  const liveBelow = new Map();
  const below = c => { if (liveBelow.has(c.id)) return liveBelow.get(c.id); liveBelow.set(c.id, false); const v = LIVE(c.state) || (c.kids || []).some(k => byId.has(k) && below(byId.get(k))); liveBelow.set(c.id, v); return v; };
  const shown = rows.filter(c => all || below(c));
  if (!shown.length) return all ? "no changes" : "no open changes";
  return shown.map(c => {
    const parent = byId.get((rows.find(x => (x.kids || []).includes(c.id)) || {}).id);
    const parts = [`${"  ".repeat(Math.min(c.depth || 0, 8))}${c.id} [${c.state}${c.role && c.role !== "mine" ? ", " + c.role : ""}] ${c.title}`];
    if (parent) parts.push(`→ ${parent.ref || changeRef(parent)}${c.then ? ", then " + c.then : ""}`);
    else if (c.orphan) parts.push(`→ ${c.orphan}${c.target ? " (" + c.target + ")" : ""}`);
    else if (c.source || c.target) parts.push(`${c.source || "?"} → ${c.target || "?"}`);
    if (c.retarget) parts.push("ready to retarget" + (c.retarget.to ? " to " + c.retarget.to : ""));
    if (c.look && c.look.includes("parent-closed")) parts.push("parent closed");
    if (c.pipeline && c.pipeline !== "none") parts.push("pipeline " + c.pipeline);
    if (c.conflicts) parts.push("conflicts");
    if (c.comments) parts.push(`comments ${c.comments.open}/${c.comments.total}`);
    if (c.approvals) parts.push(`approvals ${c.approvals.have}${c.approvals.need != null ? "/" + c.approvals.need : ""}`);
    if (c.agent) parts.push(`agent "${c.agentLabel || c.agent}"`);
    if (c.autofix && c.autofix.state) parts.push(`auto-fix ${c.autofix.state === "gave-up" ? "gave up" : c.autofix.state}${c.autofix.todo ? " (#" + c.autofix.todo + ")" : ""}`); // story #327 (bridge/autofix.mjs)
    if (c.pin) parts.push(`kept (${c.pin}, ${c.filtered === "age" ? "old" : "ignored repo"})`);
    return parts.join(" · ");
  }).join("\n");
}
