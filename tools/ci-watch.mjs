#!/usr/bin/env node
// tools/ci-watch.mjs: GitHub Actions failures on ANY branch become For Claude to-dos (the events GitHub's "Run failed"
// emails report, read with gh instead of a mailbox). Plain Node, no packages, no AI. Installed as a launch agent that runs
// one pass every 5 minutes by tools/install-ci-watch.sh.
//   node tools/ci-watch.mjs [--once] [--config <file>] [--state-file <file>] [--repo <owner/repo>]... [--since <ISO time>]
//        [--bridge "<bridge command>"] [--gh "<gh command>"] [--dry-run]
// Config: <bridge state>/ci-watch.json  {"owners": ["<GitHub owner>", ...], "repos": ["owner/repo", ...], "exclude": ["owner/repo"]}
//   (every key optional): every unarchived repo `gh repo list <owner>` returns (listed again once an hour) plus repos,
//   less exclude. Its own state: <bridge state>/ci-watch-state.json (per repo the last check, the run ids already seen,
//   the open row per workflow + branch). --repo limits a pass to those repos (they need not be in the config); --since
//   sets their last check (the proof: replay one known failure). A repo seen for the first time starts at now: only
//   failures after that are reported.
// Each pass, for each repo (ONE gh call: `gh run list -R <repo> --limit 30 --json ...`), every completed run whose
// conclusion is failure, timed_out or startup_failure and that finished after the repo's last check and was not seen:
//   - skipped (marked seen) when its branch is one the live merger tracks for that repo (tools/live.mjs records of every
//     repo in the live-repos registry): tools/live-merge.mjs files its own row for those;
//   - skipped when GitHub's runners never ran it (every failed job has no steps: no runner, billing block);
//     a cancelled run is never a failure;
//   - workflow + branch already has an open row from this tool: the run is appended to it (`--todo-append`), no new row;
//   - else ONE for-claude to-do (`--todo-add ... --kind for-claude --detail`): repo, workflow, branch (and PR), the failed
//     jobs, the first error lines of `gh run view --log-failed` (trimmed, token-shaped strings masked), and the run's link.
// A repo whose gh call fails keeps its last check (nothing is lost) and is skipped for 5, 10, 20 ... up to 120 minutes.
// Exit 0 when every repo was read, 1 otherwise. Nothing runs through a shell; gh's output is data.
// CI_WATCH_GH / --gh and CI_WATCH_BRIDGE / --bridge replace gh and the bridge CLI (the tests); the command is split on spaces.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {resolveBridge} from "./bridge-target.mjs";
import {registryFile, registeredRepos, readRecords} from "./live.mjs";
import {serviceBeat} from "./service-beat.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const RUNS_LIMIT = 30;
export const REPO_LIST_MS = 60 * 60 * 1000;
export const BACKOFF_MS = 5 * 60 * 1000, BACKOFF_MAX_MS = 120 * 60 * 1000;
export const SEEN_KEEP_MS = 30 * 24 * 3600 * 1000;
export const RED = new Set(["failure", "timed_out", "startup_failure"]);
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const OWNER = /^[A-Za-z0-9_.-]+$/;

const parseJSON = s => { try { return JSON.parse(s); } catch { return undefined; } };
const words = s => String(s).trim().split(/\s+/).filter(Boolean);
function run(cmd, args) {
  const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], {encoding: "utf8", maxBuffer: 64 * 1024 * 1024});
  return {ok: r.status === 0, out: r.stdout || "", err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
}
// gh's and a log's text may carry something token-shaped; never pass it on.
export const mask = s => String(s).replace(/\b(gh[opusr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/g, "[masked]");

export function readConfig(file) {
  const j = parseJSON(fs.readFileSync(file, "utf8"));
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error(file + ": the config is {owners, repos, exclude}");
  const list = (k, rx) => {
    const v = j[k] == null ? [] : j[k];
    if (!Array.isArray(v) || v.some(x => typeof x !== "string" || !rx.test(x) || x.includes(".."))) throw new Error(file + ": " + k + " is a list of " + (rx === OWNER ? "GitHub owners" : "owner/repo"));
    return [...new Set(v)];
  };
  return {owners: list("owners", OWNER), repos: list("repos", REPO), exclude: list("exclude", REPO)};
}
export const emptyState = () => ({repos: {}, seen: {}, rows: {}, lists: {}});
export function loadState(file) {
  const j = parseJSON(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
  const s = emptyState();
  if (j && typeof j === "object") for (const k of Object.keys(s)) if (j[k] && typeof j[k] === "object") s[k] = j[k];
  return s;
}
export function saveState(file, s) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file + ".tmp", JSON.stringify(s, null, 1) + "\n", {mode: 0o600});
  fs.renameSync(file + ".tmp", file);
}

// The branches the live merger tracks, by GitHub repo: {"owner/repo": Set(branch)}. Each registered local repo's origin
// names its GitHub repo.
export function mergerBranches(file = registryFile()) {
  const out = {};
  for (const dir of registeredRepos(file)) {
    const u = spawnSync("git", ["-C", dir, "remote", "get-url", "origin"], {encoding: "utf8"});
    const m = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(String(u.stdout || "").trim());
    if (!m) continue;
    const key = m[1].toLowerCase();
    out[key] = new Set([...(out[key] || []), ...Object.keys(readRecords(dir))]);
  }
  return out;
}

// The first error lines of `gh run view --log-failed` ("job\tstep\t<time> text"): the lines that say error / failed /
// ✘ / panic / exception, else the last lines; each trimmed, at most `max`.
export function errorLines(log, max = 12) {
  const lines = String(log).split("\n").map(l => {
    const parts = l.split("\t");
    const raw = (parts.length >= 3 ? parts.slice(2).join("\t") : l).replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").replace(/\u001b\[[0-9;]*m/g, "");
    return {text: mask(raw.replace(/^##\[error\]/, "")).trimEnd(), err: /^##\[error\]/.test(raw), group: /^##\[(group|endgroup)\]/.test(raw)};
  }).filter(l => l.text.trim() && !l.group);
  // a passing test's name may say "fails": "ok 3 - ...", "# Subtest: ...", "✔ ..." lines are never errors
  const quiet = l => /^\s*(ok \d|# Subtest:|✔|PASS\b|Run |shell: |env:)/.test(l.text);
  const pick = lines.filter(l => l.err || (!quiet(l) && /\berror\b|\bfail(s|ed|ure)?\b|✘|panic|exception|not ok\b|assert|expected|actual/i.test(l.text)));
  const uniq = [...new Set((pick.length ? pick : lines.slice(-8)).map(l => l.text))];
  return uniq.slice(0, max).map(l => l.length > 200 ? l.slice(0, 199) + "…" : l);
}

const rowKey = (repo, r) => repo.toLowerCase() + "|" + r.workflowName + "|" + r.headBranch;

export function makeWatcher({gh = ["gh"], bridge = ["node", path.join(HERE, "bridge.mjs")], log = console.log, warn = console.error, liveFile, dryRun = false} = {}) {
  const ghj = args => { const r = run(gh, args); const j = r.ok ? parseJSON(r.out) : undefined; return {ok: r.ok && j !== undefined, j, err: mask(r.err || (r.ok ? "not JSON" : "failed")).split("\n")[0]}; };
  const cli = args => dryRun ? (log("dry-run: bridge " + args.map(a => a.length > 60 ? a.slice(0, 57) + "..." : a).join(" ")), {ok: true, out: "#0 dry-run"}) : run(bridge, args);

  function repos(cfg, state, now) {
    const out = new Set(cfg.repos);
    let ok = true;
    for (const owner of cfg.owners) {
      const c = state.lists[owner];
      if (c && now - c.at < REPO_LIST_MS && Array.isArray(c.repos)) { c.repos.forEach(r => out.add(r)); continue; }
      const r = ghj(["repo", "list", owner, "--no-archived", "--limit", "1000", "--json", "nameWithOwner"]);
      if (!r.ok || !Array.isArray(r.j)) { ok = false; warn(`ci-watch: gh repo list ${owner}: ${r.err}`); (c && c.repos || []).forEach(x => out.add(x)); continue; }
      const list = r.j.map(x => x && x.nameWithOwner).filter(x => typeof x === "string" && REPO.test(x));
      state.lists[owner] = {at: now, repos: list};
      list.forEach(x => out.add(x));
    }
    const ex = new Set(cfg.exclude.map(x => x.toLowerCase()));
    return {list: [...out].filter(r => !ex.has(r.toLowerCase())).sort(), ok};
  }

  // A red run's facts: failed jobs (null: never ran on a runner), the first error lines, the PR.
  function facts(repo, r) {
    const v = ghj(["run", "view", String(r.databaseId), "-R", repo, "--json", "jobs"]);
    const jobs = v.ok && Array.isArray(v.j && v.j.jobs) ? v.j.jobs : null;
    const failed = jobs ? jobs.filter(j => RED.has(String(j.conclusion || "").toLowerCase())) : [];
    // Not the code's failure: every failed job got no runner (no steps: busy runners, a billing block), or no job failed
    // and the run is red only for a cancelled one (a job that waited too long for a runner).
    const noSteps = j => !Array.isArray(j.steps) || j.steps.length === 0;
    if (jobs && r.conclusion !== "startup_failure") {
      if (failed.length && failed.every(noSteps)) return {neverRan: "no runner ran its failed jobs"};
      if (!failed.length && jobs.some(j => String(j.conclusion).toLowerCase() === "cancelled")) return {neverRan: "only cancelled jobs (no runner, or stopped)"};
    }
    const lg = run(gh, ["run", "view", String(r.databaseId), "-R", repo, "--log-failed"]);
    const errors = lg.ok ? errorLines(lg.out) : [];
    let pr = null;
    if (/^pull_request/.test(r.event || "")) {
      const p = ghj(["pr", "list", "-R", repo, "--head", r.headBranch, "--state", "all", "--limit", "1", "--json", "number,url"]);
      if (p.ok && Array.isArray(p.j) && p.j[0] && p.j[0].number) pr = {number: p.j[0].number, url: p.j[0].url};
    }
    return {jobs: jobs ? failed.map(j => j.name) : null, errors, pr};
  }

  const where = (r, f) => "branch " + r.headBranch + (f.pr ? " (PR #" + f.pr.number + ")" : r.event && r.event !== "push" ? " (" + r.event + ")" : "");
  const jobsLine = f => f.jobs == null ? "(gh could not list the jobs)" : f.jobs.length ? f.jobs.join(", ") : "(no job failed: the workflow did not start)";
  const errBlock = f => f.errors.length ? f.errors.map(l => "    " + l).join("\n") : "    (no failed-step log from gh)";

  function detail(repo, r, f) {
    return mask([
      `${repo}: workflow "${r.workflowName}" ${r.conclusion} on ${where(r, f)}, commit ${String(r.headSha || "").slice(0, 8)}, ${r.updatedAt}.`,
      r.displayTitle ? `Title: ${r.displayTitle}` : "",
      `Failed jobs: ${jobsLine(f)}`,
      "First errors (gh run view " + r.databaseId + " -R " + repo + " --log-failed):",
      errBlock(f),
      `Run: ${r.url}` + (f.pr ? `\nPR: ${f.pr.url}` : ""),
      "",
      "Steps: 1. read the failed log; 2. fix it on the branch (or tell why it is not ours: flaky, GitHub's side); 3. mark this done.",
      "Repeats of this workflow on this branch are appended here while this row is open (tools/ci-watch.mjs).",
    ].filter((l, i) => l !== "" || i === 6).join("\n"));
  }
  const again = (r, f) => mask(`Again ${r.updatedAt}: ${r.conclusion}, commit ${String(r.headSha || "").slice(0, 8)}, jobs: ${jobsLine(f)}\n${errBlock(f).split("\n").slice(0, 5).join("\n")}\nRun: ${r.url}`);
  const idOf = out => { const m = /#(\d+)/.exec(String(out)); return m ? +m[1] : null; };
  const isOpen = id => { const l = cli(["--todo-list"]); return l.ok ? new RegExp("^#" + id + " ", "m").test(l.out) : null; };

  // One red run → a row (or an append). Answers what it did, or throws when the bridge would not take it.
  function report(repo, r, f, state, now) {
    const key = rowKey(repo, r), have = state.rows[key];
    if (have && have.todo) {
      const a = cli(["--todo-append", String(have.todo), again(r, f)]);
      if (a.ok) { have.runs = [...(have.runs || []), r.databaseId].slice(-20); have.at = now; return "appended to #" + have.todo; }
      const open = isOpen(have.todo);
      if (open === null) throw new Error("bridge: " + (a.err || a.out).split("\n")[0]);
      if (open) { have.runs = [...(have.runs || []), r.databaseId].slice(-20); have.missed = (have.missed || 0) + 1; return "#" + have.todo + " is open; this bridge cannot append (" + (a.err || a.out).split("\n")[0] + ")"; }
    }
    const title = `CI failed: ${repo} ${r.workflowName} on ${r.headBranch}` + (f.pr ? ` (PR #${f.pr.number})` : "");
    const add = cli(["--todo-add", title, "--kind", "for-claude", "--detail", detail(repo, r, f)]);
    if (!add.ok) throw new Error("bridge --todo-add: " + (add.err || add.out).split("\n")[0]);
    const id = idOf(add.out);
    state.rows[key] = {todo: id, at: now, runs: [r.databaseId]};
    return "filed #" + id;
  }

  // One pass. opts.only: these repos only; opts.since: their last check. Answers {ok, filed: [...], skipped: [...]}.
  function pass(cfg, state, {now = Date.now(), only = null, since = null} = {}) {
    const res = {ok: true, filed: [], skipped: []};
    let list;
    if (only && only.length) list = only;
    else { const r = repos(cfg, state, now); list = r.list; res.ok = r.ok; }
    const merger = (() => { try { return mergerBranches(liveFile); } catch (e) { warn("ci-watch: live records: " + e.message); return {}; } })();
    for (const repo of list) {
      const rs = state.repos[repo] = state.repos[repo] || {};
      if (since != null) { rs.since = since; delete rs.until; delete rs.fails; }
      if (rs.since == null) { rs.since = now; continue; } // new repo: from now on
      if (rs.until && now < rs.until) continue;
      const lr = ghj(["run", "list", "-R", repo, "--limit", String(RUNS_LIMIT), "--json", "databaseId,attempt,conclusion,status,workflowName,headBranch,headSha,event,url,updatedAt,displayTitle"]);
      if (!lr.ok || !Array.isArray(lr.j)) {
        res.ok = false; rs.fails = (rs.fails || 0) + 1; rs.until = now + Math.min(BACKOFF_MAX_MS, BACKOFF_MS * 2 ** (rs.fails - 1));
        warn(`ci-watch: ${repo}: ${lr.err}; next try in ${Math.round((rs.until - now) / 60000)} min`); continue;
      }
      delete rs.fails; delete rs.until;
      const runs = lr.j.filter(r => r && r.status === "completed" && RED.has(String(r.conclusion)) && Date.parse(r.updatedAt) >= rs.since)
        .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
      let failedHere = false;
      for (const r of runs) {
        const id = r.databaseId + "/" + (r.attempt || 1);
        if (state.seen[id]) continue;
        const skip = why => { state.seen[id] = now; res.skipped.push(`${repo} ${r.workflowName} ${r.headBranch} ${r.databaseId}: ${why}`); };
        if ((merger[repo.toLowerCase()] || new Set()).has(r.headBranch)) { skip("the live merger tracks this branch"); continue; }
        const f = facts(repo, r);
        if (f.neverRan) { skip(f.neverRan); continue; }
        try {
          const did = report(repo, r, f, state, now);
          state.seen[id] = now;
          res.filed.push(`${repo} ${r.workflowName} ${r.headBranch} ${r.databaseId}: ${did}`);
        } catch (e) { warn("ci-watch: " + repo + ": " + e.message); res.ok = false; failedHere = true; break; }
      }
      if (!failedHere) rs.since = Math.max(rs.since, now - 60 * 1000); // a minute's overlap; seen ids keep it from doubling
    }
    for (const [k, at] of Object.entries(state.seen)) if (now - at > SEEN_KEEP_MS) delete state.seen[k];
    for (const [k, v] of Object.entries(state.rows)) if (!v || now - (v.at || 0) > SEEN_KEEP_MS) delete state.rows[k];
    return res;
  }
  // The end of a pass, to the board's Watchers line (tools/service-beat.mjs): error is the pass's first problem, or none.
  const beat = error => dryRun ? (log("dry-run: bridge --service-beat ci-watch"), true) : serviceBeat(bridge, {id: "ci-watch", label: "CI failures", everySec: 300, error});
  return {pass, repos, facts, report, beat};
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
    else if (a === "-h" || a === "--help") { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 26).map(l => l.replace(/^\/\/ ?/, "")).join("\n")); return 0; }
    else throw new Error("unknown argument " + a);
  }
  if (opt.since != null && !opt.repos.length) throw new Error("--since needs --repo (it moves those repos' last check)");
  const env = process.env;
  const dir = !opt.config || !opt.stateFile ? stateDir(env) : null;
  const cfgFile = opt.config || path.join(dir, "ci-watch.json"), stFile = opt.stateFile || path.join(dir, "ci-watch-state.json");
  const cfg = fs.existsSync(cfgFile) ? readConfig(cfgFile) : (opt.repos.length ? {owners: [], repos: [], exclude: []} : null);
  if (!cfg) { console.error(`ci-watch: no config at ${cfgFile} ({"owners": [...], "repos": [...]}); nothing watched`); return 1; }
  const problems = [], warn = m => { problems.push(m); console.error(m); };
  const w = makeWatcher({gh: opt.gh || (env.CI_WATCH_GH ? words(env.CI_WATCH_GH) : ["gh"]), bridge: opt.bridge || (env.CI_WATCH_BRIDGE ? words(env.CI_WATCH_BRIDGE) : undefined), dryRun: !!opt.dryRun, warn});
  const state = loadState(stFile);
  const res = w.pass(cfg, state, {only: opt.repos.length ? opt.repos : null, since: opt.since == null ? null : opt.since});
  if (!opt.dryRun) saveState(stFile, state);
  if (!opt.repos.length) w.beat(res.ok ? "" : mask(String(problems[0] || "a repo could not be read")).replace(/^ci-watch: /, "")); // a --repo replay is a proof run, not a pass
  const stamp = new Date().toISOString().slice(0, 19);
  for (const l of res.filed) console.log(`${stamp} ci-watch: ${l}`);
  for (const l of res.skipped) console.log(`${stamp} ci-watch: skipped ${l}`);
  return res.ok ? 0 : 1;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(c => process.exit(c), e => { console.error("ci-watch: " + mask(e.message)); process.exit(2); });
}
