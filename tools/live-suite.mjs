// tools/live-suite.mjs — the full suite after `tools/live.sh <repo> --try --suite` (to-do #545; no longer the default, #2770). A branch that passed only the fast
// tier is in live as "trying"; this runs the whole suite on its head, queued (one suite at a time per repo: the suite lock
// <git common dir>/live/suite.lock, the same lock code as the live lock), under nice -n 15:
//   node tools/live-suite.mjs <repo> <branch> <sha> [--bridge <path to bridge.mjs>]
// --try --suite starts it detached; tools/live-merge.mjs starts it again for a trying record whose runner died (a reboot).
//   - the record is gone or no longer "trying" at <sha>: nothing to do;
//   - the head already has the whole-suite stamp: promote;
//   - else a detached worktree at <sha> (in $TMPDIR), tools/test-clean-home.sh there (it stamps
//     the commit on a pass), the worktree removed after. Output: <git common dir>/live/suite-logs/<branch>-<sha>.log.
// Pass: the record becomes "passed" (as --passed would make it); live-merge may merge it once GitHub's checks pass.
// Fail, and the Mac went to sleep during the run (to-do #2153, tools/mac-sleep.mjs): the suite runs once more, at once; the
// first output is kept as <log>-slept.log. Once per commit: written down in reds.json before the rerun.
// Fail otherwise: the record is dropped (with a mark that keeps the merge queue off it, tools/live-hold.mjs), live
// rebuilt without it (tools/live.mjs --build), and one for-claude to-do names the failing tests and the log.
// GitHub's checks failing is live-merge's job (it drops a trying record like a passed one).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {readRecords, writeRecords, withLiveLock, liveDrop, liveBuild, testedStamp, liveFile, STAMPER} from "./live.mjs";
import {failingTests, NICE} from "./live-fast.mjs";
import {redOf, patchRed, markOut} from "./live-reds.mjs";
import {sleptBetween} from "./mac-sleep.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SUITE_WAIT_MS = 6 * 60 * 60 * 1000; // a queued suite waits this long for the one ahead of it
const liveDir = repo => path.dirname(liveFile(repo));
export const suiteLockFile = repo => path.join(liveDir(repo), "suite.lock");
export const suiteLog = (repo, branch, sha) => path.join(liveDir(repo), "suite-logs", `${branch.replace(/[^A-Za-z0-9._-]/g, "_")}-${sha.slice(0, 12)}.log`);
const run = (cmd, args, cwd, opts = {}) => {
  const r = spawnSync(cmd, args, {cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...opts});
  return {ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
};
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

const isTrying = (repo, branch, sha) => { const r = readRecords(repo)[branch]; return !!r && r.state === "trying" && r.sha === sha; };
function update(repo, branch, sha, fn) {
  return withLiveLock(repo, "suite " + branch, () => {
    const all = readRecords(repo);
    const r = all[branch];
    if (!r || r.sha !== sha || r.state !== "trying") return false;
    fn(r, all);
    writeRecords(repo, all);
    return true;
  });
}
// trying -> passed (the record then looks as --passed made it)
export function promote(repo, branch, sha, now = new Date()) {
  return update(repo, branch, sha, r => { delete r.state; delete r.suitePid; delete r.suiteAt; r.passedAt = now.toISOString(); });
}

// The default test run: a detached worktree at sha, the whole suite there, the worktree removed. {ok, out}
function wholeSuite(repo, sha, logFile) {
  const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rh-live-suite-")), sha.slice(0, 12));
  const add = run("git", ["-C", repo, "worktree", "add", "-q", "--detach", wt, sha]);
  if (!add.ok) return {ok: false, out: "git worktree add failed: " + add.err};
  try {
    const fd = fs.openSync(logFile, "a");
    const r = spawnSync(NICE[0], [...NICE.slice(1), "sh", STAMPER], {cwd: wt, stdio: ["ignore", fd, fd]});
    fs.closeSync(fd);
    return {ok: r.status === 0, out: fs.readFileSync(logFile, "utf8")};
  } finally {
    run("git", ["-C", repo, "worktree", "remove", "--force", wt]);
    fs.rmSync(path.dirname(wt), {recursive: true, force: true});
  }
}

// One run, start to end. runSuite(repo, sha, logFile) -> {ok, out} replaces the whole suite (the tests); build(repo)
// replaces the live rebuild. Answers "gone", "passed" or "failed".
export function runSuite(repo, branch, sha, {bridge = path.join(HERE, "bridge.mjs"), log = () => {}, now = () => new Date(), runSuite: suite = wholeSuite, build = r => liveBuild(r, {log}), waitMs = SUITE_WAIT_MS} = {}) {
  const cli = (...args) => { const r = run(process.execPath, [bridge, ...args]); if (!r.ok) log(`bridge ${args[0]} failed: ${r.err || r.out}`); return r.ok; };
  return withLiveLock(repo, "suite " + branch, () => {
    if (!isTrying(repo, branch, sha)) { log(`${branch}: no longer trying at ${sha.slice(0, 9)}; nothing to run`); return "gone"; }
    update(repo, branch, sha, r => { r.suitePid = process.pid; r.suiteAt = now().toISOString(); });
    if (testedStamp(repo, sha)) { promote(repo, branch, sha, now()); log(`${branch}: ${sha.slice(0, 9)} already has a whole-suite pass; passed`); return "passed"; }
    const logFile = suiteLog(repo, branch, sha);
    const once = () => {
      fs.mkdirSync(path.dirname(logFile), {recursive: true});
      fs.writeFileSync(logFile, `full suite for ${branch} at ${sha} (${now().toISOString()})\n`);
      log(`${branch}: the full suite on ${sha.slice(0, 9)} (log: ${logFile})`);
      const from = new Date(), r = suite(repo, sha, logFile);
      return {...r, from, to: new Date()};
    };
    let r = once();
    const slept = !r.ok && !(redOf(repo, branch, sha) || {}).sleepRerun && isTrying(repo, branch, sha) ? sleptBetween(r.from, r.to) : null;
    const sleptLog = logFile.replace(/\.log$/, "-slept.log");
    if (slept) {
      patchRed(repo, branch, sha, {sleepRerun: {at: now().getTime(), slept: slept.toISOString()}}, now().getTime());
      fs.renameSync(logFile, sleptLog);
      log(`${branch}: the full suite failed on ${sha.slice(0, 9)}, but the Mac went to sleep during it (${slept.toISOString()}); running it once more (the first output: ${sleptLog})`);
      r = once();
    }
    if (r.ok && testedStamp(repo, sha)) {
      if (promote(repo, branch, sha, now())) { log(`${branch}: the full suite passed on ${sha.slice(0, 9)}; trying -> passed`); return "passed"; }
      log(`${branch}: the full suite passed, but the record moved on meanwhile`); return "gone";
    }
    const failed = failingTests(r.out);
    if (!isTrying(repo, branch, sha)) { log(`${branch}: the full suite failed, but the record moved on meanwhile`); return "gone"; }
    markOut(repo, branch, sha, `its full suite failed at ${sha.slice(0, 9)}`, now().getTime());
    liveDrop(repo, branch);
    log(`${branch}: the full suite FAILED on ${sha.slice(0, 9)} (${failed.join(", ") || "see the log"}); dropped from live`);
    try { build(repo); } catch (e) { log(`live --build after the drop failed: ${e.message}`); }
    const what = failed.length ? failed.join("; ") : r.ok ? "passed, but no whole-suite stamp (a tracked file changed during the run)" : "see the log";
    cli("--todo-add", `${branch} failed the full suite after --try: ${what}`, "--kind", "for-claude",
      "--why", `${branch} went into live at ${sha.slice(0, 9)} on the fast tier (tools/live.sh --try); the full suite then failed, so it is out of live and live was rebuilt.${slept ? ` It ran twice: the Mac slept during the first run (output: ${sleptLog}).` : ""} Whole output: ${logFile}`,
      "--step", `Fix the failing tests on ${branch}, push, then tools/live.sh <repo> --try ${branch} <new sha> again`,
      "--done-when", `${branch} is back in live, or its PR is closed`);
    return "failed";
  }, {file: suiteLockFile(repo), waitMs, log: s => log(`${branch}: ${s}`)});
}

// Start a runner detached (its output to the suite log folder); records its pid so live-merge can tell a live one.
export function spawnSuite(repo, branch, sha, {bridge, nodeBin = process.execPath} = {}) {
  const logFile = path.join(liveDir(repo), "suite-logs", "runner.log");
  fs.mkdirSync(path.dirname(logFile), {recursive: true});
  const fd = fs.openSync(logFile, "a");
  const child = spawn(nodeBin, [path.join(HERE, "live-suite.mjs"), repo, branch, sha, ...(bridge ? ["--bridge", bridge] : [])], {detached: true, stdio: ["ignore", fd, fd]});
  child.unref();
  fs.closeSync(fd);
  update(repo, branch, sha, r => { r.suitePid = child.pid; });
  return child.pid;
}
// A trying record with no runner alive (and none queued): start one. For tools/live-merge.mjs each pass.
export function suiteNeeded(rec) {
  return rec.state === "trying" && !(Number.isInteger(rec.suitePid) && alive(rec.suitePid));
}

export function main(argv) {
  const i = argv.indexOf("--bridge");
  const bridge = i < 0 ? undefined : path.resolve(argv[i + 1]);
  const [repo, branch, sha] = argv.filter((a, k) => !a.startsWith("--") && !(k > 0 && argv[k - 1] === "--bridge"));
  if (!repo || !branch || !sha) { console.error("usage: live-suite.mjs <repo> <branch> <sha> [--bridge <path to bridge.mjs>]"); return 2; }
  try {
    const r = runSuite(path.resolve(repo), branch, sha, {bridge, log: s => console.log(new Date().toISOString() + " " + s)});
    return r === "failed" ? 1 : 0;
  } catch (e) { console.error(new Date().toISOString() + " live-suite: " + e.message); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
