// tools/live-catchup.mjs — the auto catch-up (to-do #563; docs/setup.md "The live branch").
// Every squash-merge to main makes the branches still in `live` that carried the merged branch's commits (a stacked
// branch) conflict with it: `tools/live.sh --build` skips them, and finished work silently left the home bridge until
// someone merged origin/main into the branch by hand. Now a --build that skips a branch for a conflict (the worker's own
// --build, or live-merge's after it merged a PR) starts this in the background, once per head:
//   node tools/live-catchup.mjs <repo> <branch>... [--skipped <json>] [--bridge <path to bridge.mjs>]
// For each branch, in a throwaway worktree, never the worker's:
//   - its PR closed or merged, or its head no longer the recorded sha: nothing (the next --build or the worker sees to it);
//   - it already has origin/main, or merges with it cleanly: the conflict is with another branch in live, a real one:
//     one for-claude to-do naming the branch, the files and the PR;
//   - else merge origin/main into it (a merge commit on top of its head; never a rebase), settling only what is
//     mechanical: the changelog (both sides' lines), the generated files (rebuilt from the merged sources: the board
//     build and its stamp, the vendored copies) and add-only conflicts (both sides only added lines at the same place,
//     tools/live-regen.mjs addOnlyMerge). Any other conflicted file is a real conflict: one for-claude to-do
//     (bridge.mjs --todo-add, --detail naming the branch, the files and the PR), nothing pushed;
//   - the fast tier (tools/live-fast.mjs) on the merge; it fails: one to-do, nothing pushed;
//   - push it (a fast-forward of the branch: never --force) and re-land it with --try (the record keeps the worker's
//     worktree and step; the full suite then runs behind, as for any --try). Then live is rebuilt.
// Rate limits: one try per head and branch that ended in a result (landed, a to-do), so the same sha is never tried in a
// loop; a try that failed for no reason of the code (a fetch, a refused push) again after RETRY_WAIT_MS, at most
// MAX_TRIES times for one head; at most MAX_PER_HOUR new heads per repo an hour (a retry at the same head is not one,
// nor held by it); one run at a time per repo
// (<git common dir>/live/catchup.lock). State: <git common dir>/live/catchup.json. LIVE_AUTO_CATCHUP=0 turns it off.
import fs from "node:fs";
import path from "node:path";
import {spawn, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {liveFile, readRecords, writeAtomic, liveBuild, liveTry, prOf, fastStamp} from "./live.mjs";
import {resolveMerge, settledNote, tempWorktree, mergeConfig, prepare, checkoutOf} from "./live-regen.mjs";
import {fastTier} from "./live-fast.mjs";
import {acquireLock} from "./file-lock.mjs";

export const RETRY_WAIT_MS = 30 * 60 * 1000;
export const MAX_TRIES = 3;
export const MAX_PER_HOUR = 6;
export const LOCK_WAIT_MS = 60 * 60 * 1000;
// a try that ended in one of these is never made again at that head
export const FINAL = ["landed", "conflict", "conflict-live", "fast-failed"];
const HERE = path.dirname(fileURLToPath(import.meta.url));

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, {cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024});
  return {ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
};
const git = (repo, ...args) => run("git", ["-C", repo, ...args]);
const must = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.err || r.out || "exit " + r.status}`); return r.out; };
const short = s => String(s || "").slice(0, 9);

const liveDir = repo => path.dirname(liveFile(repo));
export const stateFile = repo => path.join(liveDir(repo), "catchup.json");
export const lockFile = repo => path.join(liveDir(repo), "catchup.lock");
export const runnerLog = repo => path.join(liveDir(repo), "catchup-logs", "runner.log");
export function readState(repo) {
  try { const j = JSON.parse(fs.readFileSync(stateFile(repo), "utf8")); return {branches: j.branches || {}, runs: Array.isArray(j.runs) ? j.runs : []}; } catch { return {branches: {}, runs: []}; }
}
// One try of `branch` at head `sha` ended in `result`: counted for that head, and for the hourly limit when it was the
// first try at that head.
export function markTry(repo, branch, sha, result, extra = {}, now = new Date()) {
  const st = readState(repo);
  const e = st.branches[branch] && st.branches[branch].sha === sha ? st.branches[branch] : {sha, tries: 0};
  st.branches[branch] = {...e, ...extra, sha, tries: e.tries + 1, at: now.toISOString(), result};
  // the hourly limit counts heads, not retries: a retry at an unchanged head is bounded by MAX_TRIES and RETRY_WAIT_MS
  if (e.tries === 0) st.runs = [...st.runs, now.toISOString()].slice(-50);
  writeAtomic(stateFile(repo), JSON.stringify(st, null, 2) + "\n");
  return st.branches[branch];
}
// Whether `branch` at head `sha` may be tried now: {ok} or {ok: false, why}. Pure.
export function due(st, branch, sha, now = new Date()) {
  const e = st.branches[branch];
  if (e && e.sha === sha) {
    if (FINAL.includes(e.result)) return {ok: false, why: `already ${e.result} at ${short(sha)} (${e.at}); a head is tried once`};
    if (e.tries >= MAX_TRIES) return {ok: false, why: `tried ${e.tries} times at ${short(sha)}; not again until the head moves`};
    if (now - new Date(e.at) < RETRY_WAIT_MS) return {ok: false, why: `tried at ${e.at} (${e.result}); again ${RETRY_WAIT_MS / 60000} minutes after that`};
    return {ok: true};   // a retry at the same head: not held by, nor counted in, the hourly limit
  }
  const hour = st.runs.filter(t => now - new Date(t) < 60 * 60 * 1000).length;
  if (hour >= MAX_PER_HOUR) return {ok: false, why: `${hour} catch-ups in the last hour already (at most ${MAX_PER_HOUR})`};
  return {ok: true};
}

// The fast tier on `commit` in a throwaway worktree that borrows the repo checkout's caches (board/node_modules...).
function fastOn(repo, commit, log) {
  const wt = tempWorktree(repo, commit);
  try {
    const cfg = mergeConfig(repo, commit, commit), home = checkoutOf(repo);
    for (const s of cfg.generated || []) prepare(s, wt.dir, home);
    return fastTier(wt.dir, {log});
  } finally { wt.remove(); }
}

// Catch up one branch skipped by --build (see the top). skip: the --build skip ({files, pr}) when known. Returns
// {state: "gone"|"moved"|"landed"|"conflict"|"conflict-live"|"fast-failed"|"failed", ...}.
export function autoCatchUp(repo, branch, {skip = {}, bridge = path.join(HERE, "bridge.mjs"), log = () => {}, now = new Date(),
  base = "origin/main", fast = (dir, c) => fastOn(dir, c, log), land = (r, b, c, rec) => liveTry(r, b, c, {worktree: rec.worktree, step: rec.step, log})} = {}) {
  const say = s => log(`${branch}: ${s}`);
  const rec = readRecords(repo)[branch];
  if (!rec) return {state: "gone", why: "no longer recorded"};
  const sha = rec.sha;
  const pr = prOf(repo, branch);
  if (pr.error) return {state: "gone", why: "no open PR (" + pr.error + ")"};
  if (pr.state !== "OPEN") return {state: "gone", why: `PR #${pr.number} ${String(pr.state).toLowerCase()}`};
  if (pr.headRefOid !== sha) return {state: "moved", why: `PR #${pr.number} head is ${short(pr.headRefOid)}, the record ${short(sha)}`};
  const head = git(repo, "rev-parse", "--verify", `refs/remotes/origin/${branch}^{commit}`).out;
  if (head !== sha) return {state: "moved", why: `origin/${branch} is ${short(head) || "missing"}, the record ${short(sha)}`};
  const main = must(git(repo, "rev-parse", "--verify", base + "^{commit}"), "no " + base);
  const cli = (...args) => { const r = run(process.execPath, [bridge, ...args]); if (!r.ok) say(`bridge ${args[0]} failed: ${r.err || r.out}`); return r.ok; };
  const todo = (result, why, files) => {
    const detail = [`Branch: ${branch} (head ${sha})`, `PR: #${pr.number}`, `Files: ${files.join(", ")}`, `origin/main: ${main}`, "",
      why, "", "Nothing was pushed; the branch is out of live until it is fixed. To fix it:",
      `  git -C <worktree of ${branch}> merge origin/main   # resolve ${files.join(", ")}; npm run build in board/ if the board changed`,
      `  push (no force), then tools/live.sh <repo> --try ${branch} <new sha> --worktree <worktree>, then --build`].join("\n");
    // the bridge takes --detail or --why/--step/--done-when, not both: the detail carries all of it
    const added = cli("--todo-add", `${branch} (PR #${pr.number}) is out of live: ${result === "fast-failed" ? "its catch-up with main fails the fast tier" : "it conflicts with " + (result === "conflict-live" ? "another branch in live" : "main")}`.slice(0, 300),
      "--kind", "for-claude", "--detail", detail + `\n\nDone when: ${branch} is back in live, or PR #${pr.number} is closed.`);
    // no to-do made: not a result yet, so the head is tried again later (RETRY_WAIT_MS, MAX_TRIES) instead of dropping silently
    if (!added) { markTry(repo, branch, sha, "failed", {files, why: "the to-do could not be added"}, now); say(`${result}: ${files.join(", ")}; nothing pushed; the to-do could not be added: tried again later`); return {state: "failed", why: "to-do not added", files, pr: pr.number}; }
    markTry(repo, branch, sha, result, {files}, now);
    say(`${result}: ${files.join(", ")}; to-do added; nothing pushed`);
    return {state: result, files, pr: pr.number};
  };
  const m = git(repo, "merge-tree", "--write-tree", "--name-only", "--no-messages", head, main);
  if (git(repo, "merge-base", "--is-ancestor", main, head).ok || m.ok) {
    const files = skip.files && skip.files.length ? skip.files : ["(unknown: run tools/live.sh --build to see)"];
    return todo("conflict-live", `${branch} already merges cleanly with origin/main, so its conflict in live (${files.join(", ")}) is with another branch recorded there, not with main: nothing mechanical to catch up.`, files);
  }
  const files = m.out.split("\n").slice(1).filter(Boolean);
  if (!files.length) { markTry(repo, branch, sha, "failed", {why: "merge-tree failed"}, now); return {state: "failed", why: "merge-tree failed: " + (m.err || "exit " + m.status)}; }
  say(`merging origin/main (${short(main)}) into ${short(head)}: ${files.join(", ")} conflict`);
  const r = resolveMerge(repo, head, main, files, {log: say, addOnly: true});
  if (r.conflicts) return todo("conflict", `Merging origin/main into ${branch} conflicts in ${r.conflicts.join(", ")}, which are not the changelog, a generated file, or lines both sides only added: a real code conflict, never settled by a tool. Usually a squash-merge to main of a branch this one was stacked on, then more work on either side.`, r.conflicts);
  if (r.error) { markTry(repo, branch, sha, "failed", {why: r.error}, now); say(`could not settle the merge (${r.error}); tried again later`); return {state: "failed", why: r.error}; }
  const note = settledNote(r);
  const commit = must(git(repo, "commit-tree", r.tree, "-p", head, "-p", main, "-m", `Merge ${base} into ${branch}\n\n${note || "no conflict left"} (tools/live-catchup.mjs, to-do #563).`), "commit-tree");
  if (!fastStamp(repo, commit)) {
    say(`the fast tier on ${short(commit)}`);
    let t;
    try { t = fast(repo, commit); } catch (e) { t = {ok: false, why: e.message}; }
    if (!t.ok) return todo("fast-failed", `Merged with origin/main (${short(commit)}, settled: ${note}), the fast tier fails: ${t.why}`, files);
  }
  const p = git(repo, "push", "-q", "origin", `${commit}:refs/heads/${branch}`);   // a fast-forward of the branch: never --force
  if (!p.ok) { const why = "push refused: " + (p.err || p.out).split("\n")[0]; markTry(repo, branch, sha, "failed", {why}, now); say(why + "; tried again later"); return {state: "failed", why}; }
  git(repo, "update-ref", `refs/remotes/origin/${branch}`, commit);
  let landed;
  try { landed = land(repo, branch, commit, rec); } catch (e) {
    markTry(repo, branch, sha, "failed", {why: "--try: " + e.message, pushed: commit}, now);
    return {state: "failed", why: `pushed ${short(commit)}, but --try failed: ${e.message}`, commit};
  }
  markTry(repo, branch, sha, "landed", {commit, note}, now);
  say(`caught up: pushed ${short(commit)} (${note}), ${landed && landed.rec && landed.rec.state === "trying" ? "--try: in live, the full suite runs behind" : "recorded for live"}`);
  return {state: "landed", commit, note, pr: pr.number};
}

// GitHub learns the new head a moment after the push; --build skips a branch whose PR head is not the record's.
function waitForHeads(repo, landed, {tries = 12, sleepMs = 5000, log}) {
  for (let i = 0; i < tries; i++) {
    const behind = landed.filter(x => prOf(repo, x.branch).headRefOid !== x.commit);
    if (!behind.length) return true;
    if (i === tries - 1) { log(`GitHub does not show the new head of ${behind.map(x => x.branch).join(", ")} yet; the next --build will merge it`); return false; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sleepMs);
  }
  return true;
}

// The run: every branch given (and any the rebuild after a landing skips for a conflict, once), one lock per repo.
// skipped: [{branch, files?, pr?}]. Returns the results, one per branch tried or not.
export function autoCatchUpAll(repo, skipped, {log = () => {}, now = () => new Date(), fetch = true, build = r => liveBuild(r, {fetch, log}), wait = landed => waitForHeads(repo, landed, {log}), ...opts} = {}) {
  const release = acquireLock(lockFile(repo), "catch-up " + skipped.map(x => x.branch).join(" "), {waitMs: Number(process.env.LIVE_CATCHUP_LOCK_WAIT_MS) || LOCK_WAIT_MS, log, name: "catch-up lock"});
  try {
    if (fetch) must(git(repo, "fetch", "-q", "origin"), "git fetch origin");
    const results = [], seen = new Set();
    let list = skipped;
    for (let round = 0; round < 2 && list.length; round++) {
      const landed = [];
      for (const x of list) {
        seen.add(x.branch);
        const rec = readRecords(repo)[x.branch];
        if (!rec) { results.push({branch: x.branch, state: "gone"}); continue; }
        const d = due(readState(repo), x.branch, rec.sha, now());
        if (!d.ok) { log(`${x.branch}: not caught up: ${d.why}`); results.push({branch: x.branch, state: "not-due", why: d.why}); continue; }
        let r;
        try { r = autoCatchUp(repo, x.branch, {...opts, skip: x, log, now: now()}); } catch (e) { markTry(repo, x.branch, rec.sha, "failed", {why: e.message}, now()); r = {state: "failed", why: e.message}; }
        if (r.state === "gone" || r.state === "moved") log(`${x.branch}: nothing to catch up: ${r.why}`);
        results.push({branch: x.branch, ...r});
        if (r.state === "landed") landed.push({branch: x.branch, commit: r.commit});
      }
      if (!landed.length) break;
      wait(landed);
      const b = build(repo);
      list = (b && b.skipped || []).filter(s => s.files && !seen.has(s.branch));
    }
    return results;
  } finally { release(); }
}

// For tools/live.sh --build and live-merge (liveBuild's onConflict): start a detached run for the skipped branches that
// are due (see due), its output appended to <git common dir>/live/catchup-logs/runner.log. Returns {pid?, branches, not}.
export function spawnAutoCatchUp(repo, skipped, {log = () => {}, bridge, env = process.env, nodeBin = process.execPath, now = new Date()} = {}) {
  if (env.LIVE_AUTO_CATCHUP === "0") return {branches: [], not: skipped.map(x => ({branch: x.branch, why: "LIVE_AUTO_CATCHUP=0"}))};
  const st = readState(repo), recs = readRecords(repo), go = [], not = [];
  for (const x of skipped) {
    const rec = recs[x.branch];
    const d = rec ? due(st, x.branch, rec.sha, now) : {ok: false, why: "no longer recorded"};
    if (d.ok) go.push({branch: x.branch, files: x.files, pr: x.pr}); else { not.push({branch: x.branch, why: d.why}); log(`${x.branch}: not caught up again: ${d.why}`); }
  }
  if (!go.length) return {branches: [], not};
  const file = runnerLog(repo);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const fd = fs.openSync(file, "a");
  const child = spawn(nodeBin, [path.join(HERE, "live-catchup.mjs"), repo, ...go.map(x => x.branch), "--skipped", JSON.stringify(go), ...(bridge ? ["--bridge", bridge] : [])], {detached: true, stdio: ["ignore", fd, fd], env});
  child.unref();
  fs.closeSync(fd);
  log(`catching up ${go.map(x => x.branch).join(", ")} with origin/main in the background (pid ${child.pid}; log: ${file})`);
  return {pid: child.pid, branches: go.map(x => x.branch), not};
}

const USAGE = "usage: live-catchup.mjs <repo> <branch>... [--skipped <json>] [--bridge <path to bridge.mjs>]";
export function main(argv) {
  const opt = k => { const i = argv.indexOf(k); return i < 0 ? undefined : argv[i + 1]; };
  const pos = argv.filter((a, i) => !a.startsWith("--") && !(i > 0 && /^--(skipped|bridge)$/.test(argv[i - 1])));
  const [repoArg, ...branches] = pos;
  if (!repoArg || !branches.length) { console.error(USAGE); return 2; }
  let known = [];
  try { known = opt("--skipped") ? JSON.parse(opt("--skipped")) : []; } catch { /* the files are only for a to-do */ }
  const list = branches.map(b => ({branch: b, ...(known.find(k => k && k.branch === b) || {})}));
  const log = s => console.log(new Date().toISOString() + " " + s);
  try {
    const rs = autoCatchUpAll(path.resolve(repoArg), list, {log, ...(opt("--bridge") ? {bridge: path.resolve(opt("--bridge"))} : {})});
    for (const r of rs) log(`${r.branch}: ${r.state}${r.commit ? " " + short(r.commit) : ""}${r.why ? ": " + r.why : ""}`);
    return rs.some(r => r.state === "failed") ? 1 : 0;
  } catch (e) { log("live-catchup: " + e.message); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
