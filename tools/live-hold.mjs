// tools/live-hold.mjs: may something other than live-merge merge this branch (to-do #2155)? PR #450 was green on GitHub and
// in the merge queue, which merged it 90 s after its full suite here had failed and dropped it from `live`. The queue
// (tools/merge-queue.mjs) now asks this right before it merges.
import {spawnSync} from "node:child_process";
import {registryFile, registeredRepos, readRecords} from "./live.mjs";
import {outOf} from "./live-reds.mjs";

// "owner/repo" (lower case) of a checkout's GitHub origin, or "".
export function originRepo(dir) {
  const u = spawnSync("git", ["-C", dir, "remote", "get-url", "origin"], {encoding: "utf8"});
  const m = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(String(u.stdout || "").trim());
  return m ? m[1].toLowerCase() : "";
}

// Why the branch must not be merged at `sha`, or "": its full suite passed here at that head, or the repo does not use live
// (no checkout of it in the live registry). A dropped branch is held at any head until it is recorded again: a newer one
// has not been tested here. In a repo that uses live, a branch live never had waits for its pass too (to-do #2161:
// `--merge-signoff` queues a PR before any record exists, and GitHub's checks alone merged it).
export function liveHold({repo, branch, sha, worktree}, file = registryFile()) {
  let usesLive = "";
  for (const dir of registeredRepos(file)) {
    if (originRepo(dir) !== String(repo).toLowerCase()) continue;
    const rec = readRecords(dir)[branch];
    if (rec && rec.state === "trying") return "in live as trying: its full suite has not passed here yet";
    if (rec && rec.sha !== sha) return `live tested ${rec.sha.slice(0, 9)}, not the head: record the head with tools/live.sh --try`;
    if (rec) return "";
    const why = outOf(dir, branch);
    if (why) return `dropped from live: ${why}; record it again with tools/live.sh --try`;
    usesLive = usesLive || dir;
  }
  return usesLive ? `no pass in live at ${String(sha).slice(0, 9)}: record it with tools/live.sh ${usesLive} --try ${branch} ${String(sha).slice(0, 9)} --worktree ${worktree || "<its worktree>"}` : "";
}
