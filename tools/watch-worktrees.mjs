#!/usr/bin/env node
// tools/watch-worktrees.mjs: the worktree cleanup watcher (bridge/watchers.mjs, id "worktrees"; to-do #501). One pass:
// for each repo it watches, every linked worktree (never the main checkout) whose branch is merged is removed, when it is
// safe. Plain Node, no AI; git, gh and glab run as argument lists, never a shell.
//   Repos: the live merger's registry (<state>/live-repos.json), the "repos" listed, and every repo with worktrees found
//     right under one of the "roots" (Settings: watchers.json "worktrees" {repos: [...], roots: [...], skip: [...]}). No roots set:
//     the folders the registry's and listed repos live in (to-do #1593).
//   Never the repos shared with another profile (SKIP_REPOS: claude-bridge, night-roll-chat, claude-skills, and their -wt
//     folders) nor any repo at or under a "skip" path: not listed, removed or reported stuck.
//   A detached worktree goes only from the repo's own <repo>-wt folder, at a commit already on a remote.
//   Worker scratch (SCRATCH: *.log, *.log.state.json, .branch-*.diff, untracked) does not keep a worktree: those files
//     are deleted one by one by path just before the remove. Ignored files (build folders) never keep it and go with it.
//   Merged, from git first (after `git fetch --all --prune`): the branch tip is an ancestor of the remote's default
//     branch, or its upstream branch is gone on the remote. Else the forge, when one answers: `gh pr list --head <branch>`
//     (GitHub), else `glab mr list --source-branch <branch>` (GitLab): a merged or closed request whose head is this tip,
//     and no open one. No host name is assumed: gh is asked first and glab when gh does not know the remote.
//   Safe, every one of: `git status --porcelain` empty (untracked files count); `git log HEAD --not --remotes` empty (or
//     the forge reports a merged request whose head is exactly this tip: a squash or rebase merge whose branch was
//     deleted); no process has its working folder inside (lsof); not the worktree of a running agent (the bridge's
//     agents.json); no hook or launch agent runs from it; no git activity (commit, checkout) for minIdleHours.
//   Then `git worktree remove <path>` (never forced, never rm), `git worktree prune`, and `git branch -d <branch>` (never
//   -D: git keeps a branch it does not see as merged).
// Each pass prints what it removed and what it skipped and why, and says so in its note. One For You row only when a
// merged worktree has been kept for more than stuckDays (7) days (a dirty merged worktree, say), listing them; it ticks
// itself when none is left. dryRun: decide and report, remove nothing.
//   node tools/watch-worktrees.mjs [--once] [--dry-run] [--root <dir>]... [--repo <dir>]...
//   (the bridge runs it; WATCHER_CONFIG {dryRun, stuckDays, minIdleHours, repos, roots, skip}; WATCH_WT_GH, WATCH_WT_GLAB and
//   WATCH_WT_LSOF name other commands, for tests)
// Exit 0 with one WATCHER-RESULT line (tools/watcher-pass.mjs); 1 when the pass itself cannot run.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {watcherMain, readJson, writeJson} from "./watcher-pass.mjs";
import {worktreeList, worktreeProtected, worktreeHeldBy} from "../bridge/worktrees.mjs";

export const STATE_FILE = "watch-worktrees-state.json";
export const DEFAULTS = {dryRun: false, stuckDays: 7, minIdleHours: 2, repos: [], roots: [], skip: []};
// Repos shared with another profile's Claude (its agents.json is not ours to read): never listed, removed or reported
// stuck, by repo folder name (and so their <name>-wt folders). More in watchers.json "worktrees" {skip: [paths]}.
export const SKIP_REPOS = ["claude-bridge", "night-roll-chat", "claude-skills"];
const DAY = 24 * 3600 * 1000, HOUR = 3600 * 1000;
const LIVE_STATES = new Set(["running", "waiting", "paused", "queued"]);

const words = s => String(s).trim().split(/\s+/).filter(Boolean);
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, root) => p === root || p.startsWith(root.endsWith("/") ? root : root + "/");
const tilde = (p, home = os.homedir()) => p === home || p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;
const expand = (p, home = os.homedir()) => p === "~" ? home : p.startsWith("~/") ? path.join(home, p.slice(2)) : p;
const firstLine = s => String(s || "").trim().split("\n")[0].slice(0, 160);

// A command, no shell: {ok, out, err}. The environment never lets git, ssh or a forge CLI ask anything.
export function runner(env = process.env) {
  const quiet = {...env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GH_PROMPT_DISABLED: "1", NO_PROMPT: "1", ...(env.GIT_SSH_COMMAND ? {} : {GIT_SSH_COMMAND: "ssh -o BatchMode=yes"})};
  return (cmd, args, {cwd, timeout = 30000} = {}) => {
    const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], {cwd, encoding: "utf8", timeout, maxBuffer: 16 << 20, env: quiet, stdio: ["ignore", "pipe", "pipe"]});
    return {ok: r.status === 0, status: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") + (r.error ? r.error.message : "")};
  };
}

// The repos to look at: [main checkout path], each once.
export function reposOf(cfg, dir, {home = os.homedir(), env = process.env, git} = {}) {
  const seen = new Map();
  const skipPaths = (cfg.skip || []).map(p => real(expand(p, home)));
  const skipped = main => SKIP_REPOS.includes(path.basename(real(main))) || skipPaths.some(sp => inside(real(main), sp) || inside(real(main) + "-wt", sp));
  const add = p => {
    if (!p || !fs.existsSync(p)) return;
    const r = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], p);
    if (!r.ok) return;
    const common = r.out.trim(), main = path.basename(common) === ".git" ? path.dirname(common) : common;
    if (skipped(main)) return;
    if (!seen.has(real(main))) seen.set(real(main), main);
  };
  const reg = env.LIVE_REPOS_FILE ? path.resolve(env.LIVE_REPOS_FILE) : path.join(dir, "live-repos.json");
  for (const p of Object.keys(readJson(reg).repos || {})) if (path.isAbsolute(p)) add(p);
  for (const p of cfg.repos || []) add(expand(p, home));
  // No roots set: the folders the repos found so far live in (~/dev/<you>, say), so every repo with worktrees
  // beside them is watched too, not only the ones the live merger knows (to-do #1593).
  const roots = (cfg.roots || []).length ? cfg.roots : [...new Set([...seen.values()].map(m => path.dirname(m)))];
  for (const root of roots) {
    const r = expand(root, home);
    let names = []; try { names = fs.readdirSync(r); } catch { continue; }
    for (const n of names.sort()) {
      const wts = path.join(r, n, ".git", "worktrees");
      try { if (fs.readdirSync(wts).length) add(path.join(r, n)); } catch { /* no worktrees, or not a repo */ }
    }
  }
  return [...seen.values()];
}

// Every process's working folder (lsof -d cwd): [{pid, cmd, cwd}], or null when lsof cannot say.
export function processCwds(run, lsof = ["lsof"]) {
  const r = run(lsof, ["-n", "-P", "-d", "cwd", "-Fpcn"], {timeout: 60000});
  if (!r.out.trim()) return null; // lsof exits 1 on a process it cannot read; no output at all is no answer
  const out = []; let cur = null;
  for (const l of r.out.split("\n")) {
    if (l[0] === "p") cur = {pid: +l.slice(1), cmd: ""};
    else if (l[0] === "c" && cur) cur.cmd = l.slice(1);
    else if (l[0] === "n" && cur && l.slice(1).startsWith("/")) out.push({...cur, cwd: l.slice(1)});
  }
  return out;
}

// The worktrees of running agents (the bridge's agents.json): [{path, label}], or null when the file cannot be read.
export function agentWorktrees(dir) {
  const f = path.join(dir, "agents.json");
  if (!fs.existsSync(f)) return [];
  let j; try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; }
  const rows = [...(Array.isArray(j && j.agents) ? j.agents : []), ...(Array.isArray(j && j.young) ? j.young : [])];
  return rows.filter(a => a && LIVE_STATES.has(a.state) && typeof a.worktree === "string" && path.isAbsolute(a.worktree)).map(a => ({path: a.worktree, label: String(a.label || a.id || "agent").slice(0, 60)}));
}

// The forge's word on a branch: {kind: "open"|"merged"|"closed", ref} or null (no forge answered, no request for this
// tip). forge: the repo's memo {tool}: gh first; glab when gh does not know the remote.
export function forgeAsk({run, gh, glab, wt, branch, head, memo}) {
  const tries = memo.tool ? [memo.tool] : ["gh", "glab"];
  for (const tool of tries) {
    if (tool === "none") return null;
    const r = tool === "gh"
      ? run(gh, ["pr", "list", "--head", branch, "--state", "all", "--json", "number,state,headRefOid", "--limit", "30"], {cwd: wt, timeout: 30000})
      : run(glab, ["mr", "list", "--source-branch", branch, "--all", "-F", "json"], {cwd: wt, timeout: 30000});
    if (!r.ok) continue;
    let list; try { list = JSON.parse(r.out || "[]"); } catch { continue; }
    if (!Array.isArray(list)) continue;
    memo.tool = tool;
    const rows = list.map(x => tool === "gh"
      ? {state: String(x.state || "").toLowerCase(), sha: x.headRefOid, ref: "PR #" + x.number}
      : {state: String(x.state || "").toLowerCase().replace(/^opened$/, "open"), sha: x.sha, ref: "MR !" + x.iid});
    const open = rows.find(x => x.state === "open");
    if (open) return {kind: "open", ref: open.ref};
    const merged = rows.find(x => x.state === "merged" && x.sha === head);
    if (merged) return {kind: "merged", ref: merged.ref};
    const closed = rows.find(x => x.state === "closed" && x.sha === head);
    if (closed) return {kind: "closed", ref: closed.ref};
    return null;
  }
  memo.tool = "none";
  return null;
}

// The remote's default branch ref (remotes/<r>/HEAD, else <r>/main, <r>/master), or null.
function defaultRef(git, main, remote) {
  const h = git(["symbolic-ref", "--quiet", "refs/remotes/" + remote + "/HEAD"], main);
  if (h.ok && h.out.trim()) return h.out.trim();
  for (const b of ["main", "master"]) if (git(["rev-parse", "--verify", "--quiet", "refs/remotes/" + remote + "/" + b], main).ok) return "refs/remotes/" + remote + "/" + b;
  return null;
}

// Worker scratch: files our own tools and briefs write into a worktree, and nothing else (to-do #1593). warm-wait's
// <log> and <log>.state.json (and its .tmp), any *.log, and the .branch-<x>.diff a brief asks for. Matched on the file
// name, untracked only: a tracked file with such a name is real work.
export const SCRATCH = [/\.log$/, /\.log\.state\.json(\.tmp)?$/, /^\.branch-[^/]*\.diff$/];
export const isScratch = rel => SCRATCH.some(rx => rx.test(path.basename(rel)));

// `git status --porcelain -z -uall` read: {scratch: [rel paths], other: [rel paths]}.
export function statusSplit(out) {
  const parts = String(out).split("\0"), scratch = [], other = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    const xy = e.slice(0, 2), rel = e.slice(3);
    if (/[RC]/.test(xy[0])) i++; // a rename or copy: the next entry is its old name
    (xy === "??" && isScratch(rel) ? scratch : other).push(rel);
  }
  return {scratch, other};
}

// The last git activity in a worktree (its HEAD and reflog in the repo's admin folder), in ms; 0 when unknown.
function lastActivity(git, wt) {
  const r = git(["rev-parse", "--absolute-git-dir"], wt);
  if (!r.ok) return 0;
  let t = 0;
  for (const f of ["HEAD", "logs/HEAD"]) { try { t = Math.max(t, fs.statSync(path.join(r.out.trim(), f)).mtimeMs); } catch { /* none */ } }
  return t;
}

// One repo: [{repo, path, branch?, action, why, merged?}]. action: removed | would-remove | pruned | skipped.
export function repoPass(main, ctx) {
  const {git, run, gh, glab, dryRun, now, minIdleMs, agents, protectedPaths} = ctx;
  let list; try { list = worktreeList(main); } catch (e) { return [{repo: main, path: main, action: "skipped", why: "git worktree list failed: " + firstLine(e.stderr || e.message)}]; }
  const linked = list.filter(w => !w.main && !w.bare);
  if (!linked.length) return [];
  const rows = [], memo = {};
  const f = git(["fetch", "--all", "--prune", "--quiet"], main, 120000);
  const fetchNote = f.ok ? "" : " (fetch failed: " + firstLine(f.err) + ")";
  let missing = false;
  for (const w of linked) {
    const base = {repo: main, path: w.path, ...(w.branch ? {branch: w.branch} : {})};
    const skip = (why, merged) => rows.push({...base, action: "skipped", why, ...(merged ? {merged} : {})});
    if (!fs.existsSync(w.path)) { missing = true; rows.push({...base, action: dryRun ? "would-remove" : "pruned", why: "its folder is gone (git worktree prune)"}); continue; }
    if (w.locked) { skip("locked" + (typeof w.locked === "string" ? " (" + w.locked + ")" : "")); continue; }
    const detached = w.detached || !w.branch;
    // A detached worktree (an install or build checkout) has no branch to judge: only one in the repo's own <repo>-wt
    // folder, at a commit already on a remote (the log check below), goes (to-do #1593).
    if (detached && !inside(real(w.path), real(main) + "-wt")) { skip("detached HEAD (no branch to judge)"); continue; }
    const head = (git(["rev-parse", "HEAD"], w.path).out || "").trim();
    let merged = null, forge;
    const askForge = () => { if (forge === undefined) forge = forgeAsk({run, gh, glab, wt: w.path, branch: w.branch, head, memo}); return forge; };
    if (detached) merged = "detached at a commit on the remote";
    else {
      const remote = (git(["config", "--get", "branch." + w.branch + ".remote"], main).out || "").trim() || "origin";
      // merged? git first
      const def = defaultRef(git, main, remote);
      if (def && head && git(["merge-base", "--is-ancestor", head, def], main).ok) merged = "in " + def.replace(/^refs\/remotes\//, "");
      if (!merged) {
        const track = (git(["for-each-ref", "--format=%(upstream:track)", "refs/heads/" + w.branch], main).out || "").trim();
        if (track === "[gone]") merged = "its remote branch is gone";
      }
      if (!merged) {
        const fa = askForge();
        if (fa && fa.kind === "open") { skip("open " + fa.ref + fetchNote); continue; }
        if (fa) merged = fa.ref + " " + fa.kind;
      }
      if (!merged) { skip("not merged" + fetchNote); continue; }
    }
    // safe? Ignored files (build folders) never show here and go with the folder; worker scratch is deleted first.
    const st = git(["status", "--porcelain", "-z", "-uall"], w.path);
    if (!st.ok) { skip("git status failed: " + firstLine(st.err), merged); continue; }
    const {scratch, other} = statusSplit(st.out);
    if (other.length) { const n = other.length; skip(`${n} uncommitted or untracked file${n === 1 ? "" : "s"} (${other.slice(0, 3).join(", ")}${n > 3 ? ", ..." : ""})`, merged); continue; }
    const lg = git(["log", "--oneline", "HEAD", "--not", "--remotes"], w.path);
    if (!lg.ok) { skip("git log failed: " + firstLine(lg.err), merged); continue; }
    if (lg.out.trim()) {
      const fa = detached ? null : askForge();
      if (!(fa && fa.kind === "merged")) { const n = lg.out.trim().split("\n").length; skip(`${n} commit${n === 1 ? "" : "s"} on no remote`, merged); continue; }
      merged += " (its head is the merged head)";
    }
    const cwds = ctx.cwds();
    if (cwds == null) { skip("cannot list processes' folders (lsof)", merged); continue; }
    const rw = real(w.path), proc = cwds.find(c => inside(real(c.cwd), rw));
    if (proc) { skip(`a process works in it (${proc.cmd || "pid"} ${proc.pid})`, merged); continue; }
    if (agents == null) { skip("cannot read the bridge's agents", merged); continue; }
    const ag = agents.find(a => inside(real(a.path), rw)); // the agent's folder is this worktree or inside it
    if (ag) { skip(`a running agent's worktree (${ag.label})`, merged); continue; }
    const held = worktreeHeldBy(w.path, protectedPaths);
    if (held) { skip("a hook or launch agent runs from " + held, merged); continue; }
    const t = lastActivity(git, w.path);
    if (minIdleMs > 0 && t && now - t < minIdleMs) { skip(`git activity in the last ${Math.round(minIdleMs / HOUR)} h`, merged); continue; }
    const sn = scratch.length, scratchWords = sn ? `; ${sn} scratch file${sn === 1 ? "" : "s"}` : "";
    if (dryRun) { rows.push({...base, action: "would-remove", why: merged + scratchWords}); continue; }
    // the scratch, one file at a time by its full path (never a folder, never rm -r), then git's own remove
    let gone = 0, left = null;
    for (const rel of scratch) {
      const f = path.join(w.path, rel);
      if (!inside(path.resolve(f), path.resolve(w.path))) { left = rel; break; }
      try { if (fs.lstatSync(f).isDirectory()) { left = rel; break; } fs.unlinkSync(f); gone++; } catch (e) { if (e.code !== "ENOENT") { left = rel; break; } }
    }
    if (left) { skip("could not delete the scratch file " + left, merged); continue; }
    const rm = git(["worktree", "remove", w.path], main, 120000); // never --force
    if (!rm.ok) { skip("git refused to remove it: " + firstLine(rm.err), merged); continue; }
    const why = merged + (sn ? `; ${gone} scratch file${gone === 1 ? "" : "s"} deleted` : "");
    if (detached) { rows.push({...base, action: "removed", why}); continue; }
    if (w.branch === "main" || w.branch === "master") { rows.push({...base, action: "removed", why: why + "; branch kept (the default branch)"}); continue; }
    const br = git(["branch", "-d", w.branch], main); // never -D
    rows.push({...base, action: "removed", why: why + (br.ok ? "; branch deleted" : "; branch kept (git: not fully merged)")});
  }
  if (!dryRun && (missing || rows.some(r => r.action === "removed"))) git(["worktree", "prune"], main);
  return rows;
}

const nameOf = r => path.basename(r.path);
export function noteOf(rows, repos, dryRun) {
  const done = rows.filter(r => r.action === (dryRun ? "would-remove" : "removed") || (!dryRun && r.action === "pruned"));
  const skipped = rows.filter(r => r.action === "skipped");
  const names = done.map(nameOf).join(", ");
  return `${dryRun ? "dry run: would remove" : "removed"} ${done.length}${done.length ? " (" + names + ")" : ""}; skipped ${skipped.length}; ${repos} repo${repos === 1 ? "" : "s"}`;
}
export function reportText(rows, dryRun, home = os.homedir()) {
  const lines = [(dryRun ? "DRY RUN " : "") + "worktree cleanup"];
  for (const r of rows) lines.push(`  ${r.action.padEnd(12)} ${tilde(r.path, home)}${r.branch ? " [" + r.branch + "]" : ""}: ${r.why}`);
  if (!rows.length) lines.push("  no linked worktrees");
  return lines.join("\n");
}

// Merged worktrees kept: since when (state file), and the one row once any is older than stuckDays.
export function stuckRows(rows, st, now, stuckDays, home = os.homedir()) {
  const was = st.stuck || {}, next = {};
  for (const r of rows) if (r.action === "skipped" && r.merged && !/^locked/.test(r.why)) next[r.path] = {since: (was[r.path] && was[r.path].since) || now, why: r.why, ...(r.branch ? {branch: r.branch} : {})};
  const old = Object.entries(next).filter(([, v]) => now - v.since > stuckDays * DAY);
  st.stuck = next;
  if (!old.length) return [];
  const n = old.length;
  const detail = [
    `${n} worktree${n === 1 ? " has" : "s have"} a merged branch but could not be removed safely for over ${stuckDays} days:`,
    "",
    ...old.map(([p, v]) => `  ${tilde(p, home)}${v.branch ? " [" + v.branch + "]" : ""}: ${v.why} (since ${new Date(v.since).toISOString().slice(0, 10)})`),
    "",
    "Steps:",
    "1. Look in each: commit and push what is worth keeping, or throw it away (git -C <path> status).",
    "2. Then the watcher removes it on its next pass (or `git worktree remove <path>` yourself).",
    "This row ticks itself when none is left.",
  ];
  return [{key: "worktrees-stuck", title: `${n} merged worktree${n === 1 ? "" : "s"} stuck for over ${stuckDays} days`, detail: detail.join("\n")}];
}

export function worktreesPass({cfg, dir, env = process.env}, {run = runner(env), now = Date.now(), home = os.homedir(), argv = [], print = s => console.log(s), protectedPaths} = {}) {
  const c = {...DEFAULTS, ...(cfg || {})};
  const flag = k => { const out = []; argv.forEach((a, i) => { if (a === k && argv[i + 1]) out.push(argv[i + 1]); }); return out; };
  if (argv.includes("--dry-run")) c.dryRun = true;
  if (flag("--root").length) c.roots = [...c.roots, ...flag("--root")];
  if (flag("--repo").length) c.repos = [...c.repos, ...flag("--repo")];
  const git = (args, cwd, timeout) => run(["git"], ["-C", cwd, ...args], {timeout});
  let cwdsMemo; // lsof runs once a pass, and only when a worktree gets that far
  const ctx = {git, run, gh: words(env.WATCH_WT_GH || "gh"), glab: words(env.WATCH_WT_GLAB || "glab"), dryRun: !!c.dryRun, now, minIdleMs: (+c.minIdleHours || 0) * HOUR,
    cwds: () => (cwdsMemo === undefined ? (cwdsMemo = processCwds(run, words(env.WATCH_WT_LSOF || "lsof"))) : cwdsMemo), agents: agentWorktrees(dir),
    protectedPaths: protectedPaths || worktreeProtected({configDir: env.CLAUDE_CONFIG_DIR, home})};
  const repos = reposOf(c, dir, {home, env, git: (args, cwd) => git(args, cwd)});
  const rows = repos.flatMap(r => repoPass(r, ctx));
  print(reportText(rows, ctx.dryRun, home));
  const sf = path.join(dir, STATE_FILE), st = readJson(sf);
  const out = stuckRows(rows, st, now, c.stuckDays, home);
  st.last = {at: now, dryRun: ctx.dryRun, rows: rows.slice(0, 200)};
  try { writeJson(sf, st); } catch { /* read-only: the stuck clock starts again next time */ }
  return {rows: out, note: noteOf(rows, repos.length, ctx.dryRun), summary: passSummary(rows, repos.length, ctx.dryRun, home)};
}

// The pass's words and what it removed, for the watcher's card (to-do #710; tools/watcher-pass.mjs prints them).
export function passSummary(rows, repos, dryRun, home = os.homedir()) {
  const done = rows.filter(r => r.action === (dryRun ? "would-remove" : "removed"));
  return {checked: `${rows.length} worktree${rows.length === 1 ? "" : "s"} in ${repos} repo${repos === 1 ? "" : "s"}`,
    actions: done.map(r => ({did: dryRun ? "would remove" : "removed", text: tilde(r.path, home) + (r.branch ? " [" + r.branch + "]" : "")}))};
}

watcherMain(import.meta, "worktrees", ctx => worktreesPass(ctx, {argv: process.argv.slice(2)}));
