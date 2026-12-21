// tools/live-reds.mjs: what live-merge knows about commits whose checks went red (to-dos #2094, #2088), so one random red
// check never takes a change out of `live`, and a change pulled for a real one comes back by itself when it turns green.
// <git common dir>/live/reds.json, written under the live lock: {"commits": {"<branch>@<sha>": entry}}
//   entry: {branch, sha, pr, at, rerun?: <tools/rerun-once.mjs's mark>, pulledAt?, checks?, why?, rec?: <its passed.json
//           record, to put back>, todoAt?, todo?: <its to-do's id>, closeTodo?: <a to-do still to tick>, closeTries?}
//   and for a branch dropped here: outAt?, outWhy? (its full suite failed, or --drop by hand: tools/live-hold.mjs keeps the
//           merge queue off it until it is recorded again), sleepRerun?: {at, slept} (tools/live-suite.mjs's one rerun)
// pulledAt set: out of live and watched. An entry outlives the record (and a new --try of the same commit), so a commit
// gets one rerun, ever.
import fs from "node:fs";
import path from "node:path";
import {liveFile, readRecords, writeRecords, writeAtomic, withLiveLock} from "./live.mjs";

export const WATCH_MS = 30 * 24 * 3600 * 1000, KEEP_MS = 60 * 24 * 3600 * 1000;
export const CLOSE_TRIES = 5; // a to-do someone deleted cannot be ticked: stop asking
export const redsFile = repo => path.join(path.dirname(liveFile(repo)), "reds.json");
const keyOf = (branch, sha) => `${branch}@${sha}`;

export function readReds(repo) {
  try { const j = JSON.parse(fs.readFileSync(redsFile(repo), "utf8")); return j && j.commits && typeof j.commits === "object" ? j.commits : {}; } catch { return {}; }
}
export const redOf = (repo, branch, sha) => readReds(repo)[keyOf(branch, sha)] || null;
export const pulledReds = repo => Object.values(readReds(repo)).filter(e => e && e.pulledAt);
// Change one commit's entry (made when it is new); a key set to undefined is removed.
export function patchRed(repo, branch, sha, patch, now = Date.now()) {
  return withLiveLock(repo, "red " + branch, () => {
    const all = readReds(repo), k = keyOf(branch, sha);
    all[k] = {branch, sha, at: now, ...all[k], ...patch};
    for (const [x, e] of Object.entries(all)) if (!e || (!e.pulledAt && now - e.at > KEEP_MS)) delete all[x];
    writeAtomic(redsFile(repo), JSON.stringify({commits: all}, null, 2) + "\n");
    return readReds(repo)[k];
  });
}
// The record goes back as it was, less what belonged to the time before (its suite runner, its no-runner reruns). False
// when the branch has a record again: somebody recorded it by hand.
export function restoreRecord(repo, e) {
  return withLiveLock(repo, "back " + e.branch, () => {
    const all = readRecords(repo);
    if (all[e.branch]) return false;
    const rec = {...e.rec, sha: e.sha};
    for (const k of ["branch", "suitePid", "suiteAt", "retries", "retriedAt", "retryTodoAt"]) delete rec[k];
    all[e.branch] = rec;
    writeRecords(repo, all);
    return true;
  });
}
export const BY_HAND = "by hand (tools/live.sh --drop)";
// The branch was dropped at sha: written before the record goes, so nothing merges it in between.
export const markOut = (repo, branch, sha, why, now = Date.now()) => patchRed(repo, branch, sha, {outAt: now, outWhy: why}, now);
// Recorded again (--try, --passed): it is live's once more, at whatever head.
export function clearOut(repo, branch) {
  for (const e of Object.values(readReds(repo))) if (e.branch === branch && e.outAt) patchRed(repo, branch, e.sha, {outAt: undefined, outWhy: undefined});
}
// Why a branch with no record is out of live, or "" when live did not drop it.
export function outOf(repo, branch) {
  const e = Object.values(readReds(repo)).filter(x => x.branch === branch && (x.outAt || x.pulledAt)).sort((a, b) => (b.outAt || b.pulledAt) - (a.outAt || a.pulledAt))[0];
  return !e ? "" : e.outAt ? e.outWhy : "its checks failed on GitHub";
}
// tools/live.sh --drop by hand: the branch is not to come back by itself.
export function forgetPulled(repo, branch) {
  let had = false;
  for (const e of pulledReds(repo)) if (e.branch === branch) { patchRed(repo, branch, e.sha, {pulledAt: undefined, rec: undefined, outAt: Date.now(), outWhy: BY_HAND}); had = true; }
  return had;
}
