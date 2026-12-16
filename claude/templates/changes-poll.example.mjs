#!/usr/bin/env node
// changes-poll.example.mjs: the poll for the bridge's Changes panel (Roundhouse docs/plans/2026-12-09-changes-panel.md).
// Plain Node, no packages, no AI: it costs no tokens. On GitHub and GitLab the bridge runs it itself: the Changes watcher
// (board: Settings > Watchers; tools/watch-changes.mjs runs one round of this file, unchanged). Only for another forge,
// copy it somewhere of your own, edit the places marked EDIT, and name it in ~/.claude/coordinator.md:
//
//   ## Changes
//   poll: node ~/bin/changes-poll.mjs --bridge "node <path to the bridge>/tools/bridge.mjs"
//
// What it does, every round:
//   1. lists the changes you track with your forge's own CLI and its own stored login (JSON out). EDIT 1. Up to three
//      lists, each giving its rows a role (#1997: "you might have tasks to review existing open MRs"):
//        mine    the changes you (and your agents) wrote                         --list
//        review  the open ones someone asked you to review                       --review-list (none = off)
//        watch   every open one in the repos you name                            --watch owner/repo (repeatable), or a
//                `watch:` line under `## Changes` in ~/.claude/coordinator.md   (`watch: org/api, org/web`; --config <file>;
//                                                                                  `watch: none` and a trailing `# note` are fine)
//        recent  yours merged or closed in the last N days                     --recent-days <n> (0 = off, the default)
//                (#2021: a panel that starts empty shows what went in lately; --recent-list "<command>" replaces it, and
//                gets the first day, YYYY-MM-DD, added as its last argument)
//      A change on two lists is written once: mine wins over review, review over watch. Each item passes `keep` (EDIT 3)
//      before it is mapped. The panel shows review and watch rows under "To review" and "Watching", each with a tag.
//      Filters (#1998): each round starts by reading `<bridge> --change-filters --json` ({ignoreRepos, maxAgeDays, held}:
//      the repos he ignores and the age limit, both set in the app's Settings and kept by the bridge). The default `keep`
//      drops an item they match, unless the bridge already holds it (then a pin keeps it: a to-do waits on it, an agent
//      is on it). A dropped item is never looked up, never written to the temp file and never sent; the round sends only
//      the counts (`skipped: {repo, age}`), which the panel shows as "3 not shown: 2 ignored, 1 old". The bridge checks
//      the same rule on every write, so an edited `keep` cannot store what he ignores; this check only saves the lookups.
//      A bridge too old to answer --change-filters: nothing is dropped here and the file is the plain list it reads. (The
//      read also names --change-list, which such a bridge answers instead, so it never starts a server by mistake.)
//   2. maps each to a bridge row (id, title, state, url, repo, source, target, pipeline, conflicts, approvals, comments,
//      updated). comments: GitHub has no open/resolved count in `gh pr view`, so open is 0 and total counts the
//      conversation comments and the reviews that say something (a search item gives only commentsCount). EDIT 2. It never sends `agent` or `parent` (the coordinator sets the agent; the bridge works the parent
//      out from the branches) and never removes a row.
//   3. a change it saw open before and no longer lists is looked up by itself (EDIT 1, `lookup`) to learn merged or closed.
//      "Before" includes the rows the bridge already holds as draft or open (read once at the start with
//      `<bridge> --change-list --json`), so a merge that happened while no poll was running is still seen.
//   4. writes the rows to a temp file (mode 600), runs `<bridge> --change-sync-file <file>`, deletes the file. The bridge
//      takes 100 rows a request and holds 100 open ones: yours, the ones to review and every merge go first (100 a
//      request); watched repos' open rows go after, as many as there is room for (the rest are left out, not an error).
//   5. sleeps 5 minutes while any change is draft or open, 15 when nothing changed in the last hour. Taking a filter away
//      in Settings brings its changes back on the next round (15 minutes at most).
// While the bridge runs the Changes watcher (its --change-filters answer says bridgeRuns), a copy started by hand or by
// an old launch agent skips each round and says so once: one poll per bridge.
// --cache <file>: the lookups' answers kept between runs (the watcher's --once rounds), so a change is looked up again only
// when its updatedAt moves; mode 600, the rows of the changes listed in the last round only.
// Silent on success. A failed round writes nothing (the panel's "checked ... ago" turns orange by itself) and the next one
// waits longer: 5, 10, 20, then 30 minutes at most, back to the normal wait after a round that works. After 6 failures in
// a row it prints one line and exits 1, the only time the coordinator hears from it.
//
//   node changes-poll.example.mjs --bridge "<bridge command>" [--list "<command>"] [--review-list "<command>"|none]
//        [--watch owner/repo]... [--recent-days <n>] [--recent-list "<command>"|none] [--config <file>] [--lookup "<command>"] [--watch-cmd "<command>"] [--once | --rounds <n>]
//   --list, --review-list, --lookup and --watch-cmd replace EDIT 1's commands (the tests use a fake forge; --lookup gets the
//   change's url added as its last argument, --watch-cmd the repo); --once runs one round and exits (0 = written);
//   --rounds <n> runs n rounds back to back with no sleep (the tests), then exits 0.
// FORGE (github | gitlab): `--forge gitlab`, or FORGE=gitlab in the environment, or a `forge: gitlab` line under `## Changes`
// in the config (checked in that order; the default is github). gitlab swaps EDIT 1's commands for `glab api` ones and EDIT 2's
// field map for the GitLab MR shape (iid, web_url, source_branch, head_pipeline, has_conflicts, discussions, approvals); ids
// are `group/repo!74`. A self-managed host: GITLAB_HOST=<host> (glab reads it); `glab auth login` is the only login. See the
// README, "Changes poll on GitLab". The code below is one loop for both: gitlabItem() turns a GitLab MR into the
// GitHub-shaped item the rest reads, so there is one map (EDIT 2) and one set of rules.
// Which repos: the LIST command decides, nothing else. The default asks GitHub for every open pull request you
// authored in any repo (`gh search prs --author @me --state open`), so it does not matter where the poll runs from.
// The review list's default asks for every open pull request where your review is requested
// (`gh search prs --review-requested @me --state open`). A watched repo is listed with `gh pr list -R <repo> --state open`.
// GitLab equivalents (pass as --list / --review-list, or put in EDIT 1; watch: EDIT 1's `watch`):
//   glab api "merge_requests?scope=created_by_me&state=opened"                       mine: all your projects
//   glab api "merge_requests?scope=all&state=opened&reviewer_username=<you>"         review (or reviewer_id=<your id>)
//   glab api "projects/<group%2Frepo>/merge_requests?state=opened"                   watch: one repo
// A watched repo's name is checked before use (letters, digits, . _ - in each part, owner/repo, or group/sub/repo for a
// forge with nested groups; no part starts with - or .) and goes to the forge CLI as ONE argument, with no shell.
// A change you were asked to review drops off the review list once you review it (GitHub) but is still open: it is
// looked up like any change that dropped off, and stays in "To review" until it merges or closes.
// A search lists no branches or pipeline, so each listed change that lacks them is enriched with `lookup` (one
// `gh pr view <url>`), only when its updatedAt differs from the last round, at most 40 per round. After 3 lookups fail
// in one round (a rate limit, the forge down) the rest wait for the next round.
// Shell safety: what the forge sends back (titles, branch names, urls) is data. It goes into the JSON file and, for a
// lookup, into ONE argument of a command run with no shell. Never build a shell line from it: a branch may be named
// `$(anything)`. Only `list`, your own fixed text, runs through a shell.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const opt = name => { const i = argv.lastIndexOf(name); return i >= 0 ? argv[i + 1] : undefined; }; // the last one given wins
const BRIDGE = (opt("--bridge") || "").trim();
const ONCE = argv.includes("--once");
const ROUNDS = Math.max(0, Math.floor(+opt("--rounds") || 0));
const CACHE = (opt("--cache") || "").trim();
const BY_BRIDGE = process.env.WATCHER_BY_BRIDGE === "1"; // the bridge's own Changes watcher runs this round
if (!BRIDGE) { console.error("changes-poll: --bridge \"<bridge command>\" is required"); process.exit(2); }

// ---------------------------------------------------------------- EDIT 1: your forge's CLI
// `list` (a shell line: your own fixed text) prints a JSON array of the changes you track (yours and your agents').
// `lookup(row)` answers the command that prints one change as JSON, for a row that dropped off the list (merged or
// closed), as an argument LIST: it is run with no shell, so the row's url stays one argument whatever it holds. Both run
// with the forge CLI's own login; this file holds none. The example uses a pull-request CLI's JSON fields; swap in your
// forge's command and its field names (EDIT 2).
const SEARCH_FIELDS = "repository,number,title,url,state,isDraft,updatedAt,author,commentsCount";
const FIELDS = "number,title,url,state,isDraft,headRefName,baseRefName,updatedAt,author,mergeable,reviewDecision,statusCheckRollup,headRepository,headRepositoryOwner,isCrossRepository,comments,reviews";
const LOOKUP = (opt("--lookup") || "").trim();
const WATCH_CMD = (opt("--watch-cmd") || "").trim();
const home = a => a.replace(/^~(?=\/|$)/, os.homedir());
const CONFIG_TEXT = (() => { try { return fs.readFileSync(home(opt("--config") || "~/.claude/coordinator.md"), "utf8"); } catch (err) { return ""; } })(); // no config: flags and env only
// the lines of the config's `## Changes` section
const changesLines = () => { const out = []; let on = false; for (const line of CONFIG_TEXT.split("\n")) { if (/^#{1,6}\s/.test(line)) { on = /^##\s+Changes\s*$/.test(line); continue; } if (on) out.push(line); } return out; };
const KIND = String(opt("--forge") || process.env.FORGE || ((changesLines().map(l => /^\s*[-*]?\s*forge:\s*(\w+)/i.exec(l)).find(Boolean) || [])[1]) || "github").toLowerCase();
if (KIND !== "github" && KIND !== "gitlab") { console.error("changes-poll: forge is github or gitlab, not " + JSON.stringify(KIND.slice(0, 40))); process.exit(2); }
const GL = KIND === "gitlab";
const REVIEW = opt("--review-list");
const RECENT = opt("--recent-list");
const RECENT_DAYS = Math.min(90, Math.max(0, Math.floor(+opt("--recent-days") || 0)));
const GL_MR = "per_page=100"; // glab api returns one page: 100 is GitLab's most (no paging here: the 101st open MR is not listed)
const FORGE = GL ? {
  list: opt("--list") || `glab api "merge_requests?scope=created_by_me&state=opened&${GL_MR}"`,
  // the reviewer filter needs your username: asked once from glab, checked, then one argument (no shell)
  review: REVIEW === "none" ? null : REVIEW || (() => ["glab", "api", `merge_requests?scope=all&state=opened&${GL_MR}&reviewer_username=` + glUser()]),
  recent: RECENT === "none" || (!RECENT && !RECENT_DAYS) ? null : day => RECENT ? [...RECENT.split(/\s+/), day]
    : ["glab", "api", `merge_requests?scope=created_by_me&state=all&updated_after=${day}T00:00:00Z&${GL_MR}`],
  watch: repo => WATCH_CMD ? [...WATCH_CMD.split(/\s+/), repo] : ["glab", "api", `projects/${encodeURIComponent(repo)}/merge_requests?state=opened&per_page=50`],
  lookup: row => LOOKUP ? [...LOOKUP.split(/\s+/), row.url] : glMrCall(row.url, ""),
} : {
  list: opt("--list") || "gh search prs --author @me --state open --limit 100 --json " + SEARCH_FIELDS,
  review: REVIEW === "none" ? null : REVIEW || "gh search prs --review-requested @me --state open --limit 100 --json " + SEARCH_FIELDS,
  // yours merged or closed since `day` (YYYY-MM-DD, worked out each round): an argument LIST, run with no shell
  recent: RECENT === "none" || (!RECENT && !RECENT_DAYS) ? null : day => RECENT ? [...RECENT.split(/\s+/), day]
    : ["gh", "search", "prs", "--author", "@me", "--closed", ">=" + day, "--limit", "100", "--json", SEARCH_FIELDS],
  // an argument LIST, run with no shell: the repo is one argument whatever it holds (it is checked first anyway)
  watch: repo => WATCH_CMD ? [...WATCH_CMD.split(/\s+/), repo] : ["gh", "pr", "list", "-R", repo, "--state", "open", "--limit", "50", "--json", FIELDS],
  lookup: row => LOOKUP ? [...LOOKUP.split(/\s+/), row.url] : ["gh", "pr", "view", row.url, "--json", FIELDS],
};

// ---------------------------------------------------------------- EDIT 3: which items to keep
// Called for every listed item, before it is mapped (role: mine | review | watch). Answer false to drop it. The default
// keeps what the bridge's filters keep (#1998: ignored repos and a maximum age, which he sets in the app's Settings, not
// here). Add your own conditions with && (they drop silently: no count on screen); keep the filters' check.
function keep(item, role) { return bridgeFilters(item); }

// ---------------------------------------------------------------- EDIT 2: the field map
// One forge item -> one bridge row (repo: `gh search prs` gives repository.name; `gh pr view` gives headRepository.name). Keys the bridge takes: id (required; <repo>!<n> or <repo>#<n>), title, state
// (draft|open|merged|closed), url, repo, ref, source, target, base, pipeline (running|passed|failed|canceled|none),
// conflicts (true/false), approvals {have, need?}, comments {open, total, latest: [{author, text, at?, where?, resolved?}]},
// author, updated (ISO or ms).
// source: a change from a fork is `<owner>:<branch>` (the forge's own label). The bridge stacks a row under the row whose
// source is its target, so a fork's `main` sent bare would draw every change into `main` as that fork change's child.
function toRow(x) {
  const repo = (x.repository && x.repository.name) || (x.watchRepo && x.watchRepo.split("/").pop()) || (x.headRepository && x.headRepository.name) || x.repo || "repo";
  const checks = latestChecks(Array.isArray(x.statusCheckRollup) ? x.statusCheckRollup : []);
  const states = checks.map(c => String(c.conclusion || c.state || c.status || "").toUpperCase());
  const pipeline = !checks.length ? "none" : states.some(s => s === "FAILURE" || s === "ERROR") ? "failed" : states.some(s => s === "CANCELLED") ? "canceled" : states.every(s => s === "SUCCESS" || s === "NEUTRAL" || s === "SKIPPED") ? "passed" : "running";
  const st = String(x.state || "").toUpperCase();
  return {
    id: x.rowId || `${repo}#${x.number}`, // gitlabItem sets rowId: group/repo!74
    title: x.title,
    state: st === "MERGED" ? "merged" : st === "CLOSED" ? "closed" : x.isDraft ? "draft" : "open",
    url: x.url,
    repo,
    source: x.isCrossRepository && x.headRefName ? `${(x.headRepositoryOwner && x.headRepositoryOwner.login) || "fork"}:${x.headRefName}` : x.headRefName,
    target: x.baseRefName,
    pipeline,
    conflicts: x.mergeable === "CONFLICTING",
    ...(x.approvals && typeof x.approvals === "object" ? {approvals: x.approvals} : {}),
    ...(x.reviewDecision ? {approvals: {have: x.reviewDecision === "APPROVED" ? 1 : 0, need: 1}} : {}),
    ...(x.author && x.author.login ? {author: x.author.login} : {}),
    ...(x.updatedAt ? {updated: x.updatedAt} : {}),
    ...commentsOf(x),
  };
}
// The newest run of each check (workflow + name, by start time): a run cancelled because a newer push or a re-run
// replaced it is not the pipeline's state (#2021: every merged PR read "canceled").
function latestChecks(all) {
  const by = new Map();
  all.forEach((c, i) => {
    if (!c || typeof c !== "object") return;
    const k = (c.workflowName || "") + "\u0000" + (c.name || c.context || i), t = String(c.startedAt || c.createdAt || "");
    const was = by.get(k);
    if (!was || t >= was.t) by.set(k, {c, t});
  });
  return [...by.values()].map(v => v.c);
}
// comments: the lookup's conversation comments and the reviews with a body (newest 10 as latest); a search item has only
// commentsCount. Neither says what is unresolved, so open is 0 (the panel's "comments open" chip never lights from this).
function commentsOf(x) {
  const clip = (v, n) => String(v == null ? "" : v).slice(0, n);
  if (Array.isArray(x.comments) || Array.isArray(x.reviews)) {
    const said = [...(Array.isArray(x.comments) ? x.comments : []), ...(Array.isArray(x.reviews) ? x.reviews : [])]
      .filter(c => c && typeof c === "object" && String(c.body || "").trim());
    const latest = said.map(c => ({author: clip((c.author && c.author.login) || "?", 60), text: clip(c.body, 500), ...(c.createdAt || c.submittedAt ? {at: c.createdAt || c.submittedAt} : {}),
      ...(c.where ? {where: clip(c.where, 200)} : {}), ...(typeof c.resolved === "boolean" ? {resolved: c.resolved} : {})}))
      .sort((a, b) => String(b.at || "").localeCompare(String(a.at || ""))).slice(0, 10);
    return {comments: {open: Number.isInteger(x.commentsOpen) ? x.commentsOpen : 0, total: said.length, ...(latest.length ? {latest} : {})}};
  }
  return Number.isInteger(x.commentsCount) && x.commentsCount >= 0 ? {comments: {open: 0, total: x.commentsCount}} : {};
}


// ---------------------------------------------------------------- GitLab (FORGE=gitlab): glab calls and the MR shape
// Calls (all `glab api`, GET, JSON out; the shapes below are GitLab's REST docs, not recorded from a live server):
//   list    GET merge_requests?scope=created_by_me&state=opened            -> [MR]   MR: iid, title, web_url, state (opened|merged|closed|locked), draft,
//           source_branch, target_branch, source_project_id, target_project_id, updated_at, author{username}, user_notes_count,
//           has_conflicts / detailed_merge_status, references{full: "group/repo!74"}; head_pipeline{status} on one MR (and on newer lists)
//   lookup  GET projects/<group%2Frepo>/merge_requests/<iid>               -> the MR, with head_pipeline. Then, each optional (a failure skips it):
//           .../discussions?per_page=100  -> [{notes:[{body, author{username}, created_at, system, resolvable, resolved, position{new_path}}]}]
//           .../approvals                 -> {approvals_required, approved_by:[{user}]}
//           projects/<source_project_id>  -> {path_with_namespace}, only for a change from a fork (names the fork's owner)
// The lookup's project and number come from the url (https://host/group/sub/repo/-/merge_requests/74), as arguments, no shell.
const glMrUrl = u => { const m = /^https?:\/\/([^/]+)\/(.+?)\/-\/merge_requests\/(\d+)(?:[/?#].*)?$/.exec(String(u || "")); return m ? {host: m[1], path: m[2], iid: m[3]} : null; };
function glMrCall(url, tail) {
  const m = glMrUrl(url); if (!m) throw new Error("not a merge request link: " + String(url).slice(0, 120));
  return ["glab", "api", "--hostname", m.host, `projects/${encodeURIComponent(m.path)}/merge_requests/${m.iid}${tail}`];
}
let glUserName = null;
function glUser() {
  if (!glUserName) { const u = parseOut(run(["glab", "api", "user"]), "glab api user").username; if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(String(u))) throw new Error("glab api user: no username"); glUserName = u; }
  return glUserName;
}
const GL_STATE = {opened: "OPEN", locked: "OPEN", merged: "MERGED", closed: "CLOSED"};
const GL_PIPE = {success: "SUCCESS", failed: "FAILURE", canceled: "CANCELLED", cancelled: "CANCELLED"}; // skipped, manual: no check (pipeline "none"); anything else is still going
// One GitLab MR (raw, as `glab api` prints it, plus the lookup's _discussions, _approvals and _source_project) -> the
// GitHub-shaped item toRow reads. Anything not a GitLab MR (no iid) passes through, so a GitHub item is untouched.
function gitlabItem(x) {
  if (!GL || !x || typeof x !== "object" || x.iid === undefined) return x;
  const own = x.references && typeof x.references.full === "string" ? x.references.full.replace(/![0-9]+$/, "") : "";
  const u = glMrUrl(x.web_url), full = own || (u && u.path) || x.watchRepo || "", name = full.split("/").pop() || "repo";
  const p = x.head_pipeline || x.pipeline, ps = p && String(p.status || "").toLowerCase();
  const cross = x.source_project_id != null && x.target_project_id != null && x.source_project_id !== x.target_project_id;
  const forkPath = x._source_project && typeof x._source_project.path_with_namespace === "string" ? x._source_project.path_with_namespace : "";
  const notes = Array.isArray(x._discussions) ? x._discussions.filter(d => d && Array.isArray(d.notes)) : null;
  const said = notes && notes.flatMap(d => d.notes.filter(n => n && !n.system && String(n.body || "").trim()).map(n => ({body: n.body, author: {login: n.author && n.author.username}, createdAt: n.created_at,
    ...(n.position && n.position.new_path ? {where: n.position.new_path} : {}), ...(n.resolvable ? {resolved: !!n.resolved} : {})})));
  const need = x._approvals && +x._approvals.approvals_required, have = x._approvals && Array.isArray(x._approvals.approved_by) ? x._approvals.approved_by.length : 0;
  const item = {
    rowId: `${full || name}!${x.iid}`, number: x.iid, title: x.title, url: x.web_url, updatedAt: x.updated_at,
    state: GL_STATE[String(x.state || "").toLowerCase()] || "OPEN", isDraft: !!(x.draft || x.work_in_progress),
    headRefName: x.source_branch, baseRefName: x.target_branch, isCrossRepository: cross, headRepositoryOwner: cross ? {login: forkPath.split("/")[0] || "fork"} : undefined,
    repository: {name, nameWithOwner: full || name}, ...(x.watchRepo ? {watchRepo: x.watchRepo} : {}),
    ...(x.author && x.author.username ? {author: {login: x.author.username}} : {}),
    mergeable: x.has_conflicts === true || x.detailed_merge_status === "conflict" ? "CONFLICTING" : "MERGEABLE",
    ...(x.head_pipeline !== undefined || x.pipeline !== undefined ? {statusCheckRollup: !ps || ps === "skipped" || ps === "manual" ? [] : [{name: "pipeline", conclusion: GL_PIPE[ps], state: GL_PIPE[ps] ? undefined : "PENDING"}]} : {}),
    ...(said ? {comments: said, commentsOpen: notes.filter(d => d.notes.some(n => n && n.resolvable) && !d.notes.filter(n => n && n.resolvable).every(n => n.resolved)).length} : Number.isInteger(x.user_notes_count) ? {commentsCount: x.user_notes_count} : {}),
    ...(need > 0 || have > 0 ? {approvals: {have, ...(need > 0 ? {need} : {})}} : {}),
  };
  for (const k of Object.keys(item)) if (item[k] === undefined) delete item[k]; // a lookup's answer is spread over the list's item: a missing field must not blank it
  return item;
}
// The lookup's answer for one change, as the item the map reads. GitLab (default commands): the MR plus its discussions,
// approvals and, for a fork, the source project, each one a failure-tolerant extra call.
function lookupItem(x) {
  const main = parseOut(run(FORGE.lookup(x)), "the lookup");
  if (GL && !LOOKUP && main && typeof main === "object" && main.iid !== undefined) {
    const extra = (argv, key) => { try { main[key] = JSON.parse(run(argv)); } catch (err) { /* optional: the row is written without it */ } };
    extra(glMrCall(x.url, "/discussions?per_page=100"), "_discussions");
    extra(glMrCall(x.url, "/approvals"), "_approvals");
    if (main.source_project_id != null && main.source_project_id !== main.target_project_id) extra(["glab", "api", "--hostname", glMrUrl(x.url).host, "projects/" + encodeURIComponent(main.source_project_id)], "_source_project");
  }
  return gitlabItem(main);
}

// ---------------------------------------------------------------- the loop (no edits needed below)
// ---- match rule: a copy of Roundhouse bridge/changes.mjs changeFilterMatch; tools/fixtures/change-filters.json (the
// same file as Roundhouse tests/fixtures/change-filters.json) runs against both, so keep them the same.
function changeFilterMatch(row, filters, now = Date.now()) {
  const f = filters || {ignoreRepos: [], maxAgeDays: 365}, lc = v => String(v == null ? "" : v).toLowerCase();
  const repo = lc(row.repo), idPart = row.repo ? "" : lc((/^(.+)[!#][^!#]*$/.exec(String(row.id || "")) || [])[1]);
  let urlPath = ""; try { urlPath = row.url ? lc(new URL(String(row.url)).pathname) : ""; } catch (err) { urlPath = ""; }
  for (const e0 of f.ignoreRepos || []) {
    const e = lc(e0);
    if (!e) continue;
    if (e.includes("/") ? urlPath.startsWith("/" + e + "/") || idPart === e : repo === e || idPart === e || idPart.endsWith("/" + e)) return "repo";
  }
  const days = +f.maxAgeDays || 0, u = typeof row.updated === "number" ? row.updated : Date.parse(String(row.updated == null ? "" : row.updated));
  if (days > 0 && Number.isFinite(u) && now - u > days * 24 * 3600 * 1000) return "age";
  return null;
}
// ---- end match rule
// This round's filters from the bridge, or null (a bridge too old to know --change-filters, or no answer): filter nothing.
let FILTERS = null, BRIDGE_RUNS = false, saidAside = false;
const filteredOut = new Map(); // id -> "repo" | "age": the items the filters dropped this round
function readFilters() {
  // --change-list rides along: a bridge from before the filters does not know --change-filters, and would answer it by
  // starting a server; it knows --change-list, so it prints its rows (a JSON array: read as "no filters") and exits. A
  // bridge that knows --change-filters answers that first.
  const r = spawnSync(bridgeArgv[0], [...bridgeArgv.slice(1), "--change-filters", "--json", "--change-list"], {encoding: "utf8", timeout: 15000, maxBuffer: 8 * 1024 * 1024});
  if (r.status !== 0) return null;
  try {
    const j = JSON.parse(r.stdout);
    BRIDGE_RUNS = !!(j && j.bridgeRuns === true);
    if (!j || typeof j !== "object" || !Array.isArray(j.ignoreRepos)) return null;
    return {ignoreRepos: j.ignoreRepos.map(String), maxAgeDays: Math.max(0, +j.maxAgeDays || 0), held: new Set(Array.isArray(j.held) ? j.held.map(String) : [])};
  } catch (err) { return null; }
}
function bridgeFilters(item) {
  if (!FILTERS) return true;
  const row = {...toRow(item), id: idFor(item) || toRow(item).id};
  if (FILTERS.held.has(row.id)) return true; // the bridge holds it: a pin keeps it (or its sweep takes it); never dropped here
  const why = changeFilterMatch(row, FILTERS);
  if (!why) return true;
  filteredOut.set(row.id, why);
  return false;
}
// A string runs through a shell (`list`: your own text). A list runs with no shell (`lookup`: it carries a forge url).
// A failure's reason is the CLI's own first line: colour codes and a bare "ERROR" header (glab 1.9x boxes its errors
// that way) are skipped, so the Watchers line says "Unauthenticated.", never "ERROR" (to-do #999).
const cliLine = t => String(t || "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").split("\n").map(l => l.trim()).find(l => l && !/^error[:!.]?$/i.test(l)) || "";
const run = cmd => {
  const o = {encoding: "utf8", timeout: 120000, maxBuffer: 32 * 1024 * 1024};
  const r = Array.isArray(cmd) ? spawnSync(cmd[0], cmd.slice(1), o) : spawnSync(cmd, {...o, shell: true});
  const words = Array.isArray(cmd) ? cmd : String(cmd).trim().split(/\s+/), name = path.basename(words[0] || "the command");
  // glab: which host it asked (--hostname, else GITLAB_HOST, else its own default), so a wrong host shows at once
  const h = words.indexOf("--hostname"), at = name !== "glab" ? "" : " (asked " + (h >= 0 ? words[h + 1] : process.env.GITLAB_HOST || "glab's default host") + ")";
  if (r.status !== 0) throw new Error(name + ": " + (cliLine(r.stderr) || cliLine(r.error && r.error.message) || cliLine(r.stdout) || "exit " + r.status) + at);
  if (!String(r.stdout || "").trim()) throw new Error(name + ": " + (cliLine(r.stderr) || "printed nothing") + at);
  return r.stdout;
};
// JSON from a command's output, or the reason in plain words (never "Unexpected end of JSON input")
const parseOut = (text, what) => { try { return JSON.parse(text); } catch { throw new Error(what + " did not print JSON: " + (cliLine(text).slice(0, 120) || "nothing")); } };
const bridgeArgv = BRIDGE.split(/\s+/).map(home);
// Watched repos: --watch (repeatable) and `watch:` lines under `## Changes` in the config. A bad name stops the poll at
// the start (exit 2), never reaching a command.
const REPO = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}(\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}){1,4}$/;
function watchedRepos() {
  const out = [];
  argv.forEach((a, i) => { if (a === "--watch") out.push(argv[i + 1]); });
  for (const line of changesLines()) { // no config: --watch only
    const m = /^\s*[-*]?\s*watch:\s*(.*)$/.exec(line);
    if (!m) continue;
    const list = m[1].replace(/#.*$/, "").trim(); // a trailing # comment is not a repo
    if (/^none$/i.test(list)) continue; // `watch: none`: no watched repos on this line
    out.push(...list.split(/[\s,]+/).filter(Boolean));
  }
  for (const r of out) if (typeof r !== "string" || !REPO.test(r) || r.includes("..")) { console.error("changes-poll: a watched repo is owner/repo (letters, digits, . _ -), not " + JSON.stringify(String(r).slice(0, 120))); process.exit(2); }
  return [...new Set(out)];
}
const WATCH = watchedRepos();
const isLink = u => typeof u === "string" && /^https?:\/\/\S+$/.test(u); // a lookup's one argument: a link, never an option ("-...")
const enriched = new Map(); // id -> {at: updatedAt, detail} or {at, row} (from --cache): the lookup answer for a search item, reused until it changes
const cacheOut = new Map(); // id -> {at, row}: what --cache keeps of this round
if (CACHE) { try { const j = JSON.parse(fs.readFileSync(home(CACHE), "utf8")); for (const [id, v] of Object.entries(j && j.rows || {})) if (v && typeof v.at === "string" && v.row && typeof v.row === "object") enriched.set(id, {at: v.at, row: v.row}); } catch (err) { /* none yet */ } }
function cacheSave() {
  if (!CACHE) return;
  const f = home(CACHE), tmp = f + ".tmp";
  try { fs.writeFileSync(tmp, JSON.stringify({rows: Object.fromEntries(cacheOut)}), {mode: 0o600}); fs.renameSync(tmp, f); } catch (err) { /* kept nothing: the next run looks up again */ }
}
const ENRICH_CAP = 40;
const LOOKUP_FAILS_MAX = 3; // lookups that fail in one round before the rest wait for the next (a rate limit: stop asking)
const BATCH = 100; // the bridge takes 100 rows a request and holds 100 draft or open rows
const seenOpen = new Map(); // id -> the last row seen draft or open
// Ids by url (should-fix 5): two repos with one short name under different owners (org1/api#3, org2/api#3) would map to
// one id and the second would be dropped. The first url to take an id keeps it (the bridge's stored rows are read first,
// so an id never moves); another url that maps to it gets the owner in front: org2/api#3.
const urlToId = new Map(), idToUrl = new Map();
const OWNER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
function ownerOf(x) {
  const nwo = x && x.repository && x.repository.nameWithOwner;
  if (typeof nwo === "string" && nwo.includes("/")) return nwo.split("/")[0];
  if (x && x.watchRepo && x.watchRepo.includes("/")) return x.watchRepo.split("/")[0];
  try { return new URL(String(x.url)).pathname.split("/")[1] || ""; } catch (err) { return ""; }
}
function claim(id, url) { if (isLink(url) && !urlToId.has(url) && !idToUrl.has(id)) { urlToId.set(url, id); idToUrl.set(id, url); } }
// The id for a forge item, or null when its short id is taken and it names no owner to tell it apart.
function idFor(x) {
  if (isLink(x.url) && urlToId.has(x.url)) return urlToId.get(x.url);
  let id = toRow(x).id;
  const holder = idToUrl.get(id);
  if (holder && holder !== x.url) { const o = ownerOf(x); id = OWNER.test(o) ? o + "/" + id : null; }
  if (id && id.length > 80) id = null;
  if (id) claim(id, x.url);
  return id;
}
let fails = 0, lastSig = "", lastChange = Date.now(), seeded = false;

// The rows the bridge already holds as draft or open: this process never listed them, but one may have merged while no
// poll ran (a new session, a restart). Without this such a row stays open in the panel and its to-dos stay blocked.
function seed() {
  // --all: merged and closed rows too. A stored row keeps its id whatever its state, so after a restart another repo's
  // change with the same short id never takes over a merged row (it gets the owner in front instead).
  const r = spawnSync(bridgeArgv[0], [...bridgeArgv.slice(1), "--change-list", "--json", "--all"], {encoding: "utf8", timeout: 60000, maxBuffer: 32 * 1024 * 1024});
  if (r.status !== 0) throw new Error("bridge: " + String(r.stderr || r.stdout || "exit " + r.status).trim().split("\n")[0]);
  for (const c of JSON.parse(r.stdout)) if (c && typeof c.id === "string") claim(c.id, c.url); // every stored row keeps its id
  for (const c of JSON.parse(r.stdout)) if (c && typeof c.id === "string" && (c.state === "draft" || c.state === "open") && !seenOpen.has(c.id)) seenOpen.set(c.id, {id: c.id, url: c.url, repo: c.repo, role: c.role || "mine"});
  seeded = true;
}

// Every list, in role order, as [{item, role}]. A list that fails fails the round (nothing is written: a half list would
// look like merges). Items `keep` drops are left out here, before any mapping or lookup.
function listAll() {
  const out = [];
  const add = (role, what, text, extra = {}) => {
    const items = parseOut(text, "the " + what + " command");
    if (!Array.isArray(items)) throw new Error("the " + what + " command did not print a JSON array");
    for (const x0 of items) { const x = x0 && typeof x0 === "object" ? gitlabItem({...x0, ...extra}) : null; if (x && keep(x, role)) out.push({item: x, role}); }
  };
  add("mine", "list", run(FORGE.list));
  if (FORGE.recent) add("mine", "recent list", run(FORGE.recent(new Date(Date.now() - RECENT_DAYS * 24 * 3600 * 1000).toISOString().slice(0, 10))));
  if (FORGE.review) add("review", "review list", run(typeof FORGE.review === "function" ? FORGE.review() : FORGE.review));
  for (const repo of WATCH) add("watch", "watch " + repo, run(FORGE.watch(repo)), {watchRepo: repo}); // a repo list names no repository: the row's repo is the watched one
  return out;
}

function round() {
  FILTERS = readFilters(); filteredOut.clear();
  if (BRIDGE_RUNS && !BY_BRIDGE) { // one poll per bridge: the bridge's Changes watcher does this now
    if (!saidAside) console.log("changes-poll: the bridge runs the Changes watcher now (Settings > Watchers); round skipped, this copy can be stopped");
    saidAside = true;
    return false;
  }
  if (!seeded) seed();
  cacheOut.clear();
  const items = listAll();
  let looked = 0, lookFails = 0;
  const byId = new Map(); // one row per id: the first list that named it wins (mine, then review, then watch)
  for (const {item: x, role} of items) {
    const id = idFor(x);
    if (!id || byId.has(id)) continue; // the same change on a second list (mine wins), or a clash with no owner to tell it apart
    const row = (() => {
      // already complete (or nothing to look it up by). GitLab: a list that carries head_pipeline is complete; one that does
      // not (the usual) is looked up, which also brings the discussions (open comments) and the approvals
      if ((GL ? x.statusCheckRollup !== undefined : x.headRefName) || !isLink(x.url)) return toRow(x);
      const c = enriched.get(id);
      const kept = r => { if (typeof x.updatedAt === "string") cacheOut.set(id, {at: x.updatedAt, row: r}); return r; };
      if (c && c.at === x.updatedAt) return kept(c.detail ? toRow({...x, ...c.detail, repository: x.repository}) : {...c.row});
      if (looked >= ENRICH_CAP || lookFails >= LOOKUP_FAILS_MAX) return toRow(x);
      looked++;
      try {
        const detail = lookupItem(x);
        enriched.set(id, {at: x.updatedAt, detail});
        return kept(toRow({...x, ...detail, repository: x.repository}));
      } catch (err) { lookFails++; return toRow(x); } // branches and pipeline stay empty until next round
    })();
    if (row && row.id && row.title && row.state) byId.set(id, {...row, id, role});
  }
  const rows = [...byId.values()];
  // a filtered id counts as listed and is forgotten (review R8): seen open in an earlier round, it must not be looked up
  // every round as "dropped off the list"
  const listed = new Set([...rows.map(r => r.id), ...filteredOut.keys()]);
  for (const id of filteredOut.keys()) seenOpen.delete(id);
  const skipped = {};
  for (const why of filteredOut.values()) skipped[why] = (skipped[why] || 0) + 1;
  for (const [id, old] of seenOpen) if (!listed.has(id)) { // dropped off the list: merged or closed?
    if (!isLink(old.url)) { seenOpen.delete(id); continue; } // nothing to look it up by
    if (lookFails >= LOOKUP_FAILS_MAX) continue; // next round
    try {
      const d = lookupItem(old);
      const r = toRow(old.repo && d && typeof d === "object" ? {...d, repository: {name: old.repo}} : d); // the repo it was listed under, not a fork's
      if (r && id.endsWith("/" + r.id) && urlToId.get(old.url) === id && r.url === old.url) r.id = id; // an owner-qualified id (should-fix 5) stays its own
      if (r && r.id === id && r.title && r.state) rows.push({...r, role: old.role || "mine"}); else seenOpen.delete(id); // it keeps the role it was listed with // another forge's row, or one this map names differently: not this poll's
    } catch (err) { lookFails++; } // next round
  }
  for (const r of rows) { delete r.agent; delete r.parent; }
  const live = r => r.state === "draft" || r.state === "open";
  const sync = part => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "changes-poll-")), file = path.join(dir, "rows.json");
    try {
      fs.writeFileSync(file, JSON.stringify(FILTERS ? {changes: part, skipped} : part), {mode: 0o600}); // counts only: never a dropped item's id or name
      const r = spawnSync(bridgeArgv[0], [...bridgeArgv.slice(1), "--change-sync-file", file], {encoding: "utf8", timeout: 60000});
      if (r.status !== 0) throw new Error("bridge: " + String(r.stderr || r.stdout || "exit " + r.status).trim().split("\n")[0]);
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
    for (const r of part) { if (live(r)) seenOpen.set(r.id, r); else seenOpen.delete(r.id); }
  };
  // His own rows, the ones to review and every merge or close go first, and a refusal there fails the round. The open rows
  // of watched repos go after, only as many as the bridge has room for, and a refusal there is not a failure: a busy
  // watched repo must never stop his own rows. A watched row left out is still listed, so it is not looked up.
  const first = rows.filter(r => r.role !== "watch" || !live(r)), watched = rows.filter(r => r.role === "watch" && live(r));
  for (let i = 0; i < first.length || i === 0; i += BATCH) sync(first.slice(i, i + BATCH));
  const known = watched.filter(r => seenOpen.has(r.id)), fresh = watched.filter(r => !seenOpen.has(r.id)); // seenOpen: the open rows the bridge holds
  const second = [...known, ...fresh.slice(0, Math.max(0, BATCH - seenOpen.size))].slice(0, BATCH);
  if (second.length) try { sync(second); } catch (err) { /* no room at the bridge: his own rows are in */ }
  cacheSave();
  const sig = JSON.stringify(rows);
  if (sig !== lastSig) { lastSig = sig; lastChange = Date.now(); }
  return rows.some(r => r.state === "draft" || r.state === "open");
}

// Minutes to the next round: after failures 5, 10, 20, then 30 at most; else 5 while a change is open, 15 when quiet.
const waitMinutes = (failed, open, quiet) => failed ? Math.min(30, 5 * 2 ** (failed - 1)) : open && !quiet ? 5 : 15;
const TRACE = !!process.env.CHANGES_POLL_TRACE_WAITS; // the tests (with --rounds): print each wait instead of sleeping it
for (let n = 1; ; n++) {
  let open = true;
  try { open = round(); fails = 0; }
  catch (err) {
    fails++;
    if (ONCE) { console.error(`changes-poll: ${err.message}`); process.exit(1); } // one round: its reason is the line (the Watchers line shows it)
    if (fails >= 6) { console.error(`changes-poll: ${fails} failed rounds in a row, stopping: ${err.message}`); process.exit(1); }
  }
  if (ONCE || (ROUNDS && n >= ROUNDS)) process.exit(0);
  const mins = waitMinutes(fails, open, Date.now() - lastChange > 3600 * 1000);
  if (TRACE && ROUNDS) { console.error("changes-poll: wait " + mins); continue; }
  if (ROUNDS) continue;
  await new Promise(r => setTimeout(r, mins * 60 * 1000));
}
