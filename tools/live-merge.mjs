// tools/live-merge.mjs — the loop that lands what is in `live` (to-do #377; docs/setup.md "The live branch").
//   node tools/live-merge.mjs [<repo>...] [--recorded] [--every <seconds, at least 120>] [--once] [--bridge <path to bridge.mjs>]
// --recorded (to-do #405) adds every repo in the registry (tools/live.mjs registryFile: each repo a pass was recorded in),
// read again each pass, so a new repo needs no restart. Workers never wait on GitHub: this loop is the only waiter.
// Each pass, for every branch recorded as passed (tools/live.mjs --passed), it asks gh about the branch's PR:
//   - open, head still the recorded sha, every check passed (or skipped): squash-merge it with gh, pinned to that sha
//     (--match-head-commit), tick the worker's "wait for GitHub's tests and merge" step (`bridge.mjs --agent-step
//     <worktree> <step>`, when the record has them), remove its worktree when it is clean and still at that sha, and drop
//     the record;
//   - no checks will ever run (to-do #405): none reported NO_CHECKS_GRACE_MS after the pass was recorded, or every failed
//     check is a job GitHub never started (its annotation says "The job was not started": Actions blocked by billing).
//     Merged as above only when the base branch has no required checks (branch protection and rulesets both read), with
//     a PR comment that says it went in on the local tests; otherwise (or when the rules cannot be read) one for-claude
//     to-do, and the record stays;
//   - a check GitHub's runners never ran to an end (to-do #431): cancelled, "not acquired by Runner", timed out waiting
//     for a runner (macOS capacity): `gh run rerun <run> --failed`, at most MAX_RETRIES times for that head, then one
//     for-claude to-do; the PR stays in live either way;
//   - a check really failed: add a for-claude to-do "PR #n failed on GitHub: <check>; fix or drop from live" through the
//     bridge CLI and drop the record;
//   - merged already: tick the step and drop the record; closed: drop it;
//   - checks still running, or the head moved: leave it for the next pass.
// When anything was merged or dropped, it rebuilds live (tools/live.mjs --build: only refs/heads/live moves). It never
// pushes and never force-pushes.
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {recordList, liveDrop, liveBuild, prOf, readRecords, writeRecords, registeredRepos} from "./live.mjs";
import {serviceBeat} from "./service-beat.mjs";

export const MIN_EVERY_S = 120;
export const NO_CHECKS_GRACE_MS = 15 * 60 * 1000;
export const MAX_RETRIES = 3;
export const RETRY_WAIT_MS = 5 * 60 * 1000; // after a rerun, a pass that still sees the old cancelled check waits this long
const NOT_STARTED = /\bjob was not started\b/i;
// A job that never got a runner (GitHub capacity), not a failure of the code: worth a rerun.
const NO_RUNNER = /not acquired by Runner|waiting for a runner|no runner (?:was )?(?:available|found)/i;
// A timed-out job that ran too long (a hang in the tests) is a real failure; one that timed out before a runner took it is not.
const RAN_TOO_LONG = /exceeded the maximum execution time/i;
const PLAN_LACKS = /Upgrade to GitHub Pro or make this repository public/i; // GitHub's 403 when the plan has no rules or protection
const HERE = path.dirname(fileURLToPath(import.meta.url));
const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, {cwd, encoding: "utf8"});
  return {ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
};
const json = s => { try { return JSON.parse(s); } catch { return undefined; } };

// The PR's checks, folded: {state, failed: [names], runs?: [run ids]}. state is "pass", "fail" (a real failure), "pending",
// "none" (gh reports no checks at all), "never-ran" (the only failures are jobs GitHub never started: their annotations say
// "The job was not started", as with a billing block) or "retry" (the only bad checks never got a runner to an end:
// cancelled, "not acquired by Runner", timed out without running too long; runs: the Actions runs to rerun). gh's bucket
// is pass, fail, pending, skipping or cancel; its state is the conclusion (FAILURE, CANCELLED, TIMED_OUT, ...).
export function checksOf(repo, number) {
  const r = run("gh", ["pr", "checks", String(number), "--json", "name,bucket,state,link"], repo);
  const list = json(r.out);
  if (!Array.isArray(list)) return /no checks reported/i.test(r.err) ? {state: "none", failed: []} : {state: "pending", failed: [], why: (r.err || "no checks").split("\n")[0]};
  if (list.length === 0) return {state: "none", failed: []};
  const bad = list.filter(c => c.bucket === "fail" || c.bucket === "cancel");
  if (bad.length) {
    const kinds = bad.map(c => badKind(repo, c));
    const failed = bad.map(c => c.name);
    if (kinds.includes("real")) return {state: "fail", failed};
    if (list.some(c => c.bucket === "pending")) return {state: "pending", failed: []};
    if (kinds.includes("retry")) return {state: "retry", failed, runs: [...new Set(bad.map(c => runOf(c.link)).filter(Boolean))]};
    return {state: "never-ran", failed};
  }
  if (list.every(c => c.bucket === "pass" || c.bucket === "skipping")) return {state: "pass", failed: []};
  return {state: "pending", failed: []};
}
const runOf = link => (/\/actions\/runs\/(\d{1,20})\//.exec(String(link || "")) || [])[1];
// One bad check: "never" (GitHub never started the job), "retry" (no runner got it to an end; it has an Actions run to
// rerun) or "real". A check outside Actions (no run in its link) cannot be rerun, so its bad bucket is real.
function badKind(repo, c) {
  const notes = annotations(repo, c.link);
  if (c.bucket === "fail" && notes.some(m => NOT_STARTED.test(m))) return "never";
  if (!runOf(c.link)) return "real";
  const conclusion = String(c.state || "").toUpperCase();
  if (c.bucket === "cancel" || conclusion === "CANCELLED") return "retry";
  if (notes.some(m => NO_RUNNER.test(m))) return "retry";
  if (conclusion === "TIMED_OUT" && !notes.some(m => RAN_TOO_LONG.test(m))) return "retry";
  return "real";
}
// A check run's annotation messages. Its id is the job id in the check's link.
function annotations(repo, link) {
  const m = /\/job\/(\d{1,20})(?:$|[/?#])/.exec(String(link || ""));
  if (!m) return [];
  const r = run("gh", ["api", `repos/{owner}/{repo}/check-runs/${m[1]}/annotations`], repo);
  const list = json(r.out);
  return Array.isArray(list) ? list.map(a => String(a && a.message || "")) : [];
}
// Whether <base> has required checks: true, false, or null when gh cannot tell (no rights, no network): then never merge
// without checks. Reads the rulesets that apply to the branch and the classic branch protection.
export function requiredChecks(repo, base = "main") {
  const b = encodeURIComponent(base);
  const rules = run("gh", ["api", `repos/{owner}/{repo}/rules/branches/${b}`], repo);
  const rl = json(rules.out);
  if (!rules.ok && PLAN_LACKS.test(rules.err + " " + rules.out)) return false; // a private repo on a free plan cannot require checks at all
  if (!rules.ok || !Array.isArray(rl)) return null;
  if (rl.some(x => x && x.type === "required_status_checks")) return true;
  const prot = run("gh", ["api", `repos/{owner}/{repo}/branches/${b}/protection/required_status_checks`], repo);
  if (prot.ok) { const p = json(prot.out) || {}; return (p.contexts || []).length > 0 || (p.checks || []).length > 0; }
  return /not protected|status checks not enabled|HTTP 404/i.test(prot.err + " " + prot.out) || PLAN_LACKS.test(prot.err + " " + prot.out) ? false : null;
}

// One mark on a record (so a to-do is added once, not every pass); the record keeps it until it is dropped or re-passed.
function markRecord(repo, branch, key, value) {
  const all = readRecords(repo);
  if (!all[branch]) return;
  all[branch][key] = value;
  writeRecords(repo, all);
}

export function mergePass(repo, {bridge = path.join(HERE, "bridge.mjs"), fetch = true, log = () => {}, now = new Date()} = {}) {
  const cli = (...args) => { const r = run(process.execPath, [bridge, ...args]); if (!r.ok) log(`bridge ${args[0]} failed: ${r.err || r.out}`); return r.ok; };
  const tick = rec => { if (rec.worktree && rec.step) cli("--agent-step", rec.worktree, String(rec.step)); };
  const done = [];
  const landed = (rec, pr, what) => {
    tick(rec);
    removeWorktree(repo, rec, log);
    liveDrop(repo, rec.branch);
    done.push({branch: rec.branch, pr: pr.number, what});
    log(`${rec.branch}: PR #${pr.number} ${what}`);
  };
  for (const rec of recordList(repo)) {
    const pr = prOf(repo, rec.branch);
    if (pr.error) { log(`${rec.branch}: ${pr.error}`); continue; }
    if (pr.state === "MERGED") { landed(rec, pr, "merged already"); continue; }
    if (pr.state === "CLOSED") { liveDrop(repo, rec.branch); done.push({branch: rec.branch, pr: pr.number, what: "closed"}); log(`${rec.branch}: PR #${pr.number} closed; dropped`); continue; }
    if (pr.headRefOid !== rec.sha) { log(`${rec.branch}: PR #${pr.number} head moved; waiting for a new --passed`); continue; }
    const c = checksOf(repo, pr.number);
    if (c.state === "pending") continue;
    if (c.state === "none" && now - new Date(rec.at) < NO_CHECKS_GRACE_MS) continue;
    if (c.state === "retry") {
      const tries = rec.retries || 0;
      if (rec.retriedAt && now - new Date(rec.retriedAt) < RETRY_WAIT_MS) continue;
      if (tries < MAX_RETRIES) {
        for (const id of c.runs) {
          const rr = run("gh", ["run", "rerun", id, "--failed"], repo);
          log(`${rec.branch}: PR #${pr.number}: ${c.failed.join(", ")} never ran to an end on GitHub (no runner or cancelled); ` +
            (rr.ok ? `reran run ${id} (${tries + 1} of ${MAX_RETRIES})` : `gh run rerun ${id} failed: ${(rr.err || rr.out).split("\n")[0]}`));
        }
        markRecord(repo, rec.branch, "retries", tries + 1);
        markRecord(repo, rec.branch, "retriedAt", now.toISOString());
      } else if (!rec.retryTodoAt) {
        cli("--todo-add", `PR #${pr.number}: GitHub did not run ${c.failed.join(", ")} after ${MAX_RETRIES} reruns`, "--kind", "for-claude",
          "--why", `${rec.branch} passed locally at ${rec.sha.slice(0, 9)} and is in live; its checks were cancelled or never got a runner (GitHub capacity), ${MAX_RETRIES} reruns did not help, so live-merge stopped rerunning; it is still in live`,
          "--step", `Rerun the PR's checks on GitHub (gh run rerun <run> --failed) when runners are back, or merge it by hand`, "--done-when", `PR #${pr.number} is merged or closed`);
        markRecord(repo, rec.branch, "retryTodoAt", now.toISOString());
        log(`${rec.branch}: PR #${pr.number}: ${c.failed.join(", ")} still not run after ${MAX_RETRIES} reruns; to-do added, kept in live`);
      }
      continue;
    }
    if (c.state === "fail") {
      cli("--todo-add", `PR #${pr.number} failed on GitHub: ${c.failed.join(", ")}; fix or drop from live`, "--kind", "for-claude",
        "--why", `${rec.branch} passed locally at ${rec.sha.slice(0, 9)} and went into live, then failed on GitHub; it is out of live now`);
      liveDrop(repo, rec.branch);
      done.push({branch: rec.branch, pr: pr.number, what: "failed: " + c.failed.join(", ")});
      log(`${rec.branch}: PR #${pr.number} failed on GitHub (${c.failed.join(", ")}); dropped from live`);
      continue;
    }
    let note = "";
    if (c.state === "none" || c.state === "never-ran") {
      const why = c.state === "none" ? "no GitHub checks ran on this PR" : `GitHub never started its checks (${c.failed.join(", ")}: "The job was not started")`;
      const req = requiredChecks(repo, pr.baseRefName || "main");
      if (req !== false) {
        if (!rec.noChecksAt) {
          cli("--todo-add", `PR #${pr.number} cannot merge: ${c.state === "none" ? "no checks ran" : "GitHub did not start its checks"}`, "--kind", "for-claude",
            "--why", `${rec.branch} passed locally at ${rec.sha.slice(0, 9)}; ${why}, and ${req ? `${pr.baseRefName || "main"} requires checks` : "its required checks could not be read"}, so live-merge will not merge it without them`,
            "--step", "Fix GitHub Actions for the repo (billing, workflow) or merge the PR by hand", "--done-when", `PR #${pr.number} is merged or closed`);
          markRecord(repo, rec.branch, "noChecksAt", now.toISOString());
        }
        log(`${rec.branch}: PR #${pr.number}: ${why}; ${req ? "required checks" : "required checks unknown"}: not merging`);
        continue;
      }
      note = `Merged by Roundhouse live-merge without GitHub's checks: ${why}. ${pr.baseRefName || "main"} has no required checks, so this went in on the local tests that passed on this head (${rec.sha.slice(0, 9)}, recorded ${rec.at}).`;
    }
    const m = run("gh", ["pr", "merge", String(pr.number), "--squash", "--match-head-commit", rec.sha], repo);
    if (!m.ok) { log(`${rec.branch}: gh pr merge #${pr.number} failed: ${(m.err || m.out).split("\n")[0]}`); continue; }
    if (note) { const cm = run("gh", ["pr", "comment", String(pr.number), "--body", note], repo); if (!cm.ok) log(`${rec.branch}: gh pr comment #${pr.number} failed: ${(cm.err || cm.out).split("\n")[0]}`); }
    landed(rec, pr, note ? "merged without checks (local tests)" : "merged");
  }
  if (done.length) liveBuild(repo, {fetch, log});
  return done;
}

// The worker's worktree goes once its PR is in ("then remove your worktree" is not the worker's: it ended at "record in
// live"). Only a linked worktree of this repo, clean, still at the recorded sha; git itself refuses anything with changes.
function removeWorktree(repo, rec, log) {
  const wt = rec.worktree;
  if (!wt || !path.isAbsolute(wt)) return;
  const list = run("git", ["-C", repo, "worktree", "list", "--porcelain"]).out.split("\n\n");
  const main = (list[0] || "").split("\n")[0].replace(/^worktree /, "");
  const mine = list.find(b => b.split("\n")[0] === "worktree " + wt);
  if (!mine || wt === main) return;
  if (!mine.split("\n").includes("HEAD " + rec.sha)) { log(`${rec.branch}: worktree ${wt} kept: it moved on from ${rec.sha.slice(0, 9)}`); return; }
  if (run("git", ["-C", wt, "status", "--porcelain"]).out) { log(`${rec.branch}: worktree ${wt} kept: it has changes`); return; }
  const r = run("git", ["-C", repo, "worktree", "remove", wt]);
  log(r.ok ? `${rec.branch}: removed worktree ${wt}` : `${rec.branch}: worktree ${wt} kept: ${(r.err || r.out).split("\n")[0]}`);
}

const USAGE = "usage: live-merge.mjs [<repo>...] [--recorded] [--every <seconds, at least 120>] [--once] [--bridge <path to bridge.mjs>]";
export function reposFor(argv, registered = () => registeredRepos()) {
  const given = argv.filter((a, i) => !a.startsWith("--") && !(i > 0 && /^--(every|bridge)$/.test(argv[i - 1]))).map(r => path.resolve(r));
  const all = argv.includes("--recorded") ? [...given, ...registered()] : given;
  return [...new Set(all)];
}
export async function main(argv) {
  const opt = k => { const i = argv.indexOf(k); return i < 0 ? undefined : argv[i + 1]; };
  if (!reposFor(argv).length && !argv.includes("--recorded")) { console.error(USAGE); return 2; }
  const every = Math.max(MIN_EVERY_S, Number(opt("--every")) || MIN_EVERY_S);
  const bridge = opt("--bridge") ? path.resolve(opt("--bridge")) : undefined;
  const log = s => console.log(new Date().toISOString() + " " + s);
  for (;;) {
    let problem = "";
    for (const repo of reposFor(argv)) {
      try { mergePass(repo, {bridge, log: s => log(path.basename(repo) + ": " + s)}); } catch (e) { log(path.basename(repo) + ": " + e.message); problem = problem || path.basename(repo) + ": " + e.message; }
    }
    // the end of a pass, to the board's Watchers line (tools/service-beat.mjs)
    serviceBeat([process.execPath, bridge || path.join(HERE, "bridge.mjs")], {id: "live-merge", label: "Live merger", everySec: every, error: problem});
    if (argv.includes("--once")) return 0;
    await new Promise(r => setTimeout(r, every * 1000));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(c => { process.exitCode = c; });
