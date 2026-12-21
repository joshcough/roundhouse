// tests/live.test.mjs — the local `live` branch (to-do #377): tools/live.mjs (--passed, --build), tools/live-merge.mjs (one
// pass) and tools/update-live.sh, on throwaway git repos with a bare "origin", a fake gh (state in a JSON file) and a fake
// bridge CLI that only logs its arguments. Nothing real is read or written; nothing is pushed.
import test from "node:test";
import assert from "node:assert/strict";
import {cpSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, chmodSync} from "node:fs";
import path from "node:path";
import {execFileSync, spawnSync, spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {livePassed, liveBuild, liveFile, lockFile, readRecords, recordList, registeredRepos} from "../tools/live.mjs";
import {mergePass, checksOf, MIN_EVERY_S, NO_CHECKS_GRACE_MS, MAX_RETRIES, RETRY_WAIT_MS, SLOW_RETRY_WAIT_MS, CATCH_UP_WAIT_MS, reposFor} from "../tools/live-merge.mjs";
import {readReds, redOf, patchRed, redsFile} from "../tools/live-reds.mjs";
import {mergerBranches} from "../tools/ci-watch.mjs";
import {RERUN_START_MS, RERUN_END_MS} from "../tools/rerun-once.mjs";
import {ownCode, SETTLE_MS} from "../tools/own-code.mjs";
import {tempDir, stopFirst} from "./helpers/temp.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = realpathSync(tempDir(test, "rh-live-"));
const ENV = {GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null"};
Object.assign(process.env, ENV);

// The fake gh: answers `pr view <branch>`, `pr checks <n>` and `pr merge <n>` from $FAKE_GH_STATE; logs each call.
const BIN = path.join(BASE, "bin"), GH_STATE = path.join(BASE, "gh.json"), BRIDGE_LOG = path.join(BASE, "bridge.log");
mkdirSync(BIN);
writeFileSync(path.join(BIN, "gh"), `#!/usr/bin/env node
const fs = require("fs"); const f = process.env.FAKE_GH_STATE; const a = process.argv.slice(2);
fs.appendFileSync(f + ".log", JSON.stringify(a) + "\\n");
const st = JSON.parse(fs.readFileSync(f, "utf8"));
if (a[0] === "pr" && a[1] === "view") { const p = st.prs[a[2]]; if (!p) { console.error("no pull requests found for branch \\"" + a[2] + "\\""); process.exit(1); } console.log(JSON.stringify(p)); }
else if (a[0] === "pr" && a[1] === "checks") { const c = (st.checks || {})[a[2]]; if (!c) { console.error("no checks reported on the '" + a[2] + "' branch"); process.exit(1); } console.log(JSON.stringify(c)); process.exit(c.some(x => x.bucket === "pending") ? 8 : 0); }
else if (a[0] === "pr" && a[1] === "merge" && (st.unmergeable || []).includes(Number(a[2]))) { console.error("X Pull request o/r#" + a[2] + " is not mergeable: the merge commit cannot be cleanly created."); process.exit(1); }
else if (a[0] === "pr" && a[1] === "merge") { if (st.touch) fs.appendFileSync(st.touch, "\\n// changed\\n"); for (const p of Object.values(st.prs)) if (String(p.number) === a[2]) p.state = "MERGED"; fs.writeFileSync(f, JSON.stringify(st)); }
else if (a[0] === "pr" && a[1] === "comment") { }
else if (a[0] === "run" && a[1] === "view") { const r = (st.runs || {})[a[2]]; if (!r) { console.error("could not find any workflow run with ID " + a[2]); process.exit(1); } console.log(JSON.stringify(r)); }
else if (a[0] === "run" && a[1] === "rerun") { if (st.rerunFails) { console.error("run 1 cannot be rerun; its workflow file may be broken"); process.exit(1); } }
else if (a[0] === "api") { const r = (st.api || {})[a[1]]; if (!r || r.code) { console.error((r && r.err) || "gh: Not Found (HTTP 404)"); process.exit(1); } console.log(JSON.stringify(r.out)); }
else { console.error("fake gh: unknown " + a.join(" ")); process.exit(1); }
`);
chmodSync(path.join(BIN, "gh"), 0o755);
const FAKE_BRIDGE = path.join(BASE, "fake-bridge.mjs");
writeFileSync(FAKE_BRIDGE, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(BRIDGE_LOG)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (fs.existsSync(${JSON.stringify(BRIDGE_LOG + ".down")})) { console.error("could not reach the bridge"); process.exit(1); }
if (process.argv[2] === "--todo-add") console.log("to-do #77 added: " + process.argv[3]);`);
process.env.PATH = BIN + path.delimiter + process.env.PATH;
process.env.FAKE_GH_STATE = GH_STATE;
const REG = path.join(BASE, "live-repos.json");
process.env.LIVE_REPOS_FILE = REG; // never the real bridge state
const setGh = st => { writeFileSync(GH_STATE, JSON.stringify(st)); rmSync(GH_STATE + ".log", {force: true}); };
const ghCalls = () => existsSync(GH_STATE + ".log") ? readFileSync(GH_STATE + ".log", "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];
const bridgeCalls = () => existsSync(BRIDGE_LOG) ? readFileSync(BRIDGE_LOG, "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];

const G = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], {encoding: "utf8"}).trim();
const commit = (dir, file, text, msg) => { writeFileSync(path.join(dir, file), text); G(dir, "add", file); G(dir, "commit", "-q", "-m", msg); return G(dir, "rev-parse", "HEAD"); };
const branch = (repo, name, file, text) => { G(repo, "checkout", "-q", "-b", name, "origin/main"); const sha = commit(repo, file, text, name); G(repo, "push", "-q", "origin", name); G(repo, "checkout", "-q", "main"); return sha; };

// A fresh origin (bare) + clone with one commit on main.
let n = 0;
function world() {
  const dir = path.join(BASE, "w" + (++n)), origin = path.join(dir, "origin.git"), repo = path.join(dir, "repo");
  mkdirSync(dir);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], {stdio: "ignore"});
  G(repo, "checkout", "-q", "-b", "main");
  commit(repo, "base.txt", "base\n", "base");
  G(repo, "push", "-q", "-u", "origin", "main");
  return {dir, origin, repo};
}
const at = i => new Date(Date.UTC(2026, 11, 14, 10, i));

test("--passed records the full sha in the repo's common git dir, also from a worktree", () => {
  const {dir, repo} = world();
  const sha = branch(repo, "feat", "a.txt", "a\n");
  const wt = path.join(dir, "wt");
  G(repo, "worktree", "add", "-q", wt, "feat");
  const rec = livePassed(wt, "feat", sha.slice(0, 7), {worktree: wt, step: 4, now: at(1)});
  assert.equal(rec.sha, sha);
  assert.equal(liveFile(wt), path.join(repo, ".git", "live", "passed.json"));
  assert.deepEqual(readRecords(repo).feat, {sha, at: at(1).toISOString(), worktree: wt, step: 4});
  assert.throws(() => livePassed(repo, "feat", "0000000"), /no commit/);
});

test("a repo with tools/test-clean-home.sh: --passed needs that script's whole-suite pass on exactly that commit (to-do #419)", () => {
  const {repo} = world();
  G(repo, "checkout", "-q", "-b", "stamped", "origin/main");
  for (const f of ["tools/test-clean-home.sh", "tools/suite-lock.mjs", "tools/file-lock.mjs", "tests/helpers/node-on-path.mjs"]) { mkdirSync(path.dirname(path.join(repo, f)), {recursive: true}); writeFileSync(path.join(repo, f), readFileSync(path.join(ROOT, f))); }
  chmodSync(path.join(repo, "tools/test-clean-home.sh"), 0o755);
  writeFileSync(path.join(repo, "tests/ok.test.mjs"), 'import test from "node:test"; test("ok", () => {});\n');
  G(repo, "add", "."); G(repo, "commit", "-q", "-m", "suite");
  const sha = G(repo, "rev-parse", "HEAD"), clean = args => spawnSync(path.join(repo, "tools/test-clean-home.sh"), args, {encoding: "utf8"});
  assert.throws(() => livePassed(repo, "stamped", sha), /no whole-suite pass recorded/, "a claim with no run is refused");
  assert.equal(clean(["--test-shard=1/3"]).status, 0);
  assert.throws(() => livePassed(repo, "stamped", sha), /no whole-suite pass recorded/, "a shard is not the whole suite");
  writeFileSync(path.join(repo, "base.txt"), "edited, not committed\n");
  assert.match(clean([]).stderr, /no stamp/);
  assert.throws(() => livePassed(repo, "stamped", sha), /no whole-suite pass recorded/, "a dirty tree is not that commit");
  G(repo, "checkout", "-q", "base.txt");
  assert.match(clean(["--test-concurrency=1"]).stderr, /stamped/);
  assert.equal(livePassed(repo, "stamped", sha).sha, sha);
  const next = commit(repo, "b.txt", "b\n", "later");
  assert.throws(() => livePassed(repo, "stamped", next), /no whole-suite pass recorded/, "a later commit needs its own run");
  G(repo, "checkout", "-q", "main");
});

test("--build: origin/main + passed open PRs at their sha, oldest first; conflicts, moved heads and missing PRs skipped; merged ones dropped; nothing pushed", () => {
  const {origin, repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  const b = branch(repo, "b", "b.txt", "b\n");
  const c = branch(repo, "c", "a.txt", "clash\n");   // conflicts with a
  const d = branch(repo, "d", "d.txt", "d\n");       // head moved after the tests
  const e = branch(repo, "e", "e.txt", "e\n");       // merged already
  const f = branch(repo, "f", "f.txt", "f\n");       // no PR
  livePassed(repo, "b", b, {now: at(2)});
  livePassed(repo, "a", a, {now: at(1)});
  livePassed(repo, "c", c, {now: at(3)});
  livePassed(repo, "d", d, {now: at(4)});
  livePassed(repo, "e", e, {now: at(5)});
  livePassed(repo, "f", f, {now: at(6)});
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a}, b: {number: 2, state: "OPEN", headRefOid: b}, c: {number: 3, state: "OPEN", headRefOid: c},
    d: {number: 4, state: "OPEN", headRefOid: "f".repeat(40)}, e: {number: 5, state: "MERGED", headRefOid: e}}});
  const lines = [];
  const r = liveBuild(repo, {log: s => lines.push(s)});
  assert.deepEqual(r.merged.map(x => x.branch), ["a", "b"]);
  assert.deepEqual(r.skipped.map(x => x.branch), ["c", "d", "f"]);
  assert.match(r.skipped[0].why, /conflicts with what is already in live: a\.txt/);
  assert.match(r.skipped[1].why, /head is f{9}/);
  assert.deepEqual(r.dropped.map(x => x.branch), ["e"]);
  assert.ok(!("e" in readRecords(repo)) && "c" in readRecords(repo));
  assert.equal(G(repo, "rev-parse", "live"), r.live);
  assert.equal(G(repo, "rev-parse", "live^2"), b);
  assert.equal(G(repo, "rev-parse", "live^1^2"), a);
  assert.equal(G(repo, "rev-parse", "live^1^1"), G(repo, "rev-parse", "origin/main"));
  assert.equal(G(repo, "show", "live:a.txt"), "a");
  assert.ok(lines.some(l => /^live is [0-9a-f]{9}: origin\/main \+ 2 branches \(only refs\/heads\/live moved; no checkout touched\)$/.test(l)));
  assert.equal(G(origin, "branch", "--list", "live"), "", "live never reaches origin");
  assert.equal(G(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main", "the checkout is untouched");
  assert.ok(!ghCalls().some(c => c[1] === "merge"), "--build never merges a PR");
});

test("--build refuses while live is checked out in a worktree of the repo", () => {
  const {dir, repo} = world();
  setGh({prs: {}});
  liveBuild(repo, {fetch: false});
  G(repo, "worktree", "add", "-q", path.join(dir, "on-live"), "live");
  assert.throws(() => liveBuild(repo, {fetch: false}), /live is checked out/);
});

test("live.sh runs from the shell: --passed, --list, --build", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a}}});
  const sh = (...args) => spawnSync(path.join(ROOT, "tools", "live.sh"), [repo, ...args], {encoding: "utf8"});
  assert.match(sh("--passed", "a", a, "--worktree", "/x/wt", "--step", "3").stdout, /recorded a passed/);
  assert.match(sh("--list").stdout, /\ba\s+[0-9a-f]{9}\s+\/x\/wt\s+step 3/);
  const b = sh("--build");
  assert.equal(b.status, 0, b.stderr);
  assert.match(b.stdout, /merged a: PR #1/);
  assert.equal(sh("--bogus").status, 2);
});

// To-do #542: two --build runs at once (a worker's and update-bridges.sh) raced on .git/live/regen.json.tmp and one
// skipped good branches. Now one waits for the other; a dead holder's lock is taken over; a wait is bounded and fails loudly.
const liveSh = (repo, args, env = {}) => {
  let out = "", err = "";
  const p = new Promise(resolve => {
  const c = spawn(path.join(ROOT, "tools", "live.sh"), [repo, ...args], {env: {...process.env, ...env}});
  c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
  c.on("close", status => resolve({status, stdout: out, stderr: err}));
  });
  p.output = () => out;
  return p;
};
// Wait for the real event (the child printing a line), not a fixed sleep, so it holds under load.
const untilOutput = async (p, re, ms = 60000) => {
  const end = Date.now() + ms;
  while (!re.test(p.output())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${re} in: ${p.output()}`);
    await new Promise(r => setTimeout(r, 20));
  }
};
function twoPassed() {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n"), b = branch(repo, "b", "b.txt", "b\n");
  livePassed(repo, "a", a, {now: at(1)}); livePassed(repo, "b", b, {now: at(2)});
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a}, b: {number: 2, state: "OPEN", headRefOid: b}}});
  return repo;
}
test("two --build runs at once both finish with every branch merged; neither skips (to-do #542)", async () => {
  const repo = twoPassed();
  const runs = await Promise.all([liveSh(repo, ["--build"]), liveSh(repo, ["--build"]), liveSh(repo, ["--passed", "a", G(repo, "rev-parse", "a")])]);
  for (const r of runs) assert.equal(r.status, 0, r.stderr);
  for (const r of runs.slice(0, 2)) { assert.match(r.stdout, /merged a: PR #1/); assert.match(r.stdout, /merged b: PR #2/); assert.doesNotMatch(r.stdout, /skipped/); }
  assert.deepEqual(Object.keys(readRecords(repo)).sort(), ["a", "b"]);
  assert.equal(G(repo, "show", "live:b.txt"), "b");
  assert.ok(!existsSync(lockFile(repo)), "the lock is gone after both runs");
});
test("--build waits for a live lock held by a running process, takes over a dead one's, and gives up loudly after the wait (to-do #542)", async () => {
  const repo = twoPassed();
  const hold = pid => writeFileSync(lockFile(repo), JSON.stringify({pid, at: new Date().toISOString(), what: "test"}));
  hold(process.pid);
  const waiting = liveSh(repo, ["--build", "--no-fetch"]);
  await untilOutput(waiting, /waiting for another live run/);
  assert.notEqual(spawnSync("git", ["-C", repo, "rev-parse", "-q", "--verify", "refs/heads/live"]).status, 0, "nothing built while the lock is held");
  rmSync(lockFile(repo));
  const w = await waiting;
  assert.equal(w.status, 0, w.stderr);
  assert.match(w.stdout, /waiting for another live run \(pid \d+, test\)/);
  assert.match(w.stdout, /merged b: PR #2/);
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  hold(dead);
  const s = await liveSh(repo, ["--build", "--no-fetch"]);
  assert.equal(s.status, 0, s.stderr);
  assert.match(s.stdout, /took over a stale live lock/);
  hold(process.pid);
  const t = await liveSh(repo, ["--build", "--no-fetch"], {LIVE_LOCK_WAIT_MS: "600"});
  assert.equal(t.status, 1);
  assert.match(t.stderr, /still holds .*nothing was skipped/);
  rmSync(lockFile(repo));
});

test("live-merge: green checks squash-merge at the tested sha and tick the worker's step; a red check adds a to-do and drops it; pending waits", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  const b = branch(repo, "b", "b.txt", "b\n");
  const c = branch(repo, "c", "c.txt", "c\n");
  livePassed(repo, "a", a, {worktree: "/wt/a", step: 5, now: at(1)});
  livePassed(repo, "b", b, {worktree: "/wt/b", step: 6, now: at(2)});
  livePassed(repo, "c", c, {now: at(3)});
  setGh({prs: {a: {number: 11, state: "OPEN", headRefOid: a}, b: {number: 12, state: "OPEN", headRefOid: b}, c: {number: 13, state: "OPEN", headRefOid: c}},
    checks: {11: [{name: "test", bucket: "pass"}, {name: "lint", bucket: "skipping"}], 12: [{name: "test", bucket: "fail"}, {name: "board", bucket: "pass"}], 13: [{name: "test", bucket: "pending"}]}});
  rmSync(BRIDGE_LOG, {force: true});
  const done = mergePass(repo, {bridge: FAKE_BRIDGE});
  assert.deepEqual(done.map(d => [d.branch, d.what]), [["a", "merged"], ["b", "failed: test"]]);
  const merges = ghCalls().filter(x => x[1] === "merge");
  assert.deepEqual(merges, [["pr", "merge", "11", "--squash", "--match-head-commit", a]]);
  assert.ok(!ghCalls().some(x => x[1] === "comment"), "a merge on green checks leaves no comment");
  const calls = bridgeCalls();
  assert.deepEqual(calls[0], ["--agent-step", "/wt/a", "5"]);
  assert.equal(calls[1][0], "--todo-add");
  assert.equal(calls[1][1], "PR #12 failed on GitHub: test; fix or drop from live");
  assert.deepEqual(calls[1].slice(2, 4), ["--kind", "for-claude"]);
  assert.equal(calls.length, 2, "no tick for the failed one");
  assert.deepEqual(recordList(repo).map(r => r.branch), ["c"], "merged and failed dropped; pending kept");
  // live was rebuilt: origin/main (the fake merge does not land on origin) + c
  assert.equal(G(repo, "rev-parse", "live^2"), c);
  // the next pass with c still pending does nothing
  rmSync(BRIDGE_LOG, {force: true});
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE}), []);
  assert.deepEqual(bridgeCalls(), []);
});

test("live-merge: a PR already merged is ticked and dropped; no checks yet waits out its grace; the loop polls at most every 2 minutes", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  const b = branch(repo, "b", "b.txt", "b\n");
  livePassed(repo, "a", a, {worktree: "/wt/a", step: 2, now: at(1)});
  livePassed(repo, "b", b, {now: at(2)});
  setGh({prs: {a: {number: 1, state: "MERGED", headRefOid: a}, b: {number: 2, state: "OPEN", headRefOid: b}}});
  assert.equal(checksOf(repo, 2).state, "none");
  rmSync(BRIDGE_LOG, {force: true});
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: at(3)}).map(d => d.what), ["merged already"]);
  assert.deepEqual(bridgeCalls(), [["--agent-step", "/wt/a", "2"]]);
  assert.deepEqual(recordList(repo).map(r => r.branch), ["b"]);
  assert.equal(MIN_EVERY_S, 120);
  setGh({prs: {b: {number: 2, state: "OPEN", headRefOid: b}}, checks: {2: [{name: "test", bucket: "pending"}]}});
  const once = spawnSync(process.execPath, [path.join(ROOT, "tools", "live-merge.mjs"), repo, "--once", "--every", "5", "--bridge", FAKE_BRIDGE], {encoding: "utf8"});
  assert.equal(once.status, 0, once.stderr);
});

test("update-live.sh: checks out the source's live, or goes back to origin/main when there is none", () => {
  const {dir, origin, repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  const checkout = path.join(dir, "bridge-checkout");
  execFileSync("git", ["clone", "-q", origin, checkout], {stdio: "ignore"});
  const up = () => spawnSync(path.join(ROOT, "tools", "update-live.sh"), [checkout, repo], {encoding: "utf8"});
  let r = up();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no live/);
  assert.equal(G(checkout, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a}}});
  livePassed(repo, "a", a);
  const live = liveBuild(repo).live;
  r = up();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(G(checkout, "rev-parse", "--abbrev-ref", "HEAD"), "live");
  assert.equal(G(checkout, "rev-parse", "HEAD"), live);
  // a rebuilt live (not a fast-forward) is taken too
  G(repo, "branch", "-D", "live");
  r = up();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(G(checkout, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.equal(spawnSync(path.join(ROOT, "tools", "update-live.sh"), [checkout], {encoding: "utf8"}).status, 2);
});

test("--passed registers the repo (once, by its main folder, also from a worktree); live-merge --recorded covers every registered repo", () => {
  rmSync(REG, {force: true});
  const one = world(), two = world();
  const a = branch(one.repo, "a", "a.txt", "a\n");
  const wt = path.join(one.dir, "wt-a");
  G(one.repo, "worktree", "add", "-q", wt, "a");
  livePassed(wt, "a", a, {worktree: wt});
  const b = branch(two.repo, "b", "b.txt", "b\n");
  livePassed(two.repo, "b", b);
  livePassed(two.repo, "b", b);
  assert.deepEqual(registeredRepos(REG).sort(), [one.repo, two.repo].sort());
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(REG, "utf8")).repos).length, 2);
  assert.deepEqual(reposFor(["/x/given", "--every", "300"], () => ["/y"]), ["/x/given"], "no --recorded: only the repos given");
  assert.deepEqual(reposFor(["--recorded", "/x/given", "--bridge", "/b.mjs"], () => ["/x/given", "/y"]), ["/x/given", "/y"]);
  // the launch agent's shape: --recorded alone is a valid command line
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a}, b: {number: 2, state: "OPEN", headRefOid: b}}, checks: {1: [{name: "t", bucket: "pending"}], 2: [{name: "t", bucket: "pending"}]}});
  const once = spawnSync(process.execPath, [path.join(ROOT, "tools", "live-merge.mjs"), "--recorded", "--once", "--bridge", FAKE_BRIDGE], {encoding: "utf8", env: {...process.env}});
  assert.equal(once.status, 0, once.stderr);
  const asked = ghCalls().filter(x => x[0] === "pr" && x[1] === "view").map(x => x[2]).sort();
  assert.deepEqual(asked, ["a", "b"], "both registered repos were checked");
});

test("live-merge: no checks will ever run and none are required: merged on the local tests, with a comment that says so", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");   // no checks at all
  const b = branch(repo, "b", "b.txt", "b\n");   // GitHub never started its job (billing)
  const c = branch(repo, "c", "c.txt", "c\n");   // a real failure next to a not-started one
  livePassed(repo, "a", a, {now: at(1)});
  livePassed(repo, "b", b, {now: at(2)});
  livePassed(repo, "c", c, {now: at(3)});
  const notStarted = {out: [{message: "The job was not started because recent account payments have failed or your spending limit needs to be increased."}]};
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a, baseRefName: "main"}, b: {number: 2, state: "OPEN", headRefOid: b, baseRefName: "main"}, c: {number: 3, state: "OPEN", headRefOid: c, baseRefName: "main"}}, rerunFails: true,
    checks: {2: [{name: "changelog", bucket: "fail", link: "https://github.com/o/r/actions/runs/9/job/77"}], 3: [{name: "changelog", bucket: "fail", link: "https://github.com/o/r/actions/runs/9/job/77"}, {name: "test", bucket: "fail", link: "https://github.com/o/r/actions/runs/9/job/78"}]},
    api: {"repos/{owner}/{repo}/check-runs/77/annotations": notStarted, "repos/{owner}/{repo}/check-runs/78/annotations": {out: [{message: "Process completed with exit code 1."}]},
      "repos/{owner}/{repo}/rules/branches/main": {out: []}, "repos/{owner}/{repo}/branches/main/protection/required_status_checks": {code: 1, err: "gh: Branch not protected (HTTP 404)"}}});
  // inside the grace a PR with no checks waits (they may still be queued)
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+at(1) + NO_CHECKS_GRACE_MS - 1000)}).map(d => [d.branch, d.what]), [["b", "merged without checks (local tests)"], ["c", "failed: changelog, test"]]);
  assert.match(ghCalls().find(x => x[1] === "comment" && x[2] === "2")[4], /GitHub never started its checks \(changelog: "The job was not started"\)/);
  rmSync(BRIDGE_LOG, {force: true}); rmSync(GH_STATE + ".log", {force: true});
  const done = mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+at(1) + NO_CHECKS_GRACE_MS)});
  assert.deepEqual(done.map(d => [d.branch, d.what]), [["a", "merged without checks (local tests)"]]);
  const comments = ghCalls().filter(x => x[1] === "comment");
  assert.equal(comments.length, 1);
  assert.equal(comments[0][2], "1");
  assert.match(comments[0][4], /without GitHub's checks: no GitHub checks ran on this PR\. main has no required checks, so this went in on the local tests/);
  assert.deepEqual(recordList(repo), []);
});

test("live-merge: no checks but main requires some (or the rules cannot be read): one to-do, never merged, the record stays", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  livePassed(repo, "a", a, {now: at(1)});
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a, baseRefName: "main"}}, api: {"repos/{owner}/{repo}/rules/branches/main": {out: [{type: "required_status_checks"}]}}});
  rmSync(BRIDGE_LOG, {force: true});
  const later = new Date(+at(1) + NO_CHECKS_GRACE_MS + 1);
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: later}), []);
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: later}), []);
  assert.ok(!ghCalls().some(x => x[1] === "merge"));
  const todos = bridgeCalls().filter(c => c[0] === "--todo-add");
  assert.equal(todos.length, 1, "one to-do, not one a pass");
  assert.match(todos[0][1], /^PR #1 cannot merge: no checks ran$/);
  assert.deepEqual(recordList(repo).map(r => r.branch), ["a"]);
  // rules unreadable (no rights, no network): unknown is not "none required"
  const {repo: r2} = world();
  const b = branch(r2, "b", "b.txt", "b\n");
  livePassed(r2, "b", b, {now: at(1)});
  setGh({prs: {b: {number: 2, state: "OPEN", headRefOid: b, baseRefName: "main"}}, api: {}});
  assert.deepEqual(mergePass(r2, {bridge: FAKE_BRIDGE, now: later}), []);
  assert.ok(!ghCalls().some(x => x[1] === "merge"));
});

test("live-merge: a merged PR's clean worktree at the tested sha is removed; one with changes or a newer head is kept", () => {
  const {dir, repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n"), b = branch(repo, "b", "b.txt", "b\n");
  const wa = path.join(dir, "wt-a"), wb = path.join(dir, "wt-b");
  G(repo, "worktree", "add", "-q", wa, "a");
  G(repo, "worktree", "add", "-q", wb, "b");
  writeFileSync(path.join(wb, "scratch.txt"), "work in progress\n");
  livePassed(repo, "a", a, {worktree: wa, step: 4, now: at(1)});
  livePassed(repo, "b", b, {worktree: wb, step: 4, now: at(2)});
  setGh({prs: {a: {number: 1, state: "MERGED", headRefOid: a}, b: {number: 2, state: "MERGED", headRefOid: b}}});
  const lines = [];
  mergePass(repo, {bridge: FAKE_BRIDGE, log: s => lines.push(s)});
  assert.ok(!existsSync(wa), "clean worktree removed");
  assert.ok(existsSync(path.join(wb, "scratch.txt")), "a worktree with changes is kept");
  assert.ok(lines.some(l => /worktree .*wt-b kept: it has changes/.test(l)));
  assert.equal(G(repo, "rev-parse", "a"), a, "the branch itself stays");
});

test("--build leaves a person's main checkout as it was: HEAD, index and files, even with work in progress", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  livePassed(repo, "a", a, {now: at(1)});
  writeFileSync(path.join(repo, "base.txt"), "his edit\n");
  writeFileSync(path.join(repo, "new.txt"), "untracked\n");
  G(repo, "add", "new.txt");
  const before = {head: G(repo, "rev-parse", "HEAD"), branch: G(repo, "rev-parse", "--abbrev-ref", "HEAD"), status: G(repo, "status", "--porcelain")};
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a}}});
  liveBuild(repo, {fetch: false});
  assert.deepEqual({head: G(repo, "rev-parse", "HEAD"), branch: G(repo, "rev-parse", "--abbrev-ref", "HEAD"), status: G(repo, "status", "--porcelain")}, before);
  assert.equal(readFileSync(path.join(repo, "base.txt"), "utf8"), "his edit\n");
  assert.equal(G(repo, "show", "live:a.txt"), "a");
});

test("update-live.sh never switches the source repo, a worktree of it, a checkout with changes or one on another branch", () => {
  const {dir, origin, repo} = world();
  setGh({prs: {}});
  liveBuild(repo, {fetch: false});
  const up = (c, s = repo) => spawnSync(path.join(ROOT, "tools", "update-live.sh"), [c, s], {encoding: "utf8"});
  let r = up(repo);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /never switched/);
  const wt = path.join(dir, "wt");
  G(repo, "worktree", "add", "-q", "-b", "side", wt, "main");
  assert.equal(up(wt).status, 3);
  assert.equal(G(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  const checkout = path.join(dir, "bridge-checkout");
  execFileSync("git", ["clone", "-q", origin, checkout], {stdio: "ignore"});
  writeFileSync(path.join(checkout, "base.txt"), "local edit\n");
  r = up(checkout);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /uncommitted changes/);
  G(checkout, "checkout", "-q", "--", "base.txt");
  G(checkout, "checkout", "-q", "-b", "feature");
  r = up(checkout);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /is on feature/);
  G(checkout, "checkout", "-q", "main");
  assert.equal(up(checkout).status, 0);
});

test("live-merge: a private repo whose plan has no rules or protection cannot require checks: no checks there merges", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  livePassed(repo, "a", a, {now: at(1)});
  const lacks = {code: 1, err: "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)"};
  setGh({prs: {a: {number: 1, state: "OPEN", headRefOid: a, baseRefName: "master"}}, api: {"repos/{owner}/{repo}/rules/branches/master": lacks}});
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+at(1) + NO_CHECKS_GRACE_MS)}).map(d => d.what), ["merged without checks (local tests)"]);
  assert.match(ghCalls().find(x => x[1] === "comment")[4], /master has no required checks/);
});

test("live-merge: a job cancelled, not acquired by a runner or timed out waiting for one is rerun and stays in live; only a real failure drops (to-do #431)", () => {
  const {repo} = world();
  const job = (run, id) => `https://github.com/o/r/actions/runs/${run}/job/${id}`;
  const names = ["cancelled", "noRunner", "queuedOut", "hung", "red", "external", "waiting"];
  const sha = {};
  names.forEach((b, i) => { sha[b] = branch(repo, b, b + ".txt", b + "\n"); livePassed(repo, b, sha[b], {now: at(i + 1)}); });
  const prs = {}; names.forEach((b, i) => { prs[b] = {number: i + 1, state: "OPEN", headRefOid: sha[b], baseRefName: "main"}; });
  setGh({prs,
    checks: {
      1: [{name: "ios-app", bucket: "cancel", state: "CANCELLED", link: job(101, 201)}, {name: "swift-vendor", bucket: "cancel", state: "CANCELLED", link: job(101, 202)}, {name: "test", bucket: "pass", state: "SUCCESS", link: job(100, 200)}],
      2: [{name: "ios-app", bucket: "fail", state: "FAILURE", link: job(102, 203)}],
      3: [{name: "ios-app", bucket: "fail", state: "TIMED_OUT", link: job(103, 204)}],
      4: [{name: "test", bucket: "fail", state: "TIMED_OUT", link: job(104, 205)}],
      5: [{name: "test", bucket: "fail", state: "FAILURE", link: job(105, 206)}, {name: "ios-app", bucket: "cancel", state: "CANCELLED", link: job(105, 207)}],
      6: [{name: "vendor-check", bucket: "cancel", state: "CANCELLED", link: "https://ci.example/build/9"}],
      7: [{name: "ios-app", bucket: "cancel", state: "CANCELLED", link: job(107, 208)}, {name: "test", bucket: "pending", state: "IN_PROGRESS", link: job(108, 209)}]},
    runs: {104: {status: "completed", conclusion: "failure", attempt: 2}, 105: {status: "completed", conclusion: "failure", attempt: 2}},
    api: {"repos/{owner}/{repo}/check-runs/203/annotations": {out: [{message: "The job was not acquired by Runner of type hosted even after multiple attempts"}]},
      "repos/{owner}/{repo}/check-runs/205/annotations": {out: [{message: "The job running on runner GitHub Actions 12 has exceeded the maximum execution time of 30 minutes."}]},
      "repos/{owner}/{repo}/check-runs/206/annotations": {out: [{message: "Process completed with exit code 1."}]}}});
  assert.deepEqual(checksOf(repo, 1), {state: "retry", failed: ["ios-app", "swift-vendor"], runs: ["101"]});
  assert.equal(checksOf(repo, 4).state, "fail", "a job that ran past its time limit is a real failure");
  assert.equal(checksOf(repo, 7).state, "pending", "a cancelled job next to a running one waits for the run");
  rmSync(BRIDGE_LOG, {force: true}); rmSync(GH_STATE + ".log", {force: true});
  // hung and red had their one rerun (tests below) and are red again
  for (const [b, id] of [["hung", 104], ["red", 105]]) patchRed(repo, b, sha[b], {rerun: {at: +at(1), runs: {[id]: 1}}}, +at(1));
  const t0 = new Date(+at(30));
  const done = mergePass(repo, {bridge: FAKE_BRIDGE, now: t0});
  assert.deepEqual(done.map(d => [d.branch, d.what]), [["hung", "failed: test"], ["red", "failed: test, ios-app"], ["external", "failed: vendor-check"]]);
  assert.deepEqual(ghCalls().filter(x => x[1] === "rerun"), [["run", "rerun", "101", "--failed"], ["run", "rerun", "102", "--failed"], ["run", "rerun", "103", "--failed"]]);
  assert.deepEqual(bridgeCalls().map(c => c[1]), ["PR #4 failed on GitHub: test; fix or drop from live", "PR #5 failed on GitHub: test, ios-app; fix or drop from live", "PR #6 failed on GitHub: vendor-check; fix or drop from live"]);
  assert.deepEqual(recordList(repo).map(r => r.branch).sort(), ["cancelled", "noRunner", "queuedOut", "waiting"]);
  for (const b of ["cancelled", "noRunner", "queuedOut", "waiting"]) assert.equal(spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", sha[b], "live"]).status, 0, b + " is still in live");
  assert.equal(readRecords(repo).cancelled.retries, 1);
  // the next pass inside the wait (gh may still show the old cancelled check) reruns nothing
  rmSync(GH_STATE + ".log", {force: true});
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+t0 + RETRY_WAIT_MS - 1000)}), []);
  assert.ok(!ghCalls().some(x => x[0] === "run"));
  // the rerun went green: merged as usual
  const st = JSON.parse(readFileSync(GH_STATE, "utf8"));
  st.checks[1] = [{name: "ios-app", bucket: "pass", state: "SUCCESS", link: job(101, 301)}, {name: "swift-vendor", bucket: "pass", state: "SUCCESS", link: job(101, 302)}];
  writeFileSync(GH_STATE, JSON.stringify(st));
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+t0 + RETRY_WAIT_MS)}).map(d => [d.branch, d.what]), [["cancelled", "merged"]]);
});

test("live-merge: MAX_RETRIES reruns for one head, then one for-claude to-do and a slow rerun every SLOW_RETRY_WAIT_MS; the PR stays in live; a new head starts over", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  livePassed(repo, "a", a, {now: at(1)});
  setGh({prs: {a: {number: 9, state: "OPEN", headRefOid: a, baseRefName: "main"}}, rerunFails: true,
    checks: {9: [{name: "ios-app", bucket: "cancel", state: "CANCELLED", link: "https://github.com/o/r/actions/runs/55/job/66"}]}});
  rmSync(BRIDGE_LOG, {force: true});
  for (let i = 0; i < MAX_RETRIES + 3; i++) assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+at(10) + i * RETRY_WAIT_MS)}), []);
  assert.equal(ghCalls().filter(x => x[0] === "run").length, MAX_RETRIES, "a rerun gh refuses still counts, so a run that cannot be rerun ends in a to-do");
  const todos = bridgeCalls().filter(c => c[0] === "--todo-add");
  assert.equal(todos.length, 1, "one to-do, not one a pass");
  assert.equal(todos[0][1], `PR #9: GitHub did not run ios-app after ${MAX_RETRIES} reruns`);
  assert.deepEqual(todos[0].slice(2, 4), ["--kind", "for-claude"]);
  assert.match(todos[0][5], /it is still in live$/);
  assert.ok(!ghCalls().some(x => x[1] === "merge"));
  assert.deepEqual(recordList(repo).map(r => r.branch), ["a"]);
  // past the cap it keeps rerunning, SLOW_RETRY_WAIT_MS apart (no runner for hours is GitHub's, not the code's), with no second to-do
  const last = new Date(+at(10) + (MAX_RETRIES - 1) * RETRY_WAIT_MS);
  rmSync(GH_STATE + ".log", {force: true});
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+last + SLOW_RETRY_WAIT_MS - 1000)}), []);
  assert.ok(!ghCalls().some(x => x[0] === "run"));
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+last + SLOW_RETRY_WAIT_MS)}), []);
  assert.deepEqual(ghCalls().filter(x => x[0] === "run"), [["run", "rerun", "55", "--failed"]]);
  assert.equal(bridgeCalls().filter(c => c[0] === "--todo-add").length, 1);
  // a new --passed (a new head) starts the count again
  livePassed(repo, "a", a, {now: at(50)});
  rmSync(GH_STATE + ".log", {force: true});
  mergePass(repo, {bridge: FAKE_BRIDGE, now: at(55)});
  assert.equal(ghCalls().filter(x => x[0] === "run").length, 1);
});

test("live-merge: green PRs GitHub cannot merge are caught up one at a time, oldest first; none while a caught-up one waits on its checks; a real conflict or a failing suite gives one to-do and is not tried again", () => {
  const {repo} = world();
  const sha = {a: branch(repo, "a", "a.txt", "a\n"), b: branch(repo, "b", "b.txt", "b\n"), c: branch(repo, "c", "c.txt", "c\n")};
  livePassed(repo, "a", sha.a, {now: at(1)}); livePassed(repo, "b", sha.b, {now: at(2)}); livePassed(repo, "c", sha.c, {now: at(3)});
  const green = [{name: "test", bucket: "pass", state: "SUCCESS"}];
  setGh({prs: {a: {number: 3, state: "OPEN", headRefOid: sha.a, baseRefName: "main"}, b: {number: 1, state: "OPEN", headRefOid: sha.b, baseRefName: "main"}, c: {number: 2, state: "OPEN", headRefOid: sha.c, baseRefName: "main"}},
    checks: {1: green, 2: green, 3: green}, unmergeable: [1, 2, 3]});
  rmSync(BRIDGE_LOG, {force: true});
  const calls = [];
  const answers = {b: () => {   // b's catch-up: a new head (a merge commit, as tools/live-regen.mjs pushes), recorded as passed
    G(repo, "checkout", "-q", "b"); const head = commit(repo, "b2.txt", "b2\n", "merge main into b"); G(repo, "push", "-q", "origin", "b"); G(repo, "checkout", "-q", "main");
    livePassed(repo, "b", head, {now: at(20)}); sha.b2 = head;
    const s = JSON.parse(readFileSync(GH_STATE, "utf8")); s.prs.b.headRefOid = head; writeFileSync(GH_STATE, JSON.stringify(s));
    return {state: "pushed", commit: head, recorded: true};
  }, c: () => ({state: "conflict", files: ["src/x.js"]}), a: () => ({state: "tests-failed", commit: "f".repeat(40), why: "tests/x.test.mjs: t: boom", log: "/logs/a.log"})};
  const catchUp = (r, b) => { calls.push(b); return answers[b](); };
  const pass = i => mergePass(repo, {bridge: FAKE_BRIDGE, now: at(i), catchUp});
  assert.deepEqual(pass(20), []);
  assert.deepEqual(calls, ["b"], "only the oldest PR (#1), one a pass");
  assert.ok(readRecords(repo).b.caughtUpAt);
  assert.equal(spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", sha.b2, "live"]).status, 0, "live follows the new head");
  // its checks run on the new head: no other catch-up meanwhile (a and c would only conflict again once b lands)
  const st = JSON.parse(readFileSync(GH_STATE, "utf8"));
  st.prs.b.headRefOid = sha.b2; st.checks[1] = [{name: "test", bucket: "pending", state: "IN_PROGRESS"}]; st.unmergeable = [2, 3];
  writeFileSync(GH_STATE, JSON.stringify(st));
  assert.deepEqual(pass(25), []);
  assert.deepEqual(calls, ["b"]);
  // b goes green and lands; the next oldest (#2, c) is tried: a real conflict, one to-do
  st.checks[1] = green; writeFileSync(GH_STATE, JSON.stringify(st));
  assert.deepEqual(pass(30).map(d => [d.branch, d.what]), [["b", "merged"]]);
  assert.deepEqual(calls, ["b", "c"]);
  // then a (#3): the suite fails on the merge, one to-do; neither is tried again
  pass(31); pass(32); pass(120);
  assert.deepEqual(calls, ["b", "c", "a"]);
  const todos = bridgeCalls().filter(c => c[0] === "--todo-add");
  assert.deepEqual(todos.map(t => t[1]), ["PR #2 conflicts with main: src/x.js", "PR #3: the suite fails once main is merged in"]);
  for (const t of todos) assert.deepEqual(t.slice(2, 4), ["--kind", "for-claude"]);
  assert.match(todos[1][5], /the whole suite fails: tests\/x\.test\.mjs: t: boom \(whole output: \/logs\/a\.log\)/, "the to-do names the failing test and keeps the log");
  assert.deepEqual(recordList(repo).map(r => r.branch).sort(), ["a", "c"], "both stay recorded (and in live)");
});

test("live-merge: a catch-up that fails for no reason of the code (or finds nothing to merge) is tried again after CATCH_UP_WAIT_MS, with no to-do", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  livePassed(repo, "a", a, {now: at(1)});
  setGh({prs: {a: {number: 4, state: "OPEN", headRefOid: a, baseRefName: "main"}}, checks: {4: [{name: "test", bucket: "pass", state: "SUCCESS"}]}, unmergeable: [4]});
  rmSync(BRIDGE_LOG, {force: true});
  const seen = [];
  const catchUp = () => { seen.push(1); if (seen.length === 1) throw new Error("git fetch origin: could not resolve host"); return {state: "clean"}; };
  const t0 = at(10);
  mergePass(repo, {bridge: FAKE_BRIDGE, now: t0, catchUp});
  mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+t0 + CATCH_UP_WAIT_MS - 1000), catchUp});
  assert.equal(seen.length, 1);
  mergePass(repo, {bridge: FAKE_BRIDGE, now: new Date(+t0 + CATCH_UP_WAIT_MS), catchUp});
  assert.equal(seen.length, 2);
  assert.ok(!bridgeCalls().some(c => c[0] === "--todo-add"));
});

test("live-merge: the real catch-up merges origin/main into a stuck PR, keeps both changelog lines, pushes a fast-forward and records it", () => {
  const {origin, repo} = world();
  writeFileSync(path.join(repo, ".live-regen.json"), JSON.stringify({union: ["CHANGELOG.md"], test: ["sh", "-c", "! grep -q '<<<<<<<' CHANGELOG.md"]}));
  G(repo, "add", ".live-regen.json");
  commit(repo, "CHANGELOG.md", "# Changelog\n\n## Unreleased\n\n- old\n", "changelog");
  G(repo, "push", "-q", "origin", "main");
  G(repo, "checkout", "-q", "-b", "x", "origin/main");
  const x = commit(repo, "CHANGELOG.md", "# Changelog\n\n## Unreleased\n\n- x\n- old\n", "x");
  G(repo, "push", "-q", "origin", "x"); G(repo, "checkout", "-q", "main");
  const y = commit(repo, "CHANGELOG.md", "# Changelog\n\n## Unreleased\n\n- y\n- old\n", "y lands on main");
  G(repo, "push", "-q", "origin", "main");
  livePassed(repo, "x", x, {worktree: "/wt/x", step: 6, now: at(1)});
  setGh({prs: {x: {number: 7, state: "OPEN", headRefOid: x, baseRefName: "main"}}, checks: {7: [{name: "test", bucket: "pass", state: "SUCCESS"}]}, unmergeable: [7]});
  const lines = [];
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE, now: at(5), log: s => lines.push(s)}), []);
  const head = G(origin, "rev-parse", "refs/heads/x");
  assert.notEqual(head, x);
  assert.equal(G(origin, "rev-parse", "x^1"), x, "a merge commit on top of the branch: no rewrite");
  assert.equal(G(origin, "rev-parse", "x^2"), y);
  assert.match(G(origin, "show", "x:CHANGELOG.md"), /- x\n- y\n- old|- y\n- x\n- old/);
  assert.deepEqual({...readRecords(repo).x, at: 0, caughtUpAt: 0}, {sha: head, worktree: "/wt/x", step: 6, at: 0, caughtUpAt: 0});
  assert.ok(lines.some(l => /caught up: pushed/.test(l)), lines.join("\n"));
});

// ---- one red check does not take a change out of live (to-dos #2094, #2088)
const RUN_LINK = "https://github.com/o/r/actions/runs/500/job/600";
const redCheck = [{name: "test (3)", bucket: "fail", state: "FAILURE", link: RUN_LINK}, {name: "lint", bucket: "pass"}], greenCheck = [{name: "test (3)", bucket: "pass", state: "SUCCESS", link: RUN_LINK}];
// One branch "a" in live as PR #9; look(minute, checks, run, over) sets what gh shows and runs one pass (a pass keeps
// nothing in memory, so each one is also a restart).
function redWorld() {
  const {repo} = world(), sha = branch(repo, "a", "a.txt", "a\n");
  livePassed(repo, "a", sha, {worktree: "/wt/a", step: 8, now: at(1)});
  setGh({prs: {a: {number: 9, state: "OPEN", headRefOid: sha}}});
  liveBuild(repo);
  rmSync(BRIDGE_LOG, {force: true}); rmSync(BRIDGE_LOG + ".down", {force: true});
  const look = (minute, checks, run, over = {}) => {
    setGh({prs: {a: {number: 9, state: "OPEN", headRefOid: sha, baseRefName: "main", ...over.pr}}, checks: {9: checks}, runs: run ? {500: run} : {}, rerunFails: over.rerunFails});
    return mergePass(repo, {bridge: FAKE_BRIDGE, now: at(minute)}).map(d => d.what);
  };
  const reruns = () => ghCalls().filter(x => x[1] === "rerun");
  const inLive = () => spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", sha, "live"]).status === 0;
  const adds = () => bridgeCalls().filter(c => c[0] === "--todo-add"), ticks = () => bridgeCalls().filter(c => c[0] === "--todo-done");
  return {repo, sha, look, reruns, inLive, adds, ticks};
}
const ended = (attempt, conclusion = "failure") => ({status: "completed", conclusion, attempt});

test("live-merge: a one-off red is rerun once when its run has ended, stays in live with no to-do, and merges when the rerun is green", () => {
  const w = redWorld();
  assert.deepEqual(w.look(10, redCheck, {status: "in_progress", conclusion: "", attempt: 1}), []);
  assert.deepEqual(w.reruns(), [], "GitHub refuses a rerun while the run is going: not asked, the one rerun is not spent");
  assert.deepEqual(w.look(12, redCheck, ended(1)), []);
  assert.deepEqual(w.reruns(), [["run", "rerun", "500", "--failed"]]);
  assert.deepEqual(w.look(14, redCheck, ended(1)), [], "gh still shows the old attempt");
  assert.deepEqual(w.reruns(), []);
  assert.deepEqual(w.look(16, redCheck, {status: "in_progress", conclusion: "", attempt: 2}), []);
  assert.deepEqual(w.look(18, [{...redCheck[0], bucket: "pending"}], null), []);
  assert.ok(w.inLive()); assert.deepEqual(recordList(w.repo).map(r => r.branch), ["a"]);
  assert.deepEqual(w.look(20, greenCheck, ended(2, "success")), ["merged"]);
  assert.deepEqual(bridgeCalls(), [["--agent-step", "/wt/a", "8"]], "no to-do at any point");
});

// ---- to-do #2106: the loop goes on for days on the code it loaded; it now ends after a pass once that code changed
// a copy of the tools, as a bridge checkout has them, so the test can change the loop's own files
function toolsCopy(dir) {
  const c = path.join(dir, "checkout");
  for (const d of ["tools", "bridge"]) cpSync(path.join(ROOT, d), path.join(c, d), {recursive: true, filter: f => !/\/bridge\/board(\/|$)/.test(f)});
  return c;
}
const beats = () => bridgeCalls().filter(c => c[0] === "--service-beat").length;
const until = async (ok, what) => { for (let i = 0; i < 600; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail("timed out: " + what); };

test("live-merge: its own code changed during a pass: the merge and the rebuild of live finish, then it exits 0; started again it keeps running", async t => {
  const {dir, repo} = world(), c = toolsCopy(dir);
  const sha = branch(repo, "a", "a.txt", "a\n");
  livePassed(repo, "a", sha, {now: at(1)});
  const lib = path.join(c, "tools", "rerun-once.mjs");
  setGh({prs: {a: {number: 9, state: "OPEN", headRefOid: sha}}, checks: {9: [{name: "test", bucket: "pass"}]}, touch: lib});
  rmSync(BRIDGE_LOG, {force: true});
  const start = () => { const p = spawn(process.execPath, [path.join(c, "tools", "live-merge.mjs"), repo, "--bridge", FAKE_BRIDGE], {stdio: ["ignore", "pipe", "pipe"]}); p.text = ""; for (const s of [p.stdout, p.stderr]) s.on("data", d => { p.text += d; }); stopFirst(t, p); return p; };
  const p1 = start();
  const code = await new Promise(r => p1.once("exit", r));
  assert.equal(code, 0, p1.text);
  assert.match(p1.text, /PR #9 merged/);
  assert.match(p1.text, /live is [0-9a-f]{9}: origin\/main \+ 0 branches[\s\S]*own code changed \(tools\/rerun-once\.mjs\)/, "the merge and the rebuild came first");
  assert.equal(beats(), 1);
  const p2 = start();
  await until(() => beats() === 2, "the second process's pass");
  await new Promise(r => setTimeout(r, SETTLE_MS + 1000));
  assert.equal(p2.exitCode, null, "one change, one restart: " + p2.text);
});

test("ownCode: a changed import counts once it stays the same; an unrelated file, the same bytes written again, or an update half done does not", async () => {
  const c = path.join(world().dir, "code"); mkdirSync(path.join(c, "tools"), {recursive: true}); mkdirSync(path.join(c, "bridge"));
  const put = (f, s) => writeFileSync(path.join(c, f), s);
  put("tools/a.mjs", 'import {b,\n  c} from "./b.mjs";\nimport "../bridge/d.mjs";\n// import x from "./gone.mjs";\n'); put("tools/b.mjs", 'export {x} from "./e.mjs"; import "./a.mjs";'); put("tools/e.mjs", "1"); put("bridge/d.mjs", "1"); put("tools/other.mjs", "1");
  let during = () => {};
  const own = ownCode(path.join(c, "tools/a.mjs"), {sleep: async () => during()});
  assert.deepEqual(own.files.map(f => path.relative(c, f)).sort(), ["bridge/d.mjs", "tools/a.mjs", "tools/b.mjs", "tools/e.mjs"]);
  assert.deepEqual(await own.changed(), []);
  put("tools/other.mjs", "2"); put("tools/e.mjs", "1");
  assert.deepEqual(await own.changed(), []);
  put("tools/e.mjs", "2"); during = () => put("bridge/d.mjs", "2");
  assert.deepEqual(await own.changed(), [], "still being written: looked at again after the next pass");
  during = () => {};
  assert.deepEqual((await own.changed()).map(f => path.relative(c, f)).sort(), ["bridge/d.mjs", "tools/e.mjs"]);
  rmSync(path.join(c, "tools/b.mjs"));
  assert.deepEqual(await own.changed(), [], "a file missing in the middle of an update");
});

test("live-merge: red twice at one commit is pulled with one to-do; recording the same commit again gives neither a rerun nor a second to-do", () => {
  const w = redWorld();
  w.look(10, redCheck, ended(1));
  assert.deepEqual(w.look(20, redCheck, ended(2)), ["failed: test (3)"]);
  assert.deepEqual(w.reruns(), []); assert.ok(!w.inLive()); assert.deepEqual(recordList(w.repo), []);
  assert.equal(w.adds().length, 1);
  assert.equal(w.adds()[0][1], "PR #9 failed on GitHub: test (3); fix or drop from live");
  assert.match(w.adds()[0][5], /red again after one rerun/);
  // the CI watcher files no second row for it while it is watched
  const origin = G(w.repo, "remote", "get-url", "origin"), reg = path.join(BASE, "reds-reg.json");
  G(w.repo, "remote", "set-url", "origin", "git@github.com:O/R.git");
  writeFileSync(reg, JSON.stringify({repos: {[w.repo]: {}}}));
  assert.deepEqual([...mergerBranches(reg)["o/r"]], ["a"]);
  G(w.repo, "remote", "set-url", "origin", origin);
  assert.deepEqual(w.look(30, redCheck, ended(2)), []);
  livePassed(w.repo, "a", w.sha, {now: at(40)});
  assert.deepEqual(w.look(41, redCheck, ended(2)), ["failed: test (3)"]);
  assert.deepEqual(w.reruns(), [], "one rerun per commit, ever");
  assert.equal(w.adds().length, 1);
});

test("live-merge: a pulled change whose checks turn green at the same commit goes back into live and its to-do is ticked; not after a new commit or a drop by hand", () => {
  const w = redWorld();
  w.look(10, redCheck, ended(1)); w.look(20, redCheck, ended(2));
  assert.deepEqual(w.look(30, greenCheck, null, {pr: {headRefOid: "0".repeat(40)}}), [], "green, but another commit");
  assert.ok(!w.inLive());
  assert.deepEqual(w.look(32, greenCheck, null), ["back in live: its checks turned green", "merged"], "a passed record then merges as usual");
  assert.deepEqual(w.ticks(), [["--todo-done", "77", "--force"]]);
  assert.deepEqual(bridgeCalls().at(-1), ["--agent-step", "/wt/a", "8"], "its worktree and step came back with it");
  assert.deepEqual(w.look(34, greenCheck, null, {pr: {state: "MERGED"}}), []);
  assert.equal(w.ticks().length, 1);

  // still trying (its full suite not done): back in live, not merged
  const t = redWorld();
  const all = readRecords(t.repo); all.a.state = "trying"; all.a.suitePid = process.pid; writeFileSync(liveFile(t.repo), JSON.stringify({branches: all}));
  t.look(10, redCheck, ended(1)); t.look(20, redCheck, ended(2));
  assert.ok(!t.inLive());
  setGh({prs: {a: {number: 9, state: "OPEN", headRefOid: t.sha}}, checks: {9: greenCheck}});
  const started = [];
  assert.deepEqual(mergePass(t.repo, {bridge: FAKE_BRIDGE, now: at(30), startSuite: (r, b) => { started.push(b); return 1; }}).map(d => d.what), ["back in live: its checks turned green"]);
  assert.ok(t.inLive()); assert.equal(readRecords(t.repo).a.state, "trying"); assert.deepEqual(started, ["a"]);

  const d = redWorld();
  d.look(10, redCheck, ended(1)); d.look(20, redCheck, ended(2));
  const cli = spawnSync(process.execPath, [path.join(ROOT, "tools", "live.mjs"), d.repo, "--drop", "a"], {encoding: "utf8"});
  assert.match(cli.stdout, /dropped a/, cli.stderr);
  assert.deepEqual(d.look(30, greenCheck, null), []);
  assert.ok(!d.inLive());
});

test("live-merge: a refused rerun counts as red, and a rerun that never starts or never ends stops holding the change", () => {
  const w = redWorld();
  assert.deepEqual(w.look(10, redCheck, ended(1), {rerunFails: true}), ["failed: test (3)"]);
  assert.ok(!w.inLive());
  assert.match(w.adds()[0][5], /its rerun was refused: run 1 cannot be rerun/);

  const s = redWorld();
  s.look(10, redCheck, ended(1));
  assert.deepEqual(s.look(9 + RERUN_START_MS / 60000, redCheck, ended(1)), []);
  assert.deepEqual(s.look(10 + RERUN_START_MS / 60000, redCheck, ended(1)), ["failed: test (3)"]);

  const e = redWorld();
  e.look(10, redCheck, ended(1));
  const {rerun} = redOf(e.repo, "a", e.sha);
  patchRed(e.repo, "a", e.sha, {rerun: {...rerun, at: rerun.at - RERUN_END_MS}});
  assert.deepEqual(e.look(11, redCheck, {status: "queued", conclusion: "", attempt: 2}), ["failed: test (3)"]);
});

test("live-merge: a restart between the mark and the rerun, or between the pull and its to-do, neither reruns twice nor loses the to-do", () => {
  const w = redWorld();
  // killed inside the first pass: the mark is written, the rerun call may or may not have gone out
  patchRed(w.repo, "a", w.sha, {pr: 9, rerun: {at: +at(10), runs: {500: 1}}}, +at(10));
  assert.deepEqual(w.look(12, redCheck, ended(1)), []); assert.deepEqual(w.reruns(), []);
  // the bridge is down when it is pulled: the to-do is filed by a later pass, once
  writeFileSync(BRIDGE_LOG + ".down", "");
  assert.deepEqual(w.look(20, redCheck, ended(2)), ["failed: test (3)"]);
  rmSync(BRIDGE_LOG + ".down"); rmSync(BRIDGE_LOG, {force: true});
  w.look(22, redCheck, ended(2)); w.look(24, redCheck, ended(2));
  assert.equal(w.adds().length, 1);
  // and a tick that could not be delivered is sent again
  writeFileSync(BRIDGE_LOG + ".down", "");
  w.look(26, greenCheck, null);
  rmSync(BRIDGE_LOG + ".down"); rmSync(BRIDGE_LOG, {force: true});
  w.look(28, greenCheck, null, {pr: {state: "MERGED"}}); w.look(30, greenCheck, null, {pr: {state: "MERGED"}});
  assert.equal(w.ticks().length, 1);
  assert.ok(existsSync(redsFile(w.repo))); assert.equal(Object.keys(readReds(w.repo)).length, 1);
});
