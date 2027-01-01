// tests/live-try.test.mjs — the fast path into live (to-do #545): tools/live.mjs --try (the fast tier, then "trying"),
// tools/live-suite.mjs (the queued full suite: promote or drop) and tools/live-merge.mjs with trying records (never merged,
// dropped on red CI, a dead runner restarted), plus tools/live-fast.mjs's file-to-test map. Throwaway git repos with a
// bare origin, a fake gh and a fake bridge CLI; the fast tier and the suite are injected. Nothing real is touched.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, chmodSync} from "node:fs";
import path from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {liveTry, livePassed, liveBuild, readRecords, testedFile, localChecks, runLocalChecks, main as liveMain} from "../tools/live.mjs";
import {runSuite, promote, suiteNeeded, suiteLog} from "../tools/live-suite.mjs";
import {sleepIn} from "../tools/mac-sleep.mjs";
import {patchRed} from "../tools/live-reds.mjs";
import {liveHold} from "../tools/live-hold.mjs";
import {queuePass, LIVE_HOLD_ROW_MS} from "../tools/merge-queue.mjs";
import {withQueue, queueLoad, listText} from "../bridge/mergequeue.mjs";
import {mergePass, beatLabel} from "../tools/live-merge.mjs";
import {testsFor, buildsFor, failingTests, errorLines, fastTier, fastFile, ALWAYS, BUILT_CHECKOUT_SKIP} from "../tools/live-fast.mjs";
import {tempDir} from "./helpers/temp.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = realpathSync(tempDir(test, "rh-live-try-"));
Object.assign(process.env, {GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null"});

const BIN = path.join(BASE, "bin"), GH_STATE = path.join(BASE, "gh.json"), BRIDGE_LOG = path.join(BASE, "bridge.log");
mkdirSync(BIN);
writeFileSync(path.join(BIN, "gh"), `#!/usr/bin/env node
const fs = require("fs"); const f = process.env.FAKE_GH_STATE; const a = process.argv.slice(2);
fs.appendFileSync(f + ".log", JSON.stringify(a) + "\\n");
const st = JSON.parse(fs.readFileSync(f, "utf8"));
if (a[0] === "pr" && a[1] === "view") { const p = st.prs[a[2]]; if (!p) { console.error("no pull requests found"); process.exit(1); } console.log(JSON.stringify(p)); }
else if (a[0] === "pr" && a[1] === "checks") { if (st.dropOnChecks) { const p = JSON.parse(fs.readFileSync(st.dropOnChecks, "utf8")); delete p.branches.c; fs.writeFileSync(st.dropOnChecks, JSON.stringify(p)); } const c = (st.checks || {})[a[2]]; if (!c) { console.error("no checks reported on the '" + a[2] + "' branch"); process.exit(1); } console.log(JSON.stringify(c)); }
else if (a[0] === "pr" && a[1] === "merge") { for (const p of Object.values(st.prs)) if (String(p.number) === a[2]) p.state = "MERGED"; fs.writeFileSync(f, JSON.stringify(st)); }
else { console.error("fake gh: unknown " + a.join(" ")); process.exit(1); }
`);
chmodSync(path.join(BIN, "gh"), 0o755);
// a fake pmset: prints $FAKE_PMSET (a file), or fails when there is none, as where the sleep log cannot be read
const PMSET = path.join(BASE, "pmset.txt");
process.env.FAKE_PMSET = PMSET;
writeFileSync(path.join(BIN, "pmset"), '#!/bin/sh\n[ "$*" = "-g log" ] || exit 64\nexec cat "$FAKE_PMSET"\n');
chmodSync(path.join(BIN, "pmset"), 0o755);
const FAKE_BRIDGE = path.join(BASE, "fake-bridge.mjs");
writeFileSync(FAKE_BRIDGE, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(BRIDGE_LOG)}, JSON.stringify(process.argv.slice(2)) + "\\n");`);
process.env.PATH = BIN + path.delimiter + process.env.PATH;
process.env.FAKE_GH_STATE = GH_STATE;
process.env.LIVE_REPOS_FILE = path.join(BASE, "live-repos.json");
process.env.LIGHT_DIR = path.join(BASE, "light"); // never the Mac's own heavy-job slots: with both taken, runLocalChecks waited for one
process.env.LIGHT_BATTERY_CMD = "true"; // nor its battery
const setGh = st => { writeFileSync(GH_STATE, JSON.stringify(st)); rmSync(GH_STATE + ".log", {force: true}); };
const ghCalls = () => existsSync(GH_STATE + ".log") ? readFileSync(GH_STATE + ".log", "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];
const bridgeCalls = () => existsSync(BRIDGE_LOG) ? readFileSync(BRIDGE_LOG, "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];

const G = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], {encoding: "utf8"}).trim();
const commit = (dir, file, text, msg) => { mkdirSync(path.dirname(path.join(dir, file)), {recursive: true}); writeFileSync(path.join(dir, file), text); G(dir, "add", file); G(dir, "commit", "-q", "-m", msg); return G(dir, "rev-parse", "HEAD"); };
let n = 0;
// origin + clone; main carries tools/test-clean-home.sh, so --passed needs the whole-suite stamp and --try the fast one
function world() {
  const dir = path.join(BASE, "w" + (++n)), origin = path.join(dir, "origin.git"), repo = path.join(dir, "repo");
  mkdirSync(dir);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], {stdio: "ignore"});
  G(repo, "checkout", "-q", "-b", "main");
  commit(repo, "tools/test-clean-home.sh", "#!/bin/sh\n", "base");
  G(repo, "push", "-q", "-u", "origin", "main");
  return {dir, repo};
}
// a branch in its own worktree, pushed; answers {sha, wt}
function feature(dir, repo, name, file = name + ".txt") {
  const wt = path.join(dir, "wt-" + name);
  G(repo, "worktree", "add", "-q", "-b", name, wt, "origin/main");
  const sha = commit(wt, file, name + "\n", name);
  G(wt, "push", "-q", "origin", name);
  return {sha, wt};
}
const stampFast = (repo, sha) => { const f = fastFile(path.join(repo, ".git"), sha); mkdirSync(path.dirname(f), {recursive: true}); writeFileSync(f, ""); };
const stampWhole = (repo, sha) => { const f = testedFile(repo, sha); mkdirSync(path.dirname(f), {recursive: true}); writeFileSync(f, ""); };
const at = i => new Date(Date.UTC(2026, 11, 15, 10, i));
const deadPid = () => spawnSync(process.execPath, ["-e", "0"]).pid;

test("--try runs the fast tier in the worktree at that head and records it passed, with no whole suite after it (#2770); --suite records it trying and starts one; a failed tier records nothing", () => {
  const {dir, repo} = world();
  const {sha, wt} = feature(dir, repo, "feat");
  const ran = [], spawned = [];
  assert.throws(() => liveTry(repo, "feat", sha, {worktree: wt, fast: d => { ran.push(d); return {ok: false, why: "tests failed: x"}; }, spawn: () => spawned.push(1)}),
    /fast tier failed .*tests failed: x; nothing recorded/);
  assert.deepEqual(readRecords(repo), {});
  assert.deepEqual(spawned, []);
  const {rec} = liveTry(repo, "feat", sha, {worktree: wt, step: 5, now: at(1), fast: d => { ran.push(d); stampFast(repo, sha); return {ok: true}; }, spawn: (r, b, s) => spawned.push([b, s])});
  assert.deepEqual(ran, [wt, wt], "the tier ran where that commit is checked out");
  assert.deepEqual(rec, {sha, at: at(1).toISOString(), worktree: wt, step: 5}, "passed: live-merge lands it once GitHub agrees");
  assert.deepEqual(spawned, [], "no whole suite in the background");
  assert.deepEqual(liveTry(repo, "feat", sha, {worktree: wt, step: 5, now: at(1), suite: true, spawn: (r, b, s) => spawned.push([b, s])}).rec.state, "trying");
  assert.deepEqual(spawned, [["feat", sha]]);
  // a second --try on the same stamped head does not run the tier again
  liveTry(repo, "feat", sha, {worktree: wt, fast: () => assert.fail("no second tier run"), spawn: () => {}});
  // no checkout of the commit to run it in: refused
  const other = commit(wt, "more.txt", "m\n", "more");
  G(wt, "checkout", "-q", "--detach", "HEAD~1");
  assert.throws(() => liveTry(repo, "feat", other, {fast: () => ({ok: true}), spawn: () => {}}), /neither --worktree nor .* has it checked out/);
});

test("--try on a head the whole suite already passed records it passed, with no suite run", () => {
  const {dir, repo} = world();
  const {sha} = feature(dir, repo, "done");
  stampWhole(repo, sha);
  const {rec} = liveTry(repo, "done", sha, {fast: () => assert.fail("no tier"), spawn: () => assert.fail("no suite"), now: at(2)});
  assert.equal(rec.state, undefined);
  assert.equal(readRecords(repo).done.state, undefined);
});

test("--build merges trying branches like passed ones; --list shows which is which", () => {
  const {dir, repo} = world();
  const a = feature(dir, repo, "a"), b = feature(dir, repo, "b");
  stampWhole(repo, a.sha);
  livePassed(repo, "a", a.sha, {now: at(1)});
  stampFast(repo, b.sha);
  liveTry(repo, "b", b.sha, {now: at(2), suite: true, spawn: () => {}});
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a.sha}, b: {number: 2, state: "OPEN", headRefOid: b.sha}}});
  const lines = [];
  const r = liveBuild(repo, {fetch: false, log: s => lines.push(s)});
  assert.deepEqual(r.merged.map(m => [m.branch, !!m.trying]), [["a", false], ["b", true]]);
  assert.ok(lines.includes(`merged b (trying): PR #2 at ${b.sha.slice(0, 9)}`), lines.join("\n"));
  const out = [];
  const log = console.log;
  console.log = s => out.push(s);
  try { assert.equal(liveMain([repo, "--list"]), 0); } finally { console.log = log; }
  assert.match(out[0], /\spassed\s+a\s/);
  assert.match(out[1], /\strying\s+b\s/);
});

test("the full suite: a pass makes the record passed; a failure drops it, rebuilds live and files a to-do naming the tests", () => {
  const {dir, repo} = world();
  const a = feature(dir, repo, "a"), b = feature(dir, repo, "b");
  stampFast(repo, a.sha); stampFast(repo, b.sha);
  liveTry(repo, "a", a.sha, {worktree: a.wt, step: 4, suite: true, spawn: () => {}});
  liveTry(repo, "b", b.sha, {suite: true, spawn: () => {}});
  rmSync(BRIDGE_LOG, {force: true});
  const built = [];
  const pass = runSuite(repo, "a", a.sha, {bridge: FAKE_BRIDGE, runSuite: (r, s) => { stampWhole(r, s); return {ok: true, out: "ok"}; }, build: r => built.push(r)});
  assert.equal(pass, "passed");
  assert.deepEqual(Object.keys(readRecords(repo).a).sort(), ["at", "passedAt", "sha", "step", "worktree"], "trying and runner fields gone");
  assert.deepEqual(built, []);
  const fail = runSuite(repo, "b", b.sha, {bridge: FAKE_BRIDGE, runSuite: () => ({ok: false, out: "ok 1 - fine\nnot ok 2 - tests/x.test.mjs\n    not ok 1 - the widget adds up\n"}), build: r => built.push(r)});
  assert.equal(fail, "failed");
  assert.ok(!("b" in readRecords(repo)));
  assert.deepEqual(built, [repo], "live rebuilt without it");
  const [todo] = bridgeCalls();
  assert.equal(todo[0], "--todo-add");
  assert.equal(todo[1], "b failed the full suite after --try: tests/x.test.mjs; the widget adds up");
  assert.deepEqual(todo.slice(2, 4), ["--kind", "for-claude"]);
  assert.match(todo[5], /out of live .*Whole output: .*suite-logs/);
  // a record that moved on (dropped, or tried again at another head) is left alone
  assert.equal(runSuite(repo, "b", b.sha, {bridge: FAKE_BRIDGE, runSuite: () => assert.fail("not run")}), "gone");
  assert.equal(promote(repo, "a", a.sha), false, "only a trying record is promoted");
});

test("one full suite at a time: a second runner waits on the suite lock and gives up loudly, never runs beside it", () => {
  const {dir, repo} = world();
  const a = feature(dir, repo, "a");
  stampFast(repo, a.sha);
  liveTry(repo, "a", a.sha, {suite: true, spawn: () => {}});
  const lock = path.join(repo, ".git", "live", "suite.lock");
  writeFileSync(lock, JSON.stringify({pid: process.ppid, at: new Date().toISOString(), what: "suite other"}));
  try {
    assert.throws(() => runSuite(repo, "a", a.sha, {bridge: FAKE_BRIDGE, waitMs: 400, runSuite: () => assert.fail("ran beside another")}), /still holds .*suite\.lock/);
  } finally { rmSync(lock, {force: true}); }
  assert.equal(readRecords(repo).a.state, "trying", "still trying; live-merge starts it again");
});

test("live-merge: a trying PR is never merged on green, is dropped on red CI with a to-do, and a dead runner is restarted", () => {
  const {dir, repo} = world();
  const a = feature(dir, repo, "a"), b = feature(dir, repo, "b"), c = feature(dir, repo, "c");
  for (const x of [a, b]) stampFast(repo, x.sha);
  liveTry(repo, "a", a.sha, {now: at(1), suite: true, spawn: () => {}});
  liveTry(repo, "b", b.sha, {now: at(2), suite: true, spawn: () => {}});
  stampWhole(repo, c.sha);
  livePassed(repo, "c", c.sha, {now: at(3)});
  // a's runner is dead (a reboot); b's is this process (alive)
  const all = JSON.parse(readFileSync(path.join(repo, ".git", "live", "passed.json"), "utf8"));
  all.branches.a.suitePid = deadPid(); all.branches.b.suitePid = process.pid;
  writeFileSync(path.join(repo, ".git", "live", "passed.json"), JSON.stringify(all));
  assert.equal(suiteNeeded(readRecords(repo).a), true);
  assert.equal(suiteNeeded(readRecords(repo).b), false);
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a.sha}, b: {number: 2, state: "OPEN", headRefOid: b.sha}, c: {number: 3, state: "OPEN", headRefOid: c.sha}},
    checks: {1: [{name: "test", bucket: "pass"}], 2: [{name: "test", bucket: "fail"}], 3: [{name: "test", bucket: "pass"}]}});
  rmSync(BRIDGE_LOG, {force: true});
  const started = [];
  const done = mergePass(repo, {bridge: FAKE_BRIDGE, fetch: false, startSuite: (r, br, s) => { started.push([br, s]); return 123; }});
  assert.deepEqual(done.map(d => [d.branch, d.what]), [["b", "failed: test"], ["c", "merged"]]);
  assert.deepEqual(ghCalls().filter(x => x[1] === "merge"), [["pr", "merge", "3", "--squash", "--match-head-commit", c.sha]], "only the passed one merged");
  assert.deepEqual(started, [["a", a.sha]], "a's dead runner restarted; b's live one left alone");
  assert.deepEqual(Object.keys(readRecords(repo)), ["a"], "a waits for its suite");
  const todo = bridgeCalls().find(x => x[0] === "--todo-add");
  assert.equal(todo[1], "PR #2 failed on GitHub: test; fix or drop from live");
  assert.match(todo[5], /passed the fast tier \(tools\/live\.sh --try\)/);
  assert.equal(beatLabel({trying: 1, passed: 2}), "Live merger · 1 trying, 2 passed");
  assert.equal(beatLabel({}), "Live merger");
});

test("live-merge: a passed branch dropped while the pass is looking at it is not merged (to-do #2155)", () => {
  const {dir, repo} = world();
  const c = feature(dir, repo, "c");
  stampWhole(repo, c.sha);
  livePassed(repo, "c", c.sha, {now: at(1)});
  const gh = {prs: {c: {number: 3, state: "OPEN", headRefOid: c.sha}}, checks: {3: [{name: "test", bucket: "pass"}]}};
  setGh({...gh, dropOnChecks: path.join(repo, ".git", "live", "passed.json")});
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, fetch: false}), []);
  assert.deepEqual(ghCalls().filter(x => x[1] === "merge"), []);
  livePassed(repo, "c", c.sha, {now: at(2)});
  setGh(gh);
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, fetch: false}).map(d => d.what), ["merged"]);
});

// PR #450 (to-do #2155): its reviewer's sign-off had queued it, GitHub was green, and the merge queue merged it 90 s after
// the full suite here had failed and dropped it from live.
test("the merge queue never merges a branch that is trying in live or was dropped from it; a passed one it does", () => {
  const {dir, repo} = world();
  const a = feature(dir, repo, "a");
  G(repo, "remote", "set-url", "origin", "git@github.com:O/R.git");
  const state = path.join(dir, "state"), reg = path.join(state, "live-repos.json");
  mkdirSync(state);
  writeFileSync(reg, JSON.stringify({repos: {[repo]: {}}}));
  const head = {sha: a.sha}, merges = [];
  const gh = args => {
    if (args[1] === "view") return {ok: true, out: JSON.stringify({number: 9, state: "OPEN", headRefName: "a", headRefOid: head.sha, labels: [], mergeable: "MERGEABLE"}), err: ""};
    if (args[1] === "checks") return {ok: true, out: JSON.stringify([{name: "test", bucket: "pass"}]), err: ""};
    merges.push(args); return {ok: true, out: "", err: ""};
  };
  withQueue(state, "test", box => box.entries.push({key: "o/r#9", repo: "o/r", number: 9, at: Date.now(), status: "queued", state: "waiting", ui: true, signoff: {ok: true}}));
  const pass = () => { const r = queuePass(state, {gh, liveFile: reg}); assert.deepEqual(r.rows, []); const e = queueLoad(state).entries[0]; return [e.status, e.state, e.why]; };
  const held = why => { const [status, state, w] = pass(); assert.deepEqual([status, state], ["queued", "held"]); assert.match(w, why); assert.deepEqual(merges, []); };

  stampFast(repo, a.sha);
  liveTry(repo, "a", a.sha, {suite: true, spawn: () => {}});
  held(/full suite has not passed/);
  assert.equal(runSuite(repo, "a", a.sha, {bridge: FAKE_BRIDGE, runSuite: () => ({ok: false, out: "not ok 1 - x"}), build: () => {}}), "failed");
  held(/dropped from live: .*full suite failed/);
  head.sha = commit(a.wt, "a2.txt", "2\n", "a newer head nobody tested");
  held(/dropped from live/);
  head.sha = a.sha;
  liveTry(repo, "a", a.sha, {suite: true, spawn: () => {}});
  held(/full suite has not passed/);
  const log = console.log; console.log = () => {};
  try { assert.equal(liveMain([repo, "--drop", "a"]), 0); } finally { console.log = log; }
  held(/dropped from live: by hand/);
  patchRed(repo, "a", a.sha, {outAt: undefined, outWhy: undefined, pulledAt: Date.now(), rec: {sha: a.sha}});
  held(/dropped from live: its checks failed on GitHub/);
  console.log = () => {};
  try { assert.equal(liveMain([repo, "--drop", "a"]), 0); } finally { console.log = log; }
  held(/dropped from live: by hand/);
  stampWhole(repo, a.sha);
  livePassed(repo, "a", a.sha);
  head.sha = "f".repeat(40);
  held(/not the head/);
  head.sha = a.sha;
  assert.equal(pass()[0], "merged");
  assert.equal(merges.length, 1);
  assert.match(liveHold({repo: "o/r", branch: "never-in-live", sha: a.sha}, reg), /no pass in live/, "a repo that uses live: a branch it never had waits for one (#2161)");
  assert.equal(liveHold({repo: "o/other", branch: "a", sha: a.sha}, reg), "", "a repo without live: the queue's own");
});

// To-do #2161: `--merge-signoff` queues a PR before its branch has any record in live, and GitHub's checks alone then merged
// it (PR #450). In a repo that uses live it waits for live's pass at its head; a repo without live merges as before; a hold
// nobody ends files one For Claude to-do after LIVE_HOLD_ROW_MS.
test("a signed-off PR with no live record waits for live's pass at its head; a repo without live merges on green; 24 h held files one to-do", () => {
  const {dir, repo} = world();
  const a = feature(dir, repo, "a");
  G(repo, "remote", "set-url", "origin", "git@github.com:O/R.git");
  const state = path.join(dir, "state"), reg = path.join(state, "live-repos.json");
  mkdirSync(state);
  writeFileSync(reg, JSON.stringify({repos: {[repo]: {}}}));
  const merges = [];
  const gh = args => {
    const r = args[args.indexOf("-R") + 1];
    if (args[1] === "view") return {ok: true, out: JSON.stringify({number: 9, state: merges.some(m => m.includes(r)) ? "MERGED" : "OPEN", headRefName: "a", headRefOid: a.sha, labels: [], mergeable: "MERGEABLE"}), err: ""};
    if (args[1] === "checks") return {ok: true, out: JSON.stringify([{name: "test", bucket: "pass"}]), err: ""};
    merges.push(args); return {ok: true, out: "", err: ""};
  };
  const T0 = Date.UTC(2026, 11, 22, 1, 0);
  withQueue(state, "test", box => {
    box.entries.push({key: "o/r#9", repo: "o/r", number: 9, url: "https://github.com/o/r/pull/9", at: T0, status: "queued", state: "waiting", ui: true, signoff: {ok: true}});
    box.entries.push({key: "o/plain#9", repo: "o/plain", number: 9, url: "https://github.com/o/plain/pull/9", at: T0, status: "queued", state: "waiting", ui: true, signoff: {ok: true}});
  });
  const entryOf = key => queueLoad(state).entries.find(e => e.key === key);

  let r = queuePass(state, {gh, liveFile: reg, now: T0});
  assert.equal(entryOf("o/plain#9").status, "merged", "a repo without live merges on green, as before");
  assert.deepEqual(merges.map(m => m[m.indexOf("-R") + 1]), ["o/plain"]);
  const e = entryOf("o/r#9");
  assert.deepEqual([e.status, e.state], ["queued", "held"]);
  assert.ok(e.why.startsWith(`no pass in live at ${a.sha.slice(0, 9)}: record it with tools/live.sh ${repo} --try a ${a.sha.slice(0, 9)} --worktree <its worktree>`), e.why);
  assert.match(e.why, /tools\/live\.sh .*--try/);
  assert.match(listText(queueLoad(state)), /o\/r#9 held: .*no pass in live/, "--merge-queue-list says why");
  assert.deepEqual(r.rows, []);

  r = queuePass(state, {gh, liveFile: reg, now: T0 + LIVE_HOLD_ROW_MS - 60000});
  assert.deepEqual(r.rows, [], "no to-do before 24 h");
  r = queuePass(state, {gh, liveFile: reg, now: T0 + LIVE_HOLD_ROW_MS});
  assert.equal(r.rows.length, 1, "one For Claude to-do after 24 h held");
  assert.equal(r.rows[0].kind, "for-claude");
  assert.match(r.rows[0].title, /o\/r#9/);
  assert.match(r.rows[0].detail, /no pass in live/);
  const again = queuePass(state, {gh, liveFile: reg, now: T0 + LIVE_HOLD_ROW_MS + 120000});
  assert.deepEqual(again.rows.map(x => x.key), r.rows.map(x => x.key), "the same row (one to-do), not a new one each pass");
  assert.equal(entryOf("o/r#9").state, "held");
  assert.equal(merges.length, 1);

  stampWhole(repo, a.sha);
  livePassed(repo, "a", a.sha);
  r = queuePass(state, {gh, liveFile: reg, now: T0 + LIVE_HOLD_ROW_MS + 240000});
  assert.equal(entryOf("o/r#9").status, "merged", "released once live records a pass at its head");
  assert.deepEqual(r.rows, [], "the to-do ticks itself");
  assert.equal(merges.length, 2);
});

const stamp = d => { const p = n => String(n).padStart(2, "0"); const x = new Date(d.getTime() + 8 * 3600e3); return `${x.getUTCFullYear()}-${p(x.getUTCMonth() + 1)}-${p(x.getUTCDate())} ${p(x.getUTCHours())}:${p(x.getUTCMinutes())}:${p(x.getUTCSeconds())} +0800`; };
const sleepLine = d => `${stamp(d)} Sleep               \tEntering Sleep state due to 'Clamshell Sleep':TCPKeepAlive=active Using Batt (Charge:100%) 12 secs\n`;

test("sleepIn: only a real sleep inside the run counts, in the log's own time zone", () => {
  const from = new Date("2026-12-21T20:42:23.991Z"), to = new Date("2026-12-21T20:44:33.863Z");
  const line = "2026-12-22 04:43:00 +0800 Sleep               \tEntering Sleep state due to 'Clamshell Sleep':TCPKeepAlive=active Using Batt (Charge:100%) 12 secs\n";
  assert.equal(sleepIn(line, from, to).toISOString(), "2026-12-21T20:43:00.000Z");
  assert.equal(sleepIn(line.replace("04:43:00", "04:42:23"), from, to).toISOString(), "2026-12-21T20:42:23.000Z", "the log has whole seconds");
  assert.equal(sleepIn(line.replace("04:43:00", "04:41:00"), from, to), null, "before the run");
  assert.equal(sleepIn(line.replace("04:43:00", "04:46:33"), from, to), null, "after it");
  assert.equal(sleepIn("2026-12-22 04:43:12 +0800 DarkWake            \tDarkWake from Deep Idle\n2026-12-22 04:43:17 +0800 Sleep               \tEntering DarkWake state due to 'x'\n", from, to), null, "no sleep");
  assert.equal(sleepIn("", from, to), null);
});

// answers of the suite's runs in turn; "sleep" = the lid was closed during that run, "fail" = no sleep
function sleepyRun(runs, {noLog = false} = {}) {
  const {dir, repo} = world();
  const a = feature(dir, repo, "a");
  stampFast(repo, a.sha);
  liveTry(repo, "a", a.sha, {suite: true, spawn: () => {}});
  rmSync(BRIDGE_LOG, {force: true}); rmSync(PMSET, {force: true});
  if (!noLog) writeFileSync(PMSET, sleepLine(new Date(Date.now() - 3600e3)));
  const did = [];
  const go = () => runSuite(repo, "a", a.sha, {bridge: FAKE_BRIDGE, build: () => {}, runSuite: (r, s, logFile) => {
    const what = runs[did.length]; did.push(what);
    if (!noLog && /sleep/.test(what)) writeFileSync(PMSET, sleepLine(new Date()));
    else if (!noLog) writeFileSync(PMSET, "");
    writeFileSync(logFile, what);
    if (what === "pass") { stampWhole(r, s); return {ok: true, out: "ok"}; }
    return {ok: false, out: "not ok 1 - run " + did.length};
  }});
  return {repo, a, did, go, inLive: () => "a" in readRecords(repo), todos: () => bridgeCalls().filter(x => x[0] === "--todo-add")};
}

test("the full suite failed and the Mac slept during it: one rerun; green then is a pass, with no to-do (to-do #2153)", () => {
  const w = sleepyRun(["sleep", "pass"]);
  assert.equal(w.go(), "passed");
  assert.deepEqual(w.did, ["sleep", "pass"]);
  assert.equal(readRecords(w.repo).a.state, undefined);
  assert.deepEqual(w.todos(), []);
  const first = suiteLog(w.repo, "a", w.a.sha).replace(/\.log$/, "-slept.log");
  assert.equal(readFileSync(first, "utf8"), "sleep", "the first run's output is kept, apart from the second's");
});

test("the full suite failed with no sleep, or the sleep log cannot be read: dropped after one run, as before", () => {
  for (const opt of [{}, {noLog: true}]) {
    const w = sleepyRun(["fail"], opt);
    assert.equal(w.go(), "failed");
    assert.deepEqual(w.did, ["fail"]);
    assert.ok(!w.inLive()); assert.equal(w.todos().length, 1);
  }
});

test("slept and failed twice: dropped, one to-do; one such rerun per commit, also after --try again", () => {
  const w = sleepyRun(["sleep", "sleep", "sleep"]);
  assert.equal(w.go(), "failed");
  assert.deepEqual(w.did, ["sleep", "sleep"]);
  assert.ok(!w.inLive());
  assert.equal(w.todos().length, 1);
  assert.equal(w.todos()[0][1], "a failed the full suite after --try: run 2");
  assert.match(w.todos()[0][5], /the Mac slept during the first run/);
  liveTry(w.repo, "a", w.a.sha, {suite: true, spawn: () => {}});
  assert.equal(w.go(), "failed");
  assert.equal(w.did.length, 3, "no second rerun at this commit");
});

test("the fast tier's map: changed tests, tests named for or naming a changed file, always the contract and parity tests", () => {
  const tests = ["tests/live.test.mjs", "tests/live-regen.test.mjs", "tests/other.test.mjs", "tests/board-build.test.mjs", "tests/board.test.mjs", ...ALWAYS];
  const text = {"tests/other.test.mjs": 'import x from "../bridge/agents.mjs";', "tests/live-regen.test.mjs": 'import "../tools/live.mjs"'};
  const read = t => text[t] || "";
  assert.deepEqual(testsFor(["tools/live.mjs"], tests, read), [...ALWAYS, "tests/live-regen.test.mjs", "tests/live.test.mjs"].sort());
  assert.deepEqual(testsFor(["bridge/agents.mjs", "tests/board.test.mjs"], tests, read), [...ALWAYS, "tests/board.test.mjs", "tests/other.test.mjs"].sort());
  assert.ok(testsFor(["board/src/Main.purs"], tests, read).includes("tests/board-build.test.mjs"));
  assert.deepEqual(testsFor([], tests, read), [...ALWAYS].sort());
  assert.deepEqual(buildsFor(["tools/x.mjs"]), []);
  // to-do #2031: a shared views file alone is a board source (the board bundles it; the stamp hashes it)
  assert.deepEqual(buildsFor(["views/plan-usage.mjs"]).map(b => b.name), ["board build", "board stamp"]);
  assert.ok(testsFor(["views/plan-usage.mjs"], tests, read).includes("tests/board-build.test.mjs"));
  assert.deepEqual(buildsFor(["docs/views/x.mjs", "views/notes.md"]), []);
  assert.deepEqual(buildsFor(["board/src/A.purs"], f => f !== "board/node_modules").map(b => b.name), ["board npm ci", "board build", "board stamp"]);
  assert.deepEqual(buildsFor(["swift/Sources/A.swift", "app/vendor/BridgeChat/Sources/B.swift", "app/App/Sources/C.swift"]).map(b => b.name),
    ["swift build (app/vendor/BridgeChat)", "swift build (swift)", "app compile (no simulator)"]);
  assert.ok(!JSON.stringify(buildsFor(["app/App/Sources/C.swift"])).includes("test"), "no simulator test run in the tier");
  assert.equal(errorLines("noise\n/x/A.swift:3:1: error: cannot find 'Y' in scope\nmore\n** BUILD FAILED **"), "/x/A.swift:3:1: error: cannot find 'Y' in scope");
  assert.equal(errorLines("a\nb\nc\nd"), "b | c | d", "no error line: the last lines");
  assert.ok(buildsFor(["app/App/Sources/C.swift"]).at(-1).args[1].includes("Secrets.swift"), "the uncommitted Secrets.swift is made as unittest.sh makes it");
  assert.deepEqual(failingTests("ok 1 - a\nnot ok 2 - b # TODO\n  not ok 3 - c\nnot ok 4 - b"), ["b", "c"]);
});

test("fastTier on a real checkout: runs builds then tests, stamps the head on a pass, refuses a dirty tree, no stamp on a failure", () => {
  const {dir, repo} = world();
  const {sha, wt} = feature(dir, repo, "f", "tools/thing.mjs");
  mkdirSync(path.join(wt, "tests"));
  const runs = [];
  const fail = fastTier(wt, {runTests: files => { runs.push(files); return {ok: false, out: "not ok 1 - thing works"}; }});
  assert.equal(fail.ok, false);
  assert.deepEqual(fail.failed, ["thing works"]);
  assert.ok(!existsSync(fastFile(path.join(repo, ".git"), sha)));
  const ok = fastTier(wt, {runTests: files => { runs.push(files); return {ok: true, out: ""}; }});
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.changed, ["tools/thing.mjs"]);
  assert.ok(existsSync(fastFile(path.join(repo, ".git"), sha)));
  writeFileSync(path.join(wt, "tools/thing.mjs"), "changed\n");
  assert.throws(() => fastTier(wt, {runTests: () => ({ok: true})}), /uncommitted changes/);
});

test("fastTier on a board change: the build rewrites bridge/board/ (never committed on a branch), the tests see it, and the checkout gets the committed copy back", () => {
  const {dir, repo} = world();
  commit(repo, "bridge/board/board.js", "main's build\n", "main's built board");
  G(repo, "push", "-q", "origin", "main");
  const {sha, wt} = feature(dir, repo, "b", "board/src/A.purs");
  mkdirSync(path.join(wt, "tests"));
  mkdirSync(path.join(wt, "board/node_modules"), {recursive: true});
  const built = path.join(wt, "bridge/board/board.js");
  const seen = [], argsSeen = [];
  const ok = fastTier(wt, {runStep: b => { if (b.name === "board build") writeFileSync(built, "fresh build\n"); return {ok: true, out: "", err: ""}; },
    runTests: (files, root, args) => { seen.push(readFileSync(built, "utf8")); argsSeen.push(args); return {ok: true, out: ""}; }});
  assert.equal(ok.ok, true, ok.why);
  assert.deepEqual(seen, ["fresh build\n"], "the tests ran on the fresh build");
  // to-do #1418: the built-files checkout test (old name and new) would blame that fresh build: skipped, checked on the commit
  assert.equal(argsSeen[0][0], BUILT_CHECKOUT_SKIP);
  const pat = new RegExp(BUILT_CHECKOUT_SKIP.split("=").slice(1).join("="));
  assert.ok(pat.test("this checkout changes no built file since origin/main (CI's built-files job runs the same check on every PR)"));
  assert.ok(pat.test("this checkout's commit changes no built file since origin/main (CI's built-files job runs the same check on every PR)"));
  assert.ok(!pat.test("--guard counts built files the working tree changed"));
  assert.equal(readFileSync(built, "utf8"), "main's build\n", "the committed copy is back");
  assert.equal(G(wt, "status", "--porcelain", "--untracked-files=no"), "");
  assert.ok(existsSync(fastFile(path.join(repo, ".git"), sha)));
  const fail = fastTier(wt, {runStep: b => { if (b.name === "board build") writeFileSync(built, "fresh build\n"); return {ok: b.name !== "board stamp", out: "", err: "stale"}; }, runTests: () => ({ok: true})});
  assert.equal(fail.ok, false);
  assert.equal(readFileSync(built, "utf8"), "main's build\n", "put back after a failed step too");
  commit(wt, "bridge/board/board.js", "a committed build\n", "oops: the branch commits its build");
  const steps = [];
  const committed = fastTier(wt, {runStep: b => { steps.push(b.name); return {ok: true, out: ""}; }, runTests: () => ({ok: true, out: ""})});
  assert.equal(committed.ok, false);
  assert.match(committed.why, /changes 1 built file\(s\): bridge\/board\/board\.js/);
  assert.deepEqual(steps, [], "refused before any build");
});

// To-do #860: a branch never commits app/vendor, so the checkout's vendored BridgeChat is main's; a branch that changes
// swift/ and app/ together compiled the app against main's swift/ and could not pass. The compile now runs in a throwaway
// copy re-vendored from the branch's own commit (the real app/tools/bridgechat-sync.sh), and the checkout is untouched.
test("fastTier on a swift/ + app/ change: the app compiles against the branch's own swift/, in a copy; the checkout keeps main's vendored copy", () => {
  const {dir, repo} = world();
  const put = (f, t) => { mkdirSync(path.dirname(path.join(repo, f)), {recursive: true}); writeFileSync(path.join(repo, f), t); };
  put("app/tools/bridgechat-sync.sh", readFileSync(path.join(ROOT, "app/tools/bridgechat-sync.sh"), "utf8"));
  chmodSync(path.join(repo, "app/tools/bridgechat-sync.sh"), 0o755);
  put("swift/check-usage-keys.sh", readFileSync(path.join(ROOT, "swift/check-usage-keys.sh"), "utf8"));
  chmodSync(path.join(repo, "swift/check-usage-keys.sh"), 0o755);
  put("swift/Package.swift", "// stub\n"); put("swift/Sources/BridgeChat/Api.swift", "public func old() {}\n");
  put("bridge/board/board.js", "x\n"); put("tests/fixtures/f.json", "{}\n"); put("tests/contract/served.json", "{}\n");
  put("app/App/project.yml", "name: X\n"); put("app/App/Sources/App.swift", "old()\n");
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", "app and swift");
  assert.equal(spawnSync("bash", [path.join(repo, "app/tools/bridgechat-sync.sh"), "--ensure"], {encoding: "utf8"}).status, 0);
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", "main's vendored copy"); G(repo, "push", "-q", "origin", "main");
  const wt = path.join(dir, "wt-sa");
  G(repo, "worktree", "add", "-q", "-b", "sa", wt, "origin/main");
  writeFileSync(path.join(wt, "swift/Sources/BridgeChat/Api.swift"), "public func renamed() {}\n");
  writeFileSync(path.join(wt, "app/App/Sources/App.swift"), "renamed()\n");
  G(wt, "commit", "-q", "-am", "rename across swift/ and app/");
  const sha = G(wt, "rev-parse", "HEAD");
  const vendored = "app/vendor/BridgeChat/Sources/BridgeChat/Api.swift";
  let seen = null;
  const r = fastTier(wt, {runStep: b => {
    if (b.name === "app compile (no simulator)") {
      assert.notEqual(path.resolve(b.dir), path.join(wt, "app/App"), "not in the checkout");
      seen = {api: readFileSync(path.join(b.dir, "../vendor/BridgeChat/Sources/BridgeChat/Api.swift"), "utf8"), app: readFileSync(path.join(b.dir, "Sources/App.swift"), "utf8"), dir: b.dir};
    }
    return {ok: true, out: "", err: ""};
  }, runTests: () => ({ok: true, out: ""})});
  assert.equal(r.ok, true, r.why);
  assert.deepEqual({api: seen.api, app: seen.app}, {api: "public func renamed() {}\n", app: "renamed()\n"}, "the branch's swift/ and app/");
  assert.ok(!existsSync(seen.dir), "the copy is removed");
  assert.equal(readFileSync(path.join(wt, vendored), "utf8"), "public func old() {}\n", "the checkout keeps main's vendored copy");
  assert.equal(G(wt, "status", "--porcelain"), "");
  assert.ok(existsSync(fastFile(path.join(repo, ".git"), sha)));
});

test("tools/live.sh --try is wired: usage names it", () => {
  const r = spawnSync("sh", [path.join(ROOT, "tools/live.sh")], {encoding: "utf8"});
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--passed\|--try <branch> <sha>/);
});

// a repo without tools/test-clean-home.sh names its own local tests in .roundhouse.json "checks" (to-do #1996)
function checkedFeature(dir, repo, name, checks) {
  const wt = path.join(dir, "wt-" + name);
  G(repo, "worktree", "add", "-q", "-b", name, wt, "origin/main");
  G(wt, "rm", "-q", "tools/test-clean-home.sh");
  commit(wt, ".roundhouse.json", JSON.stringify({checks}), "config");
  return {sha: G(wt, "rev-parse", "HEAD"), wt};
}

test("--try in a repo with .roundhouse.json checks runs them on the head, records it passed (no suite), stamps it once", () => {
  const {dir, repo} = world();
  const {sha, wt} = checkedFeature(dir, repo, "chk", [{name: "unit", command: "swift test"}]);
  assert.deepEqual(localChecks(repo, sha), [{name: "unit", command: "swift test"}]);
  const ran = [];
  assert.throws(() => liveTry(repo, "chk", sha, {worktree: wt, runChecks: (d, c) => { ran.push([d, c]); return {ok: false, why: "local check \"unit\" failed"}; }, fast: () => assert.fail("not the fast tier"), spawn: () => assert.fail("no suite")}),
    /local checks failed .*local check "unit" failed; nothing recorded/);
  assert.deepEqual(readRecords(repo), {});
  const {rec} = liveTry(repo, "chk", sha, {worktree: wt, step: 3, now: at(1), runChecks: (d, c) => { ran.push([d, c]); return {ok: true}; }, fast: () => assert.fail("not the fast tier"), spawn: () => assert.fail("no suite")});
  assert.deepEqual(rec, {sha, at: at(1).toISOString(), worktree: wt, step: 3});
  assert.equal(ran.length, 2);
  assert.equal(ran[1][0], wt);
  liveTry(repo, "chk", sha, {worktree: wt, runChecks: () => assert.fail("a stamped head does not run again"), spawn: () => {}});
  // no checkout of that commit: refused
  const other = commit(wt, "more.txt", "m\n", "more");
  G(wt, "checkout", "-q", "--detach", "HEAD~1");
  assert.throws(() => liveTry(repo, "chk", other, {runChecks: () => ({ok: true}), spawn: () => {}}), /neither --worktree nor .* has it checked out/);
});

test("runLocalChecks runs each command in the checkout and stops at the first failure with its output tail", () => {
  const dir = path.join(BASE, "rl"); mkdirSync(dir);
  assert.deepEqual(runLocalChecks(dir, [{name: "a", command: "echo hi > out.txt"}, {name: "b", command: "test -f out.txt; echo done"}]), {ok: true, tail: "done"});
  const r = runLocalChecks(dir, [{name: "bad", command: "echo boom 1>&2; exit 3"}, {name: "never", command: "touch never.txt"}]);
  assert.equal(r.ok, false);
  assert.match(r.why, /"bad" failed \(exit 3\): boom/);
  assert.equal(existsSync(path.join(dir, "never.txt")), false);
});
