// tools/live.mjs — the local `live` branch (to-do #377; docs/setup.md "The live branch"). `live` = origin/main plus every PR
// branch whose head passed the repo's tests on this Mac. It lives only in the local repo: nothing here pushes, force-pushes
// or merges a PR (tools/live-merge.mjs does the merging, through gh, once GitHub's checks pass).
//   node tools/live.mjs <repo> --passed <branch> <sha> [--worktree <abs path>] [--step <n>]   record a pass
//   node tools/live.mjs <repo> --drop <branch>                                                forget a branch
//   node tools/live.mjs <repo> --build [--no-fetch]                                           rebuild live
//   node tools/live.mjs <repo> --list                                                         show the records
// Records: <git common dir>/live/passed.json, {"branches": {"<branch>": {sha, at, worktree?, step?}}}.
// --build: fetch origin; start from origin/main; for each record, oldest first, ask gh for the branch's PR: merged or closed
// drops the record (main has it, or it is gone); open with that head sha merges it in (git merge-tree, no working tree
// touched); any other head, no PR, or a conflict skips it and says why. Then refs/heads/live points at the result.
// --build never touches a checkout (to-do #405): no checkout, no reset, no index; HEAD, the index and the files of every
// worktree of the repo are left as they were (a person's main checkout included), and it refuses while any worktree has
// `live` checked out. Only refs/heads/live (and origin's remote-tracking refs, by the fetch) move.
// The registry (to-do #405): every repo that records a pass (or is listed or built with records) is written to
// <bridge state>/live-repos.json, so tools/live-merge.mjs --recorded covers every repo a PR was recorded in, not only the
// ones its launch agent names. LIVE_REPOS_FILE overrides the file (tests).
import fs from "node:fs";
import {regenBuilt} from "./built-files.mjs";
import path from "node:path";
import {resolveMerge, settledNote} from "./live-regen.mjs";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {resolveBridge} from "./bridge-target.mjs";

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, {cwd, encoding: "utf8"});
  return {ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
};
const git = (repo, ...args) => run("git", ["-C", repo, ...args]);
const must = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.err || r.out || "exit " + r.status}`); return r.out; };

export function liveFile(repo) {
  const common = must(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"), "not a git repo " + repo);
  return path.join(common, "live", "passed.json");
}
export function readRecords(repo) {
  try { const j = JSON.parse(fs.readFileSync(liveFile(repo), "utf8")); return j && typeof j.branches === "object" && j.branches ? j.branches : {}; } catch { return {}; }
}
export function writeRecords(repo, branches) {
  const f = liveFile(repo);
  fs.mkdirSync(path.dirname(f), {recursive: true});
  fs.writeFileSync(f + ".tmp", JSON.stringify({branches}, null, 2) + "\n");
  fs.renameSync(f + ".tmp", f);
}
// Oldest pass first: the order --build merges in.
export const recordList = repo => Object.entries(readRecords(repo)).map(([branch, r]) => ({branch, ...r})).sort((a, b) => String(a.at).localeCompare(String(b.at)));

// The repo's main folder (the parent of its common .git dir), so a pass recorded from a worktree registers the repo once.
export function repoRoot(repo) {
  const common = must(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"), "not a git repo " + repo);
  return path.basename(common) === ".git" ? path.dirname(common) : common;
}
// <bridge state>/live-repos.json ({"repos": {"<abs path>": {"at"}}}), or null when this process names no bridge state.
export function registryFile(env = process.env) {
  if (env.LIVE_REPOS_FILE) return path.resolve(env.LIVE_REPOS_FILE);
  try { const t = resolveBridge({env, need: ["state"]}); return t.stateDir ? path.join(t.stateDir, "live-repos.json") : null; } catch { return null; }
}
export function registeredRepos(file = registryFile()) {
  if (!file) return [];
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return Object.keys(j && j.repos || {}).filter(p => path.isAbsolute(p) && fs.existsSync(p)); } catch { return []; }
}
export function registerRepo(repo, {file = registryFile(), now = new Date()} = {}) {
  if (!file) return false;
  const root = repoRoot(repo);
  let j = {repos: {}};
  try { const x = JSON.parse(fs.readFileSync(file, "utf8")); if (x && typeof x.repos === "object" && x.repos) j = x; } catch { /* new */ }
  if (j.repos[root]) return false;
  j.repos[root] = {at: now.toISOString()};
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file + ".tmp", JSON.stringify(j, null, 2) + "\n");
  fs.renameSync(file + ".tmp", file);
  return true;
}

// A repo whose commit carries tools/test-clean-home.sh (Roundhouse) records a pass only for a commit that script ran the
// whole suite on: it stamps <git common dir>/live/tested/<sha>. So --passed cannot claim a run that skipped a test CI runs
// (to-do #419: a CHANGELOG line failed CI's scrub test after a "passed locally"). Repos without the script are trusted.
export const STAMPER = "tools/test-clean-home.sh";
export const testedFile = (repo, sha) => path.join(path.dirname(liveFile(repo)), "tested", sha);
export function testedStamp(repo, sha) {
  if (!git(repo, "cat-file", "-e", `${sha}:${STAMPER}`).ok) return true;
  return fs.existsSync(testedFile(repo, sha));
}

export function livePassed(repo, branch, sha, {worktree, step, now = new Date()} = {}) {
  if (!branch || !sha) throw new Error("--passed needs <branch> <sha>");
  const full = must(git(repo, "rev-parse", "--verify", sha + "^{commit}"), "no commit " + sha);
  if (!testedStamp(repo, full)) throw new Error(`no whole-suite pass recorded for ${full.slice(0, 9)}: run ${STAMPER} on that commit, with no uncommitted change, then --passed again (a hand-run or partial suite is not what CI runs)`);
  const rec = {sha: full, at: now.toISOString()};
  if (worktree) rec.worktree = worktree;
  if (step != null) { const n = Number(step); if (!Number.isInteger(n) || n < 1) throw new Error("--step needs a step number from 1"); rec.step = n; }
  const all = readRecords(repo);
  all[branch] = rec;
  writeRecords(repo, all);
  try { registerRepo(repo, {now}); } catch { /* the record stands; live-merge's own args still cover it */ }
  return rec;
}
export function liveDrop(repo, branch) {
  const all = readRecords(repo);
  const had = branch in all;
  delete all[branch];
  writeRecords(repo, all);
  return had;
}

// The branch's PR as gh sees it: {number, state: OPEN|MERGED|CLOSED, headRefOid, baseRefName?} or {error}.
export function prOf(repo, branch) {
  const r = run("gh", ["pr", "view", branch, "--json", "number,state,headRefOid,baseRefName"], repo);
  if (!r.ok) return {error: (r.err || r.out || "gh failed").split("\n")[0]};
  try { return JSON.parse(r.out); } catch { return {error: "gh gave no JSON"}; }
}

export function liveBuild(repo, {fetch = true, base = "origin/main", log = () => {}} = {}) {
  if (fetch) must(git(repo, "fetch", "-q", "origin"), "git fetch origin");
  const held = git(repo, "worktree", "list", "--porcelain").out.split("\n").includes("branch refs/heads/live");
  if (held) throw new Error("live is checked out in a worktree of " + repo + "; check it out nowhere here (the bridge checkout fetches it instead; to build or install from live, use a detached worktree: git worktree add --detach <path> live)");
  if (base === "origin/main" && !git(repo, "rev-parse", "-q", "--verify", "refs/remotes/origin/main").ok && git(repo, "rev-parse", "-q", "--verify", "refs/remotes/origin/HEAD").ok) base = "origin/HEAD"; // a repo whose default branch is not main
  let cur = must(git(repo, "rev-parse", "--verify", base + "^{commit}"), "no " + base);
  const merged = [], skipped = [], dropped = [];
  for (const rec of recordList(repo)) {
    const pr = prOf(repo, rec.branch);
    const say = (list, why) => { list.push({branch: rec.branch, why}); log(`${list === merged ? "merged" : list === dropped ? "dropped" : "skipped"} ${rec.branch}: ${why}`); };
    if (pr.error) { say(skipped, "no open PR (" + pr.error + ")"); continue; }
    if (pr.state === "MERGED" || pr.state === "CLOSED") { liveDrop(repo, rec.branch); say(dropped, `PR #${pr.number} ${pr.state.toLowerCase()}`); continue; }
    if (pr.headRefOid !== rec.sha) { say(skipped, `PR #${pr.number} head is ${String(pr.headRefOid).slice(0, 9)}, tests passed on ${rec.sha.slice(0, 9)}: run the tests and --passed again`); continue; }
    if (!git(repo, "cat-file", "-e", rec.sha + "^{commit}").ok) git(repo, "fetch", "-q", "origin", rec.branch);
    if (git(repo, "merge-base", "--is-ancestor", rec.sha, cur).ok) { say(skipped, "already in"); continue; }
    const m = git(repo, "merge-tree", "--write-tree", "--name-only", "--no-messages", cur, rec.sha);
    let tree = m.out.split("\n")[0], note = "";
    if (!m.ok) {
      // Conflicts only in append-only or generated files (.live-regen.json) are settled: both changelog entries kept,
      // the generated files rebuilt from the merged sources (tools/live-regen.mjs). Any other conflict skips the branch.
      const files = m.out.split("\n").slice(1).filter(Boolean);
      const r = files.length ? resolveMerge(repo, cur, rec.sha, files, {log}) : {error: "merge failed: " + (m.err || "exit " + m.status)};
      if (r.conflicts) { say(skipped, "conflicts with what is already in live: " + r.conflicts.join(", ")); continue; }
      if (r.error) { say(skipped, r.error.startsWith("merge failed") ? r.error : "could not settle " + files.join(", ") + ": " + r.error); continue; }
      tree = r.tree; note = settledNote(r);
    }
    cur = must(git(repo, "commit-tree", tree, "-p", cur, "-p", rec.sha, "-m", `live: merge ${rec.branch} (PR #${pr.number}) at ${rec.sha.slice(0, 9)}${note ? "\n\n" + note : ""}`), "commit-tree");
    say(merged, `PR #${pr.number} at ${rec.sha.slice(0, 9)}${note ? " (" + note + ")" : ""}`);
  }
  // Branches carry sources only: the board and the vendored copies are rebuilt on top (tools/built-files.mjs); a failed
  // rebuild is said loudly (log line and a for-claude to-do), and live keeps main's built files.
  const built = regenBuilt(repo, cur, {log});
  cur = built.commit;
  must(git(repo, "update-ref", "-m", "live --build", "refs/heads/live", cur), "update-ref live");
  log(`live is ${cur.slice(0, 9)}: ${base} + ${merged.length} branch${merged.length === 1 ? "" : "es"} (only refs/heads/live moved; no checkout touched)`);
  return {live: cur, merged, skipped, dropped, built};
}

const USAGE = "usage: live.sh <repo> --passed <branch> <sha> [--worktree <path>] [--step <n>] | --drop <branch> | --build [--no-fetch] | --list";
export function main(argv) {
  const [repoArg, cmd, ...rest] = argv;
  if (!repoArg || !cmd) { console.error(USAGE); return 2; }
  const repo = path.resolve(repoArg);
  const opt = k => { const i = rest.indexOf(k); return i < 0 ? undefined : rest[i + 1]; };
  const pos = rest.filter((a, i) => !a.startsWith("--") && !(i > 0 && /^--(worktree|step)$/.test(rest[i - 1])));
  try {
    if (cmd === "--passed") {
      const rec = livePassed(repo, pos[0], pos[1], {worktree: opt("--worktree"), step: opt("--step")});
      console.log(`recorded ${pos[0]} passed at ${rec.sha.slice(0, 9)}; run --build to put it in live`);
    } else if (cmd === "--drop") {
      if (!pos[0]) throw new Error("--drop needs <branch>");
      console.log(liveDrop(repo, pos[0]) ? `dropped ${pos[0]}` : `${pos[0]} was not recorded`);
    } else if (cmd === "--build") {
      if (recordList(repo).length) registerRepo(repo);
      liveBuild(repo, {fetch: !rest.includes("--no-fetch"), log: s => console.log(s)});
    } else if (cmd === "--list") {
      if (recordList(repo).length) registerRepo(repo);
      for (const r of recordList(repo)) console.log(`${r.at}  ${r.branch}  ${r.sha.slice(0, 9)}${r.worktree ? "  " + r.worktree : ""}${r.step ? "  step " + r.step : ""}`);
    } else { console.error(USAGE); return 2; }
    return 0;
  } catch (e) { console.error("live: " + e.message); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
