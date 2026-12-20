#!/usr/bin/env node
// tools/todo-sources-poll.mjs: the To do lane's Issues and Plans rows (docs/plans/2026-12-10-todo-sources.md). Plain Node,
// no packages, no AI: it costs no tokens. Modelled on the Changes poll (claude-skills templates/changes-poll.example.mjs).
//
//   node tools/todo-sources-poll.mjs (<config.json> | --watchers <state>/watchers.json) [--bridge "<bridge command>"] [--once | --rounds <n>]
//        [--list-github "<command>"] [--list-gitlab "<command>"] [--security <path>]
//
// The bridge runs it (the "issues" watcher, bridge/watchers.mjs: `--once --watchers <state>/watchers.json` on its
// interval) once "Issues and plans" is on in the board's Settings > Watchers; its sources are the "issues" part of
// watchers.json. A config file of its own still works (the tests, a hand run). --bridge defaults to this checkout's
// tools/bridge.mjs (the bridge named by the environment).
// config: {"github": ["owner/repo"], "gitlab": [{"host": "gitlab.example.com", "project": "group/repo"}],
//          "plans": [{"name": "roundhouse", "path": "~/dev/roundhouse", "dirs": ["docs/plans"], "ref": "origin/main"}]}
// (every key optional; dirs defaults to ["docs/plans"], ref to origin/main). dirs: the folders whose *.md files hold the
// plans (each folder's own files, not its sub-folders), e.g. ["plans", "docs"].
//
// Every round:
//   1. Issues: for each repo, the open issues assigned to you, with the forge's own CLI and its own stored login:
//        gh issue list -R <owner/repo> --assignee @me --state open --json number,title,url,updatedAt,labels --limit 200
//      (an issue labelled `story` or `story-order` is left out: the Stories watcher lists it, docs/stories.md)
//        glab issue list -R <group/repo> --assignee=@me --output json --per-page 100   (GITLAB_HOST=<host> in its env)
//      Each is a row {ext: issue:github:owner/repo#12, title, repo, url, event?: its updatedAt (updated_at on GitLab): a row
//      he dismissed comes back when the issue is updated after (todos.mjs todoSourceSig)}. A repo whose list fails is left out of the
//      round's `repos`, so the bridge never takes "not listed" for "closed".
//   2. Plans: for each local repo, `git fetch -q origin`, then <dir>/*.md for each of its dirs at origin/main, read with `git ls-tree` and
//      `git show` (never a checkout: the working tree is not touched). Each `- [ ] text` line (outside ``` fences) is a
//      row {ext: plan:<name>:<path>:<hash of the text>, title, repo, path, line, detail}. A `- [x]` line is done; it is
//      simply left out, and the bridge ticks a row it no longer sees. "(for Claude)" in a line makes it a For Claude row
//      (the bridge decides that, from the title).
//   3. One file per source {source, repos, rows} (mode 600, deleted after), sent with `<bridge> --todo-sync-file <file>`.
//   4. Sleeps 5 minutes.
// Silent on success; a repo that fails prints one line to stderr. --once runs one round and exits (0: every repo synced,
// 1: something failed); --rounds <n> runs n rounds back to back with no sleep (the tests).
// --list-github / --list-gitlab replace the forge lists (the tests' fake forge): the command is run with no shell, with
// the repo (GitHub) or the host and the project (GitLab) added as its last arguments, and prints the forge's JSON.
// --security <path> replaces macOS's `security` for the keychain read (the tests' fake keychain; same arguments).
// Jira (docs/plans/2026-12-10-jira.md): with a "jira" key,
//   {"jira": {"host": "acme.atlassian.net", "email": "you@acme.com", "token": {"keychain": "roundhouse-jira"} | {"file": "~/.jira-token"},
//             "api": "cloud"|"server", "mine": true, "mineJql": "<JQL>"?, "max": 50,
//             "lists": [{"name": "Ready stories", "jql": "project = ABC AND status = Ready", "group": "status"?}]}}
//   every round asks Jira's REST search (Node's fetch, no CLI): Cloud POST /rest/api/3/search/jql (nextPageToken), Server /
//   Data Center POST /rest/api/2/search (startAt). api defaults to cloud for *.atlassian.net, else server. With email: Basic
//   email:token (Cloud's API token); without: Bearer token (a Server/DC personal access token). The token comes from the
//   macOS keychain (`security find-generic-password -s <service> [-a <email>] -w`: on stdout, never in argv) or a file
//   that only you can read (mode 600); never from the config, never logged, never sent to the bridge. https always (http
//   only for 127.0.0.1 / localhost: the tests' fake Jira); a redirect is refused, so the token never follows one.
//   mine (default true): `assignee = currentUser() AND statusCategory != Done` → issue rows {ext: issue:jira:<host>/<KEY>,
//   repo: the host's name} in its own issue sync (the host is in `repos` only when GET myself named a real user and the
//   whole list was read, up to 200: a ticket cut off or a token Jira took for nobody never reads as closed), and the first list,
//   "Assigned to me". The default query leaves out cancelled-type statuses by name after the search (JIRA_CANCELLED);
//   mineJql replaces the query (used as written, no status filter). Each list → {name, jql, group?, rows: [{key, summary, status, cat, assignee, type, url, links?}]} (links: story #363, jiraLinks) or, when its
//   fetch failed, {name, jql, error} (the bridge keeps its old rows), sent with `<bridge> --jira-sync-file <file>`.
// CI failures are the CI watcher's (tools/ci-watch.mjs); a "ci" / "ciOrg" key here is ignored (folded into watchers.json
// once, bridge/watchers.mjs watchersMigrate).
// Shell safety: nothing runs through a shell. What the forge or a plan file sends back (titles, urls) is data: it goes into
// the JSON file only. A repo name or path from the config is checked before use and is always ONE argument.
import {spawnSync} from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {serviceBeat} from "./service-beat.mjs";

export const SLEEP_MS = 5 * 60 * 1000;
export const ROWS_MAX = 200; // the bridge's TODO_SYNC_ROWS_MAX
export const REPOS_MAX = 50; // the bridge's TODO_SYNC_REPOS_MAX
const REPO = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}(\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}){1,4}$/; // owner/repo or group/sub/repo
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/; // a plan repo's short name
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}(:\d{1,5})?$/;
const FILE = /^[A-Za-z0-9._/-]{1,300}$/; // the bridge's path shape (todos.mjs FROM_RX.file)
const home = a => String(a).replace(/^~(?=\/|$)/, os.homedir());

// The config, checked: a bad entry stops the poll at the start (a thrown Error), never reaching a command.
export function readConfig(file) {
  let j; try { j = JSON.parse(fs.readFileSync(home(file), "utf8")); } catch (err) { throw new Error("cannot read the config " + file + ": " + err.message); }
  return checkConfig(j);
}
// The "issues" part of watchers.json (the bridge's watcher), checked the same way.
export function readWatchersConfig(file) {
  let j; try { j = JSON.parse(fs.readFileSync(home(file), "utf8")); } catch (err) { throw new Error("cannot read " + file + ": " + err.message); }
  return {on: !!(j && j.issues && j.issues.on === true), cfg: checkConfig((j && j.issues) || {})};
}
export function checkConfig(j) {
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("the config is {github, gitlab, plans, jira}");
  const github = j.github || [], gitlab = j.gitlab || [], plans = j.plans || [];
  if (!Array.isArray(github) || !Array.isArray(gitlab) || !Array.isArray(plans)) throw new Error("github, gitlab and plans are lists");
  for (const r of github) if (typeof r !== "string" || !REPO.test(r) || r.includes("..")) throw new Error("github: a repo is owner/repo, not " + JSON.stringify(r));
  for (const g of gitlab) if (!g || typeof g.host !== "string" || !HOST.test(g.host) || typeof g.project !== "string" || !REPO.test(g.project) || g.project.includes("..")) throw new Error("gitlab: an entry is {host, project: group/repo}, not " + JSON.stringify(g));
  for (const p of plans) {
    if (!p || typeof p.name !== "string" || !NAME.test(p.name) || typeof p.path !== "string" || !p.path.trim()) throw new Error("plans: an entry is {name, path}, not " + JSON.stringify(p));
    if (p.dirs != null && (!Array.isArray(p.dirs) || !p.dirs.length || p.dirs.some(d => typeof d !== "string" || !FILE.test(d) || d.includes("..") || /^[-/.]/.test(d)))) throw new Error("plans: dirs is a list of folders in the repo (docs/plans), not " + JSON.stringify(p.dirs));
    if (p.ref != null && (typeof p.ref !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/.test(p.ref) || p.ref.includes(".."))) throw new Error("plans: bad ref " + JSON.stringify(p.ref));
  }
  return {github, gitlab, jira: j.jira == null ? null : jiraConfig(j.jira), plans: plans.map(p => ({name: p.name, path: path.resolve(home(p.path)), dirs: (p.dirs || ["docs/plans"]).map(d => d.replace(/\/+$/, "")), ref: p.ref || "origin/main"}))};
}

export const JIRA_MINE_JQL = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
// Statuses that mean "not going to happen". Some workflows keep them in the To Do ("new") category, so statusCategory != Done
// lets them through. They are dropped here, after the query, by name: JQL's `status not in (...)` fails the whole search
// ("value does not exist") on a site that has no status of that name. Only the default query is filtered; a mineJql is exact.
export const JIRA_CANCELLED = /^(cancell?ed|won'?t (do|fix)|declined|rejected|duplicate)$/i;
export const JIRA_MINE_NAME = "Assigned to me";
const JIRA_FIELDS = ["summary", "status", "assignee", "issuetype", "issuelinks", "parent"]; // links and parent: the Jira tab's graph (story #363)
export const JIRA_LINKS_MAX = 10; // the bridge's
const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,19}-[1-9][0-9]{0,8}$/; // the bridge's (bridge/jira.mjs)
const SERVICE = /^[A-Za-z0-9._-]{1,100}$/;
const EMAIL = /^[^\s@"'`$\\]{1,100}@[A-Za-z0-9.-]{1,200}$/;
const isLoopback = h => /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(h);

// The config's jira entry, checked (a thrown Error stops the poll at the start).
function jiraConfig(x) {
  const bad = what => { throw new Error("jira: " + what); };
  if (!x || typeof x !== "object" || Array.isArray(x)) bad("is {host, token, lists}");
  if (typeof x.host !== "string" || !HOST.test(x.host)) bad("host is the Jira host (acme.atlassian.net), not " + JSON.stringify(x.host));
  if (x.email != null && (typeof x.email !== "string" || !EMAIL.test(x.email))) bad("email is your Atlassian login's email");
  const t = x.token;
  if (!t || typeof t !== "object" || Array.isArray(t) || (t.keychain == null) === (t.file == null)) bad("token is {\"keychain\": \"<service>\"} or {\"file\": \"<path>\"} (never the token itself)");
  if (t.keychain != null && (typeof t.keychain !== "string" || !SERVICE.test(t.keychain))) bad("token.keychain is a keychain item's service name (roundhouse-jira)");
  if (t.file != null && (typeof t.file !== "string" || !t.file.trim())) bad("token.file is a path");
  const api = x.api == null ? (/\.atlassian\.net(:\d+)?$/i.test(x.host) ? "cloud" : "server") : x.api;
  if (api !== "cloud" && api !== "server") bad("api is cloud or server");
  if (api === "cloud" && !x.email) bad("Jira Cloud needs email (the login the API token belongs to)");
  if (x.mine != null && typeof x.mine !== "boolean") bad("mine is true or false");
  if (x.mineJql != null && (typeof x.mineJql !== "string" || !x.mineJql.trim() || x.mineJql.length > 1000)) bad("mineJql is a query of at most 1000 characters");
  const max = x.max == null ? 50 : x.max;
  if (!Number.isInteger(max) || max < 1 || max > ROWS_MAX) bad("max is 1 to " + ROWS_MAX);
  const lists = x.lists == null ? [] : x.lists;
  if (!Array.isArray(lists) || lists.length > 19) bad("lists is a list of at most 19 {name, jql}");
  const names = new Set([JIRA_MINE_NAME]);
  for (const l of lists) {
    if (!l || typeof l.name !== "string" || !l.name.trim() || l.name.length > 60 || /[\u0000-\u001f]/.test(l.name)) bad("a list is {name, jql}, not " + JSON.stringify(l));
    if (names.has(l.name.trim())) bad("the list name " + JSON.stringify(l.name) + " is used twice (\"" + JIRA_MINE_NAME + "\" is mine's)");
    names.add(l.name.trim());
    if (typeof l.jql !== "string" || !l.jql.trim() || l.jql.length > 1000) bad("list " + JSON.stringify(l.name) + ": jql is a query of at most 1000 characters");
    if (l.group != null && l.group !== "status") bad("list " + JSON.stringify(l.name) + ": group is \"status\" or left out");
  }
  if (x.mine === false && !lists.length) bad("mine is off and there are no lists: nothing to fetch");
  return {host: x.host, email: x.email || "", token: t.keychain != null ? {keychain: t.keychain} : {file: path.resolve(home(t.file))}, api, mine: x.mine !== false, ...(x.mineJql ? {mineJql: x.mineJql.replace(/\s+/g, " ").trim()} : {}), max,
    lists: lists.map(l => ({name: l.name.trim(), jql: l.jql.replace(/\s+/g, " ").trim(), ...(l.group ? {group: l.group} : {})}))};
}

// The Jira token: the keychain item's password, or a file only you can read. Throws a line that never holds the token.
export function jiraToken(jc, opts = {}) {
  if (jc.token.file) {
    let st; try { st = fs.lstatSync(jc.token.file); } catch (err) { throw new Error("token file " + jc.token.file + ": " + err.code); }
    if (!st.isFile()) throw new Error("token file " + jc.token.file + " is not a plain file (a link is refused)");
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new Error("token file " + jc.token.file + " is not yours");
    if (st.mode & 0o077) throw new Error("token file " + jc.token.file + " can be read by others: chmod 600 it");
    const tok = fs.readFileSync(jc.token.file, "utf8").trim();
    if (!tok) throw new Error("token file " + jc.token.file + " is empty");
    return tok;
  }
  const argv = [opts.security || "/usr/bin/security", "find-generic-password", "-s", jc.token.keychain, ...(jc.email ? ["-a", jc.email] : []), "-w"];
  const r = spawnSync(argv[0], argv.slice(1), {encoding: "utf8", timeout: 30000});
  if (r.status !== 0) throw new Error("no keychain item " + jc.token.keychain + (jc.email ? " for " + jc.email : "") + " (security exit " + r.status + ")");
  const tok = String(r.stdout || "").replace(/\r?\n$/, "");
  if (!tok.trim()) throw new Error("keychain item " + jc.token.keychain + " is empty");
  return tok;
}

const jiraBase = jc => (isLoopback(jc.host) ? "http://" : "https://") + jc.host;
const catOf = f => { const c = one(f && f.status && f.status.statusCategory && f.status.statusCategory.key); return ["new", "indeterminate", "done"].includes(c) ? c : ""; };
// One Jira issue (REST shape) → the bridge's row, or null for one that does not look like an issue.
export function jiraIssue(jc, x) {
  if (!x || typeof x.key !== "string" || !JIRA_KEY.test(x.key)) return null;
  const f = x.fields || {};
  const summary = one(f.summary);
  if (!summary) return null;
  const links = jiraLinks(x);
  return {key: x.key, summary: summary.slice(0, 300), status: one(f.status && f.status.name).slice(0, 80),
    cat: catOf(f), ...(f.assignee && f.assignee.displayName ? {assignee: one(f.assignee.displayName).slice(0, 80)} : {}),
    ...(f.issuetype && f.issuetype.name ? {type: one(f.issuetype.name).slice(0, 80)} : {}), url: jiraBase(jc) + "/browse/" + x.key, ...(links.length ? {links} : {})};
}
// Story #363 (docs/plans/2026-12-21-jira-graph.md): an issue's blocks links and its parent (an epic on Cloud), for the Jira
// tab's graph: [{key, rel: blocks | blockedBy | parent, summary, status, cat}], at most JIRA_LINKS_MAX. On issue X a Blocks
// link's outwardIssue Y means X blocks Y; its inwardIssue Y means Y blocks X. Other link types are left out. The other
// ticket's summary and status come from the link's own fields (it may be in no list); one with no summary shows its key.
const isBlocksLink = t => !!t && (/^blocks$/i.test(String(t.name || "")) || /\bblocks\b/i.test(String(t.outward || "")));
export function jiraLinks(x) {
  const f = (x && x.fields) || {}, out = [], seen = new Set();
  const add = (y, rel) => {
    if (!y || typeof y.key !== "string" || !JIRA_KEY.test(y.key) || y.key === x.key || out.length >= JIRA_LINKS_MAX) return;
    const k = rel + " " + y.key;
    if (seen.has(k)) return;
    seen.add(k);
    const g = y.fields || {};
    out.push({key: y.key, rel, summary: (one(g.summary) || y.key).slice(0, 120), status: one(g.status && g.status.name).slice(0, 80), cat: catOf(g)});
  };
  if (f.parent) add(f.parent, "parent");
  for (const l of Array.isArray(f.issuelinks) ? f.issuelinks : []) {
    if (!l || !isBlocksLink(l.type)) continue;
    if (l.outwardIssue) add(l.outwardIssue, "blocks");
    if (l.inwardIssue) add(l.inwardIssue, "blockedBy");
  }
  return out;
}

// One JQL search, every page up to max: {rows, total?, more?}. Throws "HTTP <status>: <Jira's first message>".
// mask: the token and its Basic form never reach an error line (stderr, the bridge, the board)
const masker = (jc, token) => s => { let x = String(s == null ? "" : s); for (const t of [token, jc.email ? Buffer.from(jc.email + ":" + token).toString("base64") : ""]) if (t) x = x.split(t).join("***"); return x; };
const clean = v => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
const jiraAuth = (jc, token) => jc.email ? "Basic " + Buffer.from(jc.email + ":" + token).toString("base64") : "Bearer " + token;
// One request: the JSON object Jira answered, or throws a short line (never the token). Strict: a 200 that is not JSON (a
// sign-in page from a proxy), not an object, or that says the login failed (Server's X-Seraph-LoginReason) is a failure.
async function jiraCall(jc, token, method, pathname, body, opts) {
  const res = await (opts.fetch || fetch)(jiraBase(jc) + pathname, {method, redirect: "error", signal: AbortSignal.timeout(opts.timeoutMs || 30000),
    headers: {authorization: jiraAuth(jc, token), accept: "application/json", ...(body ? {"content-type": "application/json"} : {})}, ...(body ? {body: JSON.stringify(body)} : {})});
  const raw = await res.text(), mask = masker(jc, token);
  if (raw.length > 5 * 1024 * 1024) throw new Error("Jira's answer is over 5 MB");
  let j = null; try { j = JSON.parse(raw); } catch (err) { /* below */ }
  if (!res.ok) {
    const msg = j && ((Array.isArray(j.errorMessages) && j.errorMessages[0]) || (j.errors && typeof j.errors === "object" && Object.values(j.errors)[0]) || j.message);
    throw new Error("HTTP " + res.status + (msg ? ": " + clean(mask(msg)) : ""));
  }
  const seraph = res.headers.get("x-seraph-loginreason");
  if (seraph && !/^OK$/i.test(seraph.split(",")[0].trim())) throw new Error("Jira did not accept the login (" + clean(mask(seraph)) + ")");
  if (!/json/i.test(res.headers.get("content-type") || "") || !j || typeof j !== "object" || Array.isArray(j)) throw new Error("Jira's answer is not JSON (a sign-in page?)");
  if (Array.isArray(j.errorMessages) && j.errorMessages.length) throw new Error(clean(mask(j.errorMessages[0])));
  return j;
}
// Who the token is (GET myself): a bad or expired token can make Jira answer searches as nobody, with no tickets, which
// would read as "all closed". So a round trusts no list before this answers a real user.
export async function jiraMyself(jc, token, opts = {}) {
  const j = await jiraCall(jc, token, "GET", jc.api === "cloud" ? "/rest/api/3/myself" : "/rest/api/2/myself", null, opts);
  if (!j.accountId && !j.name && !j.key) throw new Error("Jira did not say who the token is");
  return j;
}

// One JQL search, every page up to cap (default the config's max): {rows, total?, more?}. Throws "HTTP <status>: <Jira's first message>".
export async function jiraSearch(jc, token, jql, opts = {}, cap = jc.max) {
  const where = jc.api === "cloud" ? "/rest/api/3/search/jql" : "/rest/api/2/search";
  const rows = [], seen = new Set();
  let next = null, startAt = 0, total, more = false, dropped = 0, read = false;
  for (let page = 0; page < 20; page++) {
    const want = Math.min(100, cap - rows.length);
    const body = jc.api === "cloud" ? {jql, fields: JIRA_FIELDS, maxResults: want, ...(next ? {nextPageToken: next} : {})} : {jql, fields: JIRA_FIELDS, maxResults: want, startAt};
    const j = await jiraCall(jc, token, "POST", where, body, opts);
    if (!Array.isArray(j.issues)) throw new Error("Jira's answer has no issues list");
    for (const x of j.issues) { const r = jiraIssue(jc, x); if (!r) dropped++; else if (!seen.has(r.key)) { seen.add(r.key); rows.push(r); } }
    if (jc.api === "cloud") {
      next = typeof j.nextPageToken === "string" && j.nextPageToken && j.isLast !== true ? j.nextPageToken : null;
      if (!next) { read = true; break; }
      if (rows.length >= cap) { more = true; break; }
    } else {
      if (!Number.isInteger(j.total)) throw new Error("Jira's answer has no total");
      total = j.total;
      startAt += j.issues.length;
      if (startAt >= total) { read = true; break; }
      if (!j.issues.length) break;
      if (rows.length >= cap) break;
    }
  }
  if (!read && jc.api === "cloud") more = true; // pages left over (short pages, or the 20-page stop): not the whole list
  if (!read && jc.api !== "cloud" && !(total > Math.min(rows.length, cap))) total = Math.max(total || 0, rows.length + 1); // never complete when not read to the end
  return {rows: rows.slice(0, cap), ...(total != null && total > Math.min(rows.length, cap) ? {total} : {}), ...(more ? {more: true} : {}), ...(dropped ? {dropped} : {})};
}

// One round's Jira: {mine: {repos, rows, errors} | null, lists: [the bridge's lists], errors}. Never throws.
export async function jiraRound(cfg, opts = {}) {
  const jc = cfg.jira, out = {mine: null, lists: [], errors: []};
  if (!jc) return out;
  const repo = jc.host.replace(/:\d+$/, "");
  const wanted = [...(jc.mine ? [{name: JIRA_MINE_NAME, jql: jc.mineJql || JIRA_MINE_JQL, mine: true}] : []), ...jc.lists];
  let token = null, tokenErr = null;
  try { token = jiraToken(jc, opts); await jiraMyself(jc, token, opts); } catch (err) { tokenErr = err.name === "TimeoutError" ? "no answer in 30 s" : clean(err.message); out.errors.push("jira " + jc.host + ": " + tokenErr); }
  if (jc.mine) out.mine = {repos: [], rows: [], errors: []};
  for (const l of wanted) {
    const list = {name: l.name, jql: l.jql, ...(l.group ? {group: l.group} : {})};
    if (tokenErr) { out.lists.push({...list, error: tokenErr}); continue; }
    try {
      // mine reads to the end (up to the bridge's 200): a ticket cut off the list would read as closed
      const r = await jiraSearch(jc, token, l.jql, opts, l.mine ? ROWS_MAX : jc.max);
      if (l.mine && !jc.mineJql) r.rows = r.rows.filter(t => !JIRA_CANCELLED.test(t.status));
      const shown = l.mine ? {rows: r.rows.slice(0, jc.max), ...(r.rows.length > jc.max ? {total: r.total != null ? r.total : r.rows.length} : r.total != null ? {total: r.total} : {}), ...(r.more ? {more: true} : {})} : r;
      out.lists.push({...list, rows: shown.rows, ...(shown.total != null ? {total: shown.total} : {}), ...(shown.more ? {more: true} : {})});
      if (l.mine) {
        if (r.total != null || r.more) throw new Error("more than " + ROWS_MAX + " tickets assigned to you (or Jira stopped paging): the To do rows were not synced");
        if (r.dropped) throw new Error(r.dropped + " of your tickets could not be read (a key or summary Jira sent in an odd shape): the To do rows were not synced");
        out.mine.repos.push(repo);
        for (const t of r.rows) out.mine.rows.push({ext: "issue:jira:" + jc.host + "/" + t.key, title: t.summary, repo, url: t.url,
          detail: t.key + " · " + [t.status, t.type].filter(Boolean).join(" · ") + ", in " + jc.host + ".", ...(t.status ? {event: "status " + t.status} : {})}); // event: a dismissed ticket comes back when its status changes
      }
    } catch (err) {
      const m = err.name === "TimeoutError" ? "no answer in 30 s" : clean(err.message);
      if (!out.lists.some(x => x.name === l.name)) out.lists.push({...list, error: m});
      out.errors.push("jira " + jc.host + " " + JSON.stringify(l.name) + ": " + m);
    }
  }
  return out;
}

// Sends the Jira lists: answers the bridge's line, or throws.
// The sync file's text. Past JIRA_SYNC_LINKS_MAX_BYTES the rows' links are dropped (the bridge takes 4 MB): the lists
// still sync, the Jira tab's graph then draws the tickets with no arrows.
export const JIRA_SYNC_LINKS_MAX_BYTES = 3 * 1024 * 1024;
export function jiraSyncBody(host, lists) {
  const full = JSON.stringify({host, lists});
  if (Buffer.byteLength(full) <= JIRA_SYNC_LINKS_MAX_BYTES) return full;
  return JSON.stringify({host, lists: lists.map(l => (l.rows ? {...l, rows: l.rows.map(({links, ...r}) => r)} : l))}); // eslint-disable-line no-unused-vars
}
export function jiraSync(bridge, jc, lists) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "todo-sources-"));
  const file = path.join(dir, "jira.json");
  try {
    fs.writeFileSync(file, jiraSyncBody(jc.host, lists), {mode: 0o600});
    return run([...argvOf(bridge), "--jira-sync-file", file]).trim();
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
}

// A plan file's `- [ ]` and `- [x]` lines → [{title, done, line, hash, heading}]. Lines inside ``` fences are examples,
// not tasks. hash: the first 10 hex of sha1(text); a repeat of the same text in one file gets -2, -3 (stable while the
// file keeps its order).
// A plan with a "Status: backlog" line in its first 5 lines is parked (tracked in an issue): it gives no rows.
export function parsePlan(text) {
  const out = [], count = new Map();
  if (String(text).split("\n").slice(0, 5).some(l => /^\s*Status:\s*backlog\b/i.test(l))) return out;
  let fenced = false, heading = "";
  String(text).split("\n").forEach((raw, i) => {
    const l = raw.replace(/\r$/, "");
    if (/^\s*(```|~~~)/.test(l)) { fenced = !fenced; return; }
    if (fenced) return;
    const h = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(l);
    if (h) { heading = h[1]; return; }
    const m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*\S)\s*$/.exec(l);
    if (!m) return;
    const title = m[2].replace(/\s+/g, " ");
    let hash = crypto.createHash("sha1").update(title).digest("hex").slice(0, 10);
    const n = (count.get(hash) || 0) + 1;
    count.set(hash, n);
    if (n > 1) hash += "-" + n;
    out.push({title, done: m[1] !== " ", line: i + 1, hash, heading});
  });
  return out;
}

// A spawn with no shell; answers stdout or throws the first line of what went wrong.
function run(argv, env = null) {
  const r = spawnSync(argv[0], argv.slice(1), {encoding: "utf8", timeout: 120000, maxBuffer: 32 * 1024 * 1024, ...(env ? {env: {...process.env, ...env}} : {})});
  if (r.status !== 0) throw new Error(String(r.stderr || r.error || "exit " + r.status).trim().split("\n")[0]);
  return r.stdout;
}
const words = s => String(s).trim().split(/\s+/).map(home);
const argvOf = b => Array.isArray(b) ? b : words(b); // the bridge CLI: an argv, or a command line split on spaces
const one = v => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
const isLink = u => typeof u === "string" && /^https?:\/\/\S+$/.test(u);

const STORY_LABELS = ["story", "story-order"]; // tools/stories-format.mjs STORY_LABEL and ORDER_LABEL (tests/stories-feed.test.mjs holds them equal)
const isStory = x => Array.isArray(x.labels) && x.labels.some(l => STORY_LABELS.includes(String(l && typeof l === "object" ? l.name : l).toLowerCase()));
// One round's issue rows: {repos (the ones listed fine), rows, errors}.
export function issueRows(cfg, opts = {}) {
  const repos = [], rows = [], errors = [];
  for (const repo of cfg.github) {
    try {
      const argv = opts.listGithub ? [...words(opts.listGithub), repo] : ["gh", "issue", "list", "-R", repo, "--assignee", "@me", "--state", "open", "--json", "number,title,url,updatedAt,labels", "--limit", "200"];
      const list = JSON.parse(run(argv));
      if (!Array.isArray(list)) throw new Error("not a JSON list");
      // a story (docs/stories.md) or the order issue is in the stories list (GET /v1/stories), not a second time in To do
      for (const x of list) if (x && Number.isInteger(x.number) && x.title && !isStory(x)) rows.push({ext: "issue:github:" + repo + "#" + x.number, title: String(x.title), repo, ...(isLink(x.url) ? {url: x.url} : {}), ...(typeof x.updatedAt === "string" && x.updatedAt ? {event: x.updatedAt.slice(0, 40)} : {})});
      repos.push(repo);
    } catch (err) { errors.push("github " + repo + ": " + err.message); }
  }
  for (const g of cfg.gitlab) {
    try {
      const argv = opts.listGitlab ? [...words(opts.listGitlab), g.host, g.project] : ["glab", "issue", "list", "-R", g.project, "--assignee=@me", "--output", "json", "--per-page", "100"];
      const list = JSON.parse(run(argv, {GITLAB_HOST: g.host}));
      if (!Array.isArray(list)) throw new Error("not a JSON list");
      for (const x of list) if (x && Number.isInteger(x.iid) && x.title && (x.state == null || x.state === "opened")) rows.push({ext: "issue:gitlab:" + g.host + "/" + g.project + "#" + x.iid, title: String(x.title), repo: g.project, ...(isLink(x.web_url) ? {url: x.web_url} : {}), ...(typeof x.updated_at === "string" && x.updated_at ? {event: x.updated_at.slice(0, 40)} : {})});
      if (!repos.includes(g.project)) repos.push(g.project);
    } catch (err) { errors.push("gitlab " + g.host + "/" + g.project + ": " + err.message); }
  }
  return {repos, rows, errors};
}

// Story #175: run by a bridge whose code host is GitHub or GitLab (WATCHER_HOST), only that host's issues are read;
// plans and Jira are read on both. No host named (a hand run, an older bridge): both lists.
export function forHost(cfg, host) {
  if (host === "gitlab") return {...cfg, github: []};
  if (host === "github") return {...cfg, gitlab: []};
  return cfg;
}

// One round's plan rows (open lines only): {repos, rows, errors}. A failed fetch still reads the last fetched ref.
export function planRows(cfg, opts = {}) {
  const repos = [], rows = [], errors = [];
  for (const p of cfg.plans) {
    try {
      if (!opts.noFetch) { try { run(["git", "-C", p.path, "fetch", "-q", "origin"]); } catch (err) { errors.push("plans " + p.name + ": fetch failed (" + err.message + "), read the last fetched " + p.ref); } }
      const files = [...new Set((p.dirs || ["docs/plans"]).flatMap(d => run(["git", "-C", p.path, "ls-tree", "--name-only", p.ref, d + "/"]).split("\n")))].filter(f => f.endsWith(".md") && FILE.test(f) && !f.includes(".."));
      for (const f of files) {
        const text = run(["git", "-C", p.path, "show", p.ref + ":" + f]);
        for (const t of parsePlan(text)) if (!t.done) rows.push({ext: "plan:" + p.name + ":" + f + ":" + t.hash, title: t.title, repo: p.name, path: f, line: t.line, detail: "From " + f + " line " + t.line + " in " + p.name + " (" + p.ref + ")" + (t.heading ? ", under \"" + t.heading + "\"" : "") + "."});
      }
      repos.push(p.name);
    } catch (err) { errors.push("plans " + p.name + ": " + err.message); }
  }
  return {repos, rows, errors};
}

// Sends one source's rows: answers the bridge's line, or throws.
export function sync(bridge, source, part) {
  if (!part.repos.length) return "";
  if (part.rows.length > ROWS_MAX) throw new Error(source + ": " + part.rows.length + " rows, more than the bridge takes (" + ROWS_MAX + "); nothing sent");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "todo-sources-"));
  const file = path.join(dir, source + ".json");
  try {
    fs.writeFileSync(file, JSON.stringify({source, repos: part.repos, rows: part.rows}), {mode: 0o600});
    return run([...argvOf(bridge), "--todo-sync-file", file]).trim();
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
}

// opts.stats (to-do #710), when given, is filled with what the round read: {issue: {repos, rows}, plan: {repos, rows}, jira}.
export async function round(cfg, bridge, opts = {}) {
  const errors = [], stats = opts.stats || {};
  const send = (source, part) => {
    if (!part) return;
    errors.push(...part.errors);
    const st = stats[source] = stats[source] || {repos: 0, rows: 0}; st.repos += part.repos.length; st.rows += part.rows.length;
    try { sync(bridge, source, part); } catch (err) { errors.push(source + " sync: " + err.message); }
  };
  send("issue", cfg.github.length || cfg.gitlab.length ? issueRows(cfg, opts) : null);
  send("plan", cfg.plans.length ? planRows(cfg, opts) : null);
  // Jira last, as its own issue sync (repos: [its host] only when the fetch worked): a slow, big or failed Jira never holds up the forges' rows
  const jira = await jiraRound(cfg, opts);
  errors.push(...jira.errors);
  send("issue", jira.mine);
  if (cfg.jira) { stats.jira = jira.lists.length; try { jiraSync(bridge, cfg.jira, jira.lists); } catch (err) { errors.push("jira sync: " + err.message); } }
  return errors;
}

// One round in words, as the watcher's WATCHER-SUMMARY line (bridge/watchers.mjs; the to-dos it filed and ticked are added by
// the bridge from the sync itself).
export function roundSummary(stats) {
  const n = (k, one, many = one + "s") => k + " " + (k === 1 ? one : many);
  const checked = [], found = [];
  if (stats.issue) { checked.push(n(stats.issue.repos, "issue source")); found.push(n(stats.issue.rows, "open issue")); }
  if (stats.plan) { checked.push(n(stats.plan.repos, "plans folder")); found.push(n(stats.plan.rows, "open plan line")); }
  if (stats.jira != null) checked.push(n(stats.jira, "Jira list"));
  return "WATCHER-SUMMARY " + JSON.stringify({checked: checked.join(", ") || "no sources", found: found.join(", ") || "nothing"});
}

async function main(argv) {
  const opt = name => { const i = argv.lastIndexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const valued = new Set(["--bridge", "--rounds", "--list-github", "--list-gitlab", "--security", "--config", "--watchers"]);
  const watchers = opt("--watchers");
  const config = opt("--config") || argv.find((a, i) => !a.startsWith("--") && !valued.has(argv[i - 1]));
  const given = (opt("--bridge") || process.env.TODO_SOURCES_BRIDGE || "").trim();
  const bridge = given ? words(given) : [process.execPath, path.join(path.dirname(fileURLToPath(import.meta.url)), "bridge.mjs")];
  const byBridge = process.env.WATCHER_BY_BRIDGE === "1";
  if (!config && !watchers) { console.error("usage: todo-sources-poll.mjs (<config.json> | --watchers <state>/watchers.json) [--bridge \"<bridge command>\"] [--once | --rounds <n>]"); return 2; }
  // An old launch agent (a config file in the bridge's state folder) steps aside while the bridge runs the "issues"
  // watcher itself (watchers.json next to it says it is on): a round is skipped, not run twice.
  const bridgeRuns = () => { if (watchers || byBridge) return false; try { return readWatchersConfig(path.join(path.dirname(home(config)), "watchers.json")).on; } catch { return false; } };
  const load = () => forHost(watchers ? readWatchersConfig(watchers).cfg : readConfig(config), process.env.WATCHER_HOST);
  let cfg; try { cfg = load(); } catch (err) { console.error("todo-sources-poll: " + err.message); return 2; }
  const opts = {listGithub: opt("--list-github"), listGitlab: opt("--list-gitlab"), security: opt("--security")};
  const rounds = argv.includes("--once") ? 1 : Math.max(0, Math.floor(+opt("--rounds") || 0));
  for (let n = 1; ; n++) {
    if (bridgeRuns()) console.log("todo-sources-poll: the bridge runs this watcher now (Settings > Watchers); round skipped, this launch agent can be unloaded");
    else {
      const stats = {};
      const errors = await round(cfg, bridge, {...opts, stats});
      if (byBridge) console.log(roundSummary(stats)); // the pass's words for its card (to-do #710)
      for (const e of errors) console.error("todo-sources-poll: " + e);
      if (!byBridge) serviceBeat(bridge, {id: "todo-sources", label: "To-do sources", everySec: SLEEP_MS / 1000, error: errors[0] || ""}); // the board's Watchers line (tools/service-beat.mjs); the bridge records its own runs
      if (rounds && n >= rounds) return errors.length && rounds === 1 ? 1 : 0;
    }
    if (rounds && n >= rounds) return 0;
    if (!rounds) await new Promise(r => setTimeout(r, SLEEP_MS)); // --rounds: back to back (the tests)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(code => process.exit(code), err => { console.error("todo-sources-poll: " + (err && err.message)); process.exit(1); });
