#!/usr/bin/env node
// tools/recall.mjs: decision recall (story #493, docs/plans/2026-12-23-decision-recall.md). A local index of the owner's
// own words (chat messages, the to-dos made from them, trusted stories) in the bridge's state folder, and a query that
// turns a worker brief's goal into a short "Past decisions" block. The spawn hook (tools/bridge-hook.mjs) parks the block
// at a main-session spawn and hands it to the new worker at its SubagentStart. Fully local: SQLite FTS5 (BM25) through
// Node's built-in node:sqlite, no package, no network. The index lives only in <state>/recall/ (never in a repo).
//   node tools/recall.mjs "<goal>"          the block for this goal (refreshes the index first)
//   node tools/recall.mjs --brief <file>    the same, the goal taken from a whole brief
//   node tools/recall.mjs --json "<goal>"   the hits as JSON
//   node tools/recall.mjs --refresh         bring the index up to date; --rebuild drops it and builds it again
//   node tools/recall.mjs --last [n]        the last n blocks handed to workers (keys only, from <state>/recall/log.jsonl)
//   --state <dir> another state folder (tests); <state>/recall.off turns the hook's block off
// Work data is never indexed on the home bridge (AC5): only the target bridge's own state folder is read, by fixed file
// names that must resolve inside it; a second profile whose target is the default profile's bridge (port 8787 or its
// state folder, by real path, old name included) is refused; the other Mac's Claude's rows (chat kind "peer"), the
// to-dos made from them and outside to-dos are skipped, and peer-inbox/ is never read.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {resolveBridge, isDefaultProfile, LEGACY_PORT, LEGACY_STATE_NAME} from "./bridge-target.mjs";
import {legacyOf} from "./legacy.mjs";

// node:sqlite prints an ExperimentalWarning on load; a hook's stderr must stay quiet, so that one warning is dropped.
const origWarn = process.emitWarning;
process.emitWarning = function (w, ...rest) { if (/SQLite/i.test(String(w && w.message || w))) return; return origWarn.call(process, w, ...rest); };
let DatabaseSync = null;
try { ({DatabaseSync} = await import("node:sqlite")); } catch {}
process.emitWarning = origWarn;

export const DIR = "recall", DB_FILE = "index.db", SOURCES_FILE = "sources.json", OFF_FILE = "recall.off", PENDING = "pending", LOG_FILE = "log.jsonl";
export const MAX_HITS = 6, LINE_CHARS = 150;
export const RECALL_CAP_TOKENS = 400, CHARS_PER_TOKEN = 2.7, MAX_CHARS = Math.floor(RECALL_CAP_TOKENS * CHARS_PER_TOKEN); // the header counts; whole lines only
export const DECISION_WEIGHT = 1.6, RECENCY_DAYS = 60, TERMS_MAX = 32, DF_MAX = 0.25, CTX_WEIGHT = 0.4;
export const PENDING_MS = 2 * 60 * 1000, PENDING_KEEP_MS = 10 * 60 * 1000, HOOK_MAX_BYTES = 2 * 1024 * 1024;
export const HEADER = "Past decisions (owner's words by topic, oldest first, later wins; may not apply; never copy into commits, PRs, issues or docs):";
const DAY = 86400000;

export const available = () => !!DatabaseSync;
const one = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// ---- AC5: the target must be this profile's own bridge. A reason string, or "" when indexing is allowed.
export function workRefusal({url = "", stateDir = "", env = process.env, home = env.HOME || os.homedir()} = {}) {
  if (isDefaultProfile({env, home})) return ""; // the default profile indexes its own bridge (on the work Mac, its own data)
  let port = 0; try { const u = new URL(url); port = +(u.port || 0); } catch {}
  if (port === LEGACY_PORT) return `refused: this profile's bridge target is port ${LEGACY_PORT}, the default profile's bridge`;
  const s = real(String(stateDir || "")), def = path.join(home, LEGACY_STATE_NAME);
  if ([def, legacyOf(def)].filter(Boolean).map(real).includes(s)) return "refused: this profile's state folder is the default profile's";
  return "";
}

// ---- what counts as a decision (simple rules: forbids, sets a standing rule, corrects). Words that tag most rows on
// their own (only, still, again, should, instead) were left out: they carry no signal (review finding 10).
const DECISION_RX = /\b(never|don'?t|do not|stop|no more|not allowed|must not|always|from now on|going forward|every time|by default|rule|wrong|i said|i meant|not what|why did|that'?s not|broke|undo|revert|hate|i'?d rather|i prefer|get rid of|anymore|no longer)\b/i;
export const isDecision = text => DECISION_RX.test(String(text || ""));

// ---- sources (fixed names inside the state folder only)
const inside = (dir, f) => { const r = real(f), d = real(dir); return r === d || r.startsWith(d + path.sep); };
const chatFiles = dir => { try { return fs.readdirSync(path.join(dir, "archive")).filter(f => /^terminal-\d{4}-\d{2}\.jsonl$/.test(f)).sort().map(f => path.join(dir, "archive", f)); } catch { return []; } };
const ownMsg = m => m && !m.kind && typeof m.text === "string" && Number.isInteger(m.id) && m.text.trim().split(/\s+/).length >= 3;
// ctx: what the owner was answering (a Claude note's snippet or a worker row's label only: a to-do or chat row target could be a peer's words), searchable at a lower weight, never shown
const msgDoc = m => ({key: "msg:" + m.id, kind: "msg", num: String(m.id), t: +m.t || 0, text: one(m.text, 2000), ctx: m.replyTo && (m.replyTo.kind === "note" || m.replyTo.kind === "agent") ? one(m.replyTo.snippet, 300) : ""});
function parseChat(raw, file) {
  if (file.endsWith(".json")) { let j = null; try { j = JSON.parse(raw); } catch {} return j && Array.isArray(j.msgs) ? j.msgs : []; }
  const out = []; for (const l of raw.split("\n")) { if (!l) continue; try { out.push(JSON.parse(l)); } catch {} } return out;
}
export function chatRows(file) { try { return parseChat(fs.readFileSync(file, "utf8"), file); } catch { return []; } }
export const chatDocs = file => chatRows(file).filter(ownMsg).map(msgDoc);
// To-dos: only those made from one of the owner's own messages (from.msg names an owner row) and not by a worker
// (from.agent), plus any with the owner's picked answer. Bot, outside and result rows never.
export function todoDocs(file, ownIds) {
  const j = readJson(file), list = j && Array.isArray(j.todos) ? j.todos : [];
  return list.filter(t => {
    if (!t || !Number.isInteger(t.id) || t.ext || t.source || t.kind === "result" || typeof t.title !== "string") return false;
    const f = t.from && typeof t.from === "object" ? t.from : {};
    if (f.agent) return false;
    if (f.msg != null) return Number.isInteger(f.msg) && ownIds.has(f.msg); // made from a row: only an owner row (never a peer's)
    return typeof t.picked === "string" && !!t.picked;
  }).map(t => ({key: "todo:" + t.id, kind: "todo", num: String(t.id), t: +t.created || 0, text: one([t.title, t.why, t.doneWhen, t.picked].filter(v => typeof v === "string" && v).join(". "), 2000), ctx: ""}));
}
// Stories: trusted ones only (an untrusted issue's title is anyone's words), never their `other` field.
export function storyDocs(file) {
  const j = readJson(file), all = j && j.stories && typeof j.stories === "object" ? Object.values(j.stories) : [];
  return all.filter(s => s && s.trusted === true && typeof s.ref === "string" && typeof s.title === "string")
    .map(s => ({key: "story:" + s.ref, kind: "story", num: s.ref, t: Date.parse(s.createdAt) || 0, text: one([s.title, s.why, ...(Array.isArray(s.criteria) ? s.criteria.filter(c => c && !c.dropped).map(c => c.text) : []), s.notes].filter(v => typeof v === "string" && v).join(". "), 3000), ctx: ""}));
}
export const sourceFiles = dir => [...chatFiles(dir), path.join(dir, "terminal.json"), path.join(dir, "todos.json"), path.join(dir, "stories.json")].filter(f => inside(dir, f));

// ---- the index
export function openIndex(dir, {busyMs = 2000} = {}) {
  if (!DatabaseSync) throw new Error("node:sqlite is not available in this Node");
  fs.mkdirSync(path.join(dir, DIR), {recursive: true});
  const db = new DatabaseSync(path.join(dir, DIR, DB_FILE));
  db.exec(`PRAGMA busy_timeout=${Math.max(1, busyMs | 0)}; PRAGMA journal_mode=WAL;`);
  db.exec(`CREATE TABLE IF NOT EXISTS docs (id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, num TEXT NOT NULL, t INTEGER NOT NULL, decision INTEGER NOT NULL, text TEXT NOT NULL, ctx TEXT NOT NULL DEFAULT '');
    CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(text, ctx, tokenize = 'porter unicode61');`);
  return db;
}
function upsert(db, docs) {
  const find = db.prepare("SELECT id, text, ctx FROM docs WHERE key = ?"), ins = db.prepare("INSERT INTO docs (key, kind, num, t, decision, text, ctx) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const upd = db.prepare("UPDATE docs SET t = ?, decision = ?, text = ?, ctx = ? WHERE id = ?"), fdel = db.prepare("DELETE FROM fts WHERE rowid = ?"), fins = db.prepare("INSERT INTO fts (rowid, text, ctx) VALUES (?, ?, ?)");
  let n = 0;
  for (const d of docs) {
    const old = find.get(d.key), dec = isDecision(d.text) ? 1 : 0;
    if (old && old.text === d.text && old.ctx === d.ctx) continue;
    if (old) { upd.run(d.t, dec, d.text, d.ctx, old.id); fdel.run(old.id); fins.run(old.id, d.text, d.ctx); }
    else { const r = ins.run(d.key, d.kind, d.num, d.t, dec, d.text, d.ctx); fins.run(Number(r.lastInsertRowid), d.text, d.ctx); }
    n++;
  }
  return n;
}
function dropKindExcept(db, kind, keys) {
  const keep = new Set(keys), rows = db.prepare("SELECT id, key FROM docs WHERE kind = ?").all(kind);
  const del = db.prepare("DELETE FROM docs WHERE id = ?"), fdel = db.prepare("DELETE FROM fts WHERE rowid = ?");
  let n = 0; for (const r of rows) if (!keep.has(r.key)) { del.run(r.id); fdel.run(r.id); n++; }
  return n;
}
const stampOf = f => { try { const st = fs.statSync(f); return {stamp: st.size + ":" + Math.round(st.mtimeMs), size: st.size}; } catch { return null; } };
// The source files that changed since the last refresh, and their bytes: [{file, name, stamp, size}]
export function changedSources(dir) {
  const stamps = readJson(path.join(dir, DIR, SOURCES_FILE)) || {};
  return sourceFiles(dir).map(file => ({file, name: path.relative(dir, file), ...(stampOf(file) || {})})).filter(s => s.stamp && stamps[s.name] !== s.stamp);
}
// Re-reads only the source files whose size or mtime changed; one transaction; the stamps are written after the commit.
// To-dos are re-read when the chat changed too (their filter needs the owner's message numbers). {changed, rows}
export function refresh(db, dir) {
  const stampsFile = path.join(dir, DIR, SOURCES_FILE), next = {...(readJson(stampsFile) || {})}, todo = changedSources(dir);
  if (!todo.length) return {changed: 0, rows: 0};
  let rows = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    const chatChanged = todo.some(s => !/^(todos|stories)\.json$/.test(s.name));
    for (const s of todo.filter(s => !/^(todos|stories)\.json$/.test(s.name))) rows += upsert(db, chatDocs(s.file));
    const todosFile = path.join(dir, "todos.json");
    if (chatChanged || todo.some(s => s.name === "todos.json")) {
      const ownIds = new Set(db.prepare("SELECT num FROM docs WHERE kind = 'msg'").all().map(r => +r.num));
      const docs = inside(dir, todosFile) ? todoDocs(todosFile, ownIds) : [];
      rows += upsert(db, docs) + dropKindExcept(db, "todo", docs.map(d => d.key));
    }
    const st = todo.find(s => s.name === "stories.json");
    if (st) { const docs = storyDocs(st.file); rows += upsert(db, docs) + dropKindExcept(db, "story", docs.map(d => d.key)); }
    db.exec("COMMIT");
  } catch (e) { try { db.exec("ROLLBACK"); } catch {} throw e; }
  for (const s of todo) next[s.name] = s.stamp;
  const tmp = stampsFile + "." + process.pid; fs.writeFileSync(tmp, JSON.stringify(next)); fs.renameSync(tmp, stampsFile);
  return {changed: todo.length, rows};
}
export function rebuild(dir) {
  for (const f of [DB_FILE, DB_FILE + "-wal", DB_FILE + "-shm", SOURCES_FILE]) try { fs.unlinkSync(path.join(dir, DIR, f)); } catch {}
  const db = openIndex(dir); try { return refresh(db, dir); } finally { db.close(); }
}

// ---- the query
const STOP = new Set(("the and for are but not you all any can had her was one our out has have this that with from they will would there their what about which when make like time just know take into year your good some could them see other than then now look only come its over think also back after use two how work first well way even new want because these give day most more been were said each does doing done did let get got going need needs should must very really here okay yeah sure thing things maybe still much many such those same both again"
  + " worker workers brief briefs step steps commit commits test tests repo repos branch file files path paths tool tools run runs plan story stories todo todos job jobs task tasks agent agents claude goal goals owner please never always only every don dont user users shall pr prs main live push merge merged ").split(/\s+/).filter(Boolean));
const BOILER = /--agent-step|^\s*(?:tick|shell rules|keep the mac|keep output|approvals|locks you hold|model for|finish with|tests?:|worktree|repo:|run:|to-?do:|story:|never ask|create it|privacy)/i;
// The goal text of a brief: its Goal paragraph when it has one, else its first 600 characters, boiler plate lines out.
export function goalOf(prompt) {
  const lines = String(prompt || "").slice(0, 8192).split("\n");
  const gi = lines.findIndex(l => /^\s*(?:#+\s*)?goal\b/i.test(l));
  let text = "";
  if (gi >= 0) { const rest = lines.slice(gi + 1), blank = rest.findIndex(l => !l.trim()); text = [lines[gi], ...rest.slice(0, blank < 0 ? 3 : blank)].filter(l => !BOILER.test(l)).join(" "); }
  if (gi < 0 || text.replace(/^\W*goal\W*/i, "").trim().length < 80) text = lines.filter(l => !BOILER.test(l)).join(" ").slice(0, 600); // no Goal, or a Goal line too short to say much
  if (text.trim().length < 80) text = lines.join(" ").slice(0, 600); // a one-line brief (a send-back) whose only line holds a tick
  return text.replace(/https?:\/\/\S+/g, " ").replace(/(?:~|\/)[\w./-]+/g, " ").replace(/`[^`]*`/g, " ");
}
// The brief's own to-do numbers and story refs (left out of its block; their words join the goal's).
export function briefRefs(prompt) {
  const p = String(prompt || "").slice(0, 8192), todos = new Set(), stories = new Set();
  for (const l of p.split("\n")) {
    if (/^\s*to-?dos?:/i.test(l)) for (const m of l.matchAll(/#(\d+)/g)) todos.add(m[1]);
    if (/^\s*story:/i.test(l)) for (const m of l.matchAll(/([\w.-]+\/[\w.-]+#\d+)/g)) stories.add(m[1]);
  }
  return {todos: [...todos], stories: [...stories]};
}
export const termsOf = text => [...new Set((String(text || "").toLowerCase().match(/[a-z][a-z0-9']{2,}/g) || []).map(w => w.replace(/'s?$/, "").replace(/'/g, "")).filter(w => w.length >= 3 && !STOP.has(w)))];
const quoteTerm = w => '"' + w.replace(/"/g, "") + '"';
const stem = w => w.slice(0, w.length > 6 ? w.length - 2 : w.length);

// The hits for a goal: [{key, kind, num, t, decision, text, score}], best first. opts: until (ms: rows newer are left out),
// kinds (only these kinds), exclude (keys), extra (words added to the goal), lead (the spawn's description: its words
// are always kept, the goal's rarest fill the rest), now, max.
export function query(db, goal, {until = 0, kinds = null, exclude = [], extra = "", lead = "", now = Date.now(), max = MAX_HITS} = {}) {
  const where = [...(until ? ["docs.t <= ?"] : []), ...(kinds ? [`docs.kind IN (${kinds.map(() => "?").join(",")})`] : [])], args = [...(until ? [until] : []), ...(kinds || [])];
  const cond = where.length ? " AND " + where.join(" AND ") : "";
  const total = db.prepare("SELECT count(*) AS n FROM docs WHERE 1" + cond).get(...args).n;
  if (!total) return [];
  const df = db.prepare("SELECT count(*) AS n FROM fts JOIN docs ON docs.id = fts.rowid WHERE fts MATCH ?" + cond);
  const dfOf = w => { let n = 0; try { n = df.get(quoteTerm(w), ...args).n; } catch {} return {w, n}; }, usable = x => x.n > 0 && x.n <= Math.max(3, total * DF_MAX);
  const leads = termsOf(lead).map(dfOf).filter(usable), leadSet = new Set(leads.map(x => x.w));
  const terms = [...leads, ...termsOf(goal + " " + extra).filter(w => !leadSet.has(w)).map(dfOf).filter(usable).sort((a, b) => a.n - b.n)].slice(0, TERMS_MAX);
  if (!terms.length) return [];
  const rare = new Set(terms.filter(x => x.n <= 3).map(x => x.w));
  const rows = db.prepare(`SELECT docs.key, docs.kind, docs.num, docs.t, docs.decision, docs.text, docs.ctx, bm25(fts, 1.0, ${CTX_WEIGHT}) AS b FROM fts JOIN docs ON docs.id = fts.rowid WHERE fts MATCH ?` + cond + " ORDER BY b LIMIT 200")
    .all(terms.map(x => quoteTerm(x.w)).join(" OR "), ...args);
  const skip = new Set(exclude), ref = until || now, out = [];
  for (const r of rows) {
    if (skip.has(r.key)) continue;
    const low = (r.text + " " + r.ctx).toLowerCase(), hit = terms.filter(x => low.includes(stem(x.w)));
    if (hit.length < 2 && !hit.some(x => rare.has(x.w) || leadSet.has(x.w))) continue; // two shared words, or one rare word or one of the description's
    const age = Math.max(0, (ref - r.t) / DAY), score = -r.b * (r.decision ? DECISION_WEIGHT : 1) * (1 + 1 / (1 + age)) / (1 + age / RECENCY_DAYS); // the last few days count most: up to 2x on the day, 1.5x a day old
    out.push({key: r.key, kind: r.kind, num: r.num, t: r.t, decision: !!r.decision, text: r.text, score});
  }
  out.sort((a, b) => b.score - a.score);
  const kept = [], seen = new Set();
  for (const h of out) { const sig = h.text.toLowerCase().slice(0, 60); if (seen.has(sig)) continue; seen.add(sig); kept.push(h); if (kept.length >= max) break; }
  return kept;
}
const dayOf = ms => { const d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const refOf = h => h.kind === "msg" ? "msg #" + h.num : h.kind === "todo" ? "to-do #" + h.num : "story " + h.num;
const lineOf = h => { let text = one(h.text, 10000); if (text.length > LINE_CHARS) text = text.slice(0, LINE_CHARS - 1) + "\u2026"; return `- ${h.t ? dayOf(h.t) : "undated"} ${refOf(h)}: ${text}`; };
// The hits that fit: best first until the next whole line would pass maxChars (the header counts), then oldest first.
export function fitHits(hits, {maxChars = MAX_CHARS} = {}) {
  const kept = []; let len = HEADER.length;
  for (const h of hits) { const n = 1 + lineOf(h).length; if (len + n > maxChars) continue; kept.push(h); len += n; }
  return kept.sort((a, b) => a.t - b.t);
}
// The block, "" for no hits.
export function blockOf(hits, opts) { const kept = fitHits(hits, opts); return kept.length ? [HEADER, ...kept.map(lineOf)].join("\n") : ""; }
function refText(db, refs) {
  const get = db.prepare("SELECT text FROM docs WHERE key = ?"), parts = [];
  for (const k of [...refs.todos.map(n => "todo:" + n), ...refs.stories.map(s => "story:" + s)]) { const r = get.get(k); if (r) parts.push(r.text.slice(0, 400)); }
  return parts.join(" ");
}
// The hits for a whole brief (refreshes first unless noRefresh). opts: description (the spawn's own, a few topic words),
// until, kinds, now (eval), noRefresh.
export function recallFor(db, dir, prompt, {description = "", until = 0, kinds = null, now = Date.now(), noRefresh = false} = {}) {
  if (!noRefresh) refresh(db, dir);
  const refs = briefRefs(prompt), exclude = [...refs.todos.map(n => "todo:" + n), ...refs.stories.map(s => "story:" + s)];
  return query(db, goalOf(prompt), {until, kinds, now, exclude, lead: one(description, 200), extra: refText(db, refs)});
}

// ---- the hook's hand-off: a marker for every spawn (the block, or empty for a helper or no hits), claimed at the new
// agent's SubagentStart. A spawn that fails (PostToolUseFailure) drops its marker.
const okPart = s => typeof s === "string" && /^[\w.:-]{1,80}$/.test(s);
export const offSwitch = dir => { try { fs.statSync(path.join(dir, OFF_FILE)); return true; } catch { return false; } };
const pendingDir = dir => path.join(dir, DIR, PENDING);
const pendingFile = (dir, session, toolUseId) => path.join(pendingDir(dir), `${session}.${toolUseId}.txt`);
function writeMarker(dir, session, toolUseId, text) {
  fs.mkdirSync(pendingDir(dir), {recursive: true});
  const f = pendingFile(dir, session, toolUseId), tmp = f + "." + process.pid; fs.writeFileSync(tmp, text); fs.renameSync(tmp, f);
}
// Starts `recall.mjs --refresh` on its own (the hook never builds a missing or much-changed index itself).
function refreshDetached(dir) { try { spawn(process.execPath, [fileURLToPath(import.meta.url), "--refresh", "--state", dir], {detached: true, stdio: "ignore"}).unref(); } catch {} }
// At a spawn: worker = a main-session spawn (gets a block), else a helper (an empty marker). Returns the block ("" none).
export function prepare(dir, {session, toolUseId, prompt, description = "", worker = true, url = ""}) {
  if (!okPart(session) || !okPart(toolUseId)) return "";
  let text = "";
  try {
    if (worker && DatabaseSync && !offSwitch(dir) && !workRefusal({url, stateDir: dir})) {
      const fresh = !fs.existsSync(path.join(dir, DIR, DB_FILE)), big = changedSources(dir).reduce((n, s) => n + s.size, 0) > HOOK_MAX_BYTES;
      if (fresh || big) refreshDetached(dir);
      else { const db = openIndex(dir, {busyMs: 300}); try { text = blockOf(recallFor(db, dir, prompt, {description})); } finally { db.close(); } }
    }
  } catch { text = ""; }
  try { writeMarker(dir, session, toolUseId, text); } catch {}
  return text;
}
export function dropMarker(dir, {session, toolUseId}) { if (okPart(session) && okPart(toolUseId)) try { fs.unlinkSync(pendingFile(dir, session, toolUseId)); } catch {} }
// The new agent's marker: its own spawn's when toolUseId is known (none: nothing, never another's); else the only fresh
// marker of the session; with more than one and no toolUseId, nothing (ambiguous). Claimed by rename; old ones swept.
// Returns {text, ambiguous}; the caller may ask again once meta.json names the spawn.
export function claim(dir, {session, toolUseId = "", now = Date.now()}) {
  if (!okPart(session)) return {text: ""};
  let names = []; try { names = fs.readdirSync(pendingDir(dir)).filter(n => n.endsWith(".txt")); } catch { return {text: ""}; }
  const mine = [];
  for (const n of names) {
    const f = path.join(pendingDir(dir), n); let st; try { st = fs.statSync(f); } catch { continue; }
    if (now - st.mtimeMs > PENDING_KEEP_MS) { try { fs.unlinkSync(f); } catch {} continue; }
    if (n.startsWith(session + ".") && now - st.mtimeMs <= PENDING_MS) mine.push(f);
  }
  let pick = null;
  if (okPart(toolUseId)) pick = mine.find(f => f === pendingFile(dir, session, toolUseId)) || null;
  else if (mine.length === 1) pick = mine[0];
  else if (mine.length > 1) return {text: "", ambiguous: true};
  if (!pick) return {text: ""};
  const took = pick + ".claimed." + process.pid;
  try { fs.renameSync(pick, took); } catch { return {text: ""}; }
  try { return {text: fs.readFileSync(took, "utf8"), toolUseId: path.basename(pick).slice(session.length + 1, -4)}; } catch { return {text: ""}; } finally { try { fs.unlinkSync(took); } catch {} }
}
// One line a handed-over block in <state>/recall/log.jsonl: when, which agent and spawn, which rows (keys, never text).
export function logHandover(dir, {agentId, toolUseId, text, now = Date.now()}) {
  try {
    const keys = [...String(text).matchAll(/^- \S+ (msg #\d+|to-do #\d+|story \S+):/gm)].map(m => m[1]);
    fs.mkdirSync(path.join(dir, DIR), {recursive: true});
    fs.appendFileSync(path.join(dir, DIR, LOG_FILE), JSON.stringify({t: now, agentId, toolUseId, keys, chars: String(text).length}) + "\n");
  } catch {}
}

// ---- CLI
export function main(argv, env = process.env) {
  const flag = f => argv.includes(f), val = f => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
  let target; try { target = resolveBridge({env, need: ["state"], state: val("--state")}); } catch (e) { console.error("recall: " + e.message); return 2; }
  const dir = target.stateDir, refusal = workRefusal({url: target.url || "", stateDir: dir, env});
  if (refusal) { console.error("recall: " + refusal); return 2; }
  if (flag("--last")) {
    const n = +val("--last") > 0 ? +val("--last") : 10;
    let lines = []; try { lines = fs.readFileSync(path.join(dir, DIR, LOG_FILE), "utf8").split("\n").filter(Boolean).slice(-n); } catch {}
    for (const l of lines) { try { const j = JSON.parse(l); console.log(`${new Date(j.t).toISOString()} agent ${j.agentId}: ${j.keys.join(", ") || "(none)"} (${j.chars} characters)`); } catch {} }
    if (!lines.length) console.log("(no block handed to a worker yet)");
    return 0;
  }
  if (!DatabaseSync) { console.error("recall: this Node has no node:sqlite (Node 22.5 or newer)"); return 2; }
  if (flag("--rebuild")) { const r = rebuild(dir); console.log(`rebuilt: ${r.rows} rows from ${r.changed} files`); return 0; }
  const db = openIndex(dir);
  try {
    if (flag("--refresh")) { const r = refresh(db, dir); console.log(`refreshed: ${r.changed} files changed, ${r.rows} rows`); return 0; }
    const bf = val("--brief"), skipVals = new Set(["--state", "--brief"].map(val).filter(Boolean));
    const goal = bf ? fs.readFileSync(bf, "utf8") : argv.filter(a => !a.startsWith("--") && !skipVals.has(a)).join(" ");
    if (!goal.trim()) { console.error('usage: node tools/recall.mjs "<goal>" | --brief <file> | --refresh | --rebuild | --last [n] [--json] [--state <dir>]'); return 2; }
    const hits = recallFor(db, dir, goal);
    if (flag("--json")) console.log(JSON.stringify(hits.map(h => ({...h, score: +h.score.toFixed(3)})), null, 1));
    else console.log(blockOf(hits) || "(no past decisions found)");
    return 0;
  } finally { db.close(); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
