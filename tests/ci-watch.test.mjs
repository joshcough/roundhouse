#!/usr/bin/env node
// tools/ci-watch.mjs, the CI watcher (docs/plans/2026-12-15-watchers.md, phase 2), with a fake gh and a fake bridge CLI
// (node scripts that log their calls), plus one real throwaway bridge for the rows' life (filed, updated in place,
// ticked when green). No real gh, bridge or launch agent is touched.
//   node --test tests/ci-watch.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {makeWatcher, emptyState, errorLines, readConfig, loadState, mask, extOf, ciRow, syncParts, RATE_WAIT_MS, SWEEP_MS} from "../tools/ci-watch.mjs";
import {watchersMigrate, watchersConfigLoad} from "../bridge/watchers.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools");
const tmp = t => { const d = tempDir(t, "ci-watch-test-"); return d; };
const T0 = Date.parse("2026-01-10T12:00:00Z"), MIN = 60000, HOUR = 60 * MIN;
const iso = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const FAKE_TOKEN = "ghp_" + "A".repeat(36);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BRIDGE_") && !k.startsWith("CI_WATCH") && k !== "NODE_TEST_CONTEXT" && k !== "WATCHER_BY_BRIDGE"));

const isRunList = a => a[0] === "api" && /\/actions\/runs\?/.test(a.at(-1));
// world: {runs: {"o/r": [run]}, jobs: {id: [job]}, logs: {id: text}, repos: {owner: [{nameWithOwner, pushedAt?, defaultBranchRef?}]},
//         annotations: {jobId: [{message}]}, gone: ["o/r:branch"], fail: ["o/r"], rate: true}
function rig(t, world = {}, {bridgeFails = false} = {}) {
  const root = tmp(t), worldF = path.join(root, "world.json"), ghLog = path.join(root, "gh.log"), cliLog = path.join(root, "cli.log");
  const setWorld = w => fs.writeFileSync(worldF, JSON.stringify({runs: {}, jobs: {}, logs: {}, repos: {}, annotations: {}, gone: [], fail: [], ...w}));
  setWorld(world);
  const gh = path.join(root, "gh.mjs");
  fs.writeFileSync(gh, `import fs from "node:fs";
const a = process.argv.slice(2), w = JSON.parse(fs.readFileSync(${JSON.stringify(worldF)}, "utf8"));
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(a) + "\\n");
if (w.rate) { console.error("HTTP 403: API rate limit exceeded for user ID 1."); process.exit(1); }
const runsPath = a[0] === "api" ? a.find(x => x.startsWith("repos/") && x.includes("/actions/runs?")) : null;
const R = a.includes("-R") ? a[a.indexOf("-R") + 1] : runsPath ? runsPath.split("/").slice(1, 3).join("/") : "";
if (a[0] === "repo" && a[1] === "list") { console.log(JSON.stringify((w.repos[a[2]] || []).map(n => typeof n === "string" ? {nameWithOwner: n} : n))); process.exit(0); }
if (a[0] === "api" && /check-runs/.test(a[1])) { console.log(JSON.stringify(w.annotations[a[1].split("/")[4]] || [])); process.exit(0); }
if (a[0] === "api" && /artifacts/.test(a[1])) { for (const n of (w.artifacts || {})[a[1].split("/")[5]] || []) console.log(n); process.exit(0); }
if (a[0] === "api" && /branches/.test(a[1])) { const [, o, r, , b] = a[1].split("/"); if (w.gone.includes(o + "/" + r + ":" + decodeURIComponent(b))) { console.error("gh: Branch not found (HTTP 404)"); process.exit(1); } console.log(decodeURIComponent(b)); process.exit(0); }
if (w.fail.includes(R)) { console.error("HTTP 502"); process.exit(1); }
if (runsPath) { // REST runs, with an ETag; If-None-Match equal to it → 304 (gh exits 1, the head on stdout)
  const list = (w.runs[R] || []).map(r => ({id: r.databaseId, run_attempt: r.attempt, conclusion: r.conclusion, status: r.status, name: r.workflowName, workflow_id: r.workflowDatabaseId,
    head_branch: r.headBranch, head_sha: r.headSha, event: r.event, html_url: r.url, updated_at: r.updatedAt, display_title: r.displayTitle}));
  const body = JSON.stringify({total_count: list.length, workflow_runs: list}), tag = 'W/"' + (await import("node:crypto")).createHash("sha256").update(body).digest("hex").slice(0, 16) + '"';
  const h = a.indexOf("-H"), sent = h >= 0 ? a[h + 1].replace(/^If-None-Match: /, "") : "";
  if (sent === tag) { process.stdout.write("HTTP/2.0 304 Not Modified\\nEtag: " + tag + "\\n\\n"); console.error("gh: HTTP 304"); process.exit(1); }
  process.stdout.write("HTTP/2.0 200 OK\\nContent-Type: application/json\\nEtag: " + tag + "\\n\\n" + body); process.exit(0);
}
if (a[0] === "run" && a[1] === "view" && a.includes("--log-failed")) { process.stdout.write(w.logs[a[2]] || ""); process.exit(0); }
if (a[0] === "run" && a[1] === "view" && (w.noJobs || []).includes(+a[2])) { console.error("HTTP 502: Bad Gateway"); process.exit(1); }
if (a[0] === "run" && a[1] === "view") { console.log(JSON.stringify({jobs: w.jobs[a[2]] || []})); process.exit(0); }
if (a[0] === "pr" && a[1] === "list" && w.prs && a.includes("all") && !a.includes("number,url")) { const h = a.includes("--head") ? a[a.indexOf("--head") + 1] : ""; console.log(JSON.stringify((w.prs[R] || []).filter(p => h ? p.headRefName === h : !p.old))); process.exit(0); }
if (a[0] === "pr" && a[1] === "list") { console.log(JSON.stringify([{number: 7, url: "https://github.com/" + R + "/pull/7"}])); process.exit(0); }
console.error("fake gh: unknown " + a.join(" ")); process.exit(1);
`);
  const cli = path.join(root, "bridge.mjs");
  fs.writeFileSync(cli, `import fs from "node:fs";
const a = process.argv.slice(2);
const rec = a[0] === "--todo-sync-file" ? [a[0], JSON.parse(fs.readFileSync(a[1], "utf8"))] : a;
fs.appendFileSync(${JSON.stringify(cliLog)}, JSON.stringify(rec) + "\\n");
if (a[0] === "--todo-sync-file") { if (${bridgeFails}) { console.error("HTTP 409: already 1000 open to-dos"); process.exit(1); } console.log("ci sync: 0 added"); process.exit(0); }
if (a[0] === "--service-beat") process.exit(0);
process.exit(1);
`);
  const lines = f => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []);
  const warns = [];
  const liveFile = path.join(root, "live-repos.json");
  const w = makeWatcher({gh: ["node", gh], bridge: ["node", cli], log: () => {}, warn: m => warns.push(m), liveFile});
  const syncs = () => lines(cliLog).filter(c => c[0] === "--todo-sync-file").map(c => c[1]);
  return {root, w, gh, cli, liveFile, setWorld, warns, ghCalls: () => lines(ghLog), cliCalls: () => lines(cliLog), syncs, lastSync: () => syncs().at(-1)};
}
const runOf = (id, o = {}) => ({databaseId: id, attempt: 1, status: "completed", conclusion: "failure", workflowName: "tests", workflowDatabaseId: 9, headBranch: "feature-x", headSha: "abcdef1234567", event: "pull_request", url: "https://github.com/o/r/actions/runs/" + id, updatedAt: iso(T0 + MIN), displayTitle: "Add the thing", ...o});
const LOG = [
  "test\tRun tests\t2026-01-10T12:00:01.0000000Z ##[group]Run npm test",
  "test\tRun tests\t2026-01-10T12:00:02.0000000Z ok 1 - passes",
  "test\tRun tests\t2026-01-10T12:00:03.0000000Z not ok 2 - parses the header",
  "test\tRun tests\t2026-01-10T12:00:03.1000000Z   AssertionError: expected 1 to equal 2 token=" + FAKE_TOKEN,
  "test\tRun tests\t2026-01-10T12:00:04.0000000Z ##[error]Process completed with exit code 1.",
].join("\n");
const JOBS = [{name: "test", conclusion: "failure", databaseId: 501, steps: [{name: "Run tests", conclusion: "failure"}]}, {name: "lint", conclusion: "success", steps: [{name: "x"}]}];
const CFG = {owners: [], repos: ["o/r"], exclude: [], branches: "all", errorLines: true};
const started = () => { const s = emptyState(); s.repos["o/r"] = {since: T0}; return s; };

test("a new failure: ONE row in the ci sync, keyed by repo + workflow + branch, naming the PR, the failed job, the first errors and the link; secrets masked", t => {
  const r = rig(t, {runs: {"o/r": [runOf(101)]}, jobs: {101: JOBS}, logs: {101: LOG}});
  const s = started();
  const res = r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  assert.equal(res.ok, true, r.warns.join("\n"));
  const sync = r.lastSync();
  assert.deepEqual(sync.repos, ["o/r"]); assert.equal(sync.source, "ci");
  assert.equal(sync.rows.length, 1);
  const row = sync.rows[0];
  assert.equal(row.ext, "ci:github:o/r:9:feature-x");
  assert.equal(row.title, "CI failed: o/r tests on feature-x (PR #7)");
  assert.equal(row.url, "https://github.com/o/r/actions/runs/101");
  assert.match(row.detail, /o\/r: workflow "tests" failure on branch feature-x \(PR #7\), commit abcdef12/);
  assert.match(row.detail, /Failed jobs: test\n/);
  assert.match(row.detail, /not ok 2 - parses the header\n.*AssertionError: expected 1 to equal 2/);
  assert.doesNotMatch(row.detail, /ok 1 - passes|##\[group\]/, "only the error lines");
  assert.doesNotMatch(row.detail, /ghp_A/, "a token-shaped string never reaches the bridge");
  assert.match(row.detail, /never skip, disable or weaken the failing test/, "the poll's fix steps came along");
  assert.match(row.detail, /ticks itself when "tests" on feature-x is green again/);
  assert.ok(Buffer.byteLength(row.detail) <= 2048, "under the bridge's 2 KB");
  assert.deepEqual(res.filed, ["o/r tests feature-x 101: filed"]);
  assert.equal(r.ghCalls().filter(isRunList).length, 1, "one run list per repo per pass");
  assert.deepEqual(r.cliCalls().map(c => c[0]), ["--todo-sync-file"], "no --todo-add, no --todo-append, no --todo-list");
});

test("a repeat: the same run again sends the same row (the bridge changes nothing); a newer red run of the key updates it in place; green drops it", t => {
  const r = rig(t, {runs: {"o/r": [runOf(101)]}, jobs: {101: JOBS}, logs: {101: LOG}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  const first = r.lastSync();
  r.w.pass(CFG, s, {now: T0 + 7 * MIN});
  assert.deepEqual(r.lastSync(), first, "unchanged: the same file");
  assert.equal(r.ghCalls().filter(a => a[0] === "run" && a[1] === "view").length, 2, "the run's facts were read once (jobs + log)");
  r.setWorld({runs: {"o/r": [runOf(102, {updatedAt: iso(T0 + 8 * MIN), headSha: "fedcba987"}), runOf(101)]}, jobs: {102: JOBS}, logs: {102: LOG}});
  const res = r.w.pass(CFG, s, {now: T0 + 12 * MIN});
  assert.deepEqual(res.filed, ["o/r tests feature-x 102: updated"]);
  const rows = r.lastSync().rows;
  assert.equal(rows.length, 1); assert.equal(rows[0].ext, first.rows[0].ext);
  assert.equal(rows[0].url, "https://github.com/o/r/actions/runs/102"); assert.match(rows[0].detail, /commit fedcba98/);
  r.setWorld({runs: {"o/r": [runOf(103, {conclusion: "success", updatedAt: iso(T0 + 13 * MIN)}), runOf(102, {updatedAt: iso(T0 + 8 * MIN)})]}});
  const g = r.w.pass(CFG, s, {now: T0 + 17 * MIN});
  assert.deepEqual(r.lastSync(), {source: "ci", repos: ["o/r"], rows: []}, "green: the repo listed with no row, so the bridge ticks it");
  assert.deepEqual(g.green, ["o/r tests feature-x: green again"]);
});

test("a push run green only because main's known fault was let through (tools/known-red.mjs) keeps the to-do; a clean one ticks it", t => {
  const on = o => ({event: "push", headBranch: "main", ...o});
  const r = rig(t, {runs: {"o/r": [runOf(301, on({}))]}, jobs: {301: JOBS}, logs: {301: LOG}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  assert.equal(r.lastSync().rows.length, 1);
  r.setWorld({runs: {"o/r": [runOf(302, on({conclusion: "success", updatedAt: iso(T0 + 10 * MIN)}))]}, artifacts: {302: ["red-tests-1", "known-red-2"]}});
  assert.deepEqual(r.w.pass(CFG, s, {now: T0 + 12 * MIN}).green, []);
  assert.equal(r.lastSync().rows.length, 1, "the fault is still there");
  r.setWorld({runs: {"o/r": [runOf(303, on({conclusion: "success", updatedAt: iso(T0 + 20 * MIN)}))]}, artifacts: {303: ["red-tests-1"]}});
  assert.deepEqual(r.w.pass(CFG, s, {now: T0 + 22 * MIN}).green, ["o/r tests main: green again"]);
});

test("cancelled, skipped, still running and runner-shortage runs decide nothing: the run before them does; a re-run going holds the key", t => {
  const runs = [
    runOf(201, {conclusion: "cancelled", updatedAt: iso(T0 + 9 * MIN)}), runOf(202, {status: "in_progress", conclusion: "", updatedAt: iso(T0 + 8 * MIN)}),
    runOf(205, {conclusion: "timed_out", updatedAt: iso(T0 + 7 * MIN)}), runOf(206, {conclusion: "skipped", updatedAt: iso(T0 + 6 * MIN)}),
    runOf(204, {updatedAt: iso(T0 + 5 * MIN)}),
    runOf(207, {workflowName: "other", workflowDatabaseId: 10}),
  ];
  const r = rig(t, {runs: {"o/r": runs}, jobs: {204: JOBS, 205: [{name: "build", conclusion: "timed_out", steps: []}], 207: [{name: "a", conclusion: "success", steps: [{}]}, {name: "install", conclusion: "cancelled", steps: []}]}, logs: {204: LOG}});
  const s = started();
  const res = r.w.pass(CFG, s, {now: T0 + 10 * MIN});
  assert.deepEqual(r.lastSync().rows.map(x => [x.ext, x.url.split("/").pop()]), [["ci:github:o/r:9:feature-x", "204"]], "205 had no runner: 204 decides");
  assert.deepEqual(res.skipped, ["o/r tests feature-x 205: no runner ran its failed jobs", "o/r other feature-x 207: only cancelled jobs (no runner, or stopped)"]);
  assert.ok(s.seen["205/1"].neverRan, "a run no runner ran is not looked at again");
  // a re-run of the red run (attempt 2) going: the key stays as it was
  r.setWorld({runs: {"o/r": [runOf(204, {status: "in_progress", attempt: 2, conclusion: ""})]}});
  r.w.pass(CFG, s, {now: T0 + 15 * MIN});
  assert.equal(r.lastSync().rows.length, 1, "held while the re-run goes");
});

test("old failures are not filed on a side branch, but a red default branch is filed the first time the repo is read", t => {
  const r = rig(t, {repos: {someone: [{nameWithOwner: "o/r", pushedAt: iso(T0), defaultBranchRef: {name: "trunk"}}]},
    runs: {"o/r": [runOf(301, {headBranch: "old-side", updatedAt: iso(T0 - HOUR)}), runOf(302, {headBranch: "trunk", event: "push", updatedAt: iso(T0 - HOUR)})]}, jobs: {302: JOBS}, logs: {}});
  const s = emptyState();
  r.w.pass({...CFG, owners: ["someone"], repos: []}, s, {now: T0 + MIN});
  assert.deepEqual(r.lastSync().rows.map(x => x.title), ["CI failed: o/r tests on trunk"]);
  assert.equal(s.repos["o/r"].def, "trunk");
  assert.equal(r.ghCalls().filter(a => a[0] === "run" && a[1] === "view" && a[2] === "301").length, 0, "the old side-branch run is never even read");
});

test("branches: \"default\" watches the default branch only", t => {
  const r = rig(t, {runs: {"o/r": [runOf(311, {headBranch: "main", event: "push"}), runOf(312)]}, jobs: {311: JOBS, 312: JOBS}});
  r.w.pass({...CFG, branches: "default"}, started(), {now: T0 + 2 * MIN});
  assert.deepEqual(r.lastSync().rows.map(x => x.ext), ["ci:github:o/r:9:main"]);
});

test("a branch the live merger tracks is skipped (its own row comes from live-merge)", t => {
  const r = rig(t, {runs: {"O/R": [runOf(301, {headBranch: "merger-branch"}), runOf(302, {headBranch: "other"})]}, jobs: {301: JOBS, 302: JOBS}, logs: {}});
  const repo = path.join(r.root, "repo");
  spawnSync("git", ["init", "-q", repo]);
  spawnSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:O/R.git"]);
  fs.mkdirSync(path.join(repo, ".git", "live"), {recursive: true});
  fs.writeFileSync(path.join(repo, ".git", "live", "passed.json"), JSON.stringify({branches: {"merger-branch": {sha: "abc", at: "2026-01-10T11:00:00Z"}}}));
  fs.writeFileSync(r.liveFile, JSON.stringify({repos: {[repo]: {at: "2026-01-10T11:00:00Z"}}}));
  const s = emptyState(); s.repos["O/R"] = {since: T0};
  r.w.pass({...CFG, repos: ["O/R"]}, s, {now: T0 + 2 * MIN});
  assert.deepEqual(r.lastSync().rows.map(x => x.title), ["CI failed: O/R tests on other (PR #7)"]);
  // in the merge queue: the queue reruns it and files its own row; a held draft it files nothing for is still ours
  const queue = state => fs.writeFileSync(path.join(path.dirname(r.liveFile), "merge-queue.json"), JSON.stringify({entries: [{key: "O/R#7", repo: "O/R", number: 7, status: "queued", state, branch: "other"}]}));
  queue("held"); r.w.pass({...CFG, repos: ["O/R"]}, s, {now: T0 + 4 * MIN});
  assert.equal(r.lastSync().rows.length, 1);
  queue("waiting"); r.w.pass({...CFG, repos: ["O/R"]}, s, {now: T0 + 6 * MIN});
  assert.deepEqual(r.lastSync().rows, []);
});

test("a red key whose branch is gone from GitHub is dropped (asked at most once an hour)", t => {
  const r = rig(t, {runs: {"o/r": [runOf(401)]}, jobs: {401: JOBS}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  r.setWorld({runs: {"o/r": [runOf(402, {headBranch: "something-else", conclusion: "success"})]}});
  r.w.pass(CFG, s, {now: T0 + 7 * MIN});
  assert.equal(r.lastSync().rows.length, 1, "the branch still exists: the row stays");
  r.setWorld({runs: {"o/r": [runOf(402, {headBranch: "something-else", conclusion: "success"})]}, gone: ["o/r:feature-x"]});
  r.w.pass(CFG, s, {now: T0 + 12 * MIN});
  assert.equal(r.lastSync().rows.length, 1, "asked again only after an hour");
  const res = r.w.pass(CFG, s, {now: T0 + 70 * MIN});
  assert.deepEqual(r.lastSync().rows, []); assert.deepEqual(res.green, ["o/r feature-x: the branch is gone"]);
  assert.equal(r.ghCalls().filter(a => a[0] === "api" && /branches/.test(a[1])).length, 2);
});

test("a red key goes by itself when its branch's pull request is merged; newer work on the branch, or an open pull request, still counts (to-do #3582)", t => {
  const SHA = "abcdef1234567", pr = o => ({number: 7, state: "MERGED", headRefName: "feature-x", headRefOid: SHA, mergedAt: iso(T0 + 3 * MIN), ...o});
  const runs = {"o/r": [runOf(451), runOf(452, {headBranch: "main", event: "push"})]}, jobs = {451: JOBS, 452: JOBS, 453: JOBS};
  const r = rig(t, {runs, jobs, prs: {"o/r": [pr({state: "OPEN", mergedAt: null})]}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  assert.equal(r.lastSync().rows.length, 2, "an open pull request: filed");
  r.setWorld({runs, jobs, prs: {"o/r": [pr({})]}});
  let res = r.w.pass(CFG, s, {now: T0 + 7 * MIN});
  assert.deepEqual(res.green, ["o/r feature-x: PR #7 is merged"]);
  assert.deepEqual(r.lastSync().rows.map(x => x.title), ["CI failed: o/r tests on main"], "main's own red stays");
  res = r.w.pass(CFG, s, {now: T0 + 12 * MIN});
  assert.deepEqual([res.filed, r.lastSync().rows.length], [[], 1], "not filed again, though the run still shows");
  const late = {"o/r": [runOf(453, {updatedAt: iso(T0 + 9 * MIN)}), runs["o/r"][1]]};
  r.setWorld({runs: late, jobs, prs: {"o/r": [pr({})]}});
  r.w.pass(CFG, s, {now: T0 + 17 * MIN});
  assert.equal(r.lastSync().rows.length, 1, "a run of the merged commit that ended after the merge is moot too");
  r.setWorld({runs: {"o/r": [runOf(453, {headSha: "9999999aaaaaa", updatedAt: iso(T0 + 9 * MIN)}), runs["o/r"][1]]}, jobs, prs: {"o/r": [pr({})]}});
  r.w.pass(CFG, s, {now: T0 + 22 * MIN});
  assert.equal(r.lastSync().rows.length, 2, "a new commit after the merge is new work");
});

test("a red key filed before this rule goes too: its row names the commit; a pull request past the newest 100 is asked about by itself, once a day", t => {
  const runs = {"o/r": [runOf(461)]}, jobs = {461: JOBS};
  const r = rig(t, {runs, jobs, prs: {"o/r": []}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  const k = Object.values(s.red)[0]; delete k.sha; delete k.ranAt; k.prAt = T0 + 2 * MIN; k.at = T0 + 6 * MIN;
  const merged = {number: 7, state: "MERGED", headRefName: "feature-x", headRefOid: "abcdef1234567", mergedAt: iso(T0 + 3 * MIN), old: true};
  r.setWorld({runs, jobs, prs: {"o/r": [merged]}});
  r.w.pass(CFG, s, {now: T0 + 7 * MIN});
  assert.equal(r.lastSync().rows.length, 1, "asked about by itself less than a day ago");
  r.w.pass(CFG, s, {now: T0 + 25 * HOUR});
  assert.deepEqual(r.lastSync().rows, []);
});

test("billing: a run GitHub would not start is not a failure; ONE For You row ci:github:billing, gone when a run executes again", t => {
  const BILLING = [{message: "The job was not started because recent account payments have failed or your spending limit needs to be increased."}];
  const r = rig(t, {runs: {"o/r": [runOf(601, {headBranch: "main", event: "schedule"})]}, jobs: {601: [{name: "t", conclusion: "failure", databaseId: 70, steps: []}]}, annotations: {70: BILLING}});
  const s = started();
  const res = r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  assert.deepEqual(r.lastSync().rows.map(x => [x.ext, x.title]), [["ci:github:billing", "GitHub Actions minutes are used up"]]);
  assert.match(r.lastSync().rows[0].detail, /not a test failure/);
  assert.deepEqual(res.skipped, ["o/r tests main 601: GitHub would not start it (billing)"]);
  r.setWorld({runs: {"o/r": [runOf(602, {headBranch: "main", conclusion: "success", updatedAt: iso(T0 + 5 * MIN)}), runOf(601, {headBranch: "main"})]}});
  r.w.pass(CFG, s, {now: T0 + 7 * MIN});
  assert.deepEqual(r.lastSync().rows, [], "a run executed: the billing row goes");
});

test("billing: a run whose jobs gh could not list is not filed on a guess; decided the pass gh answers (to-do #705)", t => {
  const BILLING = [{message: "The job was not started because recent account payments have failed or your spending limit needs to be increased."}];
  const world = {runs: {"o/r": [runOf(611)]}, jobs: {611: [{name: "t", conclusion: "failure", databaseId: 71, steps: []}]}, annotations: {71: BILLING}};
  const r = rig(t, {...world, noJobs: [611]});
  const s = started();
  let res = r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  assert.deepEqual(r.lastSync().rows, [], "no CI-failed row for a run nobody could read");
  assert.deepEqual(res.filed, []); assert.deepEqual(s.red, {});
  assert.match(r.warns.join("\n"), /run 611: not decided this pass/);
  r.setWorld(world);
  res = r.w.pass(CFG, s, {now: T0 + 4 * MIN});
  assert.deepEqual(r.lastSync().rows.map(x => x.ext), ["ci:github:billing"]);
  assert.deepEqual(res.filed, []);
  assert.equal(s.billing["o/r"], T0 + MIN, "the block's time is the refused run's, not the pass's");
});

test("billing: a CI-failed row an older version filed for a refused run closes; a real failure's row is asked once and stays (to-do #705)", t => {
  const BILLING = [{message: "The job was not started because recent account payments have failed or your spending limit needs to be increased."}];
  const r = rig(t, {runs: {"o/r": [runOf(621), runOf(622, {headBranch: "other", updatedAt: iso(T0)})]}, jobs: {621: [{name: "t", conclusion: "failure", databaseId: 72, steps: []}], 622: JOBS}, annotations: {72: BILLING}, logs: {622: LOG}});
  const s = started();
  const old = (id, branch) => ({repo: "o/r", branch, run: id + "/1", at: T0, row: ciRow("o/r", runOf(id, {headBranch: branch}), {jobs: null, errors: [], pr: null})});
  s.red[extOf("o/r", 9, "feature-x")] = old(621, "feature-x");
  s.red[extOf("o/r", 9, "other")] = old(622, "other");
  const res = r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  assert.deepEqual(Object.keys(s.red), [extOf("o/r", 9, "other")], "the refused run's key is gone, the real failure's stays");
  assert.deepEqual(r.lastSync().rows.map(x => x.ext).sort(), ["ci:github:billing", extOf("o/r", 9, "other")].sort());
  assert.deepEqual(res.green, ["o/r tests feature-x: GitHub would not start it (billing), not a failure"]);
  const asked = () => r.ghCalls().filter(a => a[0] === "run" && a[1] === "view" && a.includes("--json")).length, n = asked();
  r.w.pass(CFG, s, {now: T0 + 4 * MIN});
  assert.equal(asked(), n, "asked once: neither run is read again");
});

test("fewer calls: owners listed each pass with pushedAt; a quiet repo is read once an hour, a pushed or red one every pass", t => {
  const quiet = {nameWithOwner: "o/quiet", pushedAt: iso(T0 - 5 * 24 * HOUR)}, busy = {nameWithOwner: "o/busy", pushedAt: iso(T0)}, red = {nameWithOwner: "o/red", pushedAt: iso(T0 - 5 * 24 * HOUR)};
  const r = rig(t, {repos: {o: [quiet, busy, red]}, runs: {"o/quiet": [], "o/busy": [], "o/red": [runOf(701, {headBranch: "main", event: "push"})]}, jobs: {701: JOBS}});
  const cfg = {...CFG, owners: ["o"], repos: []};
  const s = emptyState();
  const reads = () => { const m = {}; for (const a of r.ghCalls()) if (isRunList(a)) { const k = a.at(-1).split("/").slice(1, 3).join("/"); m[k] = (m[k] || 0) + 1; } return m; };
  for (let i = 0; i < 6; i++) r.w.pass(cfg, s, {now: T0 + i * 5 * MIN});
  assert.deepEqual(reads(), {"o/quiet": 1, "o/busy": 6, "o/red": 6}, "30 minutes: the quiet repo once; the pushed one and the red one every pass");
  assert.equal(r.ghCalls().filter(a => a[0] === "repo").length, 6, "one owner list per pass");
  r.w.pass(cfg, s, {now: T0 + SWEEP_MS + MIN});
  assert.equal(reads()["o/quiet"], 2, "the hourly sweep");
});

test("GitHub's rate limit stops the pass (no row moves) and no call is made until the wait is over", t => {
  const r = rig(t, {runs: {"o/r": [runOf(801)]}, jobs: {801: JOBS}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  const syncs = r.syncs().length;
  r.setWorld({rate: true});
  const res = r.w.pass(CFG, s, {now: T0 + 7 * MIN});
  assert.equal(res.ok, false); assert.match(res.error, /^GitHub is limiting us until \d\d:\d\d$/);
  assert.equal(res.wait, T0 + 7 * MIN + RATE_WAIT_MS, "gh could not say when the limit ends: 15 minutes");
  assert.equal(r.syncs().length, syncs, "nothing sent: the rows stay as they were");
  assert.equal(s.rateUntil, T0 + 7 * MIN + RATE_WAIT_MS);
  const calls = r.ghCalls().length;
  const again = r.w.pass(CFG, s, {now: T0 + 10 * MIN});
  assert.equal(again.ok, false); assert.match(again.error, /GitHub is limiting us/);
  assert.equal(r.ghCalls().length, calls, "waiting: no call");
});

test("a gh error keeps the repo's rows and backs off 5, 10 ... minutes; a bridge that refuses the rows fails the pass", t => {
  const r = rig(t, {runs: {"o/r": [runOf(901)]}, jobs: {901: JOBS}, repos: {someone: ["o/r", "o/gone"]}, fail: ["o/gone"]});
  const s = started(); s.repos["o/gone"] = {since: T0};
  const cfg = {...CFG, owners: ["someone"], repos: []};
  const res = r.w.pass(cfg, s, {now: T0 + 7 * MIN});
  assert.equal(res.ok, false);
  assert.equal(s.repos["o/gone"].until, T0 + 7 * MIN + 5 * MIN);
  assert.match(r.warns.join("\n"), /o\/gone: HTTP 502; next try in 5 min/);
  assert.deepEqual(r.lastSync().repos, ["o/r"], "a repo never read is not spoken for");
  const before = r.ghCalls().length;
  r.w.pass(cfg, s, {now: T0 + 8 * MIN});
  assert.equal(r.ghCalls().filter((a, i) => i >= before && a.includes("o/gone")).length, 0, "backing off");
  const b = rig(t, {runs: {"o/r": [runOf(902)]}, jobs: {902: JOBS}}, {bridgeFails: true});
  const res2 = b.w.pass(CFG, started(), {now: T0 + 2 * MIN});
  assert.equal(res2.ok, false); assert.match(b.warns.join("\n"), /the bridge did not take the rows: HTTP 409/);
});

test("a repo no longer watched (excluded) gets one last sync with no rows (its rows tick), then is forgotten", t => {
  const r = rig(t, {runs: {"o/r": [runOf(951)]}, jobs: {951: JOBS}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  r.w.pass({...CFG, exclude: ["o/r"]}, s, {now: T0 + 7 * MIN});
  assert.deepEqual(r.lastSync(), {source: "ci", repos: ["o/r"], rows: []});
  assert.equal(s.repos["o/r"], undefined);
});

test("syncParts: at most 50 repos a file, each row with its repo; mask, extOf, ciRow without error lines", () => {
  const repos = Array.from({length: 120}, (_, i) => "o/r" + i);
  const parts = syncParts(repos, [{repo: "o/r5", ext: "ci:x"}, {repo: "o/r99", ext: "ci:y"}]);
  assert.deepEqual(parts.map(p => p.repos.length), [50, 50, 20]);
  assert.equal(parts.flatMap(p => p.rows).length, 2);
  for (const p of parts) for (const row of p.rows) assert.ok(p.repos.includes(row.repo));
  assert.equal(mask("key sk-abcdefghijklmnop1234 aws AKIAABCDEFGHIJKLMNOP slack xoxb-1234567890-abc auth Bearer abcdefghijklmnop"), "key [masked] aws [masked] slack [masked] auth Bearer [masked]");
  assert.equal(extOf("o/r", 9, "feature/x y~z"), "ci:github:o/r:9:feature/x-y-z");
  const row = ciRow("o/r", runOf(5), {jobs: ["t"], errors: ["boom"], pr: null}, {errorLines: false});
  assert.doesNotMatch(row.detail, /boom|First errors/, "errorLines off: the link only");
});

test("readConfig checks owners and repos; an old state file keeps its last checks; errorLines falls back to the last lines", t => {
  const d = tmp(t), f = path.join(d, "c.json");
  fs.writeFileSync(f, JSON.stringify({owners: ["a", "a"], repos: ["a/b"]}));
  assert.deepEqual(readConfig(f), {on: true, everySec: 300, owners: ["a"], repos: ["a/b"], exclude: [], branches: "all", errorLines: true});
  fs.writeFileSync(f, JSON.stringify({owners: ["a/b"]}));
  assert.throws(() => readConfig(f), /owners is a list of GitHub owners/);
  fs.writeFileSync(f, JSON.stringify({repos: {"o/r": {since: T0}}, seen: {"5/1": T0}, rows: {"o/r|t|b": {todo: 4}}, lists: {o: {at: 1, repos: ["o/r"]}}}));
  const st = loadState(f);
  assert.deepEqual(st.repos, {"o/r": {since: T0}}); assert.deepEqual(st.seen, {"5/1": {at: T0}}); assert.deepEqual(st.red, {}); assert.equal(st.rows, undefined, "the rows map is gone");
  assert.deepEqual(errorLines("j\ts\t2026-01-01T00:00:00Z one\nj\ts\t2026-01-01T00:00:00Z two"), ["one", "two"]);
});

test("migration: ci-watch.json and todo-sources.json fold into watchers.json once, both on; the old files are left", t => {
  const d = tmp(t);
  fs.writeFileSync(path.join(d, "ci-watch.json"), JSON.stringify({owners: ["me"], exclude: ["me/skip"]}));
  fs.writeFileSync(path.join(d, "todo-sources.json"), JSON.stringify({github: ["me/app"], plans: [{name: "x", path: "~/x"}], ci: "all", ciOrg: "team"}));
  const cfg = watchersConfigLoad(d);
  assert.deepEqual(cfg.ci, {on: true, everySec: 300, owners: ["me", "team"], repos: [], exclude: ["me/skip"], branches: "all", errorLines: true}, "the union of both CI watchers, every branch");
  assert.deepEqual(cfg.issues, {on: true, everySec: 300, github: ["me/app"], plans: [{name: "x", path: "~/x"}]}, "issues and plans, without the CI keys");
  assert.deepEqual(cfg.migrated.from, ["ci-watch.json", "todo-sources.json"]);
  assert.ok(fs.existsSync(path.join(d, "watchers.json")) && fs.existsSync(path.join(d, "ci-watch.json")) && fs.existsSync(path.join(d, "todo-sources.json")));
  fs.writeFileSync(path.join(d, "ci-watch.json"), JSON.stringify({owners: ["someone-else"]}));
  assert.deepEqual(watchersConfigLoad(d).ci.owners, ["me", "team"], "once: a later change to the old file is not read");
  // the poll alone watched main only: that stays so
  const e = tmp(t);
  fs.writeFileSync(path.join(e, "todo-sources.json"), JSON.stringify({ci: ["o/r"]}));
  const m = watchersMigrate(e);
  assert.deepEqual([m.ci.on, m.ci.repos, m.ci.branches, m.issues.on], [true, ["o/r"], "default", false]);
  assert.equal(watchersMigrate(tmp(t)), null, "nothing to fold");
});

// ---------------------------------------------------------------- the command and a real bridge
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
async function realBridge(t) {
  const dir = tmp(t), port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const todos = async () => (await (await fetch(`http://127.0.0.1:${port}/v1/todos`)).json()).todos.filter(x => x.source === "ci");
  return {port, dir, todos, cli: "node " + RUN + " --port " + port};
}

test("bridge: a red branch is ONE For Claude row; a red main beside it is one more (not two); a repeat updates in place; green ticks it", async t => {
  const B = await realBridge(t);
  const r = rig(t, {runs: {"o/r": [runOf(101), runOf(102, {headBranch: "main", event: "push", workflowDatabaseId: 9})]}, jobs: {101: JOBS, 102: JOBS}, logs: {101: LOG}});
  const cfgF = path.join(r.root, "cfg.json"), stF = path.join(r.root, "state.json");
  fs.writeFileSync(cfgF, JSON.stringify({repos: ["o/r"]}));
  fs.writeFileSync(stF, JSON.stringify({v: 2, repos: {"o/r": {since: T0}}}));
  const go = () => spawnSync(process.execPath, [path.join(TOOLS, "ci-watch.mjs"), "--once", "--config", cfgF, "--state-file", stF, "--gh", "node " + r.gh], {encoding: "utf8", env: {...cleanEnv(), LIVE_REPOS_FILE: r.liveFile, NR_TEST_PROFILE: "{}", CI_WATCH_BRIDGE: B.cli}});
  let p = go();
  assert.equal(p.status, 0, p.stderr + p.stdout);
  let rows = await B.todos();
  assert.deepEqual(rows.map(x => [x.title, x.kind, x.done]).sort(), [["CI failed: o/r tests on feature-x (PR #7)", "for-claude", false], ["CI failed: o/r tests on main", "for-claude", false]]);
  const id = rows.find(x => /feature-x/.test(x.title)).id;
  p = go(); assert.equal(p.status, 0, p.stderr);
  assert.equal((await B.todos()).length, 2, "the same failures again: still two rows");
  r.setWorld({runs: {"o/r": [runOf(103, {updatedAt: iso(T0 + 9 * MIN)}), runOf(102, {headBranch: "main", event: "push"})]}, jobs: {103: JOBS}});
  p = go(); assert.equal(p.status, 0, p.stderr);
  rows = await B.todos();
  assert.equal(rows.length, 2);
  const fx = rows.find(x => x.id === id);
  assert.equal(fx.url, "https://github.com/o/r/actions/runs/103", "updated in place: same row, newest run");
  r.setWorld({runs: {"o/r": [runOf(104, {conclusion: "success", updatedAt: iso(T0 + 20 * MIN)}), runOf(102, {headBranch: "main", event: "push"})]}});
  p = go(); assert.equal(p.status, 0, p.stderr);
  rows = await B.todos();
  assert.deepEqual(rows.map(x => [x.id === id, x.done, x.doneBy || null]).sort(), [[false, false, null], [true, true, "source"]], "the branch is green: its row ticked itself");
  assert.equal(rows.find(x => x.id === id).doneNote, "green again, its change is merged, or its branch is gone");
});

test("the command: a --repo --since replay sends no beat; a full pass beats; with watchers.json on, a launch agent's run steps aside", t => {
  const r = rig(t, {runs: {"o/r": [runOf(701, {updatedAt: "2026-01-10T12:01:00Z"})]}, jobs: {701: JOBS}, logs: {701: LOG}});
  const cfgF = path.join(r.root, "cfg.json"), stF = path.join(r.root, "state.json");
  fs.writeFileSync(cfgF, JSON.stringify({repos: ["o/r"]}));
  const go = (env, ...a) => spawnSync(process.execPath, [path.join(TOOLS, "ci-watch.mjs"), "--once", "--gh", "node " + r.gh, "--bridge", "node " + r.cli, ...a], {encoding: "utf8", env: {...cleanEnv(), LIVE_REPOS_FILE: r.liveFile, ...env}});
  let p = go({}, "--config", cfgF, "--state-file", stF, "--repo", "o/r", "--since", "2026-01-10T12:00:00Z");
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /ci-watch: o\/r tests feature-x 701: filed/);
  assert.deepEqual(r.cliCalls().map(c => c[0]), ["--todo-sync-file"]);
  p = go({}, "--config", cfgF, "--state-file", stF);
  assert.equal(p.status, 0, p.stderr);
  assert.deepEqual(r.cliCalls().filter(c => c[0] === "--service-beat"), [["--service-beat", "ci-watch", "--label", "CI failures", "--every", "300"]]);
  assert.equal(fs.statSync(stF).mode & 0o777, 0o600);
  p = go({WATCHER_BY_BRIDGE: "1"}, "--config", cfgF, "--state-file", stF);
  assert.equal(r.cliCalls().filter(c => c[0] === "--service-beat").length, 1, "run by the bridge: no beat (the bridge records the pass)");
  // a state folder whose watchers.json has CI on: an old launch agent's run does nothing
  const st = path.join(r.root, "state");
  fs.mkdirSync(st);
  fs.writeFileSync(path.join(st, "watchers.json"), JSON.stringify({ci: {on: true, repos: ["o/r"]}}));
  const calls = r.ghCalls().length;
  p = go({NR_HOOK_STATE: st, BRIDGE_URL: "http://127.0.0.1:9"});
  assert.equal(p.status, 0, p.stderr); assert.match(p.stdout, /the bridge runs this watcher now/);
  assert.equal(r.ghCalls().length, calls, "no gh call");
  fs.writeFileSync(path.join(st, "watchers.json"), JSON.stringify({ci: {on: false}}));
  p = go({NR_HOOK_STATE: st, BRIDGE_URL: "http://127.0.0.1:9"});
  assert.equal(p.status, 1); assert.match(p.stderr, /"CI failures" is off/);
});

test("a pass that cannot read a repo ends with a failing beat naming it (the Watchers line shows it as an error)", t => {
  const r = rig(t, {fail: ["o/r"]});
  const cfgF = path.join(r.root, "cfg.json"), stF = path.join(r.root, "state.json");
  fs.writeFileSync(cfgF, JSON.stringify({repos: ["o/r"]}));
  fs.writeFileSync(stF, JSON.stringify({v: 2, repos: {"o/r": {since: T0}}}));
  const p = spawnSync(process.execPath, [path.join(TOOLS, "ci-watch.mjs"), "--once", "--config", cfgF, "--state-file", stF, "--gh", "node " + r.gh, "--bridge", "node " + r.cli], {encoding: "utf8", env: {...cleanEnv(), LIVE_REPOS_FILE: r.liveFile}});
  assert.equal(p.status, 1);
  assert.deepEqual(r.cliCalls().filter(c => c[0] === "--service-beat"), [["--service-beat", "ci-watch", "--label", "CI failures", "--every", "300", "--error=o/r: HTTP 502; next try in 5 min"]]);
});

test("conditional reads: a repo's runs are asked with the ETag of the last answer; GitHub's 304 (free) reuses them, a change reads them anew", t => {
  const r = rig(t, {runs: {"o/r": [runOf(1101, {headBranch: "main", event: "push"})]}, jobs: {1101: JOBS}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  const first = r.syncs().at(-1);
  const res = r.w.pass(CFG, s, {now: T0 + 7 * MIN});
  const lists = r.ghCalls().filter(isRunList);
  assert.equal(lists.length, 2);
  assert.ok(!lists[0].includes("-H"), "the first read has no ETag to send");
  assert.match(lists[1][lists[1].indexOf("-H") + 1], /^If-None-Match: W\//, "the second sends the first answer's ETag");
  assert.equal(res.same, 1, "answered 304: the runs kept are reused");
  assert.deepEqual(r.syncs().at(-1).rows.map(x => x.ext), first.rows.map(x => x.ext), "and give the same rows");
  r.setWorld({runs: {"o/r": [runOf(1102, {headBranch: "main", event: "push", conclusion: "success"}), runOf(1101, {headBranch: "main", event: "push"})]}, jobs: {1101: JOBS}});
  const again = r.w.pass(CFG, s, {now: T0 + 12 * MIN});
  assert.equal(again.same || 0, 0, "the runs changed: a full answer");
  assert.equal(r.syncs().at(-1).rows.length, 0, "the newer green run ticks the row");
});
