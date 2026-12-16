#!/usr/bin/env node
// tools/gitlab-ci-watch.mjs, the CI watcher on a GitLab bridge (to-do #974), with a fake glab and a fake bridge CLI
// (node scripts that log their calls), the scheduler's GitLab wait, and one real throwaway bridge for the rows' life.
// No real glab, GitLab server or bridge is touched.
//   node --test tests/gitlab-ci-watch.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {makeWatcher, extOf, plainTrace, ciRow, PROJECTS_PATH} from "../tools/gitlab-ci-watch.mjs";
import {emptyState} from "../tools/ci-watch.mjs";
import {GITLAB_LIMIT_FILE, readGitlabLimit, noteGitlabLimit, retryAt, gitlabLimitText} from "../tools/gitlab-limit.mjs";
import {LIMIT_FILE, noteLimit, readLimit} from "../tools/github-limit.mjs";
import {watcherScheduler, watchersLoad, watchersViewAll, watchersConfigLoad, watcherConfigCheck, watcherReady} from "../bridge/watchers.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools");
const T0 = Date.parse("2026-01-10T12:00:00Z"), MIN = 60000;
const iso = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const FAKE_TOKEN = "glpat-" + "A".repeat(20) + " ghp_" + "B".repeat(36);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BRIDGE_") && !k.startsWith("CI_WATCH") && !k.startsWith("GITLAB_CI") && k !== "NODE_TEST_CONTEXT" && k !== "WATCHER_BY_BRIDGE"));

// world: {projects: [{id, path_with_namespace, default_branch, last_activity_at}], pipelines: {<project id>: [pipeline]},
//         jobs: {<pipeline id>: [job]}, traces: {<job id>: text}, fail: [<project id>], rate: {retryAfter?}}
function rig(t, world = {}) {
  const root = tempDir(t, "gl-ci-test-"), worldF = path.join(root, "world.json"), log = path.join(root, "glab.log"), cliLog = path.join(root, "cli.log");
  const setWorld = w => fs.writeFileSync(worldF, JSON.stringify({projects: [], pipelines: {}, jobs: {}, traces: {}, fail: [], ...w}));
  setWorld(world);
  const glab = path.join(root, "glab.mjs");
  fs.writeFileSync(glab, `import fs from "node:fs";
const a = process.argv.slice(2), w = JSON.parse(fs.readFileSync(${JSON.stringify(worldF)}, "utf8"));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + "\\n");
const ok = (body, extra = "") => { process.stdout.write("HTTP/2.0 200 OK\\nContent-Type: application/json\\n" + extra + "\\n" + (typeof body === "string" ? body : JSON.stringify(body))); process.exit(0); };
if (a[0] !== "api" || a[1] !== "-i") { console.error("fake glab: unknown " + a.join(" ")); process.exit(1); }
if (w.rate) { process.stdout.write("HTTP/2.0 429 Too Many Requests\\n" + (w.rate.retryAfter ? "Retry-After: " + w.rate.retryAfter + "\\n" : "") + "\\n{\\"message\\":\\"429 Too Many Requests\\"}"); console.error("glab: 429 Too Many Requests (HTTP 429)"); process.exit(1); }
const p = a.at(-1);
if (p.startsWith("projects?")) ok(w.projects);
let m = /^projects\\/([^/?]+)(.*)$/.exec(p);
if (!m) { console.error("fake glab: unknown path " + p); process.exit(1); }
const id = decodeURIComponent(m[1]), rest = m[2];
const proj = w.projects.find(x => String(x.id) === id || x.path_with_namespace === id) || (w.extra || []).find(x => String(x.id) === id || x.path_with_namespace === id);
if (w.fail.includes(id) || (proj && w.fail.includes(String(proj.id)))) { process.stdout.write("HTTP/2.0 502 Bad Gateway\\n\\n"); console.error("glab: 502 Bad Gateway (HTTP 502)"); process.exit(1); }
if (rest === "") { if (!proj) { console.error("glab: 404 Project Not Found (HTTP 404)"); process.exit(1); } ok(proj); }
if ((m = /^\\/pipelines\\?ref=([^&]+)/.exec(rest))) ok((w.pipelines[String(proj.id)] || []).filter(x => x.ref === decodeURIComponent(m[1])));
if ((m = /^\\/pipelines\\/(\\d+)\\/jobs/.exec(rest))) ok(w.jobs[m[1]] || []);
if ((m = /^\\/jobs\\/(\\d+)\\/trace$/.exec(rest))) { process.stdout.write("HTTP/2.0 200 OK\\nContent-Type: text/plain\\n\\n" + (w.traces[m[1]] || "")); process.exit(0); }
console.error("fake glab: unknown path " + p); process.exit(1);
`);
  const cli = path.join(root, "bridge.mjs");
  fs.writeFileSync(cli, `import fs from "node:fs";
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(cliLog)}, JSON.stringify(a[0] === "--todo-sync-file" ? [a[0], JSON.parse(fs.readFileSync(a[1], "utf8"))] : a) + "\\n");
process.exit(a[0] === "--todo-sync-file" ? 0 : 1);
`);
  const lines = f => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []);
  const warns = [];
  const w = makeWatcher({glab: ["node", glab], bridge: ["node", cli], log: () => {}, warn: m => warns.push(m), limitDir: root});
  const syncs = () => lines(cliLog).filter(c => c[0] === "--todo-sync-file").map(c => c[1]);
  return {root, w, glab, cli, setWorld, warns, calls: () => lines(log), syncs, lastSync: () => syncs().at(-1)};
}
const PROJ = {id: 42, path_with_namespace: "grp/sub/app", default_branch: "main", last_activity_at: iso(T0)};
const pipe = (id, o = {}) => ({id, iid: id, project_id: 42, sha: "abcdef1234567", ref: "main", status: "failed", source: "push", web_url: "https://gitlab.example.com/grp/sub/app/-/pipelines/" + id, created_at: iso(T0), updated_at: iso(T0 + MIN), ...o});
const JOBS = [{id: 501, name: "unit", stage: "test", status: "failed", failure_reason: "script_failure", allow_failure: false}, {id: 502, name: "lint", stage: "test", status: "failed", failure_reason: "script_failure", allow_failure: true}];
const TRACE = [
  "\u001b[0Ksection_start:1736510400:step_script\r\u001b[0K\u001b[0K\u001b[36;1mExecuting \"step_script\" stage of the job script\u001b[0;m",
  "$ npm test",
  "ok 1 - passes",
  "not ok 2 - parses the header",
  "  AssertionError: expected 1 to equal 2 token=" + FAKE_TOKEN,
  "section_end:1736510460:step_script\r\u001b[0K\u001b[31;1mERROR: Job failed: exit code 1\u001b[0;m",
].join("\n");
const CFG = {owners: [], repos: [], exclude: [], branches: "default", errorLines: true};
const isList = a => a.at(-1) === PROJECTS_PATH;
const isPipes = a => /\/pipelines\?ref=/.test(a.at(-1));

test("a failed pipeline on the default branch: ONE For Claude row keyed by project + branch, naming the failed jobs, the first errors and the link; secrets masked", t => {
  const r = rig(t, {projects: [PROJ], pipelines: {42: [pipe(901)]}, jobs: {901: JOBS}, traces: {501: TRACE}});
  const res = r.w.pass(CFG, emptyState(), {now: T0 + 2 * MIN});
  assert.equal(res.ok, true, r.warns.join("\n"));
  const sync = r.lastSync();
  assert.deepEqual([sync.source, sync.repos], ["ci", ["grp/sub/app"]]);
  assert.equal(sync.rows.length, 1);
  const row = sync.rows[0];
  assert.equal(row.ext, "ci:gitlab:grp/sub/app:main");
  assert.equal(row.title, "CI failed: grp/sub/app pipeline on main");
  assert.equal(row.url, "https://gitlab.example.com/grp/sub/app/-/pipelines/901");
  assert.match(row.detail, /grp\/sub\/app: pipeline failed on branch main \(default branch\), commit abcdef12/);
  assert.match(row.detail, /Failed jobs: test: unit\n/, "an allow_failure job is not a failure");
  assert.match(row.detail, /not ok 2 - parses the header\n.*AssertionError: expected 1 to equal 2/);
  assert.match(row.detail, /ERROR: Job failed: exit code 1/);
  assert.doesNotMatch(row.detail, /section_(start|end)|ok 1 - passes|\u001b/, "only the error lines, no GitLab markers");
  assert.doesNotMatch(row.detail, /ghp_B|glpat-A/, "a token-shaped string never reaches the bridge");
  assert.match(row.detail, /never skip, disable or weaken the failing test/);
  assert.match(row.detail, /glab ci trace 501 -R grp\/sub\/app/);
  assert.match(row.detail, /ticks itself when the pipeline on main is green again/);
  assert.ok(Buffer.byteLength(row.detail) <= 2048);
  assert.deepEqual(res.filed, ["grp/sub/app main 901: filed"]);
  assert.equal(r.calls().filter(isList).length, 1, "ONE call lists the projects");
  assert.equal(r.calls().filter(isPipes).length, 1, "ONE pipelines call per project");
  assert.ok(r.calls().every(a => !a.includes("--hostname")), "glab's own default host");
});

test("a repeat sends the same row; a newer failed pipeline updates it in place; a retry running holds it; green ticks it", t => {
  const r = rig(t, {projects: [PROJ], pipelines: {42: [pipe(901)]}, jobs: {901: JOBS}, traces: {501: TRACE}});
  const s = emptyState();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  const first = r.lastSync();
  r.w.pass(CFG, s, {now: T0 + 7 * MIN});
  assert.deepEqual(r.lastSync(), first);
  assert.equal(r.calls().filter(a => /\/jobs/.test(a.at(-1))).length, 2, "the pipeline's facts were read once (jobs + trace)");
  r.setWorld({projects: [PROJ], pipelines: {42: [pipe(902, {sha: "fedcba9876"}), pipe(901)]}, jobs: {902: JOBS}, traces: {501: TRACE}});
  assert.deepEqual(r.w.pass(CFG, s, {now: T0 + 12 * MIN}).filed, ["grp/sub/app main 902: updated"]);
  assert.equal(r.lastSync().rows[0].ext, first.rows[0].ext); assert.match(r.lastSync().rows[0].detail, /commit fedcba98/);
  r.setWorld({projects: [PROJ], pipelines: {42: [pipe(902, {status: "running"})]}});
  const held = r.w.pass(CFG, s, {now: T0 + 17 * MIN});
  assert.deepEqual([held.filed, held.green, r.lastSync().rows.length], [[], [], 1], "its retry is running: the row stays as it was");
  r.setWorld({projects: [PROJ], pipelines: {42: [pipe(903, {status: "success"}), pipe(902)]}});
  const g = r.w.pass(CFG, s, {now: T0 + 22 * MIN});
  assert.deepEqual(r.lastSync(), {source: "ci", repos: ["grp/sub/app"], rows: []}, "green: listed with no row, so the bridge ticks it");
  assert.deepEqual(g.green, ["grp/sub/app main: green again"]);
});

test("canceled, skipped and no-runner pipelines decide nothing: the one before them does; other branches are never read", t => {
  const noRunner = [{id: 601, name: "unit", stage: "test", status: "failed", failure_reason: "no_matching_runner"}];
  const quota = [{id: 602, name: "unit", stage: "test", status: "failed", failure_reason: "ci_quota_exceeded"}];
  const r = rig(t, {projects: [PROJ], pipelines: {42: [pipe(905, {status: "canceled"}), pipe(904), pipe(903), pipe(902, {status: "skipped"}), pipe(901, {status: "success"}), pipe(900, {ref: "feature"})]}, jobs: {904: noRunner, 903: quota}});
  const res = r.w.pass(CFG, emptyState(), {now: T0 + 2 * MIN});
  assert.equal(res.ok, true);
  assert.deepEqual(r.lastSync().rows, [], "the last pipeline a runner ran passed");
  assert.deepEqual(res.skipped, ["grp/sub/app main 904: no runner ran its failed jobs", "grp/sub/app main 903: GitLab would not run it (CI minutes used up)"]);
  assert.ok(r.calls().filter(isPipes).every(a => /ref=main&/.test(a.at(-1))), "the default branch only");
});

test("a project quiet for a day is read once an hour; an active or red one every pass; exclude and extra projects", t => {
  const quiet = {...PROJ, id: 43, path_with_namespace: "grp/quiet", last_activity_at: iso(T0 - 48 * 60 * MIN)};
  const extra = {id: 44, path_with_namespace: "other/lib", default_branch: "trunk", last_activity_at: iso(T0)};
  const r = rig(t, {projects: [PROJ, quiet, {...PROJ, id: 45, path_with_namespace: "grp/skip"}], extra: [extra], pipelines: {42: [pipe(901, {status: "success"})], 43: [], 44: [pipe(950, {ref: "trunk", project_id: 44})]}, jobs: {950: JOBS}});
  const s = emptyState(), cfg = {...CFG, repos: ["other/lib"], exclude: ["grp/skip"]};
  r.w.pass(cfg, s, {now: T0 + 2 * MIN});
  assert.deepEqual(r.lastSync().repos, ["grp/quiet", "grp/sub/app", "other/lib"], "excluded never read");
  assert.equal(r.lastSync().rows[0].ext, "ci:gitlab:other/lib:trunk", "an extra project, on its own default branch");
  const before = r.calls().length;
  r.w.pass(cfg, s, {now: T0 + 7 * MIN});
  const read = r.calls().slice(before).filter(isPipes).map(a => a.at(-1).split("/")[1]);
  assert.deepEqual(read.sort(), ["42", "44"], "the quiet one waits for the hourly sweep; the extra project is not asked for again");
  const b2 = r.calls().length;
  r.w.pass(cfg, s, {now: T0 + 2 * MIN + 61 * MIN});
  assert.ok(r.calls().slice(b2).filter(isPipes).some(a => a.at(-1).startsWith("projects/43/")), "the sweep reads it");
});

test("GitLab's 429 stops the pass (no row moves): Retry-After is the wait, kept for every GitLab caller; no call until then", t => {
  const r = rig(t, {projects: [PROJ], pipelines: {42: [pipe(901)]}, jobs: {901: JOBS}});
  const s = emptyState();
  r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  const syncs = r.syncs().length;
  r.setWorld({rate: {retryAfter: 600}});
  const res = r.w.pass(CFG, s, {now: T0 + 7 * MIN});
  assert.equal(res.ok, false); assert.match(res.error, /^GitLab is limiting us until \d\d:\d\d$/);
  assert.equal(res.wait, T0 + 7 * MIN + 600 * 1000, "GitLab's Retry-After");
  assert.equal(r.syncs().length, syncs, "nothing sent");
  assert.equal(readGitlabLimit(r.root, T0 + 8 * MIN).until, res.wait, "written down for every GitLab caller");
  assert.equal(readLimit(r.root, T0 + 8 * MIN), null, "GitHub's limit is not GitLab's");
  const calls = r.calls().length;
  assert.match(r.w.pass(CFG, s, {now: T0 + 10 * MIN}).error, /GitLab is limiting us/);
  assert.equal(r.calls().length, calls, "waiting: no call");
});

test("a 429 that names no time backs off 5, 10, 20 ... at most 60 minutes; Retry-After and RateLimit-Reset are read", t => {
  const dir = tempDir(t, "gl-limit-");
  assert.equal(noteGitlabLimit(dir, {why: "429"}, T0).until, T0 + 5 * MIN);
  assert.equal(noteGitlabLimit(dir, {why: "429"}, T0 + 6 * MIN).until, T0 + 6 * MIN + 10 * MIN);
  assert.equal(noteGitlabLimit(dir, {why: "429"}, T0 + 17 * MIN).until, T0 + 17 * MIN + 20 * MIN);
  let at = T0 + 40 * MIN; for (let i = 0; i < 4; i++) { const u = noteGitlabLimit(dir, {why: "429"}, at).until; at = u + MIN; }
  const last = noteGitlabLimit(dir, {why: "429"}, at);
  assert.equal(last.until - at, 60 * MIN, "never more than an hour on a guess");
  assert.equal(retryAt({"retry-after": "30"}, T0), T0 + 30000);
  assert.equal(retryAt({"ratelimit-reset": String((T0 + 5 * MIN) / 1000)}, T0), T0 + 5 * MIN);
  assert.equal(retryAt({"retry-after": new Date(T0 + 2 * MIN).toUTCString()}, T0), T0 + 2 * MIN);
  assert.equal(retryAt({}, T0), null);
  assert.equal(gitlabLimitText(T0).startsWith("GitLab is limiting us until "), true);
});

test("a project glab cannot read keeps its rows and backs off 5, 10 ... minutes", t => {
  const bad = {...PROJ, id: 46, path_with_namespace: "grp/bad"};
  const r = rig(t, {projects: [PROJ, bad], pipelines: {42: [pipe(901)]}, jobs: {901: JOBS}, fail: ["46"]});
  const s = emptyState();
  const res = r.w.pass(CFG, s, {now: T0 + 2 * MIN});
  assert.equal(res.ok, false);
  assert.equal(s.repos["grp/bad"].until, T0 + 7 * MIN);
  assert.match(r.warns.join("\n"), /grp\/bad: .*502.*; next try in 5 min/);
  assert.deepEqual(r.lastSync().repos, ["grp/sub/app"], "a project never read is not spoken for");
  const before = r.calls().length;
  r.w.pass(CFG, s, {now: T0 + 4 * MIN});
  assert.equal(r.calls().slice(before).filter(a => a.at(-1).startsWith("projects/46/")).length, 0, "backing off");
  r.w.pass(CFG, s, {now: T0 + 8 * MIN});
  assert.equal(s.repos["grp/bad"].until, T0 + 8 * MIN + 10 * MIN);
});

test("settings: CI failures works on a GitLab bridge, is ready with no list (a host change turns it on), and takes group/sub/project", () => {
  assert.equal(watcherReady("ci", {}, "gitlab"), true);
  assert.equal(watcherReady("ci", {}, "github"), false, "GitHub still needs its accounts picked");
  const c = watcherConfigCheck("ci", {on: true, repos: ["grp/sub/app"], exclude: ["grp/old"]}, {host: "gitlab"});
  assert.deepEqual([c.on, c.offHost, c.repos, c.exclude], [true, undefined, ["grp/sub/app"], ["grp/old"]]);
  assert.throws(() => watcherConfigCheck("ci", {repos: ["../x"]}, {host: "gitlab"}), /repos is a list/);
  assert.equal(extOf("grp/sub/app", "release 1"), "ci:gitlab:grp/sub/app:release-1");
  assert.equal(plainTrace("a\rb\nsection_start:1:x\r\u001b[0Kc"), "b\nc");
  const row = ciRow("g/p", pipe(7, {web_url: "javascript:x"}), {jobs: [], errors: []}, {errorLines: false}, "gitlab.example.com");
  assert.equal(row.url, "https://gitlab.example.com/g/p/-/pipelines/7", "never a link that is not https");
  assert.match(row.detail, /the pipeline did not start/);
  assert.match(row.detail, /--hostname gitlab\.example\.com/);
});

// The scheduler: on a GitLab bridge CI failures runs the GitLab script, waits on gitlab-limit.json (never GitHub's), and
// a 429 in its error is a wait too.
function world(t, host) {
  const dir = tempDir(t, "gl-sched-");
  fs.writeFileSync(path.join(dir, "watchers.json"), JSON.stringify({ci: {on: true}}));
  let clock = T0; const kids = [], failing = [];
  const spawn = (cmd, args) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 3000 + kids.length; c.args = args;
    c.finish = (code, {out = "", err = ""} = {}) => { if (out) c.stdout.emit("data", out); if (err) c.stderr.emit("data", err); c.emit("exit", code, null); c.emit("close", code, null); };
    kids.push(c); return c;
  };
  const s = watcherScheduler({stateFile: path.join(dir, "watchers-state.json"), historyFile: path.join(dir, "watchers-history.json"), configDir: dir, toolsDir: "/tools", node: "/node", spawn, kill: () => {}, now: () => clock,
    configCtx: () => ({host}), onFailing: (id, label, e) => { failing.push(e); return 9; }, setTimer: () => ({}), clearTimer: () => {}});
  return {dir, s, kids, failing, at: ms => { clock = ms; }, state: () => watchersLoad(path.join(dir, "watchers-state.json")).watchers,
    view: () => watchersViewAll(watchersLoad(path.join(dir, "watchers-state.json")), watchersConfigLoad(dir, {host}), clock).watchers};
}

test("scheduler: on a GitLab bridge GitHub's limit holds nothing back; GitLab's does, and a 429 error is a wait, not a failure", t => {
  const w = world(t, "gitlab");
  noteLimit(w.dir, "rate limit", {now: T0, limits: {core: {remaining: 0, reset: T0 + 20 * MIN}}});
  assert.equal(w.s.runNow("ci").started, true, "GitHub limits us, but this pass talks to GitLab");
  assert.ok(w.kids[0].args.some(a => a.endsWith("/tools/gitlab-ci-watch.mjs")));
  w.kids[0].finish(1, {err: "gitlab-ci-watch: glab: 429 Too Many Requests (HTTP 429)\n"});
  const e = w.state().ci;
  assert.deepEqual([e.error, e.fails, w.failing], [undefined, undefined, []], "a wait: no failure");
  assert.equal(e.waitUntil, T0 + 5 * MIN, "no time given: the first back-off step");
  assert.equal(e.wait, gitlabLimitText(T0 + 5 * MIN));
  assert.equal(readGitlabLimit(w.dir, T0 + MIN).until, T0 + 5 * MIN, "every GitLab caller waits for it");
  assert.equal(readLimit(w.dir, T0 + MIN).until, T0 + 20 * MIN, "GitHub's own wait untouched");
  // while gitlab-limit.json holds, the pass is not started at all
  w.at(T0 + 2 * MIN);
  assert.deepEqual(w.s.runNow("ci"), {started: false});
  assert.equal(w.kids.length, 1);
  const v = w.view().find(x => x.id === "ci");
  assert.equal(v.state, "limited"); assert.match(v.wait, /^GitLab is limiting us until/);
  // its own WATCHER-WAIT line is a wait for that time
  w.at(T0 + 6 * MIN); fs.rmSync(path.join(w.dir, GITLAB_LIMIT_FILE));
  w.s.runNow("ci"); w.kids.at(-1).finish(0, {out: 'WATCHER-WAIT {"until":' + (T0 + 30 * MIN) + ',"note":"GitLab is limiting us until 12:30"}\n'});
  assert.equal(w.state().ci.waitUntil, T0 + 30 * MIN);
  assert.equal(readGitlabLimit(w.dir, T0 + 7 * MIN).until, T0 + 30 * MIN);
  assert.ok(!fs.existsSync(path.join(w.dir, LIMIT_FILE)) || readLimit(w.dir, T0 + 25 * MIN) === null, "never written to GitHub's file");
});

test("the command: run by the bridge, a 429 prints the WATCHER-WAIT line and exits 0; by hand it exits 1 with the words", t => {
  const r = rig(t, {rate: {retryAfter: 120}});
  const cfgF = path.join(r.root, "cfg.json"), stF = path.join(r.root, "state.json");
  fs.writeFileSync(cfgF, JSON.stringify({}));
  const go = env => spawnSync(process.execPath, [path.join(TOOLS, "gitlab-ci-watch.mjs"), "--once", "--config", cfgF, "--state-file", stF, "--glab", "node " + r.glab, "--bridge", "node " + r.cli, "--hostname", "gitlab.example.com"], {encoding: "utf8", env: {...cleanEnv(), ...env}});
  let p = go({WATCHER_BY_BRIDGE: "1"});
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /^WATCHER-WAIT \{"until":\d+,"note":"GitLab is limiting us until \d\d:\d\d"\}$/m);
  assert.match(p.stdout, /^WATCHER-SUMMARY /m);
  assert.ok(r.calls()[0].includes("--hostname") && r.calls()[0].includes("gitlab.example.com"), "the self-managed host goes to glab");
  fs.rmSync(path.join(r.root, GITLAB_LIMIT_FILE)); fs.rmSync(stF);
  p = go({});
  assert.equal(p.status, 1); assert.match(p.stderr, /gitlab-ci-watch: GitLab is limiting us until/);
  assert.equal(fs.statSync(stF).mode & 0o777, 0o600);
});

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
test("bridge: a failed default branch is ONE For Claude row; a repeat updates in place; green ticks it", async t => {
  const dir = tempDir(t, "gl-ci-bridge-"), port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const todos = async () => (await (await fetch(`http://127.0.0.1:${port}/v1/todos`)).json()).todos.filter(x => x.source === "ci");
  const r = rig(t, {projects: [PROJ], pipelines: {42: [pipe(901)]}, jobs: {901: JOBS}, traces: {501: TRACE}});
  const cfgF = path.join(r.root, "cfg.json"), stF = path.join(r.root, "state.json");
  fs.writeFileSync(cfgF, JSON.stringify({}));
  const go = () => spawnSync(process.execPath, [path.join(TOOLS, "gitlab-ci-watch.mjs"), "--once", "--config", cfgF, "--state-file", stF, "--glab", "node " + r.glab], {encoding: "utf8", env: {...cleanEnv(), NR_TEST_PROFILE: "{}", WATCHER_BY_BRIDGE: "1", CI_WATCH_BRIDGE: "node " + RUN + " --port " + port}});
  let p = go(); assert.equal(p.status, 0, p.stderr + p.stdout);
  let rows = await todos();
  assert.deepEqual(rows.map(x => [x.title, x.kind, x.done, x.repo]), [["CI failed: grp/sub/app pipeline on main", "for-claude", false, "grp/sub/app"]]);
  const id = rows[0].id;
  r.setWorld({projects: [PROJ], pipelines: {42: [pipe(902), pipe(901)]}, jobs: {902: JOBS}});
  p = go(); assert.equal(p.status, 0, p.stderr);
  rows = await todos();
  assert.deepEqual(rows.map(x => [x.id, x.url]), [[id, "https://gitlab.example.com/grp/sub/app/-/pipelines/902"]], "updated in place");
  r.setWorld({projects: [PROJ], pipelines: {42: [pipe(903, {status: "success"})]}});
  p = go(); assert.equal(p.status, 0, p.stderr);
  rows = await todos();
  assert.deepEqual(rows.map(x => [x.id, x.done, x.doneBy]), [[id, true, "source"]], "green: its row ticked itself");
});
