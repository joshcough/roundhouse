// tools/live-merge.mjs — the loop that lands what is in `live` (to-do #377; docs/setup.md "The live branch").
//   node tools/live-merge.mjs <repo>... [--every <seconds, at least 120>] [--once] [--bridge <path to bridge.mjs>]
// Each pass, for every branch recorded as passed (tools/live.mjs --passed), it asks gh about the branch's PR:
//   - open, head still the recorded sha, every check passed (or skipped): squash-merge it with gh, pinned to that sha
//     (--match-head-commit), tick the worker's "wait for GitHub's tests and merge" step (`bridge.mjs --agent-step
//     <worktree> <step>`, when the record has them) and drop the record;
//   - a check failed or was cancelled: add a for-claude to-do "PR #n failed on GitHub: <check>; fix or drop from live"
//     through the bridge CLI and drop the record;
//   - merged already: tick the step and drop the record; closed: drop it;
//   - checks still running, none reported yet, or the head moved: leave it for the next pass.
// When anything was merged or dropped, it rebuilds live (tools/live.mjs --build). It never pushes and never force-pushes.
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {recordList, liveDrop, liveBuild, prOf} from "./live.mjs";

export const MIN_EVERY_S = 120;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, {cwd, encoding: "utf8"});
  return {ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
};

// The PR's checks, folded: {state: "pass"|"fail"|"pending", failed: [names]}. gh's bucket is pass, fail, pending, skipping
// or cancel. No checks reported yet counts as pending.
export function checksOf(repo, number) {
  const r = run("gh", ["pr", "checks", String(number), "--json", "name,bucket"], repo);
  let list;
  try { list = JSON.parse(r.out); } catch { return {state: "pending", failed: [], why: (r.err || "no checks").split("\n")[0]}; }
  if (!Array.isArray(list) || list.length === 0) return {state: "pending", failed: []};
  const failed = list.filter(c => c.bucket === "fail" || c.bucket === "cancel").map(c => c.name);
  if (failed.length) return {state: "fail", failed};
  if (list.every(c => c.bucket === "pass" || c.bucket === "skipping")) return {state: "pass", failed: []};
  return {state: "pending", failed: []};
}

export function mergePass(repo, {bridge = path.join(HERE, "bridge.mjs"), fetch = true, log = () => {}} = {}) {
  const cli = (...args) => { const r = run(process.execPath, [bridge, ...args]); if (!r.ok) log(`bridge ${args[0]} failed: ${r.err || r.out}`); return r.ok; };
  const tick = rec => { if (rec.worktree && rec.step) cli("--agent-step", rec.worktree, String(rec.step)); };
  const done = [];
  for (const rec of recordList(repo)) {
    const pr = prOf(repo, rec.branch);
    if (pr.error) { log(`${rec.branch}: ${pr.error}`); continue; }
    if (pr.state === "MERGED") { tick(rec); liveDrop(repo, rec.branch); done.push({branch: rec.branch, pr: pr.number, what: "merged already"}); log(`${rec.branch}: PR #${pr.number} merged already`); continue; }
    if (pr.state === "CLOSED") { liveDrop(repo, rec.branch); done.push({branch: rec.branch, pr: pr.number, what: "closed"}); log(`${rec.branch}: PR #${pr.number} closed; dropped`); continue; }
    if (pr.headRefOid !== rec.sha) { log(`${rec.branch}: PR #${pr.number} head moved; waiting for a new --passed`); continue; }
    const c = checksOf(repo, pr.number);
    if (c.state === "pending") continue;
    if (c.state === "fail") {
      cli("--todo-add", `PR #${pr.number} failed on GitHub: ${c.failed.join(", ")}; fix or drop from live`, "--kind", "for-claude",
        "--why", `${rec.branch} passed locally at ${rec.sha.slice(0, 9)} and went into live, then failed on GitHub; it is out of live now`);
      liveDrop(repo, rec.branch);
      done.push({branch: rec.branch, pr: pr.number, what: "failed: " + c.failed.join(", ")});
      log(`${rec.branch}: PR #${pr.number} failed on GitHub (${c.failed.join(", ")}); dropped from live`);
      continue;
    }
    const m = run("gh", ["pr", "merge", String(pr.number), "--squash", "--match-head-commit", rec.sha], repo);
    if (!m.ok) { log(`${rec.branch}: gh pr merge #${pr.number} failed: ${(m.err || m.out).split("\n")[0]}`); continue; }
    tick(rec);
    liveDrop(repo, rec.branch);
    done.push({branch: rec.branch, pr: pr.number, what: "merged"});
    log(`${rec.branch}: PR #${pr.number} merged`);
  }
  if (done.length) liveBuild(repo, {fetch, log});
  return done;
}

const USAGE = "usage: live-merge.mjs <repo>... [--every <seconds, at least 120>] [--once] [--bridge <path to bridge.mjs>]";
export async function main(argv) {
  const opt = k => { const i = argv.indexOf(k); return i < 0 ? undefined : argv[i + 1]; };
  const repos = argv.filter((a, i) => !a.startsWith("--") && !(i > 0 && /^--(every|bridge)$/.test(argv[i - 1]))).map(r => path.resolve(r));
  if (!repos.length) { console.error(USAGE); return 2; }
  const every = Math.max(MIN_EVERY_S, Number(opt("--every")) || MIN_EVERY_S);
  const bridge = opt("--bridge") ? path.resolve(opt("--bridge")) : undefined;
  const log = s => console.log(new Date().toISOString() + " " + s);
  for (;;) {
    for (const repo of repos) {
      try { mergePass(repo, {bridge, log: s => log(path.basename(repo) + ": " + s)}); } catch (e) { log(path.basename(repo) + ": " + e.message); }
    }
    if (argv.includes("--once")) return 0;
    await new Promise(r => setTimeout(r, every * 1000));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(c => { process.exitCode = c; });
