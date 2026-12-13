// bridge/worktrees.mjs — a worktree is removed once its change merges or closes (to-do #133, asked via the other Claude:
// "always remove a worktree once its MR merges or closes"). Three users share these rules:
//   worktreeCleanup(path)           one worktree, for an Agents row whose linked change ended (agents.mjs agentsWorktreeCleanup)
//   worktreeSweep(repo, {apply})    every worktree of a repo: dry run by default (CLI --worktree-sweep <repo> [--apply])
//   worktreeProtected()             paths a live process runs from: a hook command in the profile's settings.json, a launch
//                                   agent's ProgramArguments/WorkingDirectory. Never removed, whatever else holds.
// Safety, in this order: protected; the main checkout; locked; a detached HEAD; uncommitted tracked changes
// (`git status --porcelain --untracked-files=no`); unpushed commits (`git log HEAD --not --remotes`), unless the work landed
// as a squash merge (to-do #168): the forge reports a merged PR/MR whose head sha equals HEAD (gh pr view --json headRefOid,
// glab mr view -F json "sha"), because the remote branch is deleted on merge and the squash commit has another hash. `git worktree remove`
// is never forced and no branch is ever deleted (git itself also refuses a worktree with untracked files). All git runs
// as an argument list, never a shell. Settings and launch agent files are only read.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";

const git = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], {encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 << 20, env: {...process.env, GIT_TERMINAL_PROMPT: "0"}});
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, root) => p === root || p.startsWith(root.endsWith("/") ? root : root + "/");

// The worktrees of the repo at `repo`: [{path, head, branch?, detached?, bare?, locked?, main}]. The first one is the main checkout.
export function worktreeList(repo) {
  const out = git(repo, ["worktree", "list", "--porcelain"]);
  const rows = [];
  for (const block of out.split("\n\n")) {
    const w = {};
    for (const line of block.split("\n")) {
      const [k, ...rest] = line.split(" "), v = rest.join(" ");
      if (k === "worktree") w.path = v; else if (k === "HEAD") w.head = v; else if (k === "branch") w.branch = v.replace(/^refs\/heads\//, "");
      else if (k === "detached") w.detached = true; else if (k === "bare") w.bare = true; else if (k === "locked") w.locked = v || true;
    }
    if (w.path) rows.push({...w, main: rows.length === 0});
  }
  return rows;
}

// ---- the protected list ----
const PATH_RX = /(?:~|\$HOME|\$\{HOME\})?\/[^\s"'<>|;&()`$\\]+/g;
function pathsIn(text, home) {
  const out = [];
  for (const m of String(text).match(PATH_RX) || []) out.push(m.replace(/^(~|\$HOME|\$\{HOME\})/, home));
  return out;
}
function strings(x, out = []) { // every string inside a parsed JSON value
  if (typeof x === "string") out.push(x); else if (Array.isArray(x)) x.forEach(v => strings(v, out)); else if (x && typeof x === "object") Object.values(x).forEach(v => strings(v, out));
  return out;
}
// Every absolute path that a hook command (settings.json and settings.local.json of `configDir`) or a launch agent
// (`launchDir`/*.plist: ProgramArguments and WorkingDirectory) names. configDir defaults to $CLAUDE_CONFIG_DIR (never ~/.claude
// by guess: without it no settings are read), launchDir to ~/Library/LaunchAgents. Unreadable files are skipped.
export function worktreeProtected({configDir = process.env.CLAUDE_CONFIG_DIR, launchDir = null, home = os.homedir(), extra = []} = {}) {
  const found = new Set(extra.map(real));
  const add = p => { if (p && path.isAbsolute(p)) found.add(real(p)); };
  if (configDir) for (const f of ["settings.json", "settings.local.json"]) {
    try { const j = JSON.parse(fs.readFileSync(path.join(configDir, f), "utf8")); for (const s of strings(j.hooks)) pathsIn(s, home).forEach(add); } catch { /* absent or not JSON: nothing to protect from it */ }
  }
  const ld = launchDir || path.join(home, "Library", "LaunchAgents");
  let plists = []; try { plists = fs.readdirSync(ld).filter(n => n.endsWith(".plist")); } catch { /* none */ }
  for (const n of plists) {
    let x; try { x = fs.readFileSync(path.join(ld, n), "utf8"); } catch { continue; }
    const args = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(x);
    const wd = /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(x);
    for (const m of (args ? args[1] : "").matchAll(/<string>([^<]*)<\/string>/g)) pathsIn(m[1].replace(/&amp;/g, "&"), home).forEach(add);
    if (wd) add(wd[1]);
  }
  return [...found];
}
// The protected path that lies inside worktree `wt` (or equals it), else null.
export const worktreeHeldBy = (wt, protectedPaths) => { const r = real(wt); return (protectedPaths || []).find(p => inside(real(p), r)) || null; };

// ---- judging one worktree ----
// {ok: true} when nothing is uncommitted or unpushed, else {ok: false, why}. The two commands of the brief, nothing more.
export function worktreeWork(wt) {
  let dirty, unpushed;
  try { dirty = git(wt, ["status", "--porcelain", "--untracked-files=no"]).trim(); } catch (err) { return {ok: false, why: "git status failed: " + firstLine(err)}; }
  if (dirty) return {ok: false, why: "uncommitted changes"};
  try { unpushed = git(wt, ["log", "HEAD", "--not", "--remotes"]).trim(); } catch (err) { return {ok: false, why: "git log failed: " + firstLine(err)}; }
  if (unpushed) return {ok: false, why: "unpushed work"};
  return {ok: true};
}
// ---- squash merges (to-do #168) ----
// The merged head sha the forge reports for a change: {merged: true, sha} or {merged: false}. `target` is a PR/MR url or a
// branch name; cwd is the worktree (gh and glab read the repo from its remote). GitLab remotes use glab, others gh.
// Any failure (no gh, not logged in, no such PR) is "not merged": the worktree is kept.
function forgeMerged(wt, target) {
  let remote = ""; try { remote = git(wt, ["remote", "get-url", "origin"]).trim(); } catch { /* none */ }
  const run = (cmd, args) => execFileSync(cmd, args, {cwd: wt, encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"], env: {...process.env, GIT_TERMINAL_PROMPT: "0"}});
  try {
    if (/gitlab/i.test(remote) || /\/-\/merge_requests\//.test(target)) {
      const j = JSON.parse(run("glab", ["mr", "view", target, "-F", "json"]));
      return String(j.state).toLowerCase() === "merged" && j.sha ? {merged: true, sha: j.sha} : {merged: false};
    }
    const j = JSON.parse(run("gh", ["pr", "view", target, "--json", "state,headRefOid"]));
    return String(j.state).toUpperCase() === "MERGED" && j.headRefOid ? {merged: true, sha: j.headRefOid} : {merged: false};
  } catch { return {merged: false}; }
}
// Did this worktree's work land as a squash merge? Rule: the change is merged, HEAD equals the change's head sha, and the
// worktree is clean. `head`: a head sha already known (the change row, whose merged state the caller checked); else the forge is asked about `target` (default: the
// branch). {ok: true, why} or {ok: false}.
export function worktreeSquashed(wt, {branch, target, head} = {}) {
  try {
    if (git(wt, ["status", "--porcelain", "--untracked-files=no"]).trim()) return {ok: false};
    const me = git(wt, ["rev-parse", "HEAD"]).trim();
    // a head sha from the change row: the caller already knows the change is merged; else the forge must say merged
    const f = head ? {merged: true, sha: head} : forgeMerged(wt, target || branch);
    return f.merged && f.sha === me ? {ok: true, why: "squash-merged (head " + me.slice(0, 8) + " is the merged head), clean"} : {ok: false};
  } catch { return {ok: false}; }
}
const firstLine = err => String((err && (err.stderr || err.message)) || err).trim().split("\n")[0].slice(0, 160);

// Is the branch's work in the remote's mainline, or its upstream gone? "merged": the tip is an ancestor of origin/HEAD, else
// of origin/main or origin/master; "gone": its upstream branch no longer exists on the remote ([gone] after a prune).
function branchEnded(wt, branch) {
  let track = ""; try { track = git(wt, ["for-each-ref", "--format=%(upstream:track)", "refs/heads/" + branch]).trim(); } catch { /* unknown */ }
  if (track === "[gone]") return "upstream gone";
  for (const ref of ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]) {
    try { git(wt, ["rev-parse", "--verify", "--quiet", ref]); } catch { continue; }
    try { git(wt, ["merge-base", "--is-ancestor", "HEAD", ref]); return "merged"; } catch { /* not an ancestor of this one */ }
  }
  return null;
}

// One worktree of a sweep: {path, branch, action: "remove"|"keep", why}.
export function worktreeJudge(w, protectedPaths = []) {
  const base = {path: w.path, branch: w.branch || null};
  const keep = why => ({...base, action: "keep", why});
  if (w.main) return keep("main checkout");
  if (w.bare) return keep("bare");
  const held = worktreeHeldBy(w.path, protectedPaths);
  if (held) return keep("protected: a live process runs from " + held);
  if (w.locked) return keep("locked" + (typeof w.locked === "string" ? " (" + w.locked + ")" : ""));
  if (!fs.existsSync(w.path)) return keep("folder missing (git worktree prune)");
  if (w.detached || !w.branch) return keep("detached HEAD");
  const work = worktreeWork(w.path);
  if (!work.ok) {
    if (work.why !== "unpushed work") return keep(work.why);
    const sq = worktreeSquashed(w.path, {branch: w.branch});
    if (sq.ok) return {...base, action: "remove", why: sq.why};
    return keep(work.why);
  }
  const ended = branchEnded(w.path, w.branch);
  if (!ended) return keep("branch " + w.branch + " not merged and its upstream is still there");
  return {...base, action: "remove", why: ended + ", clean, pushed"};
}

const removeOne = (main, wt) => { try { git(main, ["worktree", "remove", wt]); return {removed: true}; } catch (err) { return {removed: false, why: "git refused: " + firstLine(err)}; } }; // never --force

// `repo`: any checkout of the repo. Answers {repo, rows: [{path, branch, action, why, removed?}], applied}.
export function worktreeSweep(repo, {apply = false, protectedPaths = null} = {}) {
  const prot = protectedPaths || worktreeProtected();
  const list = worktreeList(repo), main = list[0].path;
  const rows = list.map(w => worktreeJudge(w, prot));
  if (apply) for (const r of rows) if (r.action === "remove") {
    const x = removeOne(main, r.path);
    if (x.removed) r.removed = true; else { r.action = "keep"; r.why = x.why; }
  }
  return {repo: main, rows, applied: !!apply};
}
export function worktreeSweepText(res) {
  const lines = [(res.applied ? "APPLIED" : "DRY RUN") + " worktree sweep of " + res.repo];
  for (const r of res.rows) lines.push("  " + (r.removed ? "removed" : r.action).padEnd(7) + " " + r.path + (r.branch ? " [" + r.branch + "]" : "") + ": " + r.why);
  const n = res.rows.filter(r => r.action === "remove").length;
  lines.push(res.applied ? res.rows.filter(r => r.removed).length + " removed" : n + " would be removed (add --apply)");
  return lines.join("\n");
}

// ---- one worktree, when its change ended ----
// Answers {state: "removed"|"gone"|"kept", note?}. Checks, then `git worktree remove` from the main checkout, never forced.
// `change`: the linked change row {state, url?, head?}; a squash-merged one (state merged, head sha equals HEAD) goes too.
export function worktreeCleanup(wt, protectedPaths = [], change = null) {
  if (!wt || !path.isAbsolute(wt)) return {state: "kept", note: "worktree " + wt + " kept: not an absolute path"};
  if (!fs.existsSync(wt)) return {state: "gone"};
  const held = worktreeHeldBy(wt, protectedPaths);
  if (held) return {state: "kept", note: "worktree " + wt + " kept: in use by a live process"};
  let main;
  try {
    const list = worktreeList(wt), me = list.find(w => real(w.path) === real(wt));
    if (!me || me.main) return {state: "kept", note: "worktree " + wt + " kept: not a linked worktree"};
    if (me.locked) return {state: "kept", note: "worktree " + wt + " kept: locked"};
    main = list[0].path;
  } catch (err) { return {state: "kept", note: "worktree " + wt + " kept: " + firstLine(err)}; }
  let work = worktreeWork(wt);
  if (!work.ok && work.why === "unpushed work" && change && change.state === "merged") {
    const me = worktreeList(wt).find(w => real(w.path) === real(wt));
    if (worktreeSquashed(wt, {branch: me && me.branch, target: change.url || (me && me.branch), head: change.head}).ok) work = {ok: true};
  }
  if (!work.ok) return {state: "kept", note: "worktree " + wt + " kept: " + (work.why === "unpushed work" || work.why === "uncommitted changes" ? "unpushed work" : work.why)};
  const x = removeOne(main, wt);
  return x.removed ? {state: "removed"} : {state: "kept", note: "worktree " + wt + " kept: " + x.why};
}
