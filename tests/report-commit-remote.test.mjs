// tests/report-commit-remote.test.mjs — issue #354: a report with commits and no PR is checked in the repo each commit was
// made in (the commits entry names it: "0a20eaa5 ~/dev/skills"), not only the worker's worktree (which was the
// coordinator's repo for a worker that pushed to another one). Real git, throwaway repos.
import test from "node:test";
import assert from "node:assert/strict";
import {execFile, spawnSync} from "node:child_process";
import {mkdirSync, writeFileSync, statSync} from "node:fs";
import path from "node:path";
import {commitsOffRemote, commitDir} from "../bridge/reports.mjs";
import {tempDir} from "./helpers/temp.mjs";

const ENV = {...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null"};
const g = (...a) => { const r = spawnSync("git", a, {encoding: "utf8", env: ENV}); assert.equal(r.status, 0, a.join(" ") + "\n" + r.stderr); return r.stdout.trim(); };
const git = args => new Promise(resolve => execFile("git", args, {encoding: "utf8", env: ENV}, (err, out) => resolve({ok: !err, out: out || ""})));
const isDir = d => { try { return statSync(d).isDirectory(); } catch { return false; } };
// a checkout with an origin and one pushed commit; answers the checkout path
function repo(root, name) {
  const bare = path.join(root, name + ".git"), dir = path.join(root, name);
  g("init", "-q", "--bare", "-b", "main", bare);
  g("init", "-q", "-b", "main", dir);
  g("-C", dir, "remote", "add", "origin", bare);
  writeFileSync(path.join(dir, "a.txt"), name);
  g("-C", dir, "add", "a.txt"); g("-C", dir, "commit", "-q", "-m", "first");
  g("-C", dir, "push", "-q", "-u", "origin", "main");
  return dir;
}
const commit = (dir, file) => { writeFileSync(path.join(dir, file), file); g("-C", dir, "add", file); g("-C", dir, "commit", "-q", "-m", file); return g("-C", dir, "rev-parse", "--short=8", "HEAD"); };

test("commitDir: an absolute or ~ path after the hash; a bare name is no path", () => {
  assert.equal(commitDir("0a20eaa5 ~/dev/skills", "/Users/x"), "/Users/x/dev/skills");
  assert.equal(commitDir("0a20eaa5 /Users/x/dev/skills", "/h"), "/Users/x/dev/skills");
  assert.equal(commitDir("0a20eaa5 roundhouse", "/h"), "");
  assert.equal(commitDir("0a20eaa5", "/h"), "");
});

test("a commit pushed in another repo than the worker's worktree is found there; an unpushed one still wakes", async t => {
  const home = tempDir(t, "rh-354-");
  mkdirSync(path.join(home, "dev"));
  const coord = repo(path.join(home, "dev"), "coord"), skills = repo(path.join(home, "dev"), "skills");
  const pushed = commit(skills, "b.txt"); g("-C", skills, "push", "-q", "origin", "main");
  const opts = {git, isDir, home};
  // the bug: looking only in the coordinator's checkout, the pushed skills commit is "on no remote branch"
  assert.equal(await commitsOffRemote({commits: [pushed + " ~/dev/skills"]}, coord, opts), "", "found in the repo the entry names (~ form)");
  assert.equal(await commitsOffRemote({commits: [pushed + " " + skills]}, coord, opts), "", "found in the repo the entry names (absolute)");
  // the worktree is still searched: a commit in it with a bare repo name
  const mine = commit(coord, "c.txt"); g("-C", coord, "push", "-q", "origin", "main");
  assert.equal(await commitsOffRemote({commits: [mine + " coord", pushed + " ~/dev/skills"]}, coord, opts), "");
  // a commit that is on no remote anywhere still wakes, naming where it looked
  const local = commit(skills, "d.txt");
  assert.match(await commitsOffRemote({commits: [local + " ~/dev/skills"]}, coord, opts), new RegExp(`its commit ${local} is on no remote branch \\(looked in ${skills.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, `));
  assert.equal(await commitsOffRemote({commits: [pushed + " skills"]}, coord, opts), "", "a bare name of a repo beside the worktree's checkout resolves");
  assert.match(await commitsOffRemote({commits: [pushed + " unknownrepo"]}, coord, opts), /is on no remote branch/, "an unknown bare name: only the worktree, where it is not");
  // no worktree and no path: the bridge cannot check
  assert.match(await commitsOffRemote({commits: [pushed + " skills"]}, "", opts), /knows no worktree/);
  assert.equal(await commitsOffRemote({commits: [pushed + " ~/dev/skills"]}, "", opts), "", "a named repo needs no worktree");
  assert.equal(await commitsOffRemote({commits: []}, coord, opts), "");
});

test("a bare repo name resolves to a known repo; a trailing (note) is ignored; unpushed still wakes", async t => {
  const home = tempDir(t, "rh-bare-");
  const root = path.join(home, "dev", "work");
  mkdirSync(root, {recursive: true});
  const coord = repo(root, "coord"), other = repo(root, "other"), cfg = repo(path.join(home, "elsewhere"), "cfgrepo");
  const opts = {git, isDir, home};
  // a commit pushed on a side branch of beside the worktree's checkout: any remote branch counts
  g("-C", other, "checkout", "-q", "-b", "side");
  const onSide = commit(other, "s.txt"); g("-C", other, "push", "-q", "origin", "side");
  assert.equal(await commitsOffRemote({commits: [onSide + " other (side)"]}, coord, opts), "", "bare name beside the worktree's checkout, trailing note ignored");
  assert.equal(await commitsOffRemote({commits: [onSide + " OTHER"]}, coord, opts), "", "name match is case-insensitive");
  const local = commit(other, "u.txt");
  assert.match(await commitsOffRemote({commits: [local + " other (unpushed)"]}, coord, opts), /its commit .* is on no remote branch/, "unpushed still wakes");
  assert.match(await commitsOffRemote({commits: [onSide + " nosuch"]}, coord, opts), /is on no remote branch/, "unknown name: only the worktree");
  // a configured repo (the bridge's repoDirs) and an owner/repo name via the worktree's origin
  const cpushed = commit(cfg, "c.txt"); g("-C", cfg, "push", "-q", "origin", "main");
  assert.equal(await commitsOffRemote({commits: [cpushed + " cfgrepo"]}, coord, {...opts, repoDirs: [cfg]}), "", "configured repo");
  g("-C", other, "remote", "set-url", "origin", "git@github.com:acme/other.git");
  assert.equal(await commitsOffRemote({commits: [onSide + " acme/other"]}, coord, {...opts, repoDirs: [other]}), "", "owner/repo against a known repo's origin");
});
