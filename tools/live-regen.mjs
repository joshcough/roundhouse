// tools/live-regen.mjs — PRs waiting together never block each other on generated or append-only files (docs/setup.md
// "The live branch", "Generated files and the changelog").
// A repo says which of its files are which in .live-regen.json at its root:
//   {"union": ["CHANGELOG.md"],                       append-only: a conflict keeps both sides' lines (git merge-file --union)
//    "generated": [{"name", "paths": ["dir/"],        built output: never merged as text; one side is taken, then "run"
//                   "cwd", "run": [cmd, ...args],      rebuilds it from the merged sources in a throwaway worktree
//                   "link": [...], "copy": [...],      ({commit} in "run" is the merge so far, committed); link/copy reuse
//                   "setup": [cmd, ...args]}],         the repo checkout's caches (node_modules...); setup runs when one is missing
//    "test": [cmd, ...args]}                           the whole suite (--catch-up runs it before it pushes)
// resolveMerge(): tools/live.mjs --build calls it when a branch conflicts with what is already in live. Every conflicted
// file union or generated: the merged tree, with the changelogs unioned and each generated step whose paths conflicted
// re-run (in order), is cached in <git common dir>/live/regen.json by (tree of ours, theirs) so a rebuild of live does
// not build again. Any other conflicted file is a real conflict: nothing is resolved and the caller skips the branch.
// catchUp(): the same for GitHub. When a PR branch's only conflicts with origin/main are union or generated files, it
// merges origin/main into the branch (a merge commit on top of the branch head: never a rebase, never a force-push),
// regenerates, runs the "test" command on that commit, pushes it, and records the new head as passed when the branch was
// recorded, so live follows. GitHub's checks then run on the new head.
//   node tools/live-regen.mjs <repo> --catch-up <branch>... [--no-push]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {liveFile, readRecords, livePassed} from "./live.mjs";

export const CONFIG = ".live-regen.json";
const STEP_TIMEOUT_MS = 20 * 60 * 1000;
const CACHE_MAX = 200;

const run = (cmd, args, cwd, {env, timeout} = {}) => {
  const r = spawnSync(cmd, args, {cwd, encoding: "utf8", env: env || process.env, timeout, maxBuffer: 64 * 1024 * 1024});
  return {ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
};
const git = (repo, ...args) => run("git", ["-C", repo, ...args]);
// git's output as it is (no trim): file contents.
const gitRaw = (cwd, ...args) => { const r = spawnSync("git", args, {cwd, maxBuffer: 64 * 1024 * 1024}); return {ok: r.status === 0, status: r.status, out: r.stdout || Buffer.alloc(0), err: String(r.stderr || "") + (r.error ? r.error.message : "")}; };
const must = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.err || r.out || "exit " + r.status}`); return r.out; };
const tail = s => String(s || "").trim().split("\n").slice(-3).join(" | ").slice(0, 400);

// The config as the commit `rev` has it (null when it has none or it does not parse).
export function readConfig(repo, rev) {
  const r = git(repo, "show", `${rev}:${CONFIG}`);
  if (!r.ok) return null;
  try { const j = JSON.parse(r.out); return j && typeof j === "object" ? j : null; } catch { return null; }
}
// The config for a merge: ours, else theirs, else (until a repo's main has one) the config beside this tool when this
// tool is a checkout of the same repo (the same origin URL).
const HERE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export function mergeConfig(repo, ours, theirs) {
  const c = readConfig(repo, ours) || readConfig(repo, theirs);
  if (c) return c;
  const url = d => git(d, "remote", "get-url", "origin").out;
  try {
    if (url(repo) && url(repo) === url(HERE_ROOT)) { const j = JSON.parse(fs.readFileSync(path.join(HERE_ROOT, CONFIG), "utf8")); if (j && typeof j === "object") return j; }
  } catch { /* none */ }
  return {};
}
const under = (file, p) => p.endsWith("/") ? file.startsWith(p) : file === p;
export const isUnion = (cfg, f) => (cfg.union || []).some(p => under(f, p));
export const stepOf = (cfg, f) => (cfg.generated || []).find(g => (g.paths || []).some(p => under(f, p)));
// The conflicted files this mechanism cannot settle: the real conflicts.
export const realConflicts = (cfg, files) => files.filter(f => !isUnion(cfg, f) && !stepOf(cfg, f));

const cacheFile = repo => path.join(path.dirname(liveFile(repo)), "regen.json");
function cacheGet(repo, key) {
  try { const t = JSON.parse(fs.readFileSync(cacheFile(repo), "utf8"))[key]?.tree; return t && git(repo, "cat-file", "-e", t + "^{tree}").ok ? t : null; } catch { return null; }
}
function cachePut(repo, key, tree) {
  let j = {};
  try { j = JSON.parse(fs.readFileSync(cacheFile(repo), "utf8")) || {}; } catch { /* new */ }
  j[key] = {tree, at: new Date().toISOString()};
  const keys = Object.keys(j).sort((a, b) => String(j[a].at).localeCompare(String(j[b].at)));
  for (const k of keys.slice(0, Math.max(0, keys.length - CACHE_MAX))) delete j[k];
  fs.mkdirSync(path.dirname(cacheFile(repo)), {recursive: true});
  fs.writeFileSync(cacheFile(repo) + ".tmp", JSON.stringify(j, null, 2) + "\n");
  fs.renameSync(cacheFile(repo) + ".tmp", cacheFile(repo));
}

// The folder the repo's own checkout sits in (the parent of its common .git dir): where link/copy find the caches.
function checkoutOf(repo) {
  const common = must(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"), "not a git repo " + repo);
  return path.basename(common) === ".git" ? path.dirname(common) : repo;
}

// A detached throwaway worktree at `rev`, removed by the returned function.
export function tempWorktree(repo, rev) {
  const dir = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "live-regen-"))), "wt");
  must(git(repo, "worktree", "add", "-q", "--detach", dir, rev), "git worktree add");
  return {dir, remove: () => { git(repo, "worktree", "remove", "--force", dir); git(repo, "worktree", "prune"); fs.rmSync(path.dirname(dir), {recursive: true, force: true}); }};
}

function prepare(step, wt, home) {
  let missing = false;
  for (const p of step.link || []) {
    const src = path.join(home, p), dst = path.join(wt, p);
    if (!fs.existsSync(src)) { missing = true; continue; }
    if (!fs.existsSync(dst)) { fs.mkdirSync(path.dirname(dst), {recursive: true}); fs.symlinkSync(src, dst); }
  }
  for (const p of step.copy || []) {
    const src = path.join(home, p), dst = path.join(wt, p);
    if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
    fs.mkdirSync(path.dirname(dst), {recursive: true});
    if (!run("cp", ["-Rc", src, dst]).ok) run("cp", ["-R", src, dst]);   // a clone on APFS, a plain copy elsewhere
  }
  return missing;
}
const nice = (argv, cwd, timeout = STEP_TIMEOUT_MS) => run("nice", ["-n", "15", ...argv], cwd, {timeout});

// Settle a merge of `theirs` into `ours` whose conflicted files (from git merge-tree) are `files`.
// Returns {tree, union: [files], regenerated: [step names], cached} or {conflicts: [real files]} or {error}.
export function resolveMerge(repo, ours, theirs, files, {log = () => {}} = {}) {
  const cfg = mergeConfig(repo, ours, theirs);
  const real = realConflicts(cfg, files);
  if (real.length) return {conflicts: real};
  const union = files.filter(f => isUnion(cfg, f));
  const steps = (cfg.generated || []).filter(g => files.some(f => stepOf(cfg, f) === g));
  const key = must(git(repo, "rev-parse", ours + "^{tree}"), "tree of " + ours) + " " + must(git(repo, "rev-parse", theirs + "^{commit}"), "no " + theirs);
  const hit = cacheGet(repo, key);
  if (hit) return {tree: hit, union, regenerated: steps.map(s => s.name), cached: true};
  const wt = tempWorktree(repo, ours);
  try {
    const W = (...a) => git(wt.dir, ...a);
    W("-c", "rerere.enabled=false", "merge", "--no-ff", "--no-commit", "-q", theirs);   // exits 1 on the conflicts we settle below
    for (const f of files) {
      // git merge itself may have settled the file already: a "merge=union" line in the merged side's .gitattributes
      // (git merge-tree, run from the repo, did not see it). Then it has no conflict stages: keep git's result as it is
      // (reading the missing stages as empty files once wrote an empty changelog).
      if (!W("ls-files", "-u", "--", f).out) continue;
      const stage = n => gitRaw(wt.dir, "show", `:${n}:${f}`);
      if (isUnion(cfg, f)) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-union-"));
        try {
          const [b, o, t] = [1, 2, 3].map(n => { const p = path.join(tmp, String(n)); const s = stage(n); fs.writeFileSync(p, s.ok ? s.out : ""); return p; });
          const m = gitRaw(tmp, "merge-file", "-p", "--union", o, b, t);
          if (m.status == null || m.status < 0) return {error: `union of ${f} failed: ${m.err}`};
          fs.writeFileSync(path.join(wt.dir, f), m.out);
        } finally { fs.rmSync(tmp, {recursive: true, force: true}); }
        must(W("add", "--", f), "git add " + f);
      } else if (stage(2).ok || stage(3).ok) {
        must(W("checkout", stage(2).ok ? "--ours" : "--theirs", "--", f), "take a side of " + f);
        must(W("add", "--", f), "git add " + f);
      } else {
        must(W("rm", "-q", "--cached", "--ignore-unmatch", "--", f), "git rm " + f);
      }
    }
    const left = W("diff", "--name-only", "--diff-filter=U").out.split("\n").filter(Boolean);
    if (left.length) return {conflicts: left};
    const home = checkoutOf(repo);
    for (const s of steps) {
      if (!Array.isArray(s.run) || !s.run.length) return {error: `${s.name}: no "run" in ${CONFIG}`};
      const cwd = path.join(wt.dir, s.cwd || ".");
      if (prepare(s, wt.dir, home) && Array.isArray(s.setup) && s.setup.length) {
        const st = nice(s.setup, cwd);
        if (!st.ok) return {error: `${s.name}: ${s.setup.join(" ")} failed: ${tail(st.err || st.out)}`};
      }
      let argv = s.run;
      if (argv.some(a => a.includes("{commit}"))) {
        const tree = must(W("write-tree"), "write-tree");
        const c = must(W("commit-tree", tree, "-p", ours, "-p", theirs, "-m", "live-regen: the merge so far"), "commit-tree");
        argv = argv.map(a => a.replaceAll("{commit}", c));
      }
      log(`regenerating ${s.name} (${argv.join(" ")})`);
      const r = nice(argv, cwd);
      if (!r.ok) return {error: `${s.name}: ${argv.join(" ")} failed: ${tail(r.err || r.out)}`};
      must(W("add", "-A", "--", ...s.paths), "git add " + s.paths.join(" "));
    }
    const tree = must(W("write-tree"), "write-tree");
    cachePut(repo, key, tree);
    return {tree, union, regenerated: steps.map(s => s.name), cached: false};
  } catch (e) {
    return {error: e.message};
  } finally {
    wt.remove();
  }
}

// A line for a merge commit or a log: what was settled.
export const settledNote = r => [r.union.length ? "kept both sides of " + r.union.join(", ") : "", r.regenerated.length ? "regenerated " + r.regenerated.join(", ") : ""].filter(Boolean).join("; ");

// The failing tests in node --test's TAP output: [{file, test, error}], file relative to `root` when under it, error the
// first line of the message. A test that failed only because a subtest did is left out (the subtest is listed).
export function failedTests(out, root = "") {
  const lines = String(out || "").split("\n"), found = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)not ok \d+ - (.*)$/);
    if (!m) continue;
    const f = {file: "", test: m[2].trim(), error: ""};
    let type = "";
    if ((lines[i + 1] || "").trim() === "---") {
      const pad = m[1].length + 2;
      for (let j = i + 2; j < lines.length && lines[j].trim() !== "..."; j++) {
        if (lines[j].length - lines[j].trimStart().length !== pad) continue;
        const kv = lines[j].trim().match(/^(\w+): ?(.*)$/);
        if (!kv) continue;
        const v = kv[2].replace(/^'(.*)'$/, "$1");
        if (kv[1] === "location") f.file = v.replace(/:\d+:\d+$/, "");
        else if (kv[1] === "failureType") type = v;
        else if (kv[1] === "error") f.error = /^[|>]/.test(v) ? (lines.slice(j + 1).find(l => l.trim()) || "").trim() : v;
      }
    }
    if (type === "subtestsFailed") continue;
    if (root && f.file.startsWith(root + path.sep)) f.file = f.file.slice(root.length + 1);
    // a file that failed as a whole (it threw on load, or exited non-zero): node names the test after the file
    if (!f.file && /\.m?[jt]s$/.test(f.test)) f.file = f.test = root && f.test.startsWith(root + path.sep) ? f.test.slice(root.length + 1) : f.test;
    found.push(f);
  }
  return found;
}
// One line a failing file, in the order they failed: "tests/x.test.mjs (2 failed): <first test>: <its first error line>".
export function failureSummary(failures, most = 5) {
  const byFile = new Map();
  for (const f of failures) { const k = f.file || f.test; if (!byFile.has(k)) byFile.set(k, []); byFile.get(k).push(f); }
  const cut = (s, n) => s.length > n ? s.slice(0, n - 1) + "…" : s;
  const lines = [...byFile].slice(0, most).map(([file, fs]) => {
    const first = fs[0];
    return [`${file} (${fs.length} failed)`, first.test !== file && cut(first.test, 90), cut(first.error, 160)].filter(Boolean).join(": ");
  });
  return lines.join("; ") + (byFile.size > most ? `; and ${byFile.size - most} more files` : "");
}

// A launchd job with ProcessType Background (spawn type background) runs throttled: the whole suite took ~380 s instead
// of ~100 s and 17 timing-bound tests failed (to-do #471), and a child cannot leave that clamp (taskpolicy -B does not).
// The suite is not run there: the catch-up is tried again later, with no false to-do. Set ProcessType Standard (Nice 15
// still keeps the Mac light).
export function launchdBackground(env = process.env) {
  if (process.platform !== "darwin" || !env.XPC_SERVICE_NAME || typeof process.getuid !== "function") return false;
  const r = run("launchctl", ["print", `gui/${process.getuid()}/${env.XPC_SERVICE_NAME}`]);
  return r.ok && /^\s*spawn type = background\b/m.test(r.out);
}

// Where a failed catch-up's whole test output is kept: ~/Library/Logs/roundhouse-catch-up on a Mac (beside the
// launch agents' own logs), else ~/.local/state/roundhouse/catch-up.
export const defaultLogDir = () => process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Logs", "roundhouse-catch-up") : path.join(os.homedir(), ".local", "state", "roundhouse", "catch-up");
function saveLog(dir, branch, commit, text) {
  try {
    fs.mkdirSync(dir, {recursive: true});
    const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${branch.replace(/[^\w.-]/g, "_")}-${commit.slice(0, 9)}.log`);
    fs.writeFileSync(file, text);
    return file;
  } catch { return null; }
}

// Bring a PR branch up to date with origin/main when only union or generated files stand in the way (see the top).
// Returns {state: "current"|"clean"|"conflict"|"failed"|"tests-failed"|"ready"|"pushed", ...}.
export function catchUp(repo, branch, {push = true, base = "origin/main", fetch = true, log = () => {}, logDir = defaultLogDir(), throttled = launchdBackground} = {}) {
  if (fetch) must(git(repo, "fetch", "-q", "origin"), "git fetch origin");
  const head = must(git(repo, "rev-parse", "--verify", `origin/${branch}^{commit}`), `no origin/${branch}`);
  const main = must(git(repo, "rev-parse", "--verify", base + "^{commit}"), "no " + base);
  if (git(repo, "merge-base", "--is-ancestor", main, head).ok) return {state: "current", head};
  const m = git(repo, "merge-tree", "--write-tree", "--name-only", "--no-messages", head, main);
  if (m.ok) return {state: "clean", head};
  const files = m.out.split("\n").slice(1).filter(Boolean);
  if (!files.length) return {state: "failed", why: "merge-tree failed: " + (m.err || "exit " + m.status)};
  const r = resolveMerge(repo, head, main, files, {log});
  if (r.conflicts) return {state: "conflict", files: r.conflicts};
  if (r.error) return {state: "failed", why: r.error};
  const commit = must(git(repo, "commit-tree", r.tree, "-p", head, "-p", main, "-m", `Merge ${base} into ${branch}\n\n${settledNote(r)} (tools/live-regen.mjs).`), "commit-tree");
  const cfg = mergeConfig(repo, commit, commit);
  if (Array.isArray(cfg.test) && cfg.test.length) {
    if (throttled()) return {state: "failed", commit, why: "this launchd job runs with ProcessType Background, which throttles the suite until its timing tests fail; set ProcessType Standard in its plist"};
    log(`running ${cfg.test.join(" ")} on ${commit.slice(0, 9)}`);
    const wt = tempWorktree(repo, commit);
    let t, failures;
    try { t = nice(cfg.test, wt.dir, 60 * 60 * 1000); failures = t.ok ? [] : failedTests(t.out + "\n" + t.err, wt.dir); } finally { wt.remove(); }
    if (!t.ok) {
      const file = saveLog(logDir, branch, commit, `$ ${cfg.test.join(" ")}   (exit ${t.status}, in a worktree of ${commit})\n\n--- stdout\n${t.out}\n\n--- stderr\n${t.err}\n`);
      return {state: "tests-failed", commit, why: failures.length ? failureSummary(failures) : tail(t.err || t.out), failures, log: file};
    }
  }
  if (!push) return {state: "ready", commit};
  const p = git(repo, "push", "-q", "origin", `${commit}:refs/heads/${branch}`);   // a fast-forward of the branch: never --force
  if (!p.ok) return {state: "failed", commit, why: "push refused: " + tail(p.err || p.out)};
  const rec = readRecords(repo)[branch];
  if (rec) {
    try { livePassed(repo, branch, commit, {worktree: rec.worktree, step: rec.step}); }
    catch (e) { return {state: "pushed", commit, why: "not recorded as passed: " + e.message}; }
  }
  return {state: "pushed", commit, recorded: !!rec};
}

const USAGE = "usage: live-regen.mjs <repo> --catch-up <branch>... [--no-push]";
export function main(argv) {
  const [repoArg, cmd, ...rest] = argv;
  if (!repoArg || cmd !== "--catch-up") { console.error(USAGE); return 2; }
  const repo = path.resolve(repoArg);
  const branches = rest.filter(a => !a.startsWith("--"));
  if (!branches.length) { console.error(USAGE); return 2; }
  let code = 0;
  for (const b of branches) {
    try {
      const r = catchUp(repo, b, {push: !rest.includes("--no-push"), log: s => console.log(`${b}: ${s}`)});
      const say = {
        current: "already has origin/main", clean: "merges cleanly with origin/main: nothing to do",
        conflict: `real conflicts with origin/main, left for a person: ${(r.files || []).join(", ")}`,
        "tests-failed": `the tests failed on the merge ${String(r.commit).slice(0, 9)}; nothing pushed: ${r.why}`,
        failed: `failed: ${r.why}`, ready: `merge ${String(r.commit).slice(0, 9)} passed the tests; not pushed (--no-push)`,
        pushed: `pushed ${String(r.commit).slice(0, 9)} (origin/main merged in)${r.recorded ? "; recorded as passed for live" : ""}${r.why ? "; " + r.why : ""}`,
      }[r.state];
      console.log(`${b}: ${say}`);
      if (!["current", "clean", "ready", "pushed"].includes(r.state)) code = 1;
    } catch (e) { console.error(`${b}: ${e.message}`); code = 1; }
  }
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
