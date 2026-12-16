// tools/review-comments.mjs: the review pass of the Changes watcher (story #178, docs/plans/2026-12-16-review-todos.md).
// A new comment by someone else on one of his own open pull or merge requests becomes a to-do (source "review"); it
// closes by itself when he replies or the thread is resolved. tools/watch-changes.mjs runs one pass after each Changes
// round that worked. Plain Node, no packages, no AI; the forge CLI's own stored login (`gh`, `glab`): no token here.
//   1. the changes: the bridge's rows (`<bridge> --change-list --json`), his own (role mine) draft or open ones with a link
//   2. which to read: a change whose `updated` moved since its last read, and every change that has an open Reviews row
//      (resolving a thread may not move `updated`); at most READ_MAX a pass, the longest unread first; none: no call
//   3. GitHub: ONE `gh api graphql` call for all of them (aliases; owner, repo and number are variables, never query text),
//      plus `viewer { login }`; a partial answer is read (a pull request it would not answer is asked again when it moves,
//      or an hour later); no data at all fails the pass. GitLab: `glab api .../merge_requests/<iid>/discussions` for each,
//      every page (at most GL_PAGES_MAX), and `glab api user` once; not one MR read fails the pass.
//   4. the open ones (openReviews) as ONE to-do sync: `<bridge> --todo-sync-file` {source: "review", ...}. The bridge
//      ticks every open review row the file leaves out (answered, resolved, or its change merged or closed).
//   5. the cache <state>/review-comments-cache.json (mode 600): {since, me, changes: {<change id>: {at, read, rows}}}.
// History: `since` is the first pass's time. A comment from before it never makes a to-do (turning this on does not
// file every old comment). A change that could not be read keeps the rows it had: a failure never reads as "answered".
// GitHub limits us: the limit file is written (tools/github-limit.mjs) and the pass answers {wait}; the caller prints
// the WATCHER-WAIT line. Shell safety: nothing runs through a shell; what the forge sends back is data in a JSON file.
import {spawnSync} from "node:child_process";
import {glabLine} from "../bridge/glab.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {isRateLimited, noteLimit, readLimit} from "./github-limit.mjs";

export const CACHE_FILE = "review-comments-cache.json";
export const READ_MAX = 20; // changes read in one pass (one GraphQL query on GitHub)
export const ROWS_MAX = 100; // open review rows sent; the newest go first
const DETAIL_MAX = 1800, TITLE_TEXT_MAX = 160;
const CHANGE_ID = /^[A-Za-z0-9_.\/-]{1,120}[#!][0-9]{1,9}$/;
const REPO = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}(\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}){1,4}$/;
const ID_PART = /^[A-Za-z0-9_=+\/-]{1,120}$/;

// ---------------------------------------------------------------- who wrote it
// A bot never makes a to-do (AC5). GitHub: an app's account (__typename Bot, a login ending [bot]). GitLab: `bot` when the
// API sends it, its own bot users (project_<n>_bot..., group_<n>_bot...), and a name ending [bot], -bot or _bot.
export function isBot(login, {typename = "", bot = false} = {}) {
  const l = String(login || "").toLowerCase();
  if (bot === true || typename === "Bot") return true;
  return /\[bot\]$/.test(l) || /^(project|group)_\d+_bot(_|$)/.test(l) || /[-_]bot$/.test(l);
}
const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();

// ---------------------------------------------------------------- one change's comments, in one shape
// {id, author, bot, at, body, url, path?, thread, resolvable, resolved, top}: top = a conversation comment (or a review's
// own words, or a GitLab note outside a resolvable thread); thread = the thread it belongs to (top: its discussion, or "").
const ms = v => { const t = Date.parse(String(v || "")); return Number.isFinite(t) ? t : 0; };
const nodes = c => (c && Array.isArray(c.nodes) ? c.nodes : []).filter(x => x && typeof x === "object");
export function githubComments(pr) {
  if (!pr || typeof pr !== "object") return [];
  const who = a => ({author: (a && a.login) || "", bot: isBot(a && a.login, {typename: a && a.__typename})});
  const out = [];
  for (const c of nodes(pr.comments)) out.push({id: String(c.id || ""), ...who(c.author), at: ms(c.createdAt), body: String(c.body || ""), url: c.url || pr.url, thread: "", resolvable: false, resolved: false, top: true});
  for (const r of nodes(pr.reviews)) if (String(r.body || "").trim()) out.push({id: String(r.id || ""), ...who(r.author), at: ms(r.submittedAt || r.createdAt), body: String(r.body), url: r.url || pr.url, thread: "", resolvable: false, resolved: false, top: true});
  for (const t of nodes(pr.reviewThreads)) for (const c of nodes(t.comments)) out.push({id: String(c.id || ""), ...who(c.author), at: ms(c.createdAt), body: String(c.body || ""), url: c.url || pr.url, ...(t.path ? {path: String(t.path)} : {}), thread: String(t.id || ""), resolvable: true, resolved: !!t.isResolved, top: false});
  return out.filter(c => c.id && c.at);
}
export function gitlabComments(discussions, webUrl) {
  const out = [];
  for (const d of Array.isArray(discussions) ? discussions : []) {
    if (!d || !Array.isArray(d.notes)) continue;
    const notes = d.notes.filter(n => n && typeof n === "object" && !n.system);
    const resolvable = notes.some(n => n.resolvable);
    for (const n of notes) {
      const login = n.author && n.author.username;
      out.push({id: String(n.id || ""), author: login || "", bot: isBot(login, {bot: n.author && n.author.bot}), at: ms(n.created_at), body: String(n.body || ""),
        url: webUrl ? webUrl + "#note_" + n.id : "", ...(n.position && n.position.new_path ? {path: String(n.position.new_path)} : {}),
        thread: String(d.id || ""), resolvable, resolved: resolvable && notes.filter(x => x.resolvable).every(x => x.resolved), top: !resolvable});
    }
  }
  return out.filter(c => c.id && c.at);
}

// ---------------------------------------------------------------- the rule (AC4, AC5)
// The comments that still want an answer: by someone else (not him, not a bot), at or after `since`, and not answered:
// in a resolvable thread, the thread is not resolved and he wrote nothing in it after; a top-level one, he wrote nothing
// top-level and nothing in its own discussion after it.
export function openReviews(comments, me, since = 0) {
  const mine = comments.filter(c => same(c.author, me));
  return comments.filter(c => {
    if (same(c.author, me) || c.bot || !c.author || c.at < since) return false;
    if (c.resolvable) return !c.resolved && !mine.some(m => m.thread === c.thread && m.at > c.at);
    return !mine.some(m => m.at > c.at && (m.top || (c.thread && m.thread === c.thread)));
  });
}

// ---------------------------------------------------------------- one comment -> one to-do sync row (AC2)
const oneLine = s => String(s || "").replace(/\s+/g, " ").trim();
const clip = (s, n) => s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
// The change's repo (owner/repo, group/sub/repo) from its link.
export function repoOfUrl(url) {
  let p = ""; try { p = new URL(String(url)).pathname; } catch { return ""; }
  const m = /^\/(.+?)\/(?:-\/merge_requests|pull)\/\d+/.exec(p);
  return m && REPO.test(m[1]) && !m[1].includes("..") ? m[1] : "";
}
export function reviewRow(c, change, forge) {
  const first = oneLine(String(c.body).split("\n").find(l => l.trim()) || "");
  const key = ID_PART.test(c.id) ? c.id : String(c.id).replace(/[^A-Za-z0-9_=+\/-]/g, "_").slice(0, 120);
  const detail = [String(c.body).trim().slice(0, DETAIL_MAX), c.path ? "On " + c.path : "", "In " + change.id + ": " + oneLine(change.title)].filter(Boolean).join("\n\n");
  return {ext: `review:${forge}:${change.id}:${key}`, title: `${c.author} on ${change.id}: ${clip(first || "(no text)", TITLE_TEXT_MAX)}`, repo: repoOfUrl(change.url),
    url: /^https:\/\//.test(String(c.url || "")) ? c.url : change.url, detail, change: change.id, at: c.at};
}

// ---------------------------------------------------------------- the pass
const words = s => String(s).trim().split(/\s+/).map(a => a.replace(/^~(?=\/|$)/, os.homedir()));
function runRaw(argv, opts = {}) { return spawnSync(argv[0], argv.slice(1), {encoding: "utf8", timeout: 120000, maxBuffer: 32 * 1024 * 1024, ...opts}); }
// to-do #999: the CLI's own reason (glab boxes it under a bare "ERROR" line, which is skipped), never a JSON parse error
const whyOf = r => glabLine(r.stderr) || glabLine(r.error && r.error.message) || glabLine(r.stdout) || "exit " + r.status;
const parseOut = (text, what) => { try { return JSON.parse(text); } catch { throw new Error(what + " did not print JSON: " + (glabLine(text) || "nothing")); } };
function runArgv(argv, opts = {}) {
  const r = runRaw(argv, opts);
  if (r.status !== 0) { const e = new Error(whyOf(r)); e.text = String(r.stderr || "") + String(r.stdout || ""); throw e; }
  return r.stdout;
}
export const GL_PAGES_MAX = 10; // discussions pages of 100 read for one MR; one still full at the last counts as not read
export const SKIP_MS = 3600 * 1000; // a pull request GitHub would not answer is asked again when it moves, or after this
export function readCache(file) {
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && typeof j === "object" && j.changes && typeof j.changes === "object") return j; } catch { /* none yet */ }
  return null;
}
function writeCache(file, j) { const tmp = file + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(j), {mode: 0o600}); fs.renameSync(tmp, file); }

// The GitHub query for these pull requests: one alias each, their owner, name and number as variables.
const GH_COMMENT = "id url body createdAt author { login __typename }";
export function githubQuery(prs) {
  const vars = [], parts = [];
  prs.forEach((p, i) => {
    vars.push(`$o${i}: String!`, `$n${i}: String!`, `$p${i}: Int!`);
    parts.push(`p${i}: repository(owner: $o${i}, name: $n${i}) { pullRequest(number: $p${i}) { url updatedAt comments(last: 50) { nodes { ${GH_COMMENT} } } reviews(last: 30) { nodes { id url body submittedAt author { login __typename } } } reviewThreads(last: 50) { nodes { id isResolved path comments(last: 20) { nodes { ${GH_COMMENT} } } } } } }`);
  });
  return `query(${vars.join(", ")}) { viewer { login } ${parts.join(" ")} }`;
}
// owner, name, number from https://github.com/<owner>/<name>/pull/<n>
export function githubPr(url) {
  const m = /^https:\/\/[^/]+\/([A-Za-z0-9_][A-Za-z0-9_.-]{0,99})\/([A-Za-z0-9_][A-Za-z0-9_.-]{0,99})\/pull\/(\d{1,9})(?:[/?#].*)?$/.exec(String(url || ""));
  return m ? {owner: m[1], name: m[2], number: +m[3]} : null;
}
export function gitlabMr(url) {
  const m = /^https:\/\/([^/\s]+)\/(.+?)\/-\/merge_requests\/(\d{1,9})(?:[/?#].*)?$/.exec(String(url || ""));
  return m && REPO.test(m[2]) && !m[2].includes("..") ? {host: m[1], path: m[2], iid: +m[3]} : null;
}

// One pass. deps: {bridge (argv), forge ("github"|"gitlab"), dir (the state folder), now, gh, glab (argv of each)}.
// → {sent, read, open, wait?} ; throws on a failure that must fail the watcher pass (the bridge refused, no change list).
export function reviewPass({bridge, forge = "github", dir, now = Date.now(), gh = ["gh"], glab = ["glab"]}) {
  const GL = forge === "gitlab";
  const cacheFile = path.join(dir, CACHE_FILE);
  const cache = readCache(cacheFile) || {since: now, changes: {}};
  if (!Number.isFinite(+cache.since) || +cache.since <= 0) cache.since = now;
  if (cache.forge && cache.forge !== forge) { cache.changes = {}; delete cache.me; } // the bridge's code host moved: start over
  cache.forge = forge;
  const list = JSON.parse(runArgv([...bridge, "--change-list", "--json"], {timeout: 60000}));
  const mine = (Array.isArray(list) ? list : []).filter(c => c && typeof c.id === "string" && CHANGE_ID.test(c.id) && (c.role || "mine") === "mine" &&
    (c.state === "open" || c.state === "draft") && (GL ? gitlabMr(c.url) : githubPr(c.url)));
  const ids = new Set(mine.map(c => c.id));
  for (const id of Object.keys(cache.changes)) if (!ids.has(id)) delete cache.changes[id]; // merged, closed or gone: its rows close
  const at = c => String(c.updated == null ? "" : c.updated);
  // a change GitHub would not answer (k.miss) is asked again when it moves, or an hour later
  const want = mine.filter(c => { const k = cache.changes[c.id]; return !k || k.at !== at(c) || (k.miss ? now - k.miss >= SKIP_MS : (k.rows || []).length > 0); })
    .sort((a, b) => ((cache.changes[a.id] || {}).read || 0) - ((cache.changes[b.id] || {}).read || 0)).slice(0, READ_MAX);
  let wait = null;
  const read = new Map(); // change id -> comments
  if (want.length && !GL) {
    const held = readLimit(dir, now);
    if (held) wait = held.until;
    else {
      const prs = want.map(c => ({c, p: githubPr(c.url)}));
      const args = [...gh, "api", "graphql", "-f", "query=" + githubQuery(prs.map(x => x.p))];
      prs.forEach(({p}, i) => args.push("-f", `o${i}=${p.owner}`, "-f", `n${i}=${p.name}`, "-F", `p${i}=${p.number}`));
      // gh exits 1 on a partial answer (one alias not found or forbidden): the body is read whatever the exit code
      const r = runRaw(args), text = String(r.stderr || "") + String(r.stdout || "");
      let j = null; try { j = JSON.parse(r.stdout); } catch { j = null; }
      const d = j && j.data && typeof j.data === "object" ? j.data : null;
      if (isRateLimited(text) && !d) wait = noteLimit(dir, text, {gh}).until;
      else if (!d) throw new Error("gh api graphql: " + whyOf(r));
      else {
        if (d.viewer && d.viewer.login) cache.me = d.viewer.login;
        prs.forEach(({c}, i) => {
          const pr = d["p" + i] && d["p" + i].pullRequest;
          if (pr) read.set(c.id, githubComments(pr));
          else cache.changes[c.id] = {rows: [], ...(cache.changes[c.id] || {}), at: at(c), read: now, miss: now}; // not read: keeps its rows, not asked every pass
        });
      }
    }
  } else if (want.length) {
    if (!cache.me) {
      let u = null; try { u = parseOut(runArgv([...glab, "api", "user"]), "it").username; } catch (err) { throw new Error("glab api user: " + err.message + " (asked " + (process.env.GITLAB_HOST || "glab's default host") + ")"); }
      if (typeof u !== "string" || !u) throw new Error("glab api user: no username");
      cache.me = u;
    }
    let lastErr = null;
    for (const c of want) {
      const m = gitlabMr(c.url), all = [];
      try {
        // discussions come oldest first (each system note is one): every page, so the newest are read too
        let full = true;
        for (let page = 1; page <= GL_PAGES_MAX && full; page++) {
          const got = parseOut(runArgv([...glab, "api", "--hostname", m.host, `projects/${encodeURIComponent(m.path)}/merge_requests/${m.iid}/discussions?per_page=100&page=${page}`]), "glab api");
          if (!Array.isArray(got)) throw new Error("not a list of discussions");
          all.push(...got); full = got.length >= 100;
        }
        if (full) continue; // more than GL_PAGES_MAX pages: not read, keeps its rows
        read.set(c.id, gitlabComments(all, c.url.replace(/[?#].*$/, "")));
      } catch (err) { lastErr = err; } // this one keeps its rows
    }
    if (lastErr && !read.size) throw new Error("glab: " + lastErr.message); // not one read: say why on the Watchers line
  }
  for (const c of mine) {
    const got = read.get(c.id);
    if (!got || !cache.me) continue;
    cache.changes[c.id] = {at: at(c), read: now, rows: openReviews(got, cache.me, +cache.since).map(x => reviewRow(x, c, forge))}; // a read clears `miss`
  }
  const rows = Object.values(cache.changes).flatMap(k => k.rows || []).sort((a, b) => b.at - a.at).slice(0, ROWS_MAX);
  const repos = [...new Set(rows.map(r => r.repo).filter(Boolean))];
  const sendRows = rows.filter(r => r.repo).map(({at: _at, ...r}) => r);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "review-sync-")), file = path.join(tmp, "rows.json");
  try {
    fs.writeFileSync(file, JSON.stringify({source: "review", repos, rows: sendRows}), {mode: 0o600});
    runArgv([...bridge, "--todo-sync-file", file], {timeout: 60000});
  } finally { fs.rmSync(tmp, {recursive: true, force: true}); }
  writeCache(cacheFile, cache);
  return {sent: sendRows.length, read: read.size, asked: want.length, ...(wait ? {wait} : {})};
}

export const bridgeArgv = (cmd, here) => cmd ? words(cmd) : [process.execPath, path.join(here, "bridge.mjs")];
