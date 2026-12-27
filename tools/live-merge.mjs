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
//     for a runner (macOS capacity): `gh run rerun <run> --failed`, MAX_RETRIES times RETRY_WAIT_MS apart, then one
//     for-claude to-do and a rerun every SLOW_RETRY_WAIT_MS until a runner takes it; the PR stays in live either way;
//   - a check really failed (to-dos #2094, #2088): the first time at a commit its failed jobs are rerun once
//     (tools/rerun-once.mjs) and the change stays in live, with no to-do, until that rerun ends. Red again at that commit,
//     a refused rerun, or a check outside Actions: add one for-claude to-do "PR #n failed on GitHub: <check>; fix or drop
//     from live" through the bridge CLI and drop the record. The change is then watched (tools/live-reds.mjs): when the
//     checks turn green at the same commit, its record goes back and its to-do is ticked;
//   - merged already: tick the step and drop the record; closed: drop it;
//   - checks still running, or the head moved: leave it for the next pass;
//   - trying (tools/live.sh --try --suite, to-do #545): never merged, only dropped on a real failure as above; a trying record
//     whose full-suite runner is not alive (a reboot) gets a new one (tools/live-suite.mjs). The suite makes it passed;
//   - green, but GitHub cannot merge it ("not mergeable": each merge to main makes the PRs still waiting conflict on
//     CHANGELOG.md and the built board / vendored files): after the loop, catch up ONE such PR per pass, the oldest
//     (lowest number), with tools/live-regen.mjs catchUp: merge origin/main into the branch, regenerate, run the whole
//     suite (nice -n 15), push (a merge commit, never a force) and re-record the new head, whose checks then run. No
//     other catch-up starts while one caught up this way still has checks running (one suite at a time, and no PR is
//     caught up only to conflict again when the one ahead of it lands). A real source conflict or a suite that fails on
//     the merge: one for-claude to-do, and that head is not tried again; anything else (a fetch, a generator, a refused
//     push, GitHub's mergeable state lagging) is tried again after CATCH_UP_WAIT_MS.
// GitHub's rate limit (tools/github-limit.mjs; the bridge's state folder from NR_HOOK_STATE): a pass told "rate limit"
// writes the limit's end down and stops; no pass asks GitHub until then, and the Watchers line says
// "GitHub is limiting us until HH:MM" once, instead of failing every two minutes.
// Between two passes, when the files it loaded have changed on disk (to-do #2106, tools/own-code.mjs), it exits 0: launchd
// (KeepAlive) starts it again on the new code. The runs it started in the background are their own processes and go on.
// When anything was merged or dropped, it rebuilds live (tools/live.mjs --build: only refs/heads/live moves); a branch
// that rebuild skips for a conflict is caught up in the background (tools/live-catchup.mjs, to-do #563). This loop never
// pushes and never force-pushes (the catch-up pushes a merge commit, a fast-forward).
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {recordList, liveDrop, liveBuild, prOf, readRecords, writeRecords, registeredRepos, withLiveLock} from "./live.mjs";
import {catchUp as liveCatchUp} from "./live-regen.mjs";
import {spawnSuite, suiteNeeded} from "./live-suite.mjs";
import {serviceBeat} from "./service-beat.mjs";
import {spawnAutoCatchUp} from "./live-catchup.mjs";
import {claudeMarked} from "./stories-format.mjs";
import {readLimit, noteLimit, limitText, isRateLimited} from "./github-limit.mjs";
import {rerunOnce, runIdOf} from "./rerun-once.mjs";
import {readReds, redOf, patchRed, restoreRecord, WATCH_MS, CLOSE_TRIES} from "./live-reds.mjs";
import {ownCode} from "./own-code.mjs";

export const MIN_EVERY_S = 120;
export const NO_CHECKS_GRACE_MS = 15 * 60 * 1000;
export const MAX_RETRIES = 3;
export const RETRY_WAIT_MS = 5 * 60 * 1000; // after a rerun, a pass that still sees the old cancelled check waits this long
export const SLOW_RETRY_WAIT_MS = 30 * 60 * 1000; // past MAX_RETRIES: one rerun this often, until a runner takes the job
export const CATCH_UP_WAIT_MS = 30 * 60 * 1000; // a catch-up that failed for no reason of the code is tried again after this
// gh pr merge's refusal when the merge commit cannot be made: the branch conflicts with its base.
const NOT_MERGEABLE = /not mergeable|cannot be cleanly created|merge conflict/i;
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

// The PR's checks, folded: {state, failed: [names], runs?: [run ids]}. state is "pass", "fail" (a real failure; runs: what
// to rerun, [] when one of the failures is outside Actions and cannot be), "pending",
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
    if (kinds.includes("real")) return {state: "fail", failed, runs: bad.some((c, i) => kinds[i] === "real" && !runIdOf(c.link)) ? [] : [...new Set(bad.map(c => runIdOf(c.link)).filter(Boolean))]};
    if (list.some(c => c.bucket === "pending")) return {state: "pending", failed: []};
    if (kinds.includes("retry")) return {state: "retry", failed, runs: [...new Set(bad.map(c => runIdOf(c.link)).filter(Boolean))]};
    return {state: "never-ran", failed};
  }
  if (list.every(c => c.bucket === "pass" || c.bucket === "skipping")) return {state: "pass", failed: []};
  return {state: "pending", failed: []};
}
// One bad check: "never" (GitHub never started the job), "retry" (no runner got it to an end; it has an Actions run to
// rerun) or "real". A check outside Actions (no run in its link) cannot be rerun, so its bad bucket is real.
function badKind(repo, c) {
  const notes = annotations(repo, c.link);
  if (c.bucket === "fail" && notes.some(m => NOT_STARTED.test(m))) return "never";
  if (!runIdOf(c.link)) return "real";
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
  withLiveLock(repo, "live-merge mark " + branch, () => {
    const all = readRecords(repo);
    if (!all[branch]) return;
    all[branch][key] = value;
    writeRecords(repo, all);
  });
}

// onConflict: for the rebuild of live after a merge (tools/live.mjs liveBuild): main() passes spawnAutoCatchUp, so a branch
// the merge made conflict (a stacked branch after the squash of the one under it) is caught up in the background.
export function mergePass(repo, {bridge = path.join(HERE, "bridge.mjs"), fetch = true, log = () => {}, now = new Date(), catchUp = liveCatchUp, startSuite = (r, b, s) => spawnSuite(r, b, s, {bridge}), onConflict, limitDir = null} = {}) {
  const cliRun = (...args) => { const r = run(process.execPath, [bridge, ...args]); if (!r.ok) log(`bridge ${args[0]} failed: ${r.err || r.out}`); return r; };
  const cli = (...args) => cliRun(...args).ok;
  const tick = rec => { if (rec.worktree && rec.step) cli("--agent-step", rec.worktree, String(rec.step)); };
  const done = [];
  const landed = (rec, pr, what) => {
    tick(rec);
    removeWorktree(repo, rec, log);
    liveDrop(repo, rec.branch);
    done.push({branch: rec.branch, pr: pr.number, what, ...(pr.url ? {url: pr.url} : {})});
    log(`${rec.branch}: PR #${pr.number} ${what}`);
  };
  watchPulled(repo, {cliRun, log, now, limitDir, done}); // first: what it puts back is looked at below like the rest
  const stuck = [];        // green PRs GitHub cannot merge: candidates for a catch-up
  let catching = false;    // a PR caught up earlier still has checks running on its new head
  for (const rec of recordList(repo)) {
    if (readLimit(limitDir, now.getTime())) break; // GitHub limits us: the rest wait for the next pass after the limit
    const pr = prOf(repo, rec.branch);
    if (pr.error && isRateLimited(pr.error)) { const until = noteLimit(limitDir, pr.error, {now: now.getTime()}).until; log(`${rec.branch}: ${limitText(until)}`); break; }
    if (pr.error) { log(`${rec.branch}: ${pr.error}`); continue; }
    if (pr.state === "MERGED") { landed(rec, pr, "merged already"); continue; }
    if (pr.state === "CLOSED") { liveDrop(repo, rec.branch); done.push({branch: rec.branch, pr: pr.number, what: "closed", ...(pr.url ? {url: pr.url} : {})}); log(`${rec.branch}: PR #${pr.number} closed; dropped`); continue; }
    if (pr.headRefOid !== rec.sha) { if (rec.caughtUpAt) catching = true; log(`${rec.branch}: PR #${pr.number} head moved; waiting for a new --passed`); continue; }
    if (suiteNeeded(rec)) { // a trying record whose full-suite runner died (a reboot): start it again
      try { log(`${rec.branch}: trying with no full-suite runner; started one (pid ${startSuite(repo, rec.branch, rec.sha)})`); } catch (e) { log(`${rec.branch}: could not start the full suite: ${e.message}`); }
    }
    const c = checksOf(repo, pr.number);
    if (c.state === "pending") { if (rec.caughtUpAt) catching = true; continue; }
    if (c.state === "none" && now - new Date(rec.at) < NO_CHECKS_GRACE_MS) continue;
    if (c.state === "retry") {
      // MAX_RETRIES reruns RETRY_WAIT_MS apart, then one to-do; after that a rerun every SLOW_RETRY_WAIT_MS, without end:
      // a job no runner took (macOS capacity) is no fault of the code, and the PR would otherwise sit in live for good.
      const tries = rec.retries || 0;
      if (tries >= MAX_RETRIES && !rec.retryTodoAt) {
        cli("--todo-add", `PR #${pr.number}: GitHub did not run ${c.failed.join(", ")} after ${MAX_RETRIES} reruns`, "--kind", "for-claude",
          "--why", `${rec.branch} passed locally at ${rec.sha.slice(0, 9)} and is in live; its checks were cancelled or never got a runner (GitHub capacity), ${MAX_RETRIES} reruns did not help, so live-merge reruns them every ${SLOW_RETRY_WAIT_MS / 60000} minutes now; it is still in live`,
          "--step", `Nothing, if GitHub's runners come back (live-merge keeps rerunning); or merge the PR by hand`, "--done-when", `PR #${pr.number} is merged or closed`);
        markRecord(repo, rec.branch, "retryTodoAt", now.toISOString());
        log(`${rec.branch}: PR #${pr.number}: ${c.failed.join(", ")} still not run after ${MAX_RETRIES} reruns; to-do added, kept in live, rerunning every ${SLOW_RETRY_WAIT_MS / 60000} min`);
      }
      const wait = tries < MAX_RETRIES ? RETRY_WAIT_MS : SLOW_RETRY_WAIT_MS;
      if (rec.retriedAt && now - new Date(rec.retriedAt) < wait) continue;
      for (const id of c.runs) {
        const rr = run("gh", ["run", "rerun", id, "--failed"], repo);
        log(`${rec.branch}: PR #${pr.number}: ${c.failed.join(", ")} never ran to an end on GitHub (no runner or cancelled); ` +
          (rr.ok ? `reran run ${id} (${tries + 1}${tries < MAX_RETRIES ? ` of ${MAX_RETRIES}` : `, every ${SLOW_RETRY_WAIT_MS / 60000} min now`})` : `gh run rerun ${id} failed: ${(rr.err || rr.out).split("\n")[0]}`));
      }
      markRecord(repo, rec.branch, "retries", tries + 1);
      markRecord(repo, rec.branch, "retriedAt", now.toISOString());
      continue;
    }
    if (c.state === "fail") {
      const r = rerunOnce({gh: args => run("gh", args, repo), runs: c.runs, mark: (redOf(repo, rec.branch, rec.sha) || {}).rerun, now: now.getTime(),
        save: m => patchRed(repo, rec.branch, rec.sha, {pr: pr.number, rerun: m}, now.getTime())});
      if (r.state === "limited") { log(`${rec.branch}: ${limitText(noteLimit(limitDir, r.err, {now: now.getTime()}).until)}`); break; }
      if (r.state === "wait") { if (rec.caughtUpAt) catching = true; log(`${rec.branch}: PR #${pr.number}: ${c.failed.join(", ")} ${r.why}; kept in live`); continue; }
      // written down before the drop, so a restart in between loses neither the record nor the to-do
      fileRedTodo(repo, patchRed(repo, rec.branch, rec.sha, {pr: pr.number, pulledAt: now.getTime(), checks: c.failed, why: r.why, rec}, now.getTime()), {cliRun, now});
      liveDrop(repo, rec.branch);
      done.push({branch: rec.branch, pr: pr.number, what: "failed: " + c.failed.join(", "), ...(pr.url ? {url: pr.url} : {})});
      log(`${rec.branch}: PR #${pr.number} failed on GitHub (${c.failed.join(", ")}: ${r.why}); dropped from live`);
      continue;
    }
    // trying (tools/live.sh --try --suite): in live, but merged only once the full suite made it passed
    if (rec.state === "trying") { log(`${rec.branch}: PR #${pr.number} trying: waiting for the full suite before merging`); continue; }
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
    // the list was read when the pass began: dropped or recorded again since then, it is not this pass's to merge (#2155)
    const cur = readRecords(repo)[rec.branch];
    if (!cur || cur.sha !== rec.sha || cur.state === "trying") { log(`${rec.branch}: PR #${pr.number} ${cur ? "was recorded again" : "was dropped from live"} during this pass; not merging`); continue; }
    const m = run("gh", ["pr", "merge", String(pr.number), "--squash", "--match-head-commit", rec.sha], repo);
    if (!m.ok) {
      log(`${rec.branch}: gh pr merge #${pr.number} failed: ${(m.err || m.out).split("\n")[0]}`);
      if (NOT_MERGEABLE.test(m.err + " " + m.out)) stuck.push({rec, pr});
      continue;
    }
    if (note) { const cm = run("gh", ["pr", "comment", String(pr.number), "--body", claudeMarked(note)], repo); if (!cm.ok) log(`${rec.branch}: gh pr comment #${pr.number} failed: ${(cm.err || cm.out).split("\n")[0]}`); }
    landed(rec, pr, note ? "merged without checks (local tests)" : "merged");
  }
  const moved = stuck.length > 0 && !catching && catchUpOldest(repo, stuck, {cli, log, now, catchUp, fetch});
  if (done.length || moved) liveBuild(repo, {fetch, log, onConflict});
  return done;
}

// The one to-do of a pulled change. Its id comes from the CLI's own line ("to-do #12 added: ..." or "already #12: ...").
function fileRedTodo(repo, e, {cliRun, now}) {
  if (e.todoAt) return; // pulled before at this commit and recorded again by hand: its to-do stands
  const r = cliRun("--todo-add", `PR #${e.pr} failed on GitHub: ${e.checks.join(", ")}; fix or drop from live`, "--kind", "for-claude",
    "--why", `${e.branch} ${e.rec.state === "trying" ? "passed the fast tier (tools/live.sh --try)" : "passed locally"} at ${e.sha.slice(0, 9)} and went into live, then failed on GitHub (${e.why}); it is out of live now. If its checks turn green at this commit, live-merge puts it back and ticks this`);
  if (!r.ok) return; // the bridge is down: watchPulled files it on the next pass
  const id = +(/^(?:to-do|already) #(\d+)\b/m.exec(r.out) || [])[1];
  patchRed(repo, e.branch, e.sha, {todoAt: now.getTime(), todo: id || undefined}, now.getTime());
}

// The changes pulled for a red check: green at the same commit puts one back in live and ticks its to-do; a merged or
// closed PR ticks it too. A new commit on the PR is the worker's to record; the old one is watched until the PR ends.
function watchPulled(repo, {cliRun, log, now, limitDir, done}) {
  const t = now.getTime();
  for (const e of Object.values(readReds(repo))) {
    const patch = p => patchRed(repo, e.branch, e.sha, p, t);
    const settled = {pulledAt: undefined, rec: undefined, todo: undefined, todoAt: undefined};
    const tickTodo = id => {
      if (!id) return;
      const tries = (e.closeTries || 0) + 1; // --force: also when a worker has started on it
      const over = cliRun("--todo-done", String(id), "--force").ok || tries >= CLOSE_TRIES;
      patch(over ? {closeTodo: undefined, closeTries: undefined} : {closeTodo: id, closeTries: tries});
    };
    if (e.closeTodo) tickTodo(e.closeTodo);
    if (!e.pulledAt) continue;
    if (readLimit(limitDir, t)) return;
    fileRedTodo(repo, e, {cliRun, now});
    if (t - e.pulledAt > WATCH_MS) { patch({pulledAt: undefined, rec: undefined}); log(`${e.branch}: out of live for ${Math.round(WATCH_MS / 86400000)} days; no longer watched`); continue; }
    const rec = readRecords(repo)[e.branch];
    if (rec && rec.sha !== e.sha) continue; // a newer commit is in live
    const pr = prOf(repo, e.branch);
    if (pr.error) { if (isRateLimited(pr.error)) { log(`${e.branch}: ${limitText(noteLimit(limitDir, pr.error, {now: t}).until)}`); return; } log(`${e.branch}: ${pr.error}`); continue; }
    const todo = (redOf(repo, e.branch, e.sha) || {}).todo;
    if (pr.state === "MERGED" || pr.state === "CLOSED") { patch({...settled, closeTodo: todo}); tickTodo(todo); log(`${e.branch}: PR #${pr.number} ${pr.state.toLowerCase()}; no longer watched`); continue; }
    if (pr.headRefOid !== e.sha || checksOf(repo, pr.number).state !== "pass") continue;
    // before the entry is settled: after a restart in between, the next pass finds the record there, settles and rebuilds live
    restoreRecord(repo, e);
    patch({...settled, closeTodo: todo});
    tickTodo(todo);
    done.push({branch: e.branch, pr: pr.number, what: "back in live: its checks turned green", ...(pr.url ? {url: pr.url} : {})});
    log(`${e.branch}: PR #${pr.number}: checks green at ${e.sha.slice(0, 9)}; back in live`);
  }
}

// Catch up the oldest stuck PR whose head was not given up on and was not tried within CATCH_UP_WAIT_MS (see the top).
// Returns true when it pushed a new head (live then follows the new record).
function catchUpOldest(repo, stuck, {cli, log, now, catchUp, fetch}) {
  const ready = stuck.filter(({rec}) => !rec.catchUpTodoAt && !(rec.catchUpTriedAt && now - new Date(rec.catchUpTriedAt) < CATCH_UP_WAIT_MS));
  if (!ready.length) return false;
  const {rec, pr} = ready.sort((a, b) => a.pr.number - b.pr.number)[0];
  const say = s => log(`${rec.branch}: PR #${pr.number}: ${s}`);
  say("GitHub cannot merge it; catching it up with origin/main (merge, regenerate, whole suite, push)");
  let r;
  try { r = catchUp(repo, rec.branch, {fetch, log: say}); } catch (e) { r = {state: "failed", why: e.message}; }
  const giveUp = (title, why) => {
    cli("--todo-add", title, "--kind", "for-claude", "--why", why,
      "--step", `Merge origin/main into ${rec.branch} by hand, fix it, run the whole suite, push and record it again (tools/live.sh --passed)`,
      "--done-when", `PR #${pr.number} is merged or closed`);
    markRecord(repo, rec.branch, "catchUpTodoAt", now.toISOString());
  };
  if (r.state === "pushed") {
    if (r.recorded) markRecord(repo, rec.branch, "caughtUpAt", now.toISOString());
    say(`caught up: pushed ${String(r.commit).slice(0, 9)}${r.recorded ? ", recorded as passed; GitHub's checks run on it now" : ""}${r.why ? "; " + r.why : ""}`);
    return true;
  }
  if (r.state === "conflict") {
    giveUp(`PR #${pr.number} conflicts with main: ${r.files.join(", ")}`,
      `${rec.branch} passed locally at ${rec.sha.slice(0, 9)} and is green on GitHub, but main moved and it now conflicts in source files (${r.files.join(", ")}), so live-merge cannot catch it up by itself`);
    say(`real conflicts with origin/main (${r.files.join(", ")}); to-do added`);
    return false;
  }
  if (r.state === "tests-failed") {
    giveUp(`PR #${pr.number}: the suite fails once main is merged in`,
      `${rec.branch} passed locally at ${rec.sha.slice(0, 9)}; merged with origin/main (${String(r.commit).slice(0, 9)}, not pushed) the whole suite fails: ${r.why}${r.log ? ` (whole output: ${r.log})` : ""}`);
    say(`the suite failed on the merge with origin/main: ${r.why}${r.log ? `; whole output in ${r.log}` : ""}; nothing pushed; to-do added`);
    return false;
  }
  markRecord(repo, rec.branch, "catchUpTriedAt", now.toISOString());
  say(r.state === "failed" ? `catch-up failed (${r.why}); trying again in ${CATCH_UP_WAIT_MS / 60000} minutes`
    : `git sees no conflict with origin/main (${r.state}); GitHub's mergeable state may lag; trying again in ${CATCH_UP_WAIT_MS / 60000} minutes`);
  return false;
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

// What a pass did, for the watcher's card (to-do #710): each PR merged, closed or dropped, with its link when gh gave one.
export const beatActions = (repo, done) => (done || []).map(d => ({did: /^merged/.test(d.what) ? "merged" : /^failed/.test(d.what) ? "dropped" : String(d.what).split(/[ :]/)[0] || "dropped",
  text: `${repo} PR #${d.pr} ${d.branch}${/^merged/.test(d.what) && d.what !== "merged" ? " (" + d.what + ")" : /^failed/.test(d.what) ? " (" + d.what + ")" : ""}`, ...(d.url ? {url: d.url} : {})}));
// "Live merger · 2 trying, 1 passed": the board's Watchers line shows how many branches in live wait on the full suite.
export const beatLabel = ({trying = 0, passed = 0} = {}) => trying || passed ? `Live merger · ${trying} trying, ${passed} passed` : "Live merger";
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
  const limitDir = process.env.NR_HOOK_STATE || null;
  const own = ownCode(fileURLToPath(import.meta.url));
  let saidUntil = 0;
  for (;;) {
    let problem = "";
    const count = {trying: 0, passed: 0}, repos = reposFor(argv), actions = [];
    const held = readLimit(limitDir);
    if (held && held.until !== saidUntil) { saidUntil = held.until; log(limitText(held.until)); } // said once
    for (const repo of held ? [] : repos) {
      const say = s => log(path.basename(repo) + ": " + s);
      try { actions.push(...beatActions(path.basename(repo), mergePass(repo, {bridge, log: say, limitDir, onConflict: list => spawnAutoCatchUp(repo, list, {bridge, log: say})}))); } catch (e) { log(path.basename(repo) + ": " + e.message); problem = problem || path.basename(repo) + ": " + e.message; }
      try { for (const r of recordList(repo)) count[r.state === "trying" ? "trying" : "passed"]++; } catch { /* not a repo any more */ }
    }
    // the end of a pass, to the board's Watchers line (tools/service-beat.mjs), with what is in live waiting to land
    serviceBeat([process.execPath, bridge || path.join(HERE, "bridge.mjs")], {id: "live-merge", label: beatLabel(count), everySec: every, error: problem,
      checked: `${repos.length} repo${repos.length === 1 ? "" : "s"}, ${count.trying + count.passed + actions.length} branch${count.trying + count.passed + actions.length === 1 ? "" : "es"} in live`,
      found: held ? limitText(held.until) : count.trying || count.passed ? `${count.trying} trying, ${count.passed} passed and waiting on GitHub` : "nothing waiting", actions});
    if (argv.includes("--once")) return 0;
    const changed = await own.changed();
    if (changed.length) { log(`own code changed (${changed.map(f => path.relative(path.join(HERE, ".."), f)).join(", ")}); ending so launchd starts it again on the new code`); return 0; }
    await new Promise(r => setTimeout(r, every * 1000));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(c => { process.exitCode = c; });
