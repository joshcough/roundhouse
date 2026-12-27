// tools/live.mjs — the local `live` branch (to-do #377; docs/setup.md "The live branch"). `live` = origin/main plus every PR
// branch whose head passed the repo's tests on this Mac. It lives only in the local repo: nothing here pushes, force-pushes
// or merges a PR (tools/live-merge.mjs does the merging, through gh, once GitHub's checks pass).
//   node tools/live.mjs <repo> --passed <branch> <sha> [--worktree <abs path>] [--step <n>]   record a pass
//   node tools/live.mjs <repo> --try <branch> <sha> [--worktree <abs path>] [--step <n>] [--suite]   in live on the fast tier
//   node tools/live.mjs <repo> --drop <branch>                                                forget a branch
//   node tools/live.mjs <repo> --build [--no-fetch]                                           rebuild live
//   node tools/live.mjs <repo> --list                                                         show the records
// Records: <git common dir>/live/passed.json, {"branches": {"<branch>": {sha, at, worktree?, step?, state?}}}.
// --try (to-do #545): the fast tier (tools/live-fast.mjs: the build and the tests for the changed files, no simulator) is
// enough to record a head passed. No whole suite follows (to-do #2770): the nightly run (tools/nightly-suites.mjs) finds
// what a change broke elsewhere, on main. With --suite the old way: the record says state "trying", --build merges it like
// a passed one, and the whole suite runs queued in the background (tools/live-suite.mjs): a pass makes it "passed" (no
// state), a failure drops it, rebuilds live and adds a for-claude to-do. live-merge merges only passed records and drops
// either kind when GitHub's checks fail.
// --build: fetch origin; start from origin/main; for each record, oldest first, ask gh for the branch's PR: merged or closed
// drops the record (main has it, or it is gone); open with that head sha merges it in (git merge-tree, no working tree
// touched); any other head, no PR, or a conflict skips it and says why. Then refs/heads/live points at the result.
// A branch skipped for a conflict is caught up with origin/main in the background (to-do #563, tools/live-catchup.mjs):
// merged, generated files rebuilt, mechanical conflicts settled, pushed and re-landed with --try; a real conflict gets
// one for-claude to-do. LIVE_AUTO_CATCHUP=0 turns that off.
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
import {fastTier, fastFile} from "./live-fast.mjs";
import {spawnSuite} from "./live-suite.mjs";
import {acquireLock} from "./file-lock.mjs";
import {spawnAutoCatchUp} from "./live-catchup.mjs";
import {forgetPulled, markOut, clearOut, BY_HAND} from "./live-reds.mjs";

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
// Write a file through a temp file of this process's own, so two writers never rename each other's temp away (ENOENT).
export function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
export function writeRecords(repo, branches) {
  writeAtomic(liveFile(repo), JSON.stringify({branches}, null, 2) + "\n");
}

// The live lock (to-do #542): one --build, --passed or --drop at a time per repo. Two --build runs (a worker's and
// update-bridges.sh) raced on .git/live/regen.json.tmp and one skipped good branches. A second run now waits for the
// first, up to LOCK_WAIT_MS, then fails loudly (never skips). <git common dir>/live/lock holds {pid, at, what}; a lock
// whose pid is dead is stale and taken over. Re-entrant in one process (--build drops records under its own lock).
export const LOCK_WAIT_MS = 10 * 60 * 1000;
export const lockFile = repo => path.join(path.dirname(liveFile(repo)), "lock");
const held = new Map();
// file: another lock with the same rules (tools/live-suite.mjs: one full suite at a time). The lock code: tools/file-lock.mjs.
export function withLiveLock(repo, what, fn, {waitMs = Number(process.env.LIVE_LOCK_WAIT_MS) || LOCK_WAIT_MS, log = () => {}, file} = {}) {
  const f = file || lockFile(repo);
  if (held.get(f)) { held.set(f, held.get(f) + 1); try { return fn(); } finally { held.set(f, held.get(f) - 1); } }
  const release = acquireLock(f, what, {waitMs, log, name: "live lock",
    waiting: cur => `waiting for another live run (pid ${cur.pid}, ${cur.what}) to finish`,
    timedOut: cur => `another live run (${cur ? `pid ${cur.pid}, ${cur.what}, since ${cur.at}` : "unknown"}) still holds ${f} after ${Math.round(waitMs / 1000)} s; nothing was skipped: run this again`});
  held.set(f, 1);
  try { return fn(); } finally { held.delete(f); release(); }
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
  // Under `node --test` (NODE_TEST_CONTEXT) the bridge state of the machine is never used: a test that records a pass in a
  // throwaway repo once filled the real live-repos.json (to-do #1606). A test names its own file with LIVE_REPOS_FILE.
  if (env.NODE_TEST_CONTEXT) return null;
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
  writeAtomic(file, JSON.stringify(j, null, 2) + "\n");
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
  withLiveLock(repo, "--passed " + branch, () => { const all = readRecords(repo); all[branch] = rec; writeRecords(repo, all); clearOut(repo, branch); });
  try { registerRepo(repo, {now}); } catch { /* the record stands; live-merge's own args still cover it */ }
  return rec;
}
// The fast tier's stamp (tools/live-fast.mjs), or the whole suite's, which covers more.
export function fastStamp(repo, sha) {
  if (!git(repo, "cat-file", "-e", `${sha}:${STAMPER}`).ok) return true;
  return fs.existsSync(fastFile(path.dirname(path.dirname(liveFile(repo))), sha)) || fs.existsSync(testedFile(repo, sha));
}
// A repo without tools/test-clean-home.sh can name its own local tests in .roundhouse.json at the commit: "checks": [{"name",
// "command"}]. --try runs each command in the head's checkout (through claude/tools/light.sh: one heavy job at a time) and
// records the head only when they all pass, so a PR that GitHub never checks (no runner, no plan) still merges on tests that
// ran on this Mac. Only the committed file counts, never discovery. A pass stamps <git common dir>/live/fast/<sha>.
export const LIGHT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "claude", "tools", "light.sh");
export function localChecks(repo, sha) {
  if (git(repo, "cat-file", "-e", `${sha}:${STAMPER}`).ok) return [];
  const r = git(repo, "show", `${sha}:.roundhouse.json`);
  if (!r.ok) return [];
  let cfg; try { cfg = JSON.parse(r.out); } catch { throw new Error(".roundhouse.json at " + sha.slice(0, 9) + " is not valid JSON"); }
  const checks = Array.isArray(cfg && cfg.checks) ? cfg.checks : [];
  for (const c of checks) if (!c || typeof c.name !== "string" || typeof c.command !== "string" || !c.command.trim()) throw new Error(".roundhouse.json checks need a name and a command each");
  return checks;
}
export function runLocalChecks(dir, checks, {log = () => {}, spawn = spawnSync} = {}) {
  let tail = "";
  for (const c of checks) {
    log(`local check ${c.name}: ${c.command}`);
    const r = spawn(LIGHT, ["sh", "-c", c.command], {cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024});
    if (r.status !== 0) {
      const tail = ((r.stdout || "") + "\n" + (r.stderr || "")).split("\n").filter(l => l.trim() && l.length < 400).slice(-15).join("\n");
      return {ok: false, failed: c.name, why: `local check "${c.name}" failed (exit ${r.status}): ${tail}`};
    }
    tail = ((r.stdout || "") + "\n" + (r.stderr || "")).split("\n").filter(l => l.trim()).slice(-3).join(" | ");
  }
  return {ok: true, tail};
}
// --try: answers {rec, fast?} (rec.state "trying" with suite, else none: passed). When the head has no fast
// stamp yet, it runs the fast tier in the worktree (or the repo) whose HEAD is that commit, then records. fast(dir) and
// spawn(repo, branch, sha) replace the tier and the background suite (the tests).
export function liveTry(repo, branch, sha, {worktree, step, suite = false, now = new Date(), log = () => {}, runChecks = runLocalChecks, fast = dir => fastTier(dir, {log}), spawn = (r, b, s) => spawnSuite(r, b, s)} = {}) {
  if (!branch || !sha) throw new Error("--try needs <branch> <sha>");
  const full = must(git(repo, "rev-parse", "--verify", sha + "^{commit}"), "no commit " + sha);
  // a repo with local checks in .roundhouse.json: they run on this exact head, then it is recorded passed (no suite follows)
  const checks = localChecks(repo, full);
  if (checks.length) {
    const stamp = fastFile(path.dirname(path.dirname(liveFile(repo))), full);
    if (!fs.existsSync(stamp)) {
      const dir = [worktree, repo].find(d => d && git(d, "rev-parse", "HEAD").out === full);
      if (!dir) throw new Error(`no local-check pass for ${full.slice(0, 9)}, and neither --worktree nor ${repo} has it checked out: pass --worktree`);
      if (git(dir, "status", "--porcelain", "--untracked-files=no").out) throw new Error(`${dir} has uncommitted changes to tracked files: commit them, then --try that commit`);
      const r = runChecks(dir, checks, {log});
      if (!r.ok) throw new Error(`the local checks failed on ${full.slice(0, 9)}: ${r.why}; nothing recorded`);
      fs.mkdirSync(path.dirname(stamp), {recursive: true});
      fs.writeFileSync(stamp, "");
    }
    return {rec: livePassed(repo, branch, full, {worktree, step, now})};
  }
  // the whole suite already passed on it, or the repo has no suite script (trusted, as --passed): recorded passed now
  if (testedStamp(repo, full)) return {rec: livePassed(repo, branch, full, {worktree, step, now})};
  let tier;
  if (!fastStamp(repo, full)) {
    const dir = [worktree, repo].find(d => d && git(d, "rev-parse", "HEAD").out === full);
    if (!dir) throw new Error(`no fast-tier pass for ${full.slice(0, 9)}, and neither --worktree nor ${repo} has it checked out: run tools/live-fast.mjs <checkout of it>, or pass --worktree`);
    tier = fast(dir);
    if (!tier.ok) throw new Error(`the fast tier failed on ${full.slice(0, 9)}: ${tier.why}; nothing recorded`);
    if (!fastStamp(repo, full)) throw new Error(`the fast tier left no stamp for ${full.slice(0, 9)}`);
  }
  const rec = {sha: full, at: now.toISOString(), ...(suite ? {state: "trying"} : {})};
  if (worktree) rec.worktree = worktree;
  if (step != null) { const n = Number(step); if (!Number.isInteger(n) || n < 1) throw new Error("--step needs a step number from 1"); rec.step = n; }
  withLiveLock(repo, "--try " + branch, () => { const all = readRecords(repo); all[branch] = rec; writeRecords(repo, all); clearOut(repo, branch); });
  try { registerRepo(repo, {now}); } catch { /* as --passed */ }
  if (suite) try { spawn(repo, branch, full); } catch (e) { log(`could not start the full suite (${e.message}); live-merge starts it on its next pass`); }
  return {rec: readRecords(repo)[branch] || rec, fast: tier};
}
export function liveDrop(repo, branch) {
  return withLiveLock(repo, "--drop " + branch, () => {
    const all = readRecords(repo);
    const had = branch in all;
    delete all[branch];
    writeRecords(repo, all);
    return had;
  });
}

// The branch's PR as gh sees it: {number, state: OPEN|MERGED|CLOSED, headRefOid, baseRefName?} or {error}.
export function prOf(repo, branch) {
  const r = run("gh", ["pr", "view", branch, "--json", "number,state,headRefOid,baseRefName,url"], repo);
  if (!r.ok) return {error: (r.err || r.out || "gh failed").split("\n")[0]};
  try { return JSON.parse(r.out); } catch { return {error: "gh gave no JSON"}; }
}

// onConflict(skipped) (to-do #563): called after the build, outside the lock, with the branches skipped for a conflict
// ({branch, why, files, pr}); tools/live.sh --build and live-merge pass spawnAutoCatchUp (tools/live-catchup.mjs), which
// catches them up with origin/main in the background. Its answer is returned as r.catchUp.
export function liveBuild(repo, opts = {}) {
  const r = withLiveLock(repo, "--build", () => buildLive(repo, opts), {log: opts.log});
  const conflicted = r.skipped.filter(x => x.files);
  if (conflicted.length && typeof opts.onConflict === "function") {
    try { r.catchUp = opts.onConflict(conflicted); } catch (e) { (opts.log || (() => {}))(`could not start the catch-up of ${conflicted.map(x => x.branch).join(", ")}: ${e.message}`); }
  }
  return r;
}
function buildLive(repo, {fetch = true, base = "origin/main", log = () => {}} = {}) {
  if (fetch) must(git(repo, "fetch", "-q", "origin"), "git fetch origin");
  const held = git(repo, "worktree", "list", "--porcelain").out.split("\n").includes("branch refs/heads/live");
  if (held) throw new Error("live is checked out in a worktree of " + repo + "; check it out nowhere here (the bridge checkout fetches it instead; to build or install from live, use a detached worktree: git worktree add --detach <path> live)");
  if (base === "origin/main" && !git(repo, "rev-parse", "-q", "--verify", "refs/remotes/origin/main").ok && git(repo, "rev-parse", "-q", "--verify", "refs/remotes/origin/HEAD").ok) base = "origin/HEAD"; // a repo whose default branch is not main
  let cur = must(git(repo, "rev-parse", "--verify", base + "^{commit}"), "no " + base);
  const merged = [], skipped = [], dropped = [];
  for (const rec of recordList(repo)) {
    const pr = prOf(repo, rec.branch);
    const say = (list, why, extra = {}) => { list.push({branch: rec.branch, why, ...(rec.state === "trying" ? {trying: true} : {}), ...extra}); log(`${list === merged ? "merged" : list === dropped ? "dropped" : "skipped"} ${rec.branch}${rec.state === "trying" ? " (trying)" : ""}: ${why}`); };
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
      if (r.conflicts) { say(skipped, "conflicts with what is already in live: " + r.conflicts.join(", "), {files: r.conflicts, pr: pr.number}); continue; }
      if (r.error) { say(skipped, r.error.startsWith("merge failed") ? r.error : "could not settle " + files.join(", ") + ": " + r.error, files.length ? {files, pr: pr.number} : {}); continue; }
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

const USAGE = "usage: live.sh <repo> --passed|--try <branch> <sha> [--worktree <path>] [--step <n>] [--suite] | --drop <branch> | --build [--no-fetch] | --list";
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
    } else if (cmd === "--try") {
      const {rec} = liveTry(repo, pos[0], pos[1], {worktree: opt("--worktree"), step: opt("--step"), suite: rest.includes("--suite"), log: s => console.log(s)});
      console.log(rec.state === "trying"
        ? `recorded ${pos[0]} trying at ${rec.sha.slice(0, 9)} (fast tier passed); the full suite runs queued in the background${rec.suitePid ? ` (pid ${rec.suitePid})` : ""}. Run --build to put it in live`
        : `recorded ${pos[0]} passed at ${rec.sha.slice(0, 9)} (the build and the tests for its changes; the nightly run tests the rest); run --build to put it in live`);
    } else if (cmd === "--drop") {
      if (!pos[0]) throw new Error("--drop needs <branch>");
      const rec = readRecords(repo)[pos[0]];
      if (rec) markOut(repo, pos[0], rec.sha, BY_HAND); // the merge queue leaves it alone too
      const watched = forgetPulled(repo, pos[0]); // pulled for a red check: a later green no longer puts it back
      console.log(liveDrop(repo, pos[0]) || watched ? `dropped ${pos[0]}` : `${pos[0]} was not recorded`);
    } else if (cmd === "--build") {
      if (recordList(repo).length) registerRepo(repo);
      liveBuild(repo, {fetch: !rest.includes("--no-fetch"), log: s => console.log(s), onConflict: list => spawnAutoCatchUp(repo, list, {log: s => console.log(s)})});
    } else if (cmd === "--list") {
      if (recordList(repo).length) registerRepo(repo);
      for (const r of recordList(repo)) console.log(`${r.at}  ${r.state === "trying" ? "trying" : "passed"}  ${r.branch}  ${r.sha.slice(0, 9)}${r.worktree ? "  " + r.worktree : ""}${r.step ? "  step " + r.step : ""}`);
    } else { console.error(USAGE); return 2; }
    return 0;
  } catch (e) { console.error("live: " + e.message); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
