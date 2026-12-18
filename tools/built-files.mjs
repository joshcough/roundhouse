#!/usr/bin/env node
// tools/built-files.mjs — the built files are made on main only, so a merge never makes the PRs still waiting conflict on
// them (docs/setup.md "Generated files and the changelog"). They are bridge/board/ (`cd board && npm run build`) and the
// vendored copies in app/vendor/ (app/tools/bridgechat-sync.sh); app/vendor/RoundhouseUI is a hand-kept copy, not built.
// A branch changes the sources (board/, swift/, tests/fixtures, tests/contract) and leaves the built files as main has
// them; after the merge, CI's board job rebuilds and commits them on main (tools/regen-main.sh), and `live.sh --build`
// rebuilds them on top of live (regenBuilt, below), so the bridge and the apps built from live run the branches' code.
//   node tools/built-files.mjs --guard [<base>]      exit 1, naming the files, when HEAD changes a built file vs <base>
//                                                    (default origin/main); CI runs it on every pull request
//   node tools/built-files.mjs --restore [<base>]    put the built files back as <base> has them (stage them; you commit)
//   node tools/built-files.mjs <repo> --drop-built <branch>... [--no-push]
//                                                    for PR branches made before this rule: merge origin/main in, take
//                                                    main's copy of every built file, push the merge (never forced);
//                                                    a real conflict: only the built files go back to the merge base
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {readConfig, tempWorktree, isUnion} from "./live-regen.mjs";

export const BUILT = ["bridge/board/", "app/vendor/Board/", "app/vendor/BridgeChat/", "app/vendor/tests/"];
export const isBuilt = f => BUILT.some(p => f.startsWith(p));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STEP_TIMEOUT_MS = 20 * 60 * 1000;

const run = (cmd, args, cwd, {timeout} = {}) => {
  const r = spawnSync(cmd, args, {cwd, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024});
  return {ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
};
const git = (repo, ...args) => run("git", ["-C", repo, ...args]);
const must = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.err || r.out || "exit " + r.status}`); return r.out; };
const tail = s => String(s || "").trim().split("\n").slice(-3).join(" | ").slice(0, 400);

export const GUARD_HELP = "Built files are made on main only (CI rebuilds them after the merge; live.sh --build rebuilds them in live). " +
  "Build them locally to try your change, but do not commit them: run `node tools/built-files.mjs --restore`, commit, push.";

// tools/regen-main.sh's commits (CI on main, the one place built files change) carry this line and this author.
export const REGEN_MARK = "Built on main by CI (tools/regen-main.sh)";
export const REGEN_AUTHOR = "github-actions[bot]";

// The commit `head`'s built files are compared with: the merge base with `base`, or, when `head` already holds a newer
// main than this checkout's `base` knows (a stale origin/main: the branch was made or updated from a fresher main, to-do
// #860), the newest regen-main.sh commit in base..head, so main's own rebuild is never counted as the branch's change.
// {base: sha} or {skipped}.
export function builtBase(repo, base = "origin/main", head = "HEAD") {
  if (!git(repo, "rev-parse", "-q", "--verify", base + "^{commit}").ok) return {skipped: `no ${base} here`};
  const mb = git(repo, "merge-base", base, head);
  if (!mb.ok) return {skipped: `${head} has no merge base with ${base}`};
  const regen = git(repo, "rev-list", "-n", "1", "--fixed-strings", `--author=${REGEN_AUTHOR}`, `--grep=${REGEN_MARK}`, `${mb.out}..${head}`);
  return {base: regen.ok && regen.out ? regen.out : mb.out};
}

// The built files `head` changes since it left `base` ({files}), or why it cannot tell ({skipped}).
// With head "HEAD" it also counts the built files the working tree holds changed or new (not yet committed): an app test
// run rewrites app/vendor/*/VERSION (bridgechat-sync.sh --ensure), and the guard must name them before they are committed.
export function builtChanges(repo, base = "origin/main", head = "HEAD") {
  const b = builtBase(repo, base, head);
  if (b.skipped) return b;
  const d = must(git(repo, "diff", "--name-only", "--no-renames", b.base, head), "git diff");
  const files = new Set(d.split("\n").filter(Boolean));
  if (head === "HEAD") {
    for (const a of [["diff", "--name-only", "--no-renames", "HEAD"], ["ls-files", "-o", "--exclude-standard"]])
      for (const f of must(git(repo, ...a, "--", ...BUILT), a[0]).split("\n").filter(Boolean)) files.add(f);
  }
  return {files: [...files].sort().filter(isBuilt)};
}

// The built files the commit HEAD changes, the working tree left out: what CI's built-files job sees on the PR. The
// suite's own checkout test uses this: the fast tier (tools/live-fast.mjs) runs the tests right after its board build
// rewrote bridge/board/ uncommitted, and puts the committed copy back after (to-do #1418). `--guard` keeps counting the
// working tree, so a worker still hears about uncommitted built files before committing them.
export function committedBuiltChanges(repo, base = "origin/main") {
  const head = git(repo, "rev-parse", "HEAD");
  if (!head.ok) return {skipped: "no HEAD here"};
  return builtChanges(repo, base, head.out);
}

// What CI has before it runs the guard: the base branch as the remote has it now (fetch-depth 0). A local `origin/main` can
// be days old; best effort (offline: the guard then uses what is here).
export function fetchBase(repo, base) {
  const m = /^origin\/(.+)$/.exec(base);
  return m ? git(repo, "fetch", "-q", "origin", m[1]).ok : false;
}

export function restore(repo, base = "origin/main") {
  const {files, skipped} = builtChanges(repo, base);
  if (skipped) throw new Error(skipped);
  const mb = builtBase(repo, base).base;
  for (const f of files) {
    if (git(repo, "cat-file", "-e", `${mb}:${f}`).ok) must(git(repo, "checkout", mb, "--", f), "checkout " + f);
    else { must(git(repo, "rm", "-q", "-f", "--ignore-unmatch", "--", f), "git rm " + f); fs.rmSync(path.join(repo, f), {force: true}); }
  }
  return files;
}

// ---- live: rebuild the built files on top of what --build merged ----
const stateFile = repo => {
  const common = must(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"), "not a git repo " + repo);
  return path.join(common, "live", "built.json");
};
const readState = repo => { try { return JSON.parse(fs.readFileSync(stateFile(repo), "utf8")) || {}; } catch { return {}; } };
function writeState(repo, j) {
  const keys = Object.keys(j).sort((a, b) => String(j[a].at).localeCompare(String(j[b].at)));
  for (const k of keys.slice(0, Math.max(0, keys.length - 100))) delete j[k];
  fs.mkdirSync(path.dirname(stateFile(repo)), {recursive: true});
  fs.writeFileSync(stateFile(repo) + ".tmp", JSON.stringify(j, null, 2) + "\n");
  fs.renameSync(stateFile(repo) + ".tmp", stateFile(repo));
}
function checkoutOf(repo) {
  const common = must(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"), "not a git repo " + repo);
  return path.basename(common) === ".git" ? path.dirname(common) : repo;
}
// The repo checkout's caches (node_modules, the compile output) for the throwaway worktree; true when one is missing.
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
    if (!run("cp", ["-Rc", src, dst]).ok) run("cp", ["-R", src, dst]);
  }
  return missing;
}
const nice = (argv, cwd) => run("nice", ["-n", "15", ...argv], cwd, {timeout: STEP_TIMEOUT_MS});

// The steps of .live-regen.json that say how to tell they are stale ("fresh": exit 0 when current), in order. For each one
// that is stale in `commit`, run it in a throwaway worktree; one commit on top of `commit` holds what they rebuilt.
// Returns {commit, rebuilt: [names], cached?} (commit unchanged when all is current) or {commit, error} (commit unchanged:
// live then carries the built files main has, and the caller must say so loudly).
export function rebuildOnTop(repo, commit, {log = () => {}} = {}) {
  const cfg = readConfig(repo, commit) || {};
  const steps = (cfg.generated || []).filter(s => Array.isArray(s.fresh) && s.fresh.length && Array.isArray(s.run) && s.run.length);
  if (!steps.length) return {commit, rebuilt: []};
  const key = must(git(repo, "rev-parse", commit + "^{tree}"), "tree of " + commit);
  const state = readState(repo), hit = state[key];
  const on = tree => tree === key ? commit : must(git(repo, "commit-tree", tree, "-p", commit, "-m",
    `live: rebuild the built files (${hit?.rebuilt?.join(", ") || "board, vendor"})\n\nBranches carry sources only (tools/built-files.mjs).`), "commit-tree");
  if (hit?.tree && git(repo, "cat-file", "-e", hit.tree + "^{tree}").ok) return {commit: on(hit.tree), rebuilt: hit.rebuilt || [], cached: true};
  const wt = tempWorktree(repo, commit);
  const home = checkoutOf(repo);
  const rebuilt = [];
  let error = null;
  try {
    for (const s of steps) {
      const cwd = path.join(wt.dir, s.cwd || ".");
      if (nice(s.fresh, cwd).ok) continue;
      if (prepare(s, wt.dir, home) && Array.isArray(s.setup) && s.setup.length) {
        const st = nice(s.setup, cwd);
        if (!st.ok) { error = `${s.name}: ${s.setup.join(" ")} failed: ${tail(st.err || st.out)}`; break; }
      }
      let argv = s.run;
      if (argv.some(a => a.includes("{commit}"))) {
        must(git(wt.dir, "add", "-A", "--", ...steps.flatMap(x => x.paths)), "git add");
        const c = must(git(wt.dir, "commit-tree", must(git(wt.dir, "write-tree"), "write-tree"), "-p", commit, "-m", "live: the rebuild so far"), "commit-tree");
        argv = argv.map(a => a.replaceAll("{commit}", c));
      }
      log(`rebuilding ${s.name} on top of live (${argv.join(" ")})`);
      const r = nice(argv, cwd);
      if (!r.ok) { error = `${s.name}: ${argv.join(" ")} failed: ${tail(r.err || r.out)}`; break; }
      if (!nice(s.fresh, cwd).ok) { error = `${s.name}: still stale after ${argv.join(" ")}`; break; }
      rebuilt.push(s.name);
    }
    // a failure is tried again at the next --build (no network, a missing cache); its to-do is added once (todoAt kept)
    if (error) { state[key] = {error, at: new Date().toISOString(), ...(hit?.todoAt ? {todoAt: hit.todoAt} : {})}; writeState(repo, state); return {commit, error}; }
    must(git(wt.dir, "add", "-A", "--", ...steps.flatMap(x => x.paths)), "git add");
    const tree = must(git(wt.dir, "write-tree"), "write-tree");
    state[key] = {tree, rebuilt, at: new Date().toISOString()};
    writeState(repo, state);
    return {commit: tree === key ? commit : must(git(repo, "commit-tree", tree, "-p", commit, "-m",
      `live: rebuild the built files (${rebuilt.join(", ")})\n\nBranches carry sources only (tools/built-files.mjs).`), "commit-tree"), rebuilt};
  } catch (e) {
    return {commit, error: e.message};
  } finally { wt.remove(); }
}

// --build's step: rebuild on top, and when that fails say so loudly: a log line and one for-claude to-do per live tree.
export function regenBuilt(repo, commit, {log = () => {}, bridge = path.join(HERE, "bridge.mjs")} = {}) {
  let r;
  try { r = rebuildOnTop(repo, commit, {log}); } catch (e) { r = {commit, error: e.message}; }
  if (r.rebuilt?.length) log(`rebuilt ${r.rebuilt.join(", ")} on top of live${r.cached ? " (cached)" : ""}`);
  if (r.error) {
    log(`LIVE BUILT FILES ARE STALE: the board and vendored copies in live are main's, not the branches': ${r.error}`);
    const key = git(repo, "rev-parse", commit + "^{tree}").out, state = readState(repo);
    if (state[key] && !state[key].todoAt) {
      const t = run(process.execPath, [bridge, "--todo-add", `live: rebuilding the built files failed; live serves main's board`, "--kind", "for-claude",
        "--why", `live.sh --build could not rebuild bridge/board or app/vendor on top of live (${path.basename(checkoutOf(repo))}): ${r.error}`,
        "--step", "Run the step it names in a worktree of live (cd board && npm run build, or app/tools/bridgechat-sync.sh --ref <sha> --no-test), fix it, then live.sh --build",
        "--done-when", "live.sh --build says it rebuilt the built files, or that they are current"]);
      if (t.ok) { state[key].todoAt = new Date().toISOString(); writeState(repo, state); }
      else log(`could not add the to-do: ${t.err || t.out}`);
    }
  }
  return r;
}

// ---- the one-shot for branches made before the rule ----
export function dropBuilt(repo, branch, {push = true, base = "origin/main", fetch = true, log = () => {}} = {}) {
  if (fetch) must(git(repo, "fetch", "-q", "origin"), "git fetch origin");
  const head = must(git(repo, "rev-parse", "--verify", `origin/${branch}^{commit}`), `no origin/${branch}`);
  const main = must(git(repo, "rev-parse", "--verify", base + "^{commit}"), "no " + base);
  const before = builtChanges(repo, base, head);
  const behind = !git(repo, "merge-base", "--is-ancestor", main, head).ok;
  if (!before.files?.length && !behind) return {state: "current", head};
  const cfg = readConfig(repo, head) || {};
  const wt = tempWorktree(repo, head);
  try {
    const W = (...a) => git(wt.dir, ...a);
    if (behind) W("-c", "rerere.enabled=false", "merge", "--no-ff", "--no-commit", "-q", main);
    must(W("rm", "-r", "-q", "-f", "--ignore-unmatch", "--", ...BUILT), "git rm the built files");
    must(W("checkout", main, "--", ...BUILT.filter(p => git(repo, "cat-file", "-e", `${main}:${p.replace(/\/$/, "")}`).ok)), "take main's built files");
    for (const f of W("diff", "--name-only", "--diff-filter=U").out.split("\n").filter(Boolean)) {
      if (!isUnion(cfg, f)) continue;
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "built-union-"));
      try {
        const p = [1, 2, 3].map(n => { const q = path.join(tmp, String(n)); fs.writeFileSync(q, spawnSync("git", ["show", `:${n}:${f}`], {cwd: wt.dir}).stdout || ""); return q; });
        const m = spawnSync("git", ["merge-file", "-p", "--union", p[1], p[0], p[2]], {cwd: tmp});
        fs.writeFileSync(path.join(wt.dir, f), m.stdout || "");
      } finally { fs.rmSync(tmp, {recursive: true, force: true}); }
      must(W("add", "--", f), "git add " + f);
    }
    const left = W("diff", "--name-only", "--diff-filter=U").out.split("\n").filter(Boolean);
    if (left.length) {
      // a real conflict stays for a person; still take the branch's built-file changes out (back to its merge base), so
      // that conflict is the only one left
      if (!before.files?.length) return {state: "conflict", files: left};
      W("merge", "--abort"); must(W("reset", "-q", "--hard", head), "reset");
      const mb = must(git(repo, "merge-base", main, head), "merge-base");
      for (const f of before.files) {
        if (git(repo, "cat-file", "-e", `${mb}:${f}`).ok) must(W("checkout", mb, "--", f), "checkout " + f);
        else must(W("rm", "-q", "-f", "--ignore-unmatch", "--", f), "git rm " + f);
      }
      const c = must(git(repo, "commit-tree", must(W("write-tree"), "write-tree"), "-p", head, "-m",
        `Built files back to the merge base\n\nBranches no longer commit bridge/board or app/vendor: main's CI builds them (tools/built-files.mjs --drop-built). Merging main still conflicts on ${left.join(", ")}.`), "commit-tree");
      if (!push) return {state: "conflict", files: left, commit: c, dropped: before.files};
      const p = git(repo, "push", "-q", "origin", `${c}:refs/heads/${branch}`);
      if (!p.ok) return {state: "failed", commit: c, why: "push refused: " + tail(p.err || p.out)};
      return {state: "conflict", files: left, commit: c, dropped: before.files, pushed: true};
    }
    const tree = must(W("write-tree"), "write-tree");
    const msg = behind ? `Merge ${base} into ${branch}; built files as main has them\n\nBranches no longer commit bridge/board or app/vendor: main's CI builds them (tools/built-files.mjs --drop-built).`
      : `Built files as main has them\n\nBranches no longer commit bridge/board or app/vendor: main's CI builds them (tools/built-files.mjs --drop-built).`;
    const commit = must(git(repo, "commit-tree", tree, "-p", head, ...(behind ? ["-p", main] : []), "-m", msg), "commit-tree");
    const after = builtChanges(repo, base, commit);
    if (after.files?.length) return {state: "failed", why: "still changes " + after.files.slice(0, 5).join(", ")};
    if (!push) return {state: "ready", commit, dropped: before.files || []};
    const p = git(repo, "push", "-q", "origin", `${commit}:refs/heads/${branch}`);   // a fast-forward: never --force
    if (!p.ok) return {state: "failed", commit, why: "push refused: " + tail(p.err || p.out)};
    log(`${branch}: pushed ${commit.slice(0, 9)}`);
    return {state: "pushed", commit, dropped: before.files || []};
  } finally { wt.remove(); }
}

// ---- which checkout a tool acts on ----
// The repo (or worktree) that holds THIS script, never the shell's folder: a worker running its own worktree's copy from
// the folder a bridge serves from used to reset that checkout's built files (to-do #1510).
const realOf = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
export const scriptRepo = (here = HERE) => realOf(must(git(here, "rev-parse", "--show-toplevel"), "this script is not in a git checkout"));

// The checkouts running bridges serve from: each bridge writes <state dir>/serving.json {checkout, pid} when it starts
// (bridge/server.mjs). Looks in NR_HOOK_STATE and the state folders under the home folder; a dead pid is ignored.
export function servedCheckouts({env = process.env, home = env.HOME || os.homedir(), stateDirs = null} = {}) {
  let dirs = stateDirs;
  if (!dirs) {
    dirs = [env.NR_HOOK_STATE].filter(Boolean);
    try { for (const d of fs.readdirSync(home)) if (/^\.(night-roll-bridge|roundhouse-bridge)/.test(d)) dirs.push(path.join(home, d)); } catch { /* none */ }
  }
  const out = [];
  for (const d of dirs) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(d, "serving.json"), "utf8"));
      if (!j || typeof j.checkout !== "string" || !Number.isInteger(j.pid)) continue;
      try { process.kill(j.pid, 0); } catch (e) { if (e.code !== "EPERM") continue; }
      out.push(realOf(j.checkout));
    } catch { /* no bridge there */ }
  }
  return out;
}

// Why a writing mode must not touch `repo` ("" when it may). Two rules: the shell's folder is another checkout than the
// script's (the wrong-folder mistake: print the right command), and a running bridge serves from this checkout.
export function writeRefusal(repo, {cwd, served = servedCheckouts(), script = process.argv[1], mode = "--restore"} = {}) {
  const top = git(cwd, "rev-parse", "--show-toplevel");
  if (top.ok && realOf(top.out) !== repo)
    return `refusing: this shell is in ${realOf(top.out)} but ${script || "this script"} belongs to ${repo}; ${mode} would change ${repo}. ` +
      `To act on ${realOf(top.out)}, run its own copy from inside it: cd ${realOf(top.out)} && node tools/built-files.mjs ${mode}. ` +
      `To act on ${repo}, run: cd ${repo} && node tools/built-files.mjs ${mode}`;
  if (served.includes(repo))
    return `refusing: a running bridge serves from ${repo}, and ${mode} would rewrite its built files under it. Run it from a worktree of your own: node <your worktree>/tools/built-files.mjs ${mode}`;
  return "";
}

export function main(argv, {cwd = process.cwd(), repo = null, served, out = console.log, err = console.error, fetch = true} = {}) {
  const repoOf = () => repo ? realOf(repo) : scriptRepo();
  try {
    if (argv[0] === "--guard") {
      const base = argv[1] || "origin/main";
      if (fetch) fetchBase(repoOf(), base);
      const r = builtChanges(repoOf(), base);
      if (r.skipped) { out(`built files: not checked (${r.skipped})`); return 0; }
      if (!r.files.length) { out(`built files: none changed since ${base}`); return 0; }
      err(`This branch changes ${r.files.length} built file(s) since ${base}:\n  ${r.files.slice(0, 20).join("\n  ")}${r.files.length > 20 ? "\n  ..." : ""}\n${GUARD_HELP}`);
      return 1;
    }
    if (argv[0] === "--restore") {
      const why = writeRefusal(repoOf(), {cwd, served, mode: "--restore"});
      if (why) { err(why); return 1; }
      if (fetch) fetchBase(repoOf(), argv[1] || "origin/main");
      const files = restore(repoOf(), argv[1] || "origin/main");
      out(files.length ? `restored ${files.length} built file(s) as ${argv[1] || "origin/main"} has them; commit the change` : "no built file to restore");
      return 0;
    }
    if (argv[1] === "--drop-built") {
      const repo = path.resolve(argv[0]);
      const branches = argv.slice(2).filter(a => !a.startsWith("--"));
      let code = 0;
      for (const b of branches) {
        try {
          const r = dropBuilt(repo, b, {push: !argv.includes("--no-push")});
          out(`${b}: ${r.state}${r.commit ? " " + r.commit.slice(0, 9) : ""}${r.dropped ? ` (${r.dropped.length} built file(s) back to main's)` : ""}${r.files ? ": real conflicts " + r.files.join(", ") : ""}${r.why ? ": " + r.why : ""}`);
          if (!["current", "ready", "pushed"].includes(r.state)) code = 1;
        } catch (e) { err(`${b}: ${e.message}`); code = 1; }
      }
      return code;
    }
  } catch (e) { err(e.message); return 1; }
  err("usage: built-files.mjs --guard [<base>] | --restore [<base>] | <repo> --drop-built <branch>... [--no-push]");
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
