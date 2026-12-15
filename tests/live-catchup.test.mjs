// tests/live-catchup.test.mjs — a branch --build skips for a conflict is caught up with origin/main by itself (to-do #563,
// tools/live-catchup.mjs; docs/setup.md "The live branch"). Throwaway git repos with a bare "origin", a fake gh
// (a PR's head is whatever origin has) and a fake bridge CLI; nothing real is read or written.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {livePassed, liveBuild, readRecords} from "../tools/live.mjs";
import {addOnlyMerge} from "../tools/live-regen.mjs";
import {autoCatchUpAll, due, markTry, readState, spawnAutoCatchUp, MAX_TRIES, MAX_PER_HOUR, RETRY_WAIT_MS} from "../tools/live-catchup.mjs";

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "rh-live-catchup-")));
test.after(() => rmSync(BASE, {recursive: true, force: true}));
Object.assign(process.env, {GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null"});

// The fake gh: `pr view <branch>` answers {number, state} from $FAKE_GH_STATE, with headRefOid read from the bare origin.
const BIN = path.join(BASE, "bin"), GH_STATE = path.join(BASE, "gh.json"), BRIDGE_LOG = path.join(BASE, "bridge.log");
mkdirSync(BIN);
writeFileSync(path.join(BIN, "gh"), `#!/usr/bin/env node
const fs = require("fs"), cp = require("child_process"); const a = process.argv.slice(2); const st = JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, "utf8"));
if (a[0] === "pr" && a[1] === "view") { const p = st.prs[a[2]]; if (!p) { console.error("no pull requests found"); process.exit(1); }
  const head = cp.spawnSync("git", ["-C", st.origin, "rev-parse", "refs/heads/" + a[2]], {encoding: "utf8"}).stdout.trim();
  console.log(JSON.stringify({...p, headRefOid: head})); }
else { console.error("fake gh: unknown " + a.join(" ")); process.exit(1); }
`);
chmodSync(path.join(BIN, "gh"), 0o755);
const FAKE_BRIDGE = path.join(BASE, "fake-bridge.mjs");
writeFileSync(FAKE_BRIDGE, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(BRIDGE_LOG)}, JSON.stringify(process.argv.slice(2)) + "\\n");`);
process.env.PATH = BIN + path.delimiter + process.env.PATH;
process.env.FAKE_GH_STATE = GH_STATE;
process.env.LIVE_REPOS_FILE = path.join(BASE, "live-repos.json"); // never the real bridge state
const setGh = (origin, prs) => writeFileSync(GH_STATE, JSON.stringify({origin, prs}));
const todos = () => existsSync(BRIDGE_LOG) ? readFileSync(BRIDGE_LOG, "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(a => a[0] === "--todo-add") : [];
const flag = (args, k) => args[args.indexOf(k) + 1];

const G = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], {encoding: "utf8"}).trim();
const write = (dir, file, text) => { mkdirSync(path.dirname(path.join(dir, file)), {recursive: true}); writeFileSync(path.join(dir, file), text); };
const read = (dir, file) => readFileSync(path.join(dir, file), "utf8");

// gen/out.txt is a hash of src/ (so any two branches that change src/ conflict there, as the board bundle and its stamp do).
const GEN = `set -e\nmkdir -p gen\n{ echo "built from"; cat src/*.txt | shasum -a 256 | cut -c1-16; } > gen/out.txt\n`;
const CONFIG = {union: ["CHANGELOG.md"], generated: [{name: "gen", paths: ["gen/"], run: ["sh", "gen.sh"]}]};
const CHANGELOG = "# Changelog\n\n## Unreleased\n\n- old entry\n\n## 1.0\n\n- first\n";
const expectedGen = (repo, rev) => "built from\n" + execFileSync("sh", ["-c", `for f in $(git -C "${repo}" ls-tree --name-only ${rev} src/); do git -C "${repo}" show ${rev}:$f; done | shasum -a 256 | cut -c1-16`], {encoding: "utf8"}).trim();

let n = 0;
function world() {
  const dir = path.join(BASE, "w" + (++n)), origin = path.join(dir, "origin.git"), repo = path.join(dir, "repo");
  mkdirSync(dir);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], {stdio: "ignore"});
  G(repo, "checkout", "-q", "-b", "main");
  write(repo, "gen.sh", GEN); write(repo, ".live-regen.json", JSON.stringify(CONFIG));
  write(repo, "CHANGELOG.md", CHANGELOG); write(repo, "list.txt", "# tests\n- x\n");
  write(repo, "src/a.txt", "a\n"); write(repo, "src/b.txt", "b\n"); write(repo, "src/c.txt", "c\n");
  execFileSync("sh", ["gen.sh"], {cwd: repo});
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", "base");
  G(repo, "push", "-q", "-u", "origin", "main");
  rmSync(BRIDGE_LOG, {force: true});
  return {dir, origin, repo};
}
// A commit on `name` (made from `from`) the way a worker makes one: edits, regenerate, a changelog line; pushed.
function work(repo, name, from, edits, entry = `- ${name} entry`) {
  if (from) G(repo, "checkout", "-q", "-b", name, from); else G(repo, "checkout", "-q", name);
  for (const [f, t] of Object.entries(edits)) write(repo, f, typeof t === "function" ? t(read(repo, f)) : t);
  if (entry) write(repo, "CHANGELOG.md", read(repo, "CHANGELOG.md").replace("## Unreleased\n\n", `## Unreleased\n\n${entry}\n`));
  execFileSync("sh", ["gen.sh"], {cwd: repo});
  G(repo, "add", "-A"); G(repo, "commit", "-q", "-m", name);
  G(repo, "push", "-q", "origin", name);
  const sha = G(repo, "rev-parse", "HEAD");
  G(repo, "checkout", "-q", "main");
  return sha;
}
// GitHub's squash-merge: one new commit on main with the branch's whole change; the branch's own commits never reach main.
function squash(repo, name) {
  G(repo, "checkout", "-q", "main"); G(repo, "pull", "-q", "--ff-only", "origin", "main");
  G(repo, "merge", "-q", "--squash", "origin/" + name); G(repo, "commit", "-q", "-m", name + " (squashed)");
  G(repo, "push", "-q", "origin", "main");
}
const add = line => t => t + line + "\n";
const at = i => new Date(Date.UTC(2026, 11, 15, 10, i));
const opts = {bridge: FAKE_BRIDGE, wait: () => true};

test("a stacked branch, after the squash-merge of the one under it, is caught up by itself: add-only list lines kept from both sides, the changelog unioned, generated files rebuilt, pushed as a fast-forward and back in live", () => {
  const {repo, origin} = world();
  work(repo, "a", "origin/main", {"list.txt": add("- a"), "src/a.txt": "a2\n"});
  const b = work(repo, "b", "a", {"list.txt": add("- b"), "src/b.txt": "b2\n"});   // stacked on a
  squash(repo, "a");                                                                 // PR #1 lands, squashed
  work(repo, "e", "origin/main", {"list.txt": add("- e"), "src/c.txt": "c2\n"});
  squash(repo, "e");                                                                 // another PR lands after it
  livePassed(repo, "b", b, {now: at(1), worktree: "/wt/b", step: 5});
  setGh(origin, {b: {number: 2, state: "OPEN"}});
  let handed;
  const r = liveBuild(repo, {onConflict: list => { handed = list; return "started"; }});
  assert.deepEqual(r.skipped.map(x => [x.branch, x.files, x.pr]), [["b", ["list.txt"], 2]], "--build skips it: the add-only list conflict is not settled in live");
  assert.equal(r.catchUp, "started");
  assert.deepEqual(handed.map(x => x.branch), ["b"]);

  const res = autoCatchUpAll(repo, handed, opts);
  assert.equal(res.length, 1);
  assert.equal(res[0].state, "landed", JSON.stringify(res[0]));
  assert.match(res[0].note, /kept both sides of CHANGELOG\.md; kept both sides' added lines in list\.txt; regenerated gen/);
  const head = G(origin, "rev-parse", "refs/heads/b");
  assert.equal(head, res[0].commit);
  assert.equal(G(repo, "merge-base", "--is-ancestor", b, head), "", "a fast-forward of the old head (never a force-push)");
  assert.equal(G(repo, "merge-base", "--is-ancestor", "origin/main", head), "");
  assert.equal(G(repo, "show", head + ":list.txt"), "# tests\n- x\n- a\n- b\n- e");
  assert.equal(G(repo, "show", head + ":gen/out.txt"), expectedGen(repo, head));
  const log = G(repo, "show", head + ":CHANGELOG.md");
  for (const e of ["a entry", "b entry", "e entry", "old entry"]) assert.equal(log.split(e).length, 2, `${e} once`);
  assert.doesNotMatch(log, /<<<<<<<|>>>>>>>/);
  assert.deepEqual(readRecords(repo).b, {...readRecords(repo).b, sha: head, worktree: "/wt/b", step: 5}, "re-recorded at the new head, the worker's worktree and step kept");
  assert.equal(G(repo, "merge-base", "--is-ancestor", head, "live"), "", "live was rebuilt with it");
  assert.equal(todos().length, 0);
  assert.equal(G(repo, "worktree", "list", "--porcelain").split("\n").filter(l => l.startsWith("worktree ")).length, 1, "the throwaway worktrees are gone");
  // the head that was caught up is never tried again
  assert.match(due(readState(repo), "b", b).why, /already landed/);
  assert.equal(readState(repo).branches.b.result, "landed");
});

test("a conflict only in generated files and the changelog is caught up too: the outputs rebuilt from the merged sources", () => {
  const {repo, origin} = world();
  const b = work(repo, "b", "origin/main", {"src/b.txt": "b2\n"});
  work(repo, "c", "origin/main", {"src/c.txt": "c2\n"});
  squash(repo, "c");
  livePassed(repo, "b", b, {now: at(1)});
  setGh(origin, {b: {number: 2, state: "OPEN"}});
  const [r] = autoCatchUpAll(repo, [{branch: "b", files: ["gen/out.txt"], pr: 2}], opts);
  assert.equal(r.state, "landed", JSON.stringify(r));
  assert.match(r.note, /^kept both sides of CHANGELOG\.md; regenerated gen$/);
  assert.equal(G(repo, "show", r.commit + ":gen/out.txt"), expectedGen(repo, r.commit));
  assert.equal(G(repo, "show", r.commit + ":src/b.txt") + G(repo, "show", r.commit + ":src/c.txt"), "b2c2");
  assert.equal(readRecords(repo).b.sha, r.commit);
});

test("a real code conflict is never settled: one for-claude to-do naming the branch, the files and the PR; nothing pushed; that head is not tried again", () => {
  const {repo, origin} = world();
  const b = work(repo, "b", "origin/main", {"list.txt": t => t.replace("- x", "- x changed by b")});
  work(repo, "m", "origin/main", {"list.txt": t => t.replace("- x", "- x changed on main")});
  squash(repo, "m");
  livePassed(repo, "b", b, {now: at(1)});
  setGh(origin, {b: {number: 7, state: "OPEN"}});
  const built = liveBuild(repo, {onConflict: list => list});
  assert.deepEqual(built.catchUp.map(x => [x.branch, x.files]), [["b", ["list.txt"]]]);
  const [r] = autoCatchUpAll(repo, built.catchUp, opts);
  assert.equal(r.state, "conflict");
  assert.deepEqual(r.files, ["list.txt"]);
  assert.equal(G(origin, "rev-parse", "refs/heads/b"), b, "nothing pushed");
  assert.equal(readRecords(repo).b.sha, b, "the record is left as it was");
  const t = todos();
  assert.equal(t.length, 1);
  assert.match(t[0][1], /^b \(PR #7\) is out of live: it conflicts with main$/);
  assert.equal(flag(t[0], "--kind"), "for-claude");
  for (const k of ["--why", "--step", "--done-when"]) assert.ok(!t[0].includes(k), "the bridge takes --detail or " + k + ", not both");
  const detail = flag(t[0], "--detail");
  assert.match(detail, /Branch: b \(head [0-9a-f]{40}\)/);
  assert.match(detail, /PR: #7/);
  assert.match(detail, /Files: list\.txt/);
  // the next --build skips it again: no second try, no second to-do
  const again = autoCatchUpAll(repo, built.catchUp, opts);
  assert.equal(again[0].state, "not-due");
  assert.match(again[0].why, /already conflict at/);
  assert.equal(todos().length, 1);
  assert.equal(spawnAutoCatchUp(repo, built.catchUp, {nodeBin: "/nonexistent"}).pid, undefined, "nothing started for a head already tried");
});

test("a branch that already has main but conflicts with another branch in live: one to-do, no merge", () => {
  const {repo, origin} = world();
  const a = work(repo, "a", "origin/main", {"list.txt": t => t.replace("- x", "- xa")});
  const c = work(repo, "c", "origin/main", {"list.txt": t => t.replace("- x", "- xc")});
  livePassed(repo, "a", a, {now: at(1)}); livePassed(repo, "c", c, {now: at(2)});
  setGh(origin, {a: {number: 1, state: "OPEN"}, c: {number: 3, state: "OPEN"}});
  const built = liveBuild(repo, {onConflict: list => list});
  assert.deepEqual(built.catchUp.map(x => x.branch), ["c"]);
  const [r] = autoCatchUpAll(repo, built.catchUp, opts);
  assert.equal(r.state, "conflict-live");
  assert.equal(G(origin, "rev-parse", "refs/heads/c"), c);
  assert.match(todos()[0][1], /c \(PR #3\) is out of live: it conflicts with another branch in live/);
  assert.match(flag(todos()[0], "--detail"), /Files: list\.txt/);
});

test("addOnlyMerge: both sides only added lines at one place -> both kept (a shared line once); a changed or removed base line -> null", () => {
  assert.equal(addOnlyMerge("x\n", "x\na\nb\n", "x\na\ne\n"), "x\na\nb\ne\n");
  assert.equal(addOnlyMerge("h\nx\nt\n", "h\nx\na\nt\n", "h\nx\nb\nt\n"), "h\nx\na\nb\nt\n");
  assert.equal(addOnlyMerge("", "a\n", "b\n"), "a\nb\n", "both sides created the file");
  assert.equal(addOnlyMerge("x\ny\n", "x\nY\n", "x\nZ\n"), null, "a changed line");
  assert.equal(addOnlyMerge("x\ny\nz\n", "x\nz\n", "x\ny\nq\nz\n"), null, "a removed line");
  assert.equal(addOnlyMerge("x\n", "x\na", "x\nb\n"), null, "no newline at the end");
});

test("rate limits: a head that ended in a result is never tried again; a transient failure waits and stops after MAX_TRIES; at most MAX_PER_HOUR an hour", () => {
  const {repo} = world();
  const now = at(30);
  assert.equal(due(readState(repo), "b", "1".repeat(40), now).ok, true);
  markTry(repo, "b", "1".repeat(40), "failed", {}, at(0));
  assert.equal(due(readState(repo), "b", "1".repeat(40), at(10)).ok, false, "within RETRY_WAIT_MS");
  assert.equal(due(readState(repo), "b", "1".repeat(40), new Date(at(0).getTime() + RETRY_WAIT_MS)).ok, true);
  for (let i = 1; i < MAX_TRIES; i++) markTry(repo, "b", "1".repeat(40), "failed", {}, at(0));
  assert.match(due(readState(repo), "b", "1".repeat(40), new Date(at(0).getTime() + 10 * RETRY_WAIT_MS)).why, /tried 3 times/);
  assert.equal(due(readState(repo), "b", "2".repeat(40), new Date(at(0).getTime() + 10 * RETRY_WAIT_MS)).ok, true, "a new head is tried");
  for (let i = 0; i < MAX_PER_HOUR; i++) markTry(repo, "x" + i, "3".repeat(40), "landed", {}, now);
  assert.match(due(readState(repo), "y", "4".repeat(40), now).why, /in the last hour already/);
  // a retry at an unchanged head is neither counted in nor held by the hourly limit
  const st = readState(repo), runs = st.runs.length;
  markTry(repo, "x0", "3".repeat(40), "failed", {}, now);
  assert.equal(readState(repo).runs.length, runs, "a retry at the same head does not count");
  markTry(repo, "r", "5".repeat(40), "failed", {}, at(0));
  assert.equal(due(readState(repo), "r", "5".repeat(40), new Date(at(0).getTime() + RETRY_WAIT_MS)).ok, true, "a retry is due with the hour full");
  assert.match(due(readState(repo), "r", "6".repeat(40), now).why, /in the last hour already/, "a new head of r is not");
  assert.equal(spawnAutoCatchUp(repo, [{branch: "b"}], {env: {LIVE_AUTO_CATCHUP: "0"}}).pid, undefined, "LIVE_AUTO_CATCHUP=0 starts nothing");
});

test("spawnAutoCatchUp starts one detached run with the branches that are due and their files", async () => {
  const {repo} = world();
  const b = work(repo, "b", "origin/main", {"src/b.txt": "b2\n"});
  livePassed(repo, "b", b, {now: at(1)});
  const out = path.join(BASE, "spawned.json"), fake = path.join(BASE, "fake-node.sh");
  writeFileSync(fake, `#!/bin/sh\nnode -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))' ${JSON.stringify(out)} "$@"\n`);
  chmodSync(fake, 0o755);
  const r = spawnAutoCatchUp(repo, [{branch: "b", files: ["list.txt"], pr: 2}, {branch: "gone"}], {nodeBin: fake, bridge: FAKE_BRIDGE});
  assert.deepEqual(r.branches, ["b"]);
  assert.ok(r.pid > 0);
  for (let i = 0; i < 100 && !existsSync(out); i++) await new Promise(res => setTimeout(res, 50));
  const args = JSON.parse(readFileSync(out, "utf8"));
  assert.match(args[0], /tools\/live-catchup\.mjs$/);
  assert.deepEqual(args.slice(1, 3), [repo, "b"]);
  assert.deepEqual(JSON.parse(args[args.indexOf("--skipped") + 1]), [{branch: "b", files: ["list.txt"], pr: 2}]);
  assert.equal(args[args.indexOf("--bridge") + 1], FAKE_BRIDGE);
});

test("a to-do the bridge refuses is no result: the head is tried again later instead of dropping silently", () => {
  const {repo, origin} = world();
  const b = work(repo, "b", "origin/main", {"list.txt": t => t.replace("- x", "- xb")});
  work(repo, "m", "origin/main", {"list.txt": t => t.replace("- x", "- xm")});
  squash(repo, "m");
  livePassed(repo, "b", b, {now: at(1)});
  setGh(origin, {b: {number: 4, state: "OPEN"}});
  const refuse = path.join(BASE, "refusing-bridge.mjs");
  writeFileSync(refuse, 'console.error("--todo-add: refused"); process.exit(2);');
  const [r] = autoCatchUpAll(repo, [{branch: "b"}], {...opts, bridge: refuse, now: () => at(0)});
  assert.equal(r.state, "failed");
  assert.equal(readState(repo).branches.b.result, "failed");
  assert.equal(due(readState(repo), "b", b, new Date(at(0).getTime() + RETRY_WAIT_MS)).ok, true);
  const [again] = autoCatchUpAll(repo, [{branch: "b"}], {...opts, now: () => new Date(at(0).getTime() + RETRY_WAIT_MS)});
  assert.equal(again.state, "conflict");
  assert.equal(todos().length, 1);
});
