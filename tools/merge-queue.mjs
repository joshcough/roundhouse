#!/usr/bin/env node
// tools/merge-queue.mjs: the merge queue's pass (bridge/watchers.mjs id "merge", every 2 minutes; bridge/mergequeue.mjs
// has the queue; to-do #1042). Plain Node, no AI, the user's own gh. A worker pushes, opens its PR, runs
// `bridge.mjs --merge-queue <PR URL> --worktree <path> --agent <id>`, reports "merge queued" and ends: no model waits on CI.
//   node tools/merge-queue.mjs [--once]      (the bridge runs it; MERGE_QUEUE_GH replaces gh: the tests)
// For each queued PR, one `gh pr view` and, once it is ready, one `gh pr checks`:
//   - merged or closed elsewhere: dropped, with one line to the main session;
//   - a draft, or a hold label (wip, do-not-merge, hold): held, nothing filed (take the label off and it goes on);
//   - a check failed (or was cancelled) for the first time at this head: its failed jobs are rerun once (tools/rerun-once.mjs;
//     to-dos #2094, #2088), nothing is filed, and the entry waits until that rerun ends;
//   - red again at that head, a refused rerun, or a check outside Actions: one For Claude row "CI red: <repo>#n <check>" with the failing checks, the
//     first failing run's log tail (`gh run view --log-failed`, read once per head), the branch, the worktree and the
//     steps. The PR stays queued: a fix pushed to the branch is merged when it is green, and the row ticks itself;
//   - checks still running: wait. No checks at all 15 minutes after it was queued: one For Claude row (never merged on none);
//   - in live here as trying, or dropped from it (its full suite failed: PR #450, to-do #2155; tools/live-hold.mjs), or, in a
//     repo that uses live, not recorded there at all (a `--merge-signoff` queues a PR before it is: to-do #2161): held on
//     green until live has it as passed at that head; `--merge-queue-list` says why. Nothing is filed for 24 h
//     (LIVE_HOLD_ROW_MS; the full suite files its own to-do), then one For Claude row, so no PR is held for good;
//   - every check passed (or skipped): a UI job (its brief named a UI reviewer) needs that reviewer's sign-off
//     (`--merge-signoff`, or the PR label ui-signed-off), else one For Claude row "Reviewer did not sign off: <leftovers>"
//     and the PR stays open; then `gh pr merge --squash --match-head-commit <head>` (only the head that was checked).
//     A conflict with the base: one For Claude row. Merged: one MERGE QUEUE line to the main session.
// Rows exist only while their reason is true: the bridge ticks one the next pass leaves out (watcherRowsApply).
// Exit 0 with one WATCHER-RESULT line {rows, lines, note}; 1 when the queue cannot be read.
import path from "node:path";
import {spawnSync} from "node:child_process";
import {watcherMain} from "./watcher-pass.mjs";
import {queueLoad, withQueue, HOLD_LABELS, SIGNOFF_LABEL} from "../bridge/mergequeue.mjs";
import {RATE_RX} from "./github-limit.mjs";
import {rerunOnce, runIdOf} from "./rerun-once.mjs";
import {liveHold} from "./live-hold.mjs";

export const NO_CHECKS_GRACE_MS = 15 * 60 * 1000, LOG_TAIL_LINES = 40, MERGE_FAILS_ROW = 3, LIVE_HOLD_ROW_MS = 24 * 3600 * 1000;
const json = s => { try { return JSON.parse(s); } catch { return undefined; } };
const short = s => String(s || "").split("\n").map(l => l.trim()).filter(Boolean)[0] || "";

export function ghRunner(env = process.env) {
  const g = env.MERGE_QUEUE_GH || "gh";
  const cmd = /\.m?js$/.test(g) ? [process.execPath, g] : [g];
  return args => { const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], {encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 60000}); return {ok: r.status === 0, out: r.stdout || "", err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()}; };
}

// gh pr checks → {state: "pass"|"fail"|"pending"|"none", failed: [{name, link}]}
export function checksState(list) {
  if (!Array.isArray(list) || !list.length) return {state: "none", failed: []};
  const failed = list.filter(c => c.bucket === "fail" || c.bucket === "cancel").map(c => ({name: String(c.name || "?"), link: String(c.link || "")}));
  if (failed.length) return {state: "fail", failed};
  if (list.every(c => c.bucket === "pass" || c.bucket === "skipping")) return {state: "pass", failed: []};
  return {state: "pending", failed: []};
}

const where = e => [e.branch ? `Branch: ${e.branch}` : "", e.worktree ? `Worktree: ${e.worktree}` : "", e.agent ? `Job: ${e.agent}` : "", `PR: ${e.url}`].filter(Boolean);
const fixSteps = e => ["Steps:", `1. In the worktree (${e.worktree || "a new worktree of " + (e.branch || "the PR's branch")}), fix it and push to the same branch.`,
  "2. Nothing else: the PR is still in the merge queue, which merges it once every check is green, and this row ticks itself. Do not wait on CI."];
export function redRow(e, pr, red) {
  const names = red.checks.join(", ");
  return {key: rowKey(e, "red"), kind: "for-claude", title: `CI red: ${e.key} ${names}`.slice(0, 200),
    detail: [`${e.key} "${pr.title || ""}" failed on GitHub at ${String(red.sha).slice(0, 9)}: ${names}.`, ...where(e), "", red.tail ? "Log tail of the first failing run:\n" + red.tail : "No log could be read (a check outside Actions?): open the PR's checks.", "", ...fixSteps(e)].join("\n")};
}
const rowKey = (e, why) => `pr:${e.repo}:${e.number}:${why}`;

// One pass over the queue. gh: ghRunner(); save(key, patch): writes an entry's rerun mark at once, before the rerun is asked
// for. live({repo, branch, sha}): why live says no, or "". Answers {rows, lines, note, changes: {key: patch}}.
export function mergePass(entries, {gh, now = Date.now(), save = () => {}, live = () => ""} = {}) {
  const rows = [], lines = [], changes = {};
  let merged = 0, waiting = 0, limited = "";
  for (const e of entries.filter(x => x.status === "queued")) {
    if (limited) break;
    const set = p => { changes[e.key] = {...(changes[e.key] || {}), ...p}; Object.assign(e, p); };
    const v = gh(["pr", "view", String(e.number), "-R", e.repo, "--json", "number,url,title,state,isDraft,labels,headRefName,headRefOid,mergeable"]);
    if (!v.ok) { if (RATE_RX.test(v.err)) { limited = short(v.err); break; } set({state: "error", why: "gh pr view: " + short(v.err).slice(0, 160)}); waiting++; continue; }
    const pr = json(v.out) || {};
    const labels = (pr.labels || []).map(l => String(l && l.name || ""));
    if (pr.state === "MERGED") { set({status: "merged", doneAt: now, why: "merged outside the queue"}); lines.push(`${e.key} was merged outside the queue${e.agent ? ` (job ${e.agent})` : ""}`); continue; }
    if (pr.state === "CLOSED") { set({status: "closed", doneAt: now, why: "closed"}); lines.push(`${e.key} was closed without a merge; dropped from the queue`); continue; }
    if (!e.branch && pr.headRefName) set({branch: String(pr.headRefName)});
    const hold = pr.isDraft ? "a draft" : labels.find(l => HOLD_LABELS.test(l)) ? `labelled ${labels.find(l => HOLD_LABELS.test(l))}` : "";
    if (hold) { set({state: "held", why: hold}); waiting++; continue; }
    const sha = String(pr.headRefOid || "");
    const c = gh(["pr", "checks", String(e.number), "-R", e.repo, "--json", "name,bucket,state,link"]);
    if (!c.ok && RATE_RX.test(c.err)) { limited = short(c.err); break; }
    const list = json(c.out);
    const st = checksState(Array.isArray(list) ? list : /no checks reported/i.test(c.err) ? [] : null);
    if (!Array.isArray(list) && !/no checks reported/i.test(c.err)) { set({state: "waiting", why: "gh pr checks: " + short(c.err).slice(0, 120)}); waiting++; continue; }
    if (st.state === "pending") { set({state: "waiting", why: ""}); waiting++; continue; }
    if (st.state === "none") {
      if (now - (+e.at || now) < NO_CHECKS_GRACE_MS) { set({state: "waiting", why: "no checks yet"}); waiting++; continue; }
      set({state: "no-checks", why: "no checks ran"});
      rows.push({key: rowKey(e, "nochecks"), kind: "for-claude", title: `No CI ran on ${e.key}: merge it by hand or add checks`, detail: [`The merge queue merges only on green checks, and ${e.key} has none ${Math.round(NO_CHECKS_GRACE_MS / 60000)} minutes after it was queued.`, ...where(e), "", "Steps:", "1. Run its tests, then merge it by hand (gh pr merge --squash), or add CI to the repo."].join("\n")});
      continue;
    }
    if (st.state === "fail" && !(e.red && e.red.sha === sha)) {
      const ids = st.failed.map(f => runIdOf(f.link));
      const r = rerunOnce({gh, repoArgs: ["-R", e.repo], runs: ids.every(Boolean) ? [...new Set(ids)] : [], mark: e.rerun && e.rerun.sha === sha ? e.rerun : null, now,
        save: m => { const rerun = {sha, ...m}; set({rerun}); save(e.key, {rerun}); }});
      if (r.state === "limited") { limited = short(r.err); break; }
      if (r.state === "wait") { set({state: "waiting", why: `${st.failed.map(f => f.name).join(", ")}: ${r.why}`.slice(0, 200)}); waiting++; continue; }
    }
    if (st.state === "fail") {
      let red = e.red && e.red.sha === sha ? e.red : null;
      if (!red) { // read the log once per head
        const run = st.failed.map(f => runIdOf(f.link)).find(Boolean);
        let tail = "";
        if (run) { const l = gh(["run", "view", run, "-R", e.repo, "--log-failed"]); if (l.ok) tail = l.out.split("\n").filter(x => x.trim()).slice(-LOG_TAIL_LINES).join("\n").slice(-3000); }
        red = {sha, checks: st.failed.map(f => f.name).slice(0, 8), tail};
        set({red});
      }
      set({state: "red", why: red.checks.join(", ")});
      rows.push(redRow(e, pr, red));
      continue;
    }
    // every check passed
    if (e.ui && !(e.signoff && e.signoff.ok) && !labels.includes(SIGNOFF_LABEL)) {
      const left = e.signoff && e.signoff.leftovers ? e.signoff.leftovers : e.signoff ? "the reviewer did not sign off (no leftovers given)" : "no sign-off was recorded";
      set({state: "signoff", why: "no UI sign-off"});
      rows.push({key: rowKey(e, "signoff"), kind: "for-claude", title: `Reviewer did not sign off: ${left}`.slice(0, 200), detail: [`${e.key} "${pr.title || ""}" is green, but it is a UI job and its reviewer has not signed off, so the merge queue leaves it open.`, ...where(e), "", "Steps:", "1. Fix the reviewer's leftovers in the worktree and push; have the reviewer look again.", `2. When the reviewer signs off: \`bridge.mjs --merge-signoff ${e.url}\` (or the PR label ${SIGNOFF_LABEL}). The queue then merges it and this row ticks itself.`].join("\n")});
      continue;
    }
    if (pr.mergeable === "CONFLICTING") {
      set({state: "conflict", why: "conflicts with its base"});
      rows.push({key: rowKey(e, "conflict"), kind: "for-claude", title: `${e.key} is green but conflicts with its base: merge main in`, detail: [`${e.key} "${pr.title || ""}" passed its checks but cannot be merged: it conflicts with its base branch.`, ...where(e), "", ...fixSteps(e)].join("\n")});
      continue;
    }
    const no = live({repo: e.repo, branch: String(pr.headRefName || e.branch || ""), sha, worktree: e.worktree});
    if (no) { // never held for good (to-do #2161): one For Claude row once live has held this head for LIVE_HOLD_ROW_MS
      const since = e.liveHeld && e.liveHeld.sha === sha ? e.liveHeld : {sha, at: now};
      set({state: "held", why: no, liveHeld: since}); waiting++;
      if (now - since.at >= LIVE_HOLD_ROW_MS) rows.push({key: rowKey(e, "live"), kind: "for-claude", title: `Live has held ${e.key} for ${Math.round((now - since.at) / 3600000)} h: ${no}`.slice(0, 200),
        detail: [`${e.key} "${pr.title || ""}" is green on GitHub, but this repo uses live and live has not passed its head ${sha.slice(0, 9)}, so the merge queue leaves it open: ${no}.`, ...where(e), "",
          "Steps:", "1. Record the head in live (tools/live.sh <repo> --try <branch> <sha> --worktree <worktree>): when its full suite passes, the queue merges it and this row ticks itself.",
          "2. Or, if it should not merge, close the PR (the queue drops it)."].join("\n")});
      continue;
    }
    const m = gh(["pr", "merge", String(e.number), "-R", e.repo, "--squash", "--match-head-commit", sha]);
    if (m.ok) { set({status: "merged", doneAt: now, state: "", why: "", sha}); merged++; lines.push(`merged ${e.key} "${String(pr.title || "").slice(0, 100)}"${e.agent ? ` (job ${e.agent})` : ""} on green checks`); continue; }
    if (RATE_RX.test(m.err)) { limited = short(m.err); break; }
    const fails = (+e.fails || 0) + 1;
    set({state: "error", why: "gh pr merge: " + short(m.err).slice(0, 160), fails});
    if (fails >= MERGE_FAILS_ROW) rows.push({key: rowKey(e, "merge"), kind: "for-claude", title: `The merge queue cannot merge ${e.key}: ${short(m.err)}`.slice(0, 200), detail: [`${e.key} is green, but gh pr merge failed ${fails} times. The last error:`, m.err.slice(0, 600), ...where(e), "", "Steps:", "1. Read the error; fix the branch or merge it by hand."].join("\n")});
  }
  const q = entries.filter(x => x.status === "queued").length;
  const note = limited ? `GitHub is limiting us: ${limited}`.slice(0, 200) : `${q} queued${merged ? `, ${merged} merged this pass` : ""}${rows.length ? `, ${rows.length} need Claude` : ""}`;
  return {rows, lines, note, changes, summary: {checked: entries.length, found: note}};
}

// The pass as the bridge runs it: read the queue, look, then write each entry's new fields under the lock (an entry the
// CLI queued again meanwhile keeps its new `at` and status).
export function queuePass(dir, {gh = ghRunner(), now = Date.now(), liveFile = process.env.LIVE_REPOS_FILE || path.join(dir, "live-repos.json")} = {}) {
  const entries = queueLoad(dir).entries;
  const save = (key, patch) => withQueue(dir, "merge-queue rerun", box => { const e = box.entries.find(x => x.key === key); if (e) Object.assign(e, patch); }, now);
  const r = mergePass(entries, {gh, now, save, live: x => liveHold(x, liveFile)});
  if (Object.keys(r.changes).length) withQueue(dir, "merge-queue pass", box => {
    for (const e of box.entries) { const p = r.changes[e.key]; if (!p) continue; const before = entries.find(x => x.key === e.key); if (before && before.at !== e.at) continue; Object.assign(e, p); }
  }, now);
  const {changes, ...out} = r; // eslint-disable-line no-unused-vars
  return out;
}

watcherMain(import.meta, "merge", ({dir}) => queuePass(dir));
