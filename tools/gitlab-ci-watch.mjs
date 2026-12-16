#!/usr/bin/env node
// tools/gitlab-ci-watch.mjs: the CI watcher on a GitLab bridge (to-do #974; the GitHub one is tools/ci-watch.mjs).
// A failed pipeline on the default branch of the user's GitLab projects becomes a For Claude to-do that updates in place
// and ticks itself when the default branch is green again. Plain Node, no packages, no AI, the user's own `glab` login;
// it only reads GitLab. The bridge runs one pass (`--once`) on its interval (bridge/watchers.mjs: the "ci" watcher runs
// this script instead of ci-watch.mjs while the bridge's code host is GitLab).
//   node tools/gitlab-ci-watch.mjs [--once] [--config <file>] [--state-file <file>] [--glab "<glab command>"]
//        [--bridge "<bridge command>"] [--hostname <gitlab host>] [--dry-run]
// Config: the "ci" part of <bridge state>/watchers.json, read for a GitLab bridge: "repos" (projects to watch beyond
// the user's own, group/sub/project), "exclude" (projects left out), "errorLines". The self-managed GitLab address is
// the Changes watcher's "gitlabHost" (empty: glab's own default). GitLab is watched on default branches only.
// Its own state: <bridge state>/gitlab-ci-watch-state.json (per project its last check and default branch; the red
// keys and their rows; the runs no runner ran).
// Each pass:
//   1. ONE call lists the user's projects: `glab api -i projects?membership=true&min_access_level=30&archived=false&
//      order_by=last_activity_at&sort=desc&per_page=100&simple=true` (the 100 most active projects he can push to),
//      plus the config's projects (each read once for its default branch, again on the hourly sweep), less exclude.
//   2. A project is read (ONE call: `projects/<id>/pipelines?ref=<default branch>&per_page=20`) only when it was active
//      in the last 24 hours or since its last read, holds an open red key, was never read, or was last read an hour ago.
//   3. The newest pipeline on the default branch that decided something: success → the key is green (its row ticks);
//      failed → red, unless no runner ran it (every failed job failed for no runner, a runner fault or used-up CI
//      minutes), which is passed over for the pipeline before it. canceled, skipped and manual decide nothing; one
//      still running decides nothing either, except the red one being retried, which holds its key as it was.
//      The facts of a red pipeline: its failed jobs (allow_failure jobs left out) and the first error lines of the
//      first one's log (unless "errorLines": false).
//   4. The whole set goes to the bridge each pass with `--todo-sync-file` (source ci, ext ci:gitlab:<project>:<branch>;
//      50 projects a file): one For Claude row per red key, "CI failed: <project> pipeline on <branch>". The same
//      to-do life as the GitHub watcher's: a repeat updates the row in place, a key that left the set ticks its row.
// A project whose call fails keeps its state and is skipped for 5, 10, 20 ... up to 120 minutes. GitLab's rate limit
// (HTTP 429) stops the whole pass: "GitLab is limiting us until <time>" (Retry-After or RateLimit-Reset, else a growing
// back-off: tools/gitlab-limit.mjs, kept in <state>/gitlab-limit.json for every GitLab caller); run by the bridge it is a
// wait, not a failure. Exit 0 when every project was read and the bridge took the rows, 1 otherwise. Nothing runs
// through a shell; glab's output is data. GITLAB_CI_WATCH_GLAB / --glab and CI_WATCH_BRIDGE / --bridge replace glab and
// the bridge CLI (the tests).
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {resolveBridge} from "./bridge-target.mjs";
import {mask, errorLines, syncParts, parseHttp, loadState, saveState, SYNC_ROWS_MAX, PUSHED_RECENT_MS, SWEEP_MS, BACKOFF_MS, BACKOFF_MAX_MS, SEEN_KEEP_MS} from "./ci-watch.mjs";
import {readGitlabLimit, noteGitlabLimit, gitlabLimitText, gitlabWaitLine, isGitlabLimited} from "./gitlab-limit.mjs";
import {watcherConfigCheck, watchersConfigLoad, watcherSummaryLine} from "../bridge/watchers.mjs";
import {glabHost, glabRunSync, glabLine} from "../bridge/glab.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PIPELINES_LIMIT = 20, PROJECTS_LIMIT = 100, TRACE_TAIL = 256 * 1024;
export const PROJECTS_PATH = `projects?membership=true&min_access_level=30&archived=false&order_by=last_activity_at&sort=desc&per_page=${PROJECTS_LIMIT}&simple=true`;
// failure_reason of a job no runner ran (not the code's failure)
export const NO_RUNNER = new Set(["no_matching_runner", "runner_system_failure", "runner_unsupported", "scheduler_failure", "ci_quota_exceeded"]);
const UNDECIDED = new Set(["canceled", "cancelled", "skipped", "manual"]);
const PROJECT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}(\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}){1,4}$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9-]{0,62})(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}))*(:[0-9]{1,5})?$/;

const parseJSON = s => { try { return JSON.parse(s); } catch { return undefined; } };
const words = s => String(s).trim().split(/\s+/).filter(Boolean);
const one = v => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
const cap = (s, n) => s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
const enc = p => encodeURIComponent(p);
function run(cmd, args) {
  const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], {encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120000});
  return {ok: r.status === 0, out: r.stdout || "", err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
}

// The "ci" settings as a GitLab bridge reads them (projects may be group/sub/project).
export function readConfig(file) {
  const j = parseJSON(fs.readFileSync(file, "utf8"));
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error(file + ": the config is {repos, exclude, errorLines}");
  try { return watcherConfigCheck("ci", {on: true, ...j}, {host: "gitlab"}); } catch (err) { throw new Error(file + ": " + err.message.replace(/^ci: /, "")); }
}

// A red key's ext: ci:gitlab:<project>:<branch>, in the bridge's ext alphabet.
export const extOf = (project, branch) => ("ci:gitlab:" + project + ":" + String(branch).replace(/[^A-Za-z0-9._\/#@!+=-]/g, "-").replace(/\.\.+/g, ".")).slice(0, 240);

// GitLab's job log → plain lines for errorLines(): its section markers and carriage-return overdraws gone.
export const plainTrace = log => String(log || "").slice(-TRACE_TAIL)
  .replace(/section_(start|end):\d+:[A-Za-z0-9_.-]+(\[[^\]]*\])?\r?(\u001b\[0K)?/g, "")
  .split("\n").map(l => l.split("\r").filter(Boolean).pop() || "").join("\n");

const webUrl = (u, host, project, id) => typeof u === "string" && /^https:\/\/[^\s@]+$/.test(u) ? u : "https://" + (host || "gitlab.com") + "/" + project + "/-/pipelines/" + id;
const repoArg = (host, project) => (host ? host + "/" : "") + project;

// A red pipeline's row (a For Claude to-do). f: {jobs, errors, firstJob}. The same shape as the GitHub watcher's
// (tools/ci-watch.mjs ciRow): what failed, the first errors, the link, the steps; under the bridge's 2 KB.
export function ciRow(project, p, f, {errorLines: withErrors = true} = {}, host = "") {
  const branch = cap(one(p.ref), 120), sha = /^[0-9a-f]{7,40}$/.test(p.sha || "") ? p.sha.slice(0, 8) : "";
  const url = webUrl(p.web_url, host, project, p.id), R = repoArg(host, project);
  const jobLine = f.jobs == null ? "(glab could not list the jobs)" : f.jobs.length ? cap(f.jobs.map(one).join(", "), 300) : "(no job failed: the pipeline did not start; check its configuration)";
  const errs = withErrors ? (f.errors && f.errors.length ? f.errors.map(l => "    " + l) : ["    (no failed-job log from glab)"]) : [];
  const steps = [
    "Steps:",
    "1. Read the failed log: " + (f.firstJob ? "glab ci trace " + f.firstJob + " -R " + R : "open the pipeline's link below"),
    "2. Fix the cause on " + branch + " (never skip, disable or weaken the failing test; never call it pre-existing), or say why it is not ours (flaky, GitLab's side).",
    "3. Check the next pipeline is green: glab api \"projects/" + enc(project) + "/pipelines?ref=" + enc(p.ref) + "&per_page=3\"" + (host ? " --hostname " + host : ""),
    "This row updates on a repeat and ticks itself when the pipeline on " + branch + " is green again.",
  ];
  const head = [
    `${project}: pipeline ${one(p.status)} on branch ${branch} (default branch)${sha ? ", commit " + sha : ""}, ${one(p.updated_at)}.`,
    "Failed jobs: " + jobLine,
  ];
  const tail = ["Pipeline: " + url, "", ...steps];
  let lines = errs.length ? ["First errors:", ...errs] : [];
  const size = () => Buffer.byteLength([...head, ...lines, ...tail].join("\n"));
  while (lines.length > 1 && size() > 1900) lines = lines.slice(0, -1);
  if (lines.length === 1) lines = [];
  const detail = mask([...head, ...lines, ...tail].join("\n"));
  return {ext: extOf(project, p.ref), title: cap(`CI failed: ${project} pipeline on ${branch}`, 300), repo: project, url, detail, event: String(p.id)};
}

export function makeWatcher({glab = ["glab"], bridge = ["node", path.join(HERE, "bridge.mjs")], log = console.log, warn = console.error, dryRun = false, limitDir = null, host = ""} = {}) {
  class RateLimited extends Error { constructor(m, headers) { super(m); this.headers = headers || {}; } }
  // One GET through `glab api -i`: {ok, j, status, err}; a 429 throws RateLimited (the whole pass stops).
  function api(p) {
    const r = run(glab, ["api", "-i", ...(host ? ["--hostname", host] : []), p]);
    const h = parseHttp(r.out);
    const err = mask(glabLine(r.err) || (h.status ? "HTTP " + h.status : "failed")).split("\n")[0]; // to-do #999: glab's reason, never its "ERROR" header
    if (h.status === 429 || (!r.ok && isGitlabLimited(r.err))) throw new RateLimited(err || "HTTP 429", h.headers);
    if (!r.ok || h.status >= 400) return {ok: false, status: h.status, err};
    if (/\/jobs\/\d+\/trace$/.test(p)) return {ok: true, text: h.status ? h.body : r.out};
    const j = parseJSON(h.status ? h.body : r.out);
    return j === undefined ? {ok: false, err: "not JSON"} : {ok: true, j};
  }
  const cli = args => dryRun ? (log("dry-run: bridge " + args.join(" ").slice(0, 120)), {ok: true, out: "dry-run"}) : run(bridge, args);

  // The projects to watch: {list: [{project, id?, def?, activeAt?}], ok}.
  function projects(cfg, state, now) {
    let ok = true;
    const out = new Map();
    const r = api(PROJECTS_PATH);
    if (!r.ok || !Array.isArray(r.j)) {
      ok = false; warn(`gitlab-ci-watch: the project list: ${r.err || "not a list"} (asked ${host || "glab's default host"})`);
      for (const x of (state.lists.mine && state.lists.mine.projects) || []) out.set(x.project, x);
    } else {
      const list = r.j.filter(x => x && typeof x.path_with_namespace === "string" && PROJECT.test(x.path_with_namespace) && !x.archived)
        .map(x => ({project: x.path_with_namespace, ...(Number.isInteger(x.id) ? {id: x.id} : {}), ...(typeof x.default_branch === "string" && x.default_branch ? {def: x.default_branch} : {}), ...(Date.parse(x.last_activity_at) ? {activeAt: Date.parse(x.last_activity_at)} : {})}));
      state.lists.mine = {at: now, projects: list};
      for (const x of list) out.set(x.project, x);
    }
    for (const p of cfg.repos) {
      if (out.has(p)) continue;
      const rs = state.repos[p] || {};
      if (rs.def && rs.id && rs.checkedAt && now - rs.checkedAt < SWEEP_MS) { out.set(p, {project: p, id: rs.id, def: rs.def}); continue; }
      const got = api("projects/" + enc(p));
      if (!got.ok || !got.j || typeof got.j !== "object") { ok = false; warn(`gitlab-ci-watch: ${p}: ${got.err || "not found"}`); if (rs.def) out.set(p, {project: p, ...(rs.id ? {id: rs.id} : {}), def: rs.def}); continue; }
      const g = got.j;
      out.set(p, {project: p, ...(Number.isInteger(g.id) ? {id: g.id} : {}), ...(g.default_branch ? {def: String(g.default_branch)} : {}), ...(Date.parse(g.last_activity_at) ? {activeAt: Date.parse(g.last_activity_at)} : {})});
    }
    const ex = new Set(cfg.exclude.map(x => x.toLowerCase()));
    return {list: [...out.values()].filter(x => x.def && !ex.has(x.project.toLowerCase())).sort((a, b) => a.project < b.project ? -1 : 1), ok};
  }

  // A failed pipeline's facts: {jobs, errors, firstJob}, {neverRan}, or {unknown}.
  function facts(x, p, cfg) {
    const pid = x.id != null ? String(x.id) : enc(x.project);
    const v = api(`projects/${pid}/pipelines/${p.id}/jobs?scope[]=failed&per_page=50`);
    if (!v.ok || !Array.isArray(v.j)) return {unknown: v.err || "glab could not list the jobs"};
    const failed = v.j.filter(j => j && j.status === "failed" && !j.allow_failure);
    if (failed.length && failed.every(j => NO_RUNNER.has(String(j.failure_reason || "")))) {
      const quota = failed.some(j => j.failure_reason === "ci_quota_exceeded");
      return {neverRan: quota ? "GitLab would not run it (CI minutes used up)" : "no runner ran its failed jobs"};
    }
    const first = failed.find(j => Number.isInteger(j.id));
    let errors = [];
    if (first && cfg.errorLines !== false) {
      const t = api(`projects/${pid}/jobs/${first.id}/trace`);
      if (t.ok) errors = errorLines(plainTrace(t.text));
    }
    return {jobs: failed.map(j => one(j.stage) && one(j.name) ? one(j.stage) + ": " + one(j.name) : one(j.name)), errors, ...(first ? {firstJob: first.id} : {})};
  }

  function due(x, rs, state, now) {
    if (rs.until && now < rs.until) return false;
    if (!rs.checkedAt || now - rs.checkedAt >= SWEEP_MS || x.activeAt == null) return true;
    if (now - x.activeAt <= PUSHED_RECENT_MS || x.activeAt >= rs.checkedAt) return true;
    return Object.values(state.red).some(k => k.repo === x.project);
  }

  function readProject(cfg, state, x, now, res) {
    const project = x.project, rs = state.repos[project] = state.repos[project] || {};
    if (rs.since == null) rs.since = now;
    rs.def = x.def; if (x.id != null) rs.id = x.id;
    const pid = x.id != null ? String(x.id) : enc(project);
    const lr = api(`projects/${pid}/pipelines?ref=${enc(x.def)}&per_page=${PIPELINES_LIMIT}`);
    if (!lr.ok || !Array.isArray(lr.j)) {
      res.ok = false; rs.fails = (rs.fails || 0) + 1; rs.until = now + Math.min(BACKOFF_MAX_MS, BACKOFF_MS * 2 ** (rs.fails - 1));
      warn(`gitlab-ci-watch: ${project}: ${lr.err || "not a list"}; next try in ${Math.round((rs.until - now) / 60000)} min`);
      return;
    }
    delete rs.fails; delete rs.until; rs.checkedAt = now;
    res.read++; res.runs += lr.j.length;
    const ext = extOf(project, x.def);
    // a red key of another branch (the default branch was renamed): nothing watches it now
    for (const [e, k] of Object.entries(state.red)) if (k.repo === project && e !== ext) { delete state.red[e]; res.green.push(`${project} ${k.branch}: no longer the default branch`); }
    const pipes = lr.j.filter(p => p && Number.isInteger(p.id) && p.ref === x.def).sort((a, b) => b.id - a.id);
    const have = state.red[ext];
    let decided = null;
    for (const p of pipes) {
      const st = String(p.status || "");
      if (st === "success") { decided = {green: p}; break; }
      if (st !== "failed") { if (!UNDECIDED.has(st) && have && have.run === String(p.id)) { decided = "hold"; break; } continue; }
      const id = String(p.id);
      if (have && have.run === id) { decided = "hold"; break; }
      const s = state.seen[project + "#" + id];
      if (s && s.neverRan) continue;
      const f = facts(x, p, cfg);
      if (f.unknown) { warn(`gitlab-ci-watch: ${project} pipeline ${p.id}: not decided this pass (${f.unknown})`); decided = "hold"; break; }
      if (f.neverRan) { state.seen[project + "#" + id] = {at: now, neverRan: true}; res.skipped.push(`${project} ${x.def} ${p.id}: ${f.neverRan}`); continue; }
      decided = {red: p, f};
      break;
    }
    if (!decided || decided === "hold") return;
    if (decided.green) { if (state.red[ext]) { delete state.red[ext]; res.green.push(`${project} ${x.def}: green again`); } return; }
    const p = decided.red, row = ciRow(project, p, decided.f, cfg, host);
    res.filed.push(`${project} ${x.def} ${p.id}: ${have ? "updated" : "filed"}`);
    state.red[ext] = {repo: project, branch: x.def, run: String(p.id), at: now, row};
  }

  function pass(cfg, state, {now = Date.now()} = {}) {
    const res = {ok: true, filed: [], green: [], skipped: [], parts: [], repos: 0, read: 0, runs: 0};
    const held = readGitlabLimit(limitDir, now), until = Math.max(state.rateUntil || 0, held ? held.until : 0);
    if (until > now) { res.ok = false; res.wait = until; res.error = gitlabLimitText(until); return res; }
    let list;
    try {
      const r = projects(cfg, state, now); list = r.list; res.ok = r.ok;
      res.repos = list.length;
      for (const x of list) {
        const rs = state.repos[x.project] = state.repos[x.project] || {};
        if (due(x, rs, state, now)) readProject(cfg, state, x, now, res);
      }
      delete state.rateUntil;
    } catch (e) {
      if (!(e instanceof RateLimited)) throw e;
      state.rateUntil = noteGitlabLimit(limitDir, {headers: e.headers, why: e.message}, now).until;
      res.ok = false; res.wait = state.rateUntil; res.error = gitlabLimitText(state.rateUntil);
      warn("gitlab-ci-watch: " + res.error + " (" + e.message + ")");
      return res; // nothing synced: the rows stay as they were
    }
    const watched = new Set(list.map(x => x.project));
    const leaving = res.ok ? Object.keys(state.repos).filter(r => !watched.has(r)) : [];
    for (const r of leaving) for (const [ext, k] of Object.entries(state.red)) if (k.repo === r) delete state.red[ext];
    const rows = Object.values(state.red).map(k => k.row).filter(Boolean);
    const known = Object.keys(state.repos).filter(r => state.repos[r].checkedAt);
    for (const p of syncParts([...known, ...rows.map(r => r.repo)], rows)) {
      if (p.rows.length > SYNC_ROWS_MAX) { res.ok = false; warn(`gitlab-ci-watch: ${p.rows.length} red rows, more than the bridge takes; not sent`); continue; }
      const sent = sync(p);
      if (sent !== true) { res.ok = false; warn("gitlab-ci-watch: the bridge did not take the rows: " + sent); break; }
      res.parts.push(p);
    }
    if (res.ok) for (const r of leaving) delete state.repos[r];
    for (const [k, s] of Object.entries(state.seen)) if (!s || now - (s.at || 0) > SEEN_KEEP_MS) delete state.seen[k];
    return res;
  }

  function sync(part) {
    if (dryRun) { log(`dry-run: bridge --todo-sync-file (ci: ${part.repos.length} projects, ${part.rows.length} rows)`); return true; }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-ci-watch-"));
    const file = path.join(dir, "ci.json");
    try {
      fs.writeFileSync(file, JSON.stringify(part), {mode: 0o600});
      const r = cli(["--todo-sync-file", file]);
      return r.ok ? true : (r.err || r.out).split("\n")[0] || "failed";
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
  }
  return {pass, projects, facts};
}

export function passSummary(res, state) {
  const n = (k, one, many = one + "s") => k + " " + (k === 1 ? one : many);
  const red = Object.values(state.red || {}), ps = [...new Set(red.map(k => k.repo))];
  const found = [red.length ? n(red.length, "default branch", "default branches") + " red" + (ps.length <= 3 ? " in " + ps.join(", ") : "") : "every default branch green"];
  if (res.green.length) found.push(n(res.green.length, "key") + " green again or gone");
  if (res.skipped.length) found.push(n(res.skipped.length, "pipeline") + " no runner ran");
  return {checked: res.error && !res.repos ? "nothing: " + res.error : `${n(res.repos, "project")} watched, ${res.read} read (${n(res.runs, "pipeline")})`, found: found.join("; ")};
}

async function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { const x = argv[++i]; if (x == null) throw new Error(a + " needs a value"); return x; };
    if (a === "--once") continue;
    else if (a === "--config") opt.config = v();
    else if (a === "--state-file") opt.stateFile = v();
    else if (a === "--glab") opt.glab = words(v());
    else if (a === "--bridge") opt.bridge = words(v());
    else if (a === "--hostname") { const h = v(); if (!HOST.test(h)) throw new Error("--hostname is a host name (gitlab.example.com)"); opt.host = h; }
    else if (a === "--dry-run") opt.dryRun = true;
    else if (a === "-h" || a === "--help") { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 32).map(l => l.replace(/^\/\/ ?/, "")).join("\n")); return 0; }
    else throw new Error("unknown argument " + a);
  }
  const env = process.env, byBridge = env.WATCHER_BY_BRIDGE === "1";
  let dir = null;
  if (!opt.config || !opt.stateFile) {
    const t = resolveBridge({env, need: ["state"]});
    if (!t.stateDir) throw new Error("this profile names no bridge state folder");
    dir = t.stateDir;
  }
  const stFile = opt.stateFile || path.join(dir, "gitlab-ci-watch-state.json");
  let cfg, host = opt.host || "";
  if (opt.config) cfg = readConfig(opt.config);
  else {
    const all = watchersConfigLoad(dir, {host: "gitlab"});
    cfg = all.ci; if (!host && all.changes && all.changes.gitlabHost) host = all.changes.gitlabHost;
    if (!cfg.on && !byBridge) { console.error(`gitlab-ci-watch: "CI failures" is off (the board's Settings > Watchers); nothing watched`); return 1; }
    // to-do #999: no host set: the one the sign-in check names (the bridge's GITLAB_HOST, else found the way glab finds
    // it), never glab's bare default, which may be a host it is not signed in to
    if (!host) {
      const g = opt.glab || (env.GITLAB_CI_WATCH_GLAB ? words(env.GITLAB_CI_WATCH_GLAB) : null);
      const h = glabHost({env, run: glabRunSync(env, g)});
      if (h.error) throw new Error(h.error);
      host = h.host;
    }
  }
  const problems = [], warn = m => { problems.push(m); console.error(m); };
  const w = makeWatcher({glab: opt.glab || (env.GITLAB_CI_WATCH_GLAB ? words(env.GITLAB_CI_WATCH_GLAB) : ["glab"]), bridge: opt.bridge || (env.CI_WATCH_BRIDGE ? words(env.CI_WATCH_BRIDGE) : undefined), dryRun: !!opt.dryRun, warn, limitDir: dir || path.dirname(stFile), host});
  const state = loadState(stFile);
  const res = w.pass(cfg, state);
  if (!opt.dryRun) saveState(stFile, state);
  const stamp = new Date().toISOString().slice(0, 19);
  for (const l of res.filed) console.log(`${stamp} gitlab-ci-watch: ${l}`);
  for (const l of res.green) console.log(`${stamp} gitlab-ci-watch: ticked ${l}`);
  for (const l of res.skipped) console.log(`${stamp} gitlab-ci-watch: skipped ${l}`);
  console.log(watcherSummaryLine(passSummary(res, state)));
  if (res.wait) { console.log(gitlabWaitLine(res.wait)); if (byBridge) return 0; }
  const error = res.ok ? "" : mask(String(res.error || problems[0] || "a project could not be read")).replace(/^gitlab-ci-watch: /, "");
  if (error) console.error("gitlab-ci-watch: " + error); // the last stderr line is the Watchers line's error
  return res.ok ? 0 : 1;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(c => process.exit(c), e => { console.error("gitlab-ci-watch: " + mask(e.message)); process.exit(2); });
}
