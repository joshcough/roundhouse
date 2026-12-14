// tests/live-regen.test.mjs — PRs waiting together never block each other on append-only or generated files
// (tools/live-regen.mjs; docs/setup.md "Generated files and the changelog"). Throwaway git repos with a bare "origin", a
// fake gh and a tiny generator; nothing real is read or written.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {livePassed, liveBuild, readRecords} from "../tools/live.mjs";
import {catchUp, realConflicts, readConfig, failedTests, failureSummary} from "../tools/live-regen.mjs";

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "rh-live-regen-")));
test.after(() => rmSync(BASE, {recursive: true, force: true}));
Object.assign(process.env, {GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null"});

const BIN = path.join(BASE, "bin"), GH_STATE = path.join(BASE, "gh.json");
mkdirSync(BIN);
writeFileSync(path.join(BIN, "gh"), `#!/usr/bin/env node
const fs = require("fs"); const a = process.argv.slice(2); const st = JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, "utf8"));
if (a[0] === "pr" && a[1] === "view") { const p = st.prs[a[2]]; if (!p) { console.error("no pull requests found"); process.exit(1); } console.log(JSON.stringify(p)); }
else { console.error("fake gh: unknown " + a.join(" ")); process.exit(1); }
`);
chmodSync(path.join(BIN, "gh"), 0o755);
process.env.PATH = BIN + path.delimiter + process.env.PATH;
process.env.FAKE_GH_STATE = GH_STATE;
const setGh = prs => writeFileSync(GH_STATE, JSON.stringify({prs}));

const G = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], {encoding: "utf8"}).trim();
const write = (dir, file, text) => { mkdirSync(path.dirname(path.join(dir, file)), {recursive: true}); writeFileSync(path.join(dir, file), text); };

// The generator: gen/out.txt is a hash of src/ (one line, so two branches that change src/ always conflict there, as a
// bundle and its stamp do); vendor/ copies gen/ from a commit and names it (the {commit} step). Each run is counted.
const GEN = `set -e
mkdir -p gen
{ echo "built from"; cat src/*.txt | shasum -a 256 | cut -c1-16; } > gen/out.txt
echo run >> "$GEN_LOG"
`;
const VENDOR = `set -e
rm -rf vendor && mkdir -p vendor
git show "$1:gen/out.txt" > vendor/out.txt
echo "from $1" > vendor/VERSION
`;
const CHANGELOG = "# Changelog\n\n## Unreleased\n\n- old entry\n\n## 1.0\n\n- first\n";
const CONFIG = {union: ["CHANGELOG.md"], generated: [
  {name: "gen", paths: ["gen/"], run: ["sh", "gen.sh"]},
  {name: "vendor", paths: ["vendor/"], run: ["sh", "vendor.sh", "{commit}"]}],
  test: ["sh", "-c", "test \"$(cat gen/out.txt)\" = \"$(sh -c 'echo built from; cat src/*.txt | shasum -a 256 | cut -c1-16')\" && ! grep -q '<<<<<<<' CHANGELOG.md"]};

let n = 0;
function world() {
  const dir = path.join(BASE, "w" + (++n)), origin = path.join(dir, "origin.git"), repo = path.join(dir, "repo");
  mkdirSync(dir);
  process.env.GEN_LOG = path.join(dir, "gen.log");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], {stdio: "ignore"});
  G(repo, "checkout", "-q", "-b", "main");
  write(repo, "gen.sh", GEN); write(repo, "vendor.sh", VENDOR);
  write(repo, ".live-regen.json", JSON.stringify(CONFIG));
  write(repo, "CHANGELOG.md", CHANGELOG);
  write(repo, "src/a.txt", "a\n"); write(repo, "src/b.txt", "b\n"); write(repo, "src/c.txt", "c\n");
  execFileSync("sh", ["gen.sh"], {cwd: repo});
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", "base");
  execFileSync("sh", ["vendor.sh", "HEAD"], {cwd: repo});
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", "vendor");
  G(repo, "push", "-q", "-u", "origin", "main");
  return {dir, origin, repo, gens: () => existsSync(process.env.GEN_LOG) ? readFileSync(process.env.GEN_LOG, "utf8").trim().split("\n").length : 0};
}
// A PR branch the way a worker makes one: change a source, regenerate (and re-vendor), add a changelog line.
function pr(repo, name, file, text, {entry = `- ${name} entry`, vendor = false} = {}) {
  G(repo, "checkout", "-q", "-b", name, "origin/main");
  write(repo, file, text);
  if (entry) write(repo, "CHANGELOG.md", readFileSync(path.join(repo, "CHANGELOG.md"), "utf8").replace("## Unreleased\n\n", `## Unreleased\n\n${entry}\n`));
  execFileSync("sh", ["gen.sh"], {cwd: repo});
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", name);
  if (vendor) { execFileSync("sh", ["vendor.sh", "HEAD"], {cwd: repo}); G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", name + " vendor"); }
  G(repo, "push", "-q", "origin", name);
  G(repo, "checkout", "-q", "main");
  return G(repo, "rev-parse", name);
}
const at = i => new Date(Date.UTC(2026, 11, 14, 10, i));
const expectedGen = (repo, rev) => { const t = execFileSync("sh", ["-c", `git -C '${repo}' show ${rev}:src/a.txt ${rev}:src/b.txt ${rev}:src/c.txt | shasum -a 256 | cut -c1-16`], {encoding: "utf8"}).trim(); return "built from\n" + t; };

test("the config classifies conflicts: union and generated files are settled, anything else is real", () => {
  const {repo} = world();
  const cfg = readConfig(repo, "HEAD");
  assert.deepEqual(realConflicts(cfg, ["CHANGELOG.md", "gen/out.txt", "vendor/VERSION", "src/a.txt", "docs/CHANGELOG.md"]), ["src/a.txt", "docs/CHANGELOG.md"]);
});

test("--build: changelog and generated-file conflicts are settled (both entries under Unreleased, outputs rebuilt from the merged sources); a real conflict is still skipped; a rebuild reuses the settled tree", () => {
  const {repo, gens} = world();
  const a = pr(repo, "a", "src/a.txt", "a2\n", {vendor: true});
  const b = pr(repo, "b", "src/b.txt", "b2\n", {vendor: true});
  const c = pr(repo, "c", "src/c.txt", "c2\n");                       // gen + changelog only
  const d = pr(repo, "d", "src/a.txt", "a3\n");                       // a real conflict with a in src/a.txt
  livePassed(repo, "a", a, {now: at(1)}); livePassed(repo, "b", b, {now: at(2)});
  livePassed(repo, "c", c, {now: at(3)}); livePassed(repo, "d", d, {now: at(4)});
  setGh({a: {number: 1, state: "OPEN", headRefOid: a}, b: {number: 2, state: "OPEN", headRefOid: b}, c: {number: 3, state: "OPEN", headRefOid: c}, d: {number: 4, state: "OPEN", headRefOid: d}});
  const before = gens();
  const r = liveBuild(repo, {fetch: false});
  assert.deepEqual(r.merged.map(x => x.branch), ["a", "b", "c"]);
  assert.match(r.merged[1].why, /kept both sides of CHANGELOG\.md; regenerated gen, vendor/);
  assert.match(r.merged[2].why, /regenerated gen\)$/);
  assert.deepEqual(r.skipped.map(x => [x.branch, x.why]), [["d", "conflicts with what is already in live: src/a.txt"]]);
  const log = G(repo, "show", "live:CHANGELOG.md");
  const unreleased = log.split("## 1.0")[0];
  for (const e of ["a entry", "b entry", "c entry", "old entry"]) assert.equal(unreleased.split(e).length, 2, `${e} once under Unreleased`);
  assert.doesNotMatch(log, /<<<<<<<|>>>>>>>|=======/);
  assert.match(log, /## 1\.0\n\n- first$/);
  assert.equal(G(repo, "show", "live:src/a.txt") + G(repo, "show", "live:src/b.txt") + G(repo, "show", "live:src/c.txt"), "a2b2c2");
  assert.equal(G(repo, "show", "live:gen/out.txt"), expectedGen(repo, "live"));
  assert.equal(G(repo, "show", "live:vendor/out.txt"), G(repo, "show", "live~1:gen/out.txt"), "vendor copied the gen of the a+b merge");
  assert.equal(gens() - before, 2, "gen ran once for b and once for c");
  assert.deepEqual(G(repo, "worktree", "list", "--porcelain").split("\n").filter(l => l.startsWith("worktree ")).length, 1, "the throwaway worktrees are gone");
  assert.equal(G(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  // a rebuild settles the same merges from the cache, with no build
  const again = liveBuild(repo, {fetch: false});
  assert.deepEqual(again.merged.map(x => x.branch), ["a", "b", "c"]);
  assert.equal(gens() - before, 2);
  assert.equal(G(repo, "rev-parse", "live^{tree}"), G(repo, "rev-parse", r.live + "^{tree}"));
});

test("--build: a generator that fails skips the branch and says why", () => {
  const {repo} = world();
  const a = pr(repo, "a", "src/a.txt", "a2\n");
  G(repo, "checkout", "-q", "-b", "b", "origin/main");
  write(repo, "src/b.txt", "b2\n"); execFileSync("sh", ["gen.sh"], {cwd: repo});
  write(repo, "gen.sh", "echo broken >&2; exit 3\n");
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", "b"); G(repo, "push", "-q", "origin", "b"); G(repo, "checkout", "-q", "main");
  const b = G(repo, "rev-parse", "b");
  livePassed(repo, "a", a, {now: at(1)}); livePassed(repo, "b", b, {now: at(2)});
  setGh({a: {number: 1, state: "OPEN", headRefOid: a}, b: {number: 2, state: "OPEN", headRefOid: b}});
  const r = liveBuild(repo, {fetch: false});
  assert.deepEqual(r.merged.map(x => x.branch), ["a"]);
  assert.match(r.skipped[0].why, /could not settle gen\/out\.txt: gen: sh gen\.sh failed: broken/);
});

test("--catch-up: merges origin/main into a PR whose only conflicts are settled ones, runs the tests, pushes a fast-forward and records it for live; real conflicts and failing tests push nothing", () => {
  const {origin, repo} = world();
  const a = pr(repo, "a", "src/a.txt", "a2\n");
  const b = pr(repo, "b", "src/b.txt", "b2\n");
  const d = pr(repo, "d", "src/a.txt", "a3\n");
  livePassed(repo, "b", b, {worktree: "/wt/b", step: 5, now: at(1)});
  G(repo, "push", "-q", "origin", a + ":refs/heads/main");   // a lands on main; b and d now conflict with it
  G(repo, "fetch", "-q", "origin");
  assert.equal(catchUp(repo, "a").state, "current");
  const r = catchUp(repo, "b");
  assert.equal(r.state, "pushed", JSON.stringify(r));
  assert.equal(G(origin, "rev-parse", "refs/heads/b"), r.commit);
  assert.equal(G(origin, "rev-parse", "b^1"), b, "the branch head is the first parent: a fast-forward, no rewrite");
  assert.equal(G(origin, "rev-parse", "b^2"), a);
  assert.equal(G(origin, "show", "b:gen/out.txt"), expectedGen(origin, "b"));
  assert.match(G(origin, "show", "b:CHANGELOG.md"), /- a entry\n- b entry\n- old entry|- b entry\n- a entry\n- old entry/);
  assert.deepEqual(readRecords(repo).b, {...readRecords(repo).b, sha: r.commit, worktree: "/wt/b", step: 5});
  assert.equal(catchUp(repo, "b").state, "current");
  const dHead = G(origin, "rev-parse", "refs/heads/d");
  assert.deepEqual(catchUp(repo, "d"), {state: "conflict", files: ["src/a.txt"]});
  assert.equal(G(origin, "rev-parse", "refs/heads/d"), dHead);
  // a PR whose merge fails the tests is not pushed
  G(repo, "checkout", "-q", "-b", "e", "origin/main"); write(repo, "src/c.txt", "c2\n");
  write(repo, "CHANGELOG.md", readFileSync(path.join(repo, "CHANGELOG.md"), "utf8").replace("## Unreleased\n\n", "## Unreleased\n\n- e entry\n"));
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", "e (gen not rebuilt)"); G(repo, "push", "-q", "origin", "e"); G(repo, "checkout", "-q", "main");
  const e = G(repo, "rev-parse", "e");
  G(repo, "push", "-q", "origin", pr(repo, "f", "src/b.txt", "b9\n") + ":refs/heads/main");
  const logDir = path.join(BASE, "logs");
  // run by a launchd job with ProcessType Background: the suite would only fail on time, so it is not run (tried later)
  const slow = catchUp(repo, "e", {logDir, throttled: () => true});
  assert.equal(slow.state, "failed", JSON.stringify(slow));
  assert.match(slow.why, /ProcessType Background/);
  const t = catchUp(repo, "e", {logDir, throttled: () => false});
  // e changed src/ without rebuilding gen/: the changelog is settled, but the suite fails on the merge
  assert.equal(t.state, "tests-failed", JSON.stringify(t));
  assert.equal(G(origin, "rev-parse", "refs/heads/e"), e);
  // the whole output is kept for whoever picks up the to-do
  assert.ok(t.log && t.log.startsWith(logDir + path.sep) && existsSync(t.log), JSON.stringify(t));
  assert.match(readFileSync(t.log, "utf8"), /exit 1, in a worktree of [0-9a-f]{40}/);
});

test("--catch-up: a branch whose .gitattributes says merge=union keeps the whole changelog (git settles it; the missing conflict stages are not read as empty files)", () => {
  const {origin, repo} = world();
  const a = pr(repo, "a", "src/a.txt", "a2\n");
  G(repo, "checkout", "-q", "-b", "b", "origin/main");
  write(repo, ".gitattributes", "CHANGELOG.md merge=union\n");
  write(repo, "src/b.txt", "b2\n");
  write(repo, "CHANGELOG.md", readFileSync(path.join(repo, "CHANGELOG.md"), "utf8").replace("## Unreleased\n\n", "## Unreleased\n\n- b entry\n"));
  execFileSync("sh", ["gen.sh"], {cwd: repo});
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", "b"); G(repo, "push", "-q", "origin", "b"); G(repo, "checkout", "-q", "main");
  G(repo, "push", "-q", "origin", a + ":refs/heads/main");
  const r = catchUp(repo, "b");
  assert.equal(r.state, "pushed", JSON.stringify(r));
  const log = G(origin, "show", "b:CHANGELOG.md");
  for (const e of ["- a entry", "- b entry", "- old entry", "- first"]) assert.equal(log.split(e).length, 2, `${e} once in ${JSON.stringify(log)}`);
  assert.equal(G(origin, "show", "b:gen/out.txt"), expectedGen(origin, "b"));
});

test("--catch-up: a failing suite names its failing test files and their first error lines (node --test TAP), not the summary", () => {
  const root = "/x/wt";
  const tap = `TAP version 13
# Subtest: outer
    # Subtest: inner fails
    not ok 1 - inner fails
      ---
      duration_ms: 0.5
      type: 'test'
      location: '/x/wt/tests/a.test.mjs:2:36'
      failureType: 'testCodeFailure'
      error: |-
        one is not two

        1 !== 2
      code: 'ERR_ASSERTION'
      ...
    1..1
not ok 1 - outer
  ---
  location: '/x/wt/tests/a.test.mjs:2:1'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
# Subtest: throws
not ok 2 - throws
  ---
  location: '/x/wt/tests/b.test.mjs:3:1'
  failureType: 'testCodeFailure'
  error: 'boom'
  ...
# Subtest: /x/wt/tests/c.test.mjs
not ok 3 - /x/wt/tests/c.test.mjs
  ---
  failureType: 'testCodeFailure'
  error: 'test failed'
  ...
ok 4 - fine
# fail 3
# skipped 0
# todo 0
# duration_ms 372375
`;
  const f = failedTests(tap, root);
  assert.deepEqual(f, [
    {file: "tests/a.test.mjs", test: "inner fails", error: "one is not two"},
    {file: "tests/b.test.mjs", test: "throws", error: "boom"},
    {file: "tests/c.test.mjs", test: "tests/c.test.mjs", error: "test failed"}]);
  assert.equal(failureSummary(f, 2), "tests/a.test.mjs (1 failed): inner fails: one is not two; tests/b.test.mjs (1 failed): throws: boom; and 1 more files");
  assert.equal(failureSummary([...f, {file: "tests/a.test.mjs", test: "two", error: "x"}]),
    "tests/a.test.mjs (2 failed): inner fails: one is not two; tests/b.test.mjs (1 failed): throws: boom; tests/c.test.mjs (1 failed): test failed");
  assert.deepEqual(failedTests("# skipped 0\n# todo 0\n# duration_ms 372375\n"), []);
});
