#!/usr/bin/env node
// tools/ci-watch.mjs: the CI watcher (docs/plans/2026-12-15-watchers.md, phase 2). GitHub Actions failures on any branch
// become For Claude to-dos that update in place and tick themselves when the workflow is green again. Plain Node, no
// packages, no AI, the user's own `gh` login; it only reads GitHub. The bridge runs one pass (`--once`) on its interval
// (bridge/watchers.mjs) once "CI failures" is on in the board's Settings > Watchers.
//   node tools/ci-watch.mjs [--once] [--config <file>] [--state-file <file>] [--repo <owner/repo>]... [--since <ISO time>]
//        [--bridge "<bridge command>"] [--gh "<gh command>"] [--dry-run]
// Config: the "ci" part of <bridge state>/watchers.json (the board writes it):
//   {"on": true, "owners": ["<GitHub owner>"], "repos": ["owner/repo"], "exclude": ["owner/repo"], "branches": "all" | "default",
//    "errorLines": true, "everySec": 300}
//   --config <file> reads that object from a file of its own instead (the tests). The old <state>/ci-watch.json and the
//   "ci" / "ciOrg" keys of todo-sources.json are folded into watchers.json once (bridge/watchers.mjs watchersMigrate).
// Its own state: <bridge state>/ci-watch-state.json (per repo its last check; the red (repo, workflow, branch) keys and
// their rows; the runs no runner ran; billing: per repo, when GitHub last refused to start a run there; the owners' repo lists).
// Each pass:
//   1. `gh repo list <owner> --no-archived --json nameWithOwner,pushedAt,defaultBranchRef` for each owner (one call each),
//      plus the config's repos, less exclude.
//   2. A repo is read (ONE call: `gh api -i repos/<repo>/actions/runs?per_page=30`, conditional: the ETag of its last
//      answer goes as If-None-Match, and GitHub's 304 "not modified", which counts against no limit, reuses the runs kept
//      in <state>/ci-watch-runs.json) only when it was pushed in the last 24 hours, holds an
//      open red key or a billing block, was never read, or was last read an hour ago (the sweep: scheduled workflows fail
//      without a push). Typical cost: tens of calls an hour, not one per repo per pass.
//   3. Per workflow + branch in those runs, the newest run that decided something: success → the key is green (its row
//      ticks); failure / timed_out / startup_failure → red, unless no runner ran it (every failed job has no steps: busy
//      runners or a billing block; a run red only for cancelled jobs), which is passed over for the run before it. A
//      cancelled or skipped run decides nothing; a re-run still going leaves the key as it was.
//      A red key is filed only when its run finished after the repo's first read (old failures are not filed), except on
//      the repo's default branch, whose red state is filed whenever it is seen. Branches the live merger tracks (in live,
//      or pulled for a red check and watched) are left to tools/live-merge.mjs, those in the merge queue to
//      tools/merge-queue.mjs: each reruns a red check once and files its own row; "branches": "default" watches the default branch only.
//      A push run that is green only because it let main's known fault through (tools/known-red.mjs) ticks nothing.
//      A red key on a side branch goes when the branch's pull request is merged (one `gh pr list` per repo that has such
//      keys; one older than that list is asked about by itself once a day), and a run of a merged branch is not filed. A run of
//      a newer commit, or a pull request open again on that branch, still counts.
//      A red key whose branch no longer shows in the runs is checked (once an hour) and dropped when the branch is gone.
//   4. The whole set goes to the bridge each pass with `--todo-sync-file` (source ci, ext
//      ci:github:<repo>:<workflow id>:<branch>; 50 repos a file): one For Claude row per red key, "CI failed: <repo>
//      <workflow> on <branch> (PR #n)", with the failed jobs, the first error lines (unless "errorLines": false), the run's
//      link and the steps. A repeat updates the row in place (wakes nobody); a key that left the set ticks its row.
//      A run GitHub would not start for billing ("recent account payments have failed" / "spending limit") is not a
//      failure: ONE For You row ci:github:billing, ticked when a run executes again. While the Actions minutes watcher
//      is on (tools/watch-minutes.mjs) that row is its: it reads the blocks from this state file, and this one is not sent.
//      A run whose jobs gh could not list is not decided in that pass (never filed on a guess), and a red key from an
//      older version is asked about once more: when its run turns out refused, its row ticks.
// A repo whose gh call fails keeps its state and is skipped for 5, 10, 20 ... up to 120 minutes. GitHub's rate limit
// stops the whole pass: "GitHub is limiting us until <time>" (the limit's own reset, tools/github-limit.mjs, kept in
// <state>/github-limit.json for every GitHub caller), and no call until then; run by the bridge it is a wait, not a failure.
// Exit 0 when every repo was read and the bridge took the rows, 1 otherwise (the last stderr line is the Watchers line's
// error). Run by the bridge (WATCHER_BY_BRIDGE=1) the bridge records the pass; run by hand or an old launch agent it
// sends a --service-beat, and steps aside when the bridge runs this watcher itself. Nothing runs through a shell; gh's
// output is data. CI_WATCH_GH / --gh and CI_WATCH_BRIDGE / --bridge replace gh and the bridge CLI (the tests).
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {resolveBridge} from "./bridge-target.mjs";
import {registryFile, registeredRepos, readRecords} from "./live.mjs";
import {pulledReds} from "./live-reds.mjs";
import {originRepo} from "./live-hold.mjs";
import {queueLoad} from "../bridge/mergequeue.mjs";
import {serviceBeat} from "./service-beat.mjs";
import {readLimit, noteLimit, limitText, waitLine, RATE_RX} from "./github-limit.mjs";
import {watcherConfigCheck, watchersConfigLoad, watcherSummaryLine} from "../bridge/watchers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const RUNS_LIMIT = 30;
export const PUSHED_RECENT_MS = 24 * 3600 * 1000;
export const SWEEP_MS = 60 * 60 * 1000;
export const BRANCH_CHECK_MS = 60 * 60 * 1000;
export const PRS_LIMIT = 100, PR_CHECK_MS = 24 * 3600 * 1000;
export const BACKOFF_MS = 5 * 60 * 1000, BACKOFF_MAX_MS = 120 * 60 * 1000;
export const RATE_WAIT_MS = 15 * 60 * 1000; // no answer from GitHub about when the limit ends (tools/github-limit.mjs UNKNOWN_WAIT_MS)
export const SEEN_KEEP_MS = 30 * 24 * 3600 * 1000;
export const SYNC_REPOS_MAX = 50, SYNC_ROWS_MAX = 200; // the bridge's TODO_SYNC_REPOS_MAX / TODO_SYNC_ROWS_MAX
export const RED = new Set(["failure", "timed_out", "startup_failure"]);
export const CI_BILLING_EXT = "ci:github:billing";
export const CI_BILLING_RX = /recent account payments have failed|spending limit/i;
export {RATE_RX};
// Is a red run moot: its branch's pull request merged? prs: the branch's pull requests, newest first ({number, state,
// headRefOid, mergedAt}). An open one: no. A run of another commit that ended after the merge: no (new work on the branch).
export function mergedPr(prs, run) {
  if (prs.some(p => p.state === "OPEN")) return null;
  return prs.find(p => p.state === "MERGED" && ((run.sha && String(p.headRefOid || "").startsWith(run.sha)) || (run.at > 0 && run.at <= Date.parse(p.mergedAt)))) || null;
}
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RUN_FIELDS = "databaseId,attempt,conclusion,status,workflowName,workflowDatabaseId,headBranch,headSha,event,url,updatedAt,displayTitle";

const parseJSON = s => { try { return JSON.parse(s); } catch { return undefined; } };
const words = s => String(s).trim().split(/\s+/).filter(Boolean);
const one = v => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
const cap = (s, n) => s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
function run(cmd, args) {
  const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], {encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120000});
  return {ok: r.status === 0, out: r.stdout || "", err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
}
// gh's and a log's text may carry something secret-shaped; never pass it on: GitHub and GitLab tokens, API keys (sk-...), AWS key
// ids, Slack tokens, bearer headers.
export const mask = s => String(s)
  .replace(/\b(gh[opusr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/g, "[masked]")
  .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[masked]")
  .replace(/\b(glpat|gldt|glrt|glcbt|glptt)-[A-Za-z0-9_-]{16,}/g, "[masked]") // GitLab tokens (to-do #974)
  .replace(/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, "[masked]")
  .replace(/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, "[masked]")
  .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, "$1 [masked]");

// The "ci" settings, checked (bridge/watchers.mjs watcherConfigCheck): from the --config file or watchers.json.
export function readConfig(file) {
  const j = parseJSON(fs.readFileSync(file, "utf8"));
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error(file + ": the config is {owners, repos, exclude, branches}");
  try { return watcherConfigCheck("ci", {on: true, ...j}); } catch (err) { throw new Error(file + ": " + err.message.replace(/^ci: /, "")); }
}
export const emptyState = () => ({v: 2, repos: {}, seen: {}, red: {}, billing: {}, lists: {}, rateUntil: 0});
// The state file; one from before phase 2 (rows appended by --todo-append) keeps its repos' last checks and its seen runs.
export function loadState(file) {
  const j = parseJSON(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
  const s = emptyState();
  if (!j || typeof j !== "object") return s;
  if (j.repos && typeof j.repos === "object") s.repos = j.repos;
  if (j.v === 2) {
    for (const k of ["seen", "red", "billing", "lists"]) if (j[k] && typeof j[k] === "object") s[k] = j[k];
    s.rateUntil = +j.rateUntil || 0;
  } else if (j.seen && typeof j.seen === "object") {
    for (const [k, at] of Object.entries(j.seen)) if (Number.isFinite(+at)) s.seen[k] = {at: +at};
  }
  return s;
}
export function saveState(file, s) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file + ".tmp", JSON.stringify(s, null, 1) + "\n", {mode: 0o600});
  fs.renameSync(file + ".tmp", file);
}

// The branches the live merger tracks, by GitHub repo: {"owner/repo": Set(branch)}. Each registered local repo's origin
// names its GitHub repo. Also the merge queue's branches (merge-queue.json, beside the registry), but not a held one: the
// queue files nothing for a draft.
export function mergerBranches(file = registryFile()) {
  const out = {};
  for (const e of file ? queueLoad(path.dirname(file)).entries : []) {
    if (e.status !== "queued" || e.state === "held" || !e.branch) continue;
    const key = e.repo.toLowerCase();
    out[key] = new Set([...(out[key] || []), e.branch]);
  }
  for (const dir of registeredRepos(file)) {
    const key = originRepo(dir);
    if (!key) continue;
    out[key] = new Set([...(out[key] || []), ...Object.keys(readRecords(dir)), ...pulledReds(dir).map(e => e.branch)]);
  }
  return out;
}

// The first error lines of `gh run view --log-failed` ("job\tstep\t<time> text"): the lines that say error / failed /
// ✘ / panic / exception, else the last lines; each trimmed, at most `max`.
export function errorLines(log, max = 12) {
  const lines = String(log).split("\n").map(l => {
    const parts = l.split("\t");
    const raw = (parts.length >= 3 ? parts.slice(2).join("\t") : l).replace(/^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").replace(/\u001b\[[0-9;]*m/g, "");
    return {text: mask(raw.replace(/^##\[error\]/, "")).trimEnd(), err: /^##\[error\]/.test(raw), group: /^##\[(group|endgroup)\]/.test(raw)};
  }).filter(l => l.text.trim() && !l.group);
  // a passing test's name may say "fails": "ok 3 - ...", "# Subtest: ...", "✔ ..." lines are never errors
  const quiet = l => /^\s*(ok \d|# Subtest:|✔|PASS\b|Run |shell: |env:)/.test(l.text);
  const pick = lines.filter(l => l.err || (!quiet(l) && /\berror\b|\bfail(s|ed|ure)?\b|✘|panic|exception|not ok\b|assert|expected|actual/i.test(l.text)));
  const uniq = [...new Set((pick.length ? pick : lines.slice(-8)).map(l => l.text))];
  return uniq.slice(0, max).map(l => l.length > 160 ? l.slice(0, 159) + "…" : l);
}

// A red key's ext: the bridge's ext alphabet ([A-Za-z0-9._:/#@!+=-]); any other character of a branch name becomes "-".
export const extOf = (repo, wfId, branch) => ("ci:github:" + repo + ":" + wfId + ":" + String(branch).replace(/[^A-Za-z0-9._\/#@!+=-]/g, "-").replace(/\.\.+/g, ".")).slice(0, 240);

// A red run's row (the bridge stores it as a For Claude to-do). f: {jobs, errors, pr}. The detail stays under the
// bridge's 2 KB; the url is always the run's.
export function ciRow(repo, r, f, {errorLines: withErrors = true} = {}) {
  const wf = cap(one(r.workflowName) || "workflow " + r.workflowDatabaseId, 80), branch = cap(one(r.headBranch), 120);
  const sha = /^[0-9a-f]{7,40}$/.test(r.headSha || "") ? r.headSha.slice(0, 8) : "";
  const url = "https://github.com/" + repo + "/actions/runs/" + r.databaseId;
  const where = "branch " + branch + (f.pr ? " (PR #" + f.pr.number + ")" : r.event && r.event !== "push" ? " (" + one(r.event) + ")" : "");
  const jobLine = f.jobs == null ? "(gh could not list the jobs)" : f.jobs.length ? cap(f.jobs.map(one).join(", "), 300) : "(no job failed: the workflow did not start)";
  const errs = withErrors ? (f.errors && f.errors.length ? f.errors.map(l => "    " + l) : ["    (no failed-step log from gh)"]) : [];
  const steps = [
    "Steps:",
    "1. Read the failed log: gh run view " + r.databaseId + " -R " + repo + " --log-failed",
    "2. Fix the cause on " + branch + " (never skip, disable or weaken the failing test; never call it pre-existing), or say why it is not ours (flaky, GitHub's side).",
    "3. Check the next run is green: gh run list -R " + repo + " --branch " + branch + " --workflow " + r.workflowDatabaseId + " --limit 3",
    "This row updates on a repeat and ticks itself when \"" + wf + "\" on " + branch + " is green again or the branch is deleted.",
  ];
  const head = [
    `${repo}: workflow "${wf}" ${one(r.conclusion)} on ${where}${sha ? ", commit " + sha : ""}, ${one(r.updatedAt)}.`,
    r.displayTitle ? "Title: " + cap(one(r.displayTitle), 120) : "",
    "Failed jobs: " + jobLine,
  ].filter(Boolean);
  const tail = ["Run: " + url + (f.pr && f.pr.url ? "\nPR: " + f.pr.url : ""), "", ...steps];
  // the error lines give way first when the whole would pass the bridge's 2 KB
  let lines = errs.length ? ["First errors:", ...errs] : [];
  const size = () => Buffer.byteLength([...head, ...lines, ...tail].join("\n"));
  while (lines.length > 1 && size() > 1900) lines = lines.slice(0, -1);
  if (lines.length === 1) lines = [];
  const detail = mask([...head, ...lines, ...tail].join("\n"));
  return {ext: extOf(repo, r.workflowDatabaseId, r.headBranch), title: cap(`CI failed: ${repo} ${wf} on ${branch}` + (f.pr ? ` (PR #${f.pr.number})` : ""), 300), repo, url, detail, event: r.databaseId + "/" + (r.attempt || 1)};
}

// The row for runs GitHub refused to start for billing. repos: the "owner/repo"s whose newest run was blocked.
export function ciBillingRow(repos, now = new Date()) {
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const detail = [
    "GitHub did not start the workflow run" + (repos.length > 1 ? "s" : "") + " in " + repos.slice(0, 10).join(", ") + ": its annotation says recent account payments have failed or the spending limit needs to be raised. This is not a test failure.",
    "Workflows can't run on GitHub until the minutes reset (the 1st of next month, " + reset + ", unless GitHub says otherwise).",
    "Local test gates still run, so merging goes on.",
    "Nothing to do unless you want to pay: raise the spending limit at github.com/settings/billing.",
    "This row ticks itself when a run actually executes again.",
  ].join("\n");
  return {ext: CI_BILLING_EXT, title: "GitHub Actions minutes are used up", repo: repos[0], url: "https://github.com/settings/billing", detail};
}

// Rows → `--todo-sync-file` files of at most 50 repos each. repos: every repo this pass speaks for (a repo listed with no
// row ticks its open ci rows).
export function syncParts(repos, rows) {
  const parts = [];
  const all = [...new Set(repos)].sort();
  for (let i = 0; i < all.length; i += SYNC_REPOS_MAX) {
    const set = new Set(all.slice(i, i + SYNC_REPOS_MAX));
    parts.push({source: "ci", repos: [...set], rows: rows.filter(r => set.has(r.repo))});
  }
  return parts;
}

// `gh api -i` output → {status, headers: {lower-case name: value}, body}; no status line → status 0.
export function parseHttp(text) {
  const s = String(text || ""), m = /^HTTP\/[\d.]+ (\d{3})[^\n]*\n/.exec(s);
  if (!m) return {status: 0, headers: {}, body: s};
  const rest = s.slice(m[0].length), cut = rest.search(/\r?\n\r?\n/), head = cut < 0 ? rest : rest.slice(0, cut);
  const headers = {};
  for (const l of head.split(/\r?\n/)) { const i = l.indexOf(":"); if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
  return {status: +m[1], headers, body: cut < 0 ? "" : rest.slice(cut).replace(/^\s+/, "")};
}
// One REST workflow run → the fields `gh run list --json` names (RUN_FIELDS), which the rest of this file reads.
export const runOfRest = r => r && typeof r === "object" ? {databaseId: r.id, attempt: r.run_attempt, conclusion: r.conclusion || "", status: r.status || "", workflowName: r.name || "",
  workflowDatabaseId: r.workflow_id, headBranch: r.head_branch || "", headSha: r.head_sha || "", event: r.event || "", url: r.html_url || "", updatedAt: r.updated_at || "", displayTitle: r.display_title || ""} : null;
export function loadRuns(file) { const j = file ? parseJSON(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "") : null; return j && typeof j === "object" && !Array.isArray(j) ? j : {}; }

export function makeWatcher({gh = ["gh"], bridge = ["node", path.join(HERE, "bridge.mjs")], log = console.log, warn = console.error, liveFile, dryRun = false, limitDir = null, runsFile = null} = {}) {
  // the runs kept with their ETag, by repo ({etag, runs}): a 304 reuses them
  const kept = loadRuns(runsFile);
  function listRuns(repo) {
    const c = kept[repo], etag = c && typeof c.etag === "string" && Array.isArray(c.runs) ? c.etag : "";
    const r = run(gh, ["api", "-i", ...(etag ? ["-H", "If-None-Match: " + etag] : []), `repos/${repo}/actions/runs?per_page=${RUNS_LIMIT}`]);
    const h = parseHttp(r.out);
    if (h.status === 304 && etag) return {ok: true, j: c.runs, same: true};
    const err = mask(r.err || (h.status ? "HTTP " + h.status : "failed")).split("\n")[0];
    if (!r.ok || h.status >= 400) return {ok: false, err, rate: RATE_RX.test(r.err + " " + h.body) || h.status === 429};
    const j = parseJSON(h.status ? h.body : r.out);
    if (!j || !Array.isArray(j.workflow_runs)) return {ok: false, err: "not JSON"};
    const runs = j.workflow_runs.map(runOfRest).filter(Boolean);
    if (h.headers.etag) kept[repo] = {etag: h.headers.etag, runs}; else delete kept[repo];
    return {ok: true, j: runs};
  }
  function saveRuns(watched) {
    if (!runsFile || dryRun) return;
    for (const k of Object.keys(kept)) if (watched && !watched.has(k)) delete kept[k];
    try { fs.writeFileSync(runsFile + ".tmp", JSON.stringify(kept) + "\n", {mode: 0o600}); fs.renameSync(runsFile + ".tmp", runsFile); } catch (e) { warn("ci-watch: " + runsFile + ": " + e.message); }
  }
  const ghj = args => { const r = run(gh, args); const j = r.ok ? (r.out.trim() ? parseJSON(r.out) : []) : undefined; return {ok: r.ok && j !== undefined, j, err: mask(r.err || (r.ok ? "not JSON" : "failed")).split("\n")[0], rate: !r.ok && RATE_RX.test(r.err)}; };
  const cli = args => dryRun ? (log("dry-run: bridge " + args.map(a => a.length > 60 ? a.slice(0, 57) + "..." : a).join(" ")), {ok: true, out: "dry-run"}) : run(bridge, args);
  class RateLimited extends Error {}

  // The repos to watch: {list: [{repo, pushedAt?, def?}], ok}. Owners are listed every pass (one call each, with pushedAt).
  function repos(cfg, state, now) {
    const out = new Map(cfg.repos.filter(r => REPO.test(r)).map(r => [r, {repo: r}])); // a GitLab project (group/sub/project) is not GitHub's
    let ok = true;
    for (const owner of cfg.owners) {
      const r = ghj(["repo", "list", owner, "--no-archived", "--limit", "1000", "--json", "nameWithOwner,pushedAt,defaultBranchRef"]);
      if (r.rate) throw new RateLimited(r.err);
      const c = state.lists[owner];
      if (!r.ok || !Array.isArray(r.j)) { ok = false; warn(`ci-watch: gh repo list ${owner}: ${r.err}`); for (const x of (c && c.repos) || []) if (!out.has(x.repo)) out.set(x.repo, x); continue; }
      const list = r.j.filter(x => x && typeof x.nameWithOwner === "string" && REPO.test(x.nameWithOwner))
        .map(x => ({repo: x.nameWithOwner, ...(Date.parse(x.pushedAt) ? {pushedAt: Date.parse(x.pushedAt)} : {}), ...(x.defaultBranchRef && typeof x.defaultBranchRef.name === "string" ? {def: x.defaultBranchRef.name} : {})}));
      state.lists[owner] = {at: now, repos: list};
      for (const x of list) out.set(x.repo, {...(out.get(x.repo) || {}), ...x});
    }
    const ex = new Set(cfg.exclude.map(x => x.toLowerCase()));
    return {list: [...out.values()].filter(x => !ex.has(x.repo.toLowerCase())).sort((a, b) => a.repo < b.repo ? -1 : 1), ok};
  }

  // A red run's facts: failed jobs (null: never ran on a runner), the first error lines, the PR; or {neverRan, billing}.
  function facts(repo, r) {
    const v = ghj(["run", "view", String(r.databaseId), "-R", repo, "--json", "jobs"]);
    if (v.rate) throw new RateLimited(v.err);
    const jobs = v.ok && Array.isArray(v.j && v.j.jobs) ? v.j.jobs : null;
    // gh could not list the jobs: nothing says a runner ran them (a billing block looks the same from here), so the run
    // is not filed as a failure on a guess; the next pass asks again
    if (!jobs) return {unknown: v.err || "gh could not list the jobs"};
    const failed = jobs ? jobs.filter(j => RED.has(String(j.conclusion || "").toLowerCase())) : [];
    // Not the code's failure: every failed job got no runner (no steps: busy runners, a billing block), or no job failed
    // and the run is red only for a cancelled one (a job that waited too long for a runner).
    const noSteps = j => !Array.isArray(j.steps) || j.steps.length === 0;
    if (r.conclusion !== "startup_failure") {
      if (failed.length && failed.every(noSteps)) {
        const j0 = failed.find(j => Number.isInteger(j.databaseId));
        const a = j0 ? ghj(["api", "repos/" + repo + "/check-runs/" + j0.databaseId + "/annotations"]) : {ok: false};
        const billing = a.ok && Array.isArray(a.j) && a.j.some(x => x && CI_BILLING_RX.test(String(x.message || "")));
        return {neverRan: billing ? "GitHub would not start it (billing)" : "no runner ran its failed jobs", billing};
      }
      if (!failed.length && jobs.some(j => String(j.conclusion).toLowerCase() === "cancelled")) return {neverRan: "only cancelled jobs (no runner, or stopped)"};
    }
    const lg = run(gh, ["run", "view", String(r.databaseId), "-R", repo, "--log-failed"]);
    const errors = lg.ok ? errorLines(lg.out) : [];
    let pr = null;
    if (/^pull_request/.test(r.event || "")) {
      const p = ghj(["pr", "list", "-R", repo, "--head", r.headBranch, "--state", "all", "--limit", "1", "--json", "number,url"]);
      if (p.ok && Array.isArray(p.j) && p.j[0] && p.j[0].number) pr = {number: p.j[0].number, url: p.j[0].url};
    }
    return {jobs: failed.map(j => j.name), errors, pr};
  }

  // Is the repo read this pass? Pushed lately, red or billed, never read, or not read for an hour.
  function dueRepo(x, rs, state, now, only) {
    if (only) return true;
    if (rs.until && now < rs.until) return false;
    if (!rs.checkedAt || now - rs.checkedAt >= SWEEP_MS || x.pushedAt == null) return true;
    if (now - x.pushedAt <= PUSHED_RECENT_MS || x.pushedAt >= rs.checkedAt) return true;
    const low = x.repo.toLowerCase();
    return Object.values(state.red).some(k => k.repo.toLowerCase() === low) || !!state.billing[x.repo];
  }

  // Did this green push run let a known fault through? Its artifact says so. No answer from gh: the row stays until a pass that gets one.
  const knownRed = (repo, r) => {
    const a = run(gh, ["api", `repos/${repo}/actions/runs/${r.databaseId}/artifacts?per_page=100`, "--jq", ".artifacts[].name"]);
    return !a.ok || /^known-red-/m.test(a.out);
  };
  // The pull requests of a repo's side branches, asked for at most once a pass: {recent} (the newest PRS_LIMIT), {of(branch)}.
  function prsOf(repo) {
    const ask = args => {
      const r = ghj(["pr", "list", "-R", repo, "--state", "all", ...args, "--json", "number,state,headRefName,headRefOid,mergedAt"]);
      if (r.rate) throw new RateLimited(r.err);
      return r.ok && Array.isArray(r.j) ? r.j.filter(p => p && typeof p.headRefName === "string") : null; // no answer: nothing is decided
    };
    let recent;
    const pick = (list, branch) => list.filter(p => p.headRefName === branch);
    return {
      recent: branch => { if (recent === undefined) recent = ask(["--limit", String(PRS_LIMIT)]); return pick(recent || [], branch); },
      one: branch => pick(ask(["--head", branch, "--limit", "10"]) || [], branch),
    };
  }
  // One repo's runs → its keys moved (red added or updated, green removed). Answers what it did.
  function readRepo(cfg, state, x, now, merger, res) {
    const repo = x.repo, rs = state.repos[repo] = state.repos[repo] || {};
    const first = rs.since == null;
    if (first) rs.since = now;
    if (x.def) rs.def = x.def;
    const def = rs.def || "main";
    const lr = listRuns(repo);
    if (lr.rate) throw new RateLimited(lr.err);
    if (!lr.ok || !Array.isArray(lr.j)) {
      res.ok = false; rs.fails = (rs.fails || 0) + 1; rs.until = now + Math.min(BACKOFF_MAX_MS, BACKOFF_MS * 2 ** (rs.fails - 1));
      warn(`ci-watch: ${repo}: ${lr.err}; next try in ${Math.round((rs.until - now) / 60000)} min`);
      return;
    }
    delete rs.fails; delete rs.until; rs.checkedAt = now;
    res.read++; res.runs += lr.j.length; if (lr.same) res.same = (res.same || 0) + 1;
    const tracked = merger[repo.toLowerCase()] || new Set();
    const groups = new Map();
    for (const r of lr.j) {
      if (!r || !Number.isInteger(r.databaseId) || typeof r.headBranch !== "string" || !r.headBranch) continue;
      const k = (r.workflowDatabaseId || r.workflowName) + "\u0000" + r.headBranch;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    const prs = prsOf(repo);
    let executedAt = 0, billedAt = 0;
    const seenExt = new Set();
    for (const runs of groups.values()) {
      runs.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      const r0 = runs[0], ext = extOf(repo, r0.workflowDatabaseId || 0, r0.headBranch);
      seenExt.add(ext);
      const drop = why => { if (state.red[ext]) { delete state.red[ext]; res.green.push(`${repo} ${r0.workflowName} ${r0.headBranch}: ${why}`); } };
      if (tracked.has(r0.headBranch)) { drop("the live merger or the merge queue tracks this branch"); continue; }
      if (cfg.branches === "default" && r0.headBranch !== def) { drop("not the default branch"); continue; }
      let decided = null;
      for (const r of runs) {
        if (r.status !== "completed") { if ((r.attempt || 1) > 1) { decided = "hold"; break; } continue; }
        if (r.conclusion === "success") { decided = {green: r}; executedAt = Math.max(executedAt, Date.parse(r.updatedAt) || 0); break; }
        if (!RED.has(String(r.conclusion))) continue;
        const id = r.databaseId + "/" + (r.attempt || 1), have = state.red[ext];
        // a red key from before `checked` (or filed when gh could not list the jobs) is asked about once more: a run
        // GitHub refused to start (billing, no runner) was never a failure, so its row closes
        const recheck = have && have.run === id && !have.checked ? facts(repo, r) : null;
        if (recheck && recheck.neverRan) {
          state.seen[id] = {at: now, neverRan: true, ...(recheck.billing ? {billing: true} : {})};
          delete state.red[ext];
          res.green.push(`${repo} ${r.workflowName} ${r.headBranch}: ${recheck.neverRan}, not a failure`);
          if (recheck.billing) billedAt = Math.max(billedAt, Date.parse(r.updatedAt) || 0);
          continue;
        }
        if (have && have.run === id) { if (recheck && !recheck.unknown) have.checked = true; decided = {red: r, keep: true}; executedAt = Math.max(executedAt, Date.parse(r.updatedAt) || 0); break; }
        const s = state.seen[id];
        if (s && s.neverRan) { if (s.billing) billedAt = Math.max(billedAt, Date.parse(r.updatedAt) || 0); continue; }
        const at = Date.parse(r.updatedAt) || 0;
        if (!have && at < rs.since && r.headBranch !== def) break; // an old failure on a side branch: not filed
        if (r.headBranch !== def && mergedPr(prs.recent(r.headBranch), {sha: r.headSha, at})) { decided = "hold"; break; } // merged meanwhile: an old key goes below
        const f = facts(repo, r);
        if (f.unknown) { warn(`ci-watch: ${repo} run ${r.databaseId}: not decided this pass (${f.unknown})`); decided = "hold"; break; }
        if (f.neverRan) {
          state.seen[id] = {at: now, neverRan: true, ...(f.billing ? {billing: true} : {})};
          res.skipped.push(`${repo} ${r.workflowName} ${r.headBranch} ${r.databaseId}: ${f.neverRan}`);
          if (f.billing) billedAt = Math.max(billedAt, at);
          continue;
        }
        executedAt = Math.max(executedAt, at);
        decided = {red: r, f};
        break;
      }
      if (!decided || decided === "hold") continue;
      if (decided.green) {
        // green only because main's own fault was let through (tools/known-red.mjs, to-do #3272): the to-do stays open
        if (state.red[ext] && decided.green.event === "push" && knownRed(repo, decided.green)) continue;
        drop("green again"); continue;
      }
      if (decided.keep) continue;
      const r = decided.red, row = ciRow(repo, r, decided.f, cfg);
      res.filed.push(`${repo} ${r.workflowName} ${r.headBranch} ${r.databaseId}: ${state.red[ext] ? "updated" : "filed"}`);
      state.red[ext] = {repo, branch: r.headBranch, run: r.databaseId + "/" + (r.attempt || 1), at: now, checked: true, sha: r.headSha, ranAt: Date.parse(r.updatedAt) || 0, row};
    }
    // red keys whose pull request is merged: nobody works on that branch any more (to-do #3582)
    for (const [ext, k] of Object.entries(state.red)) {
      if (k.repo !== repo || k.branch === def) continue;
      const run = {sha: k.sha || (/, commit ([0-9a-f]{8}),/.exec((k.row && k.row.detail) || "") || [])[1] || "", at: k.ranAt || k.at}; // a key from before `sha`: its row names the commit
      let list = prs.recent(k.branch);
      if (!list.length && !(k.prAt && now - k.prAt < PR_CHECK_MS)) { k.prAt = now; list = prs.one(k.branch); }
      const p = mergedPr(list, run);
      if (p) { delete state.red[ext]; res.green.push(`${repo} ${k.branch}: PR #${p.number} is merged`); }
    }
    // red keys whose branch no longer shows: gone from GitHub → dropped (asked once an hour)
    for (const [ext, k] of Object.entries(state.red)) {
      if (k.repo !== repo || seenExt.has(ext) || (k.branchAt && now - k.branchAt < BRANCH_CHECK_MS)) continue;
      k.branchAt = now;
      const b = run(gh, ["api", "repos/" + repo + "/branches/" + encodeURIComponent(k.branch), "--jq", ".name"]);
      if (!b.ok && /HTTP 404|Not Found|Branch not found/i.test(b.err)) { delete state.red[ext]; res.green.push(`${repo} ${k.branch}: the branch is gone`); }
    }
    // the value: when GitHub last refused a run there (the minutes watcher counts a block only in the month it happened)
    if (billedAt > executedAt) state.billing[repo] = billedAt;
    else if (executedAt) delete state.billing[repo];
  }

  // One pass. opts.only: these repos only; opts.since: their first-read time (the proof: replay one known failure).
  // Answers {ok, filed, green, skipped, error?, parts: [sync files sent]}.
  function pass(cfg, state, {now = Date.now(), only = null, since = null, billingRow = true} = {}) {
    const res = {ok: true, filed: [], green: [], skipped: [], parts: [], repos: 0, read: 0, runs: 0};
    const held = readLimit(limitDir, now), until = Math.max(state.rateUntil || 0, held ? held.until : 0);
    if (!only && until > now) { res.ok = false; res.wait = until; res.error = limitText(until); return res; }
    const merger = (() => { try { return mergerBranches(liveFile); } catch (e) { warn("ci-watch: live records: " + e.message); return {}; } })();
    let list;
    try {
      if (only && only.length) list = only.map(r => ({repo: r}));
      else { const r = repos(cfg, state, now); list = r.list; res.ok = r.ok; }
      res.repos = list.length;
      for (const x of list) {
        const rs = state.repos[x.repo] = state.repos[x.repo] || {};
        if (since != null) { rs.since = since; delete rs.until; delete rs.fails; }
        if (!dueRepo(x, rs, state, now, !!(only && only.length))) continue;
        readRepo(cfg, state, x, now, merger, res);
      }
      delete state.rateUntil;
    } catch (e) {
      if (!(e instanceof RateLimited)) throw e;
      state.rateUntil = noteLimit(limitDir, e.message, {gh, now}).until;
      res.ok = false; res.wait = state.rateUntil; res.error = limitText(state.rateUntil);
      warn("ci-watch: " + res.error + " (" + e.message + ")");
      return res; // nothing synced: the rows stay as they were
    }
    // a repo no longer watched (excluded, its owner dropped): its rows tick in this pass's sync, then it is forgotten
    const watched = new Set(list.map(x => x.repo));
    const leaving = only && only.length ? [] : Object.keys(state.repos).filter(r => !watched.has(r) && res.ok);
    for (const r of leaving) { for (const [ext, k] of Object.entries(state.red)) if (k.repo === r) delete state.red[ext]; delete state.billing[r]; }
    const rows = Object.values(state.red).map(k => k.row).filter(Boolean);
    const billed = Object.keys(state.billing).sort();
    if (billed.length && billingRow) rows.push(ciBillingRow(billed, new Date(now))); // the minutes watcher's row says it instead while it is on
    const known = Object.keys(state.repos).filter(r => state.repos[r].checkedAt);
    const parts = syncParts([...known, ...rows.map(r => r.repo)], rows);
    for (const p of parts) {
      if (p.rows.length > SYNC_ROWS_MAX) { res.ok = false; warn(`ci-watch: ${p.rows.length} red rows in ${p.repos.length} repos, more than the bridge takes; not sent`); continue; }
      const sent = sync(p);
      if (sent !== true) { res.ok = false; warn("ci-watch: the bridge did not take the rows: " + sent); break; }
      res.parts.push(p);
    }
    if (res.ok) for (const r of leaving) delete state.repos[r];
    saveRuns(only && only.length ? null : watched);
    for (const [k, s] of Object.entries(state.seen)) if (!s || now - (s.at || 0) > SEEN_KEEP_MS) delete state.seen[k];
    return res;
  }

  // One sync file → the bridge. Answers true, or the bridge's first line.
  function sync(part) {
    if (dryRun) { log(`dry-run: bridge --todo-sync-file (ci: ${part.repos.length} repos, ${part.rows.length} rows)`); return true; }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-watch-"));
    const file = path.join(dir, "ci.json");
    try {
      fs.writeFileSync(file, JSON.stringify(part), {mode: 0o600});
      const r = cli(["--todo-sync-file", file]);
      return r.ok ? true : (r.err || r.out).split("\n")[0] || "failed";
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
  }

  // The end of a pass, to the board's Watchers line when not run by the bridge (tools/service-beat.mjs).
  const beat = error => dryRun ? (log("dry-run: bridge --service-beat ci-watch"), true) : serviceBeat(bridge, {id: "ci-watch", label: "CI failures", everySec: 300, error});
  return {pass, repos, facts, beat};
}

// What one pass looked at and found, in words (the watcher's card, to-do #710; the to-dos it filed and ticked are added by
// the bridge from the sync itself).
export function passSummary(res, state) {
  const n = (k, one, many = one + "s") => k + " " + (k === 1 ? one : many);
  const red = Object.values(state.red || {}), billed = Object.keys(state.billing || {}).length;
  const repos = [...new Set(red.map(k => k.repo))];
  const found = [red.length ? n(red.length, "workflow") + " red" + (repos.length ? " in " + (repos.length <= 3 ? repos.join(", ") : n(repos.length, "repo")) : "") : "every workflow green"];
  if (res.green.length) found.push(n(res.green.length, "key") + " green again or gone");
  if (res.skipped.length) found.push(n(res.skipped.length, "run") + " no runner ran");
  if (billed) found.push(n(billed, "repo") + " blocked by billing");
  return {checked: res.error && !res.repos ? "nothing: " + res.error : `${n(res.repos, "repo")} watched, ${res.read} read (${n(res.runs, "run")})`, found: found.join("; ")};
}

function stateDir(env = process.env) {
  const t = resolveBridge({env, need: ["state"]});
  if (!t.stateDir) throw new Error("this profile names no bridge state folder");
  return t.stateDir;
}

async function main(argv) {
  const opt = {repos: []};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { const x = argv[++i]; if (x == null) throw new Error(a + " needs a value"); return x; };
    if (a === "--once") continue;
    else if (a === "--config") opt.config = v();
    else if (a === "--state-file") opt.stateFile = v();
    else if (a === "--repo") { const r = v(); if (!REPO.test(r)) throw new Error("--repo is owner/repo"); opt.repos.push(r); }
    else if (a === "--since") { const t = Date.parse(v()); if (!Number.isFinite(t)) throw new Error("--since is an ISO time"); opt.since = t; }
    else if (a === "--bridge") opt.bridge = words(v());
    else if (a === "--gh") opt.gh = words(v());
    else if (a === "--dry-run") opt.dryRun = true;
    else if (a === "-h" || a === "--help") { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 40).map(l => l.replace(/^\/\/ ?/, "")).join("\n")); return 0; }
    else throw new Error("unknown argument " + a);
  }
  if (opt.since != null && !opt.repos.length) throw new Error("--since needs --repo (it moves those repos' first read)");
  const env = process.env, byBridge = env.WATCHER_BY_BRIDGE === "1";
  const dir = !opt.config || !opt.stateFile ? stateDir(env) : null;
  const stFile = opt.stateFile || path.join(dir, "ci-watch-state.json");
  let cfg, minutesOn = false;
  if (opt.config) cfg = readConfig(opt.config);
  else {
    const all = watchersConfigLoad(dir);
    cfg = all.ci; minutesOn = all.minutes.on;
    if (!byBridge && cfg.on && !opt.repos.length) { console.log("ci-watch: the bridge runs this watcher now (Settings > Watchers); this launch agent can be unloaded"); return 0; }
    if (!cfg.on && !opt.repos.length && !byBridge) { console.error(`ci-watch: "CI failures" is off (the board's Settings > Watchers); nothing watched`); return 1; }
  }
  if (!cfg.owners.length && !cfg.repos.length && !opt.repos.length) { console.error("ci-watch: no owners and no repos to watch (Settings > Watchers)"); return 1; }
  const problems = [], warn = m => { problems.push(m); console.error(m); };
  const w = makeWatcher({gh: opt.gh || (env.CI_WATCH_GH ? words(env.CI_WATCH_GH) : ["gh"]), bridge: opt.bridge || (env.CI_WATCH_BRIDGE ? words(env.CI_WATCH_BRIDGE) : undefined), dryRun: !!opt.dryRun, warn,
    limitDir: dir || path.dirname(stFile), runsFile: path.join(path.dirname(stFile), "ci-watch-runs.json")});
  const state = loadState(stFile);
  const res = w.pass(cfg, state, {only: opt.repos.length ? opt.repos : null, since: opt.since == null ? null : opt.since, billingRow: !minutesOn});
  if (!opt.dryRun) saveState(stFile, state);
  const error = res.ok ? "" : mask(String(res.error || problems[0] || "a repo could not be read")).replace(/^ci-watch: /, "");
  if (!opt.repos.length && !byBridge) w.beat(error); // a --repo replay is a proof run, not a pass; the bridge records its own runs
  const stamp = new Date().toISOString().slice(0, 19);
  for (const l of res.filed) console.log(`${stamp} ci-watch: ${l}`);
  for (const l of res.green) console.log(`${stamp} ci-watch: ticked ${l}`);
  for (const l of res.skipped) console.log(`${stamp} ci-watch: skipped ${l}`);
  if (!opt.repos.length) console.log(watcherSummaryLine(passSummary(res, state))); // the pass's words for its card (to-do #710)
  if (res.wait && byBridge) { console.log(waitLine(res.wait)); return 0; } // a wait, not a failure (bridge/watchers.mjs)
  if (error && res.error) console.error("ci-watch: " + error); // the last stderr line is the Watchers line's error
  return res.ok ? 0 : 1;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(c => process.exit(c), e => { console.error("ci-watch: " + mask(e.message)); process.exit(2); });
}
