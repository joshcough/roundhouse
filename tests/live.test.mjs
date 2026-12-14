// tests/live.test.mjs — the local `live` branch (to-do #377): tools/live.mjs (--passed, --build), tools/live-merge.mjs (one
// pass) and tools/update-live.sh, on throwaway git repos with a bare "origin", a fake gh (state in a JSON file) and a fake
// bridge CLI that only logs its arguments. Nothing real is read or written; nothing is pushed.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {livePassed, liveBuild, liveFile, readRecords, recordList} from "../tools/live.mjs";
import {mergePass, checksOf, MIN_EVERY_S} from "../tools/live-merge.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "rh-live-")));
test.after(() => rmSync(BASE, {recursive: true, force: true}));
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
else if (a[0] === "pr" && a[1] === "merge") { for (const p of Object.values(st.prs)) if (String(p.number) === a[2]) p.state = "MERGED"; fs.writeFileSync(f, JSON.stringify(st)); }
else { console.error("fake gh: unknown " + a.join(" ")); process.exit(1); }
`);
chmodSync(path.join(BIN, "gh"), 0o755);
const FAKE_BRIDGE = path.join(BASE, "fake-bridge.mjs");
writeFileSync(FAKE_BRIDGE, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(BRIDGE_LOG)}, JSON.stringify(process.argv.slice(2)) + "\\n");`);
process.env.PATH = BIN + path.delimiter + process.env.PATH;
process.env.FAKE_GH_STATE = GH_STATE;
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
  assert.ok(lines.some(l => /^live is [0-9a-f]{9}: origin\/main \+ 2 branches$/.test(l)));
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

test("live-merge: a PR already merged is ticked and dropped; no checks yet is pending; the loop polls at most every 2 minutes", () => {
  const {repo} = world();
  const a = branch(repo, "a", "a.txt", "a\n");
  const b = branch(repo, "b", "b.txt", "b\n");
  livePassed(repo, "a", a, {worktree: "/wt/a", step: 2, now: at(1)});
  livePassed(repo, "b", b, {now: at(2)});
  setGh({prs: {a: {number: 1, state: "MERGED", headRefOid: a}, b: {number: 2, state: "OPEN", headRefOid: b}}});
  assert.equal(checksOf(repo, 2).state, "pending");
  rmSync(BRIDGE_LOG, {force: true});
  assert.deepEqual(mergePass(repo, {bridge: FAKE_BRIDGE}).map(d => d.what), ["merged already"]);
  assert.deepEqual(bridgeCalls(), [["--agent-step", "/wt/a", "2"]]);
  assert.deepEqual(recordList(repo).map(r => r.branch), ["b"]);
  assert.equal(MIN_EVERY_S, 120);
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
