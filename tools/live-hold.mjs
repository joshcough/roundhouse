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

// Why the branch must not be merged at `sha`, or "" (its full suite passed at that head, or live never had the branch).
// A dropped branch is held at any head until it is recorded again: a newer one has not been tested here.
export function liveHold({repo, branch, sha}, file = registryFile()) {
  for (const dir of registeredRepos(file)) {
    if (originRepo(dir) !== String(repo).toLowerCase()) continue;
    const rec = readRecords(dir)[branch];
    if (rec && rec.state === "trying") return "in live as trying: its full suite has not passed here yet";
    if (rec && rec.sha !== sha) return `live tested ${rec.sha.slice(0, 9)}, not the head: record the head with tools/live.sh --try`;
    const why = rec ? "" : outOf(dir, branch);
    if (why) return `dropped from live: ${why}; record it again with tools/live.sh --try`;
  }
  return "";
}
