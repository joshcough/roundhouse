// tests/worktrees.test.mjs — worktree cleanup and sweep (to-do #133): bridge/worktrees.mjs on throwaway git repos with a
// fake remote (a bare repo), including a protected worktree (a hook command and a launch agent run from it) and a dirty
// one; agents.mjs agentsWorktreeCleanup; the CLI's dry run. HOME and CLAUDE_CONFIG_DIR are throwaway: nothing real is read.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {worktreeList, worktreeProtected, worktreeSweep, worktreeSweepText, worktreeCleanup, worktreeWork} from "../bridge/worktrees.mjs";
import {agentsWorktreeCleanup, agentsView} from "../bridge/agents.mjs";

const BASE = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-wt-")));
const HOME = path.join(BASE, "home"), CONF = path.join(HOME, ".claude-test"), LAUNCH = path.join(HOME, "Library", "LaunchAgents");
mkdirSync(CONF, {recursive: true}); mkdirSync(LAUNCH, {recursive: true});
process.env.HOME = HOME; process.env.CLAUDE_CONFIG_DIR = CONF;
test.after(() => rmSync(BASE, {recursive: true, force: true}));

const G = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], {encoding: "utf8", env: {...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null"}}).trim();
const commit = (dir, file, text, msg) => { writeFileSync(path.join(dir, file), text); G(dir, "add", file); G(dir, "commit", "-q", "-m", msg); };

// origin (bare) + main checkout + worktrees:
//   merged   branch pushed and merged into origin/main            -> remove
//   gone     branch pushed, then deleted on the remote and pruned -> keep (a squash-merged branch's commits are on no remote)
//   dirty    a tracked file modified                              -> keep
//   unpushed a local commit never pushed                          -> keep
//   resolver merged and clean, but a hook runs from it            -> keep (protected)
//   live     pushed, upstream alive, not merged                   -> keep
//   plist    merged and clean, a launch agent runs from it        -> keep (protected)
const origin = path.join(BASE, "origin.git"), repo = path.join(BASE, "repo"), WT = path.join(BASE, "repo-wt");
mkdirSync(WT);
G(BASE, "init", "-q", "--bare", "-b", "main", origin);
G(BASE, "init", "-q", "-b", "main", repo);
G(repo, "remote", "add", "origin", origin);
commit(repo, "a.txt", "one\n", "first");
G(repo, "push", "-q", "-u", "origin", "main");
const wt = (name, base = "main") => { const p = path.join(WT, name); G(repo, "worktree", "add", "-q", "-b", name, p, base); return p; };
const pushed = (name, p) => { commit(p, name + ".txt", name + "\n", name); G(p, "push", "-q", "-u", "origin", name); };
const merge = name => { G(repo, "fetch", "-q", "origin"); G(repo, "merge", "-q", "--no-ff", "-m", "merge " + name, "origin/" + name); G(repo, "push", "-q", "origin", "main"); };
const P = {};
for (const n of ["merged", "dirty", "unpushed", "resolver", "live", "plist", "gone"]) P[n] = wt(n);
for (const n of ["merged", "dirty", "resolver", "plist"]) pushed(n, P[n]);
for (const n of ["merged", "dirty", "resolver", "plist"]) merge(n);
pushed("live", P.live);
pushed("unpushed", P.unpushed); commit(P.unpushed, "more.txt", "x\n", "local only");
writeFileSync(path.join(P.dirty, "a.txt"), "changed\n");
pushed("gone", P.gone); G(origin, "branch", "-q", "-D", "gone"); G(repo, "fetch", "-q", "--prune", "origin");
writeFileSync(path.join(CONF, "settings.json"), JSON.stringify({hooks: {PreToolUse: [{matcher: "Bash", hooks: [{type: "command", command: "node " + P.resolver + "/tools/bridge-hook.mjs --x"}]}]}}));
writeFileSync(path.join(LAUNCH, "com.test.bridge.plist"), `<?xml version="1.0"?><plist><dict><key>Label</key><string>com.test</string><key>ProgramArguments</key><array><string>/usr/bin/node</string><string>${P.plist}/bridge/server.mjs</string></array></dict></plist>`);

const rowOf = (res, name) => res.rows.find(r => r.path === P[name]);

test("protected list reads hook commands and launch agents, read only", () => {
  const prot = worktreeProtected();
  assert.ok(prot.includes(P.resolver + "/tools/bridge-hook.mjs") || prot.some(p => p.startsWith(P.resolver)), "hook path");
  assert.ok(prot.some(p => p.startsWith(P.plist)), "launch agent path");
  assert.equal(worktreeProtected({configDir: null, launchDir: path.join(BASE, "none"), home: BASE}).length, 0);
});

test("dry run: remove only the merged, clean, pushed one; keeps say why; nothing is removed", () => {
  const res = worktreeSweep(repo);
  assert.equal(res.applied, false);
  assert.equal(rowOf(res, "merged").action, "remove");
  assert.match(rowOf(res, "merged").why, /merged/);
  assert.match(rowOf(res, "dirty").why, /uncommitted/);
  assert.match(rowOf(res, "unpushed").why, /unpushed/);
  assert.match(rowOf(res, "resolver").why, /protected/);
  assert.match(rowOf(res, "plist").why, /protected/);
  assert.match(rowOf(res, "live").why, /not merged/);
  assert.match(rowOf(res, "gone").why, /unpushed/);
  assert.equal(res.rows.find(r => r.path === repo).why, "main checkout");
  for (const n of Object.keys(P)) assert.ok(existsSync(P[n]), n + " still there");
  assert.match(worktreeSweepText(res), /DRY RUN[\s\S]*1 would be removed/);
});

test("the CLI's default is a dry run", () => {
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, "helpers", "run-bridge.mjs"), "--worktree-sweep", repo], {encoding: "utf8", env: {...process.env, HOME, CLAUDE_CONFIG_DIR: CONF}});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DRY RUN/); assert.match(r.stdout, /remove\s+\S*merged/);
  assert.ok(existsSync(P.merged));
});

test("--apply removes only the remove rows, never forced, never a branch", () => {
  const res = worktreeSweep(repo, {apply: true});
  assert.ok(rowOf(res, "merged").removed);
  assert.equal(existsSync(P.merged), false);
  for (const n of ["dirty", "unpushed", "resolver", "live", "plist", "gone"]) assert.ok(existsSync(P[n]), n + " kept");
  assert.equal(readFileOf(P.dirty), "changed\n");
  assert.match(G(repo, "branch", "--list", "merged"), /merged/, "branch not deleted");
  assert.equal(worktreeList(repo).length, 7);
});
const readFileOf = p => execFileSync("cat", [path.join(p, "a.txt")], {encoding: "utf8"});

test("a worktree with untracked files is refused by git, not forced", () => {
  const p = wt("untracked"); pushed("untracked", p); merge("untracked");
  writeFileSync(path.join(p, "scratch.txt"), "x");
  const res = worktreeSweep(repo, {apply: true});
  const r = res.rows.find(x => x.path === p);
  assert.equal(r.action, "keep"); assert.match(r.why, /git refused/);
  assert.ok(existsSync(p));
});

test("worktreeCleanup: removed, kept (unpushed, dirty, protected), gone", () => {
  const p = wt("c1"); pushed("c1", p); merge("c1");
  assert.deepEqual(worktreeCleanup(p, []), {state: "removed"});
  assert.equal(existsSync(p), false);
  assert.deepEqual(worktreeCleanup(p, []), {state: "gone"});
  assert.equal(worktreeCleanup(P.unpushed, []).note, "worktree " + P.unpushed + " kept: unpushed work");
  assert.equal(worktreeCleanup(P.dirty, []).note, "worktree " + P.dirty + " kept: unpushed work");
  assert.match(worktreeCleanup(P.resolver, worktreeProtected()).note, /in use by a live process/);
  assert.match(worktreeCleanup(repo, []).note, /not a linked worktree/);
  assert.equal(worktreeWork(P.live).ok, true);
});

test("agentsWorktreeCleanup: a row whose change ended is cleaned; live rows, open changes and kept retries behave", () => {
  const calls = [];
  const clean = w => { calls.push(w); return w === "/w/kept" ? {state: "kept", note: "worktree /w/kept kept: unpushed work"} : {state: "removed"}; };
  const mk = (id, over) => ({id, state: "done", worktree: "/w/" + id, change: "c" + id, ...over});
  const box = {last: 0, agents: [mk("a"), mk("kept"), mk("open", {change: "copen"}), mk("run", {state: "running"}), mk("nowt", {worktree: undefined})], young: []};
  const changes = [{id: "ca", state: "merged"}, {id: "ckept", state: "closed"}, {id: "copen", state: "open"}, {id: "crun", state: "merged"}, {id: "cnowt", state: "merged"}];
  const r = agentsWorktreeCleanup(box, changes, clean, 1000);
  assert.deepEqual(calls, ["/w/a", "/w/kept"]);
  assert.deepEqual(r.map(x => x.state), ["removed", "kept"]);
  const view = agentsView(box, 0, 2000).agents;
  assert.equal(view.find(a => a.id === "kept").worktreeNote, "worktree /w/kept kept: unpushed work");
  assert.equal(view.find(a => a.id === "a").worktreeNote, undefined);
  assert.equal(view.find(a => a.id === "a").wt, undefined);
  calls.length = 0;
  assert.deepEqual(agentsWorktreeCleanup(box, changes, clean, 2000), [], "removed is final, kept waits");
  assert.equal(calls.length, 0);
  agentsWorktreeCleanup(box, changes, clean, 1000 + 31 * 60 * 1000);
  assert.deepEqual(calls, ["/w/kept"], "kept is tried again later");
});

// ---- squash merges (to-do #168): a fake gh on PATH answers from a file; the remote branch is deleted, main has another commit ----
const FAKE = path.join(BASE, "fakebin"); mkdirSync(FAKE);
const ANS = path.join(BASE, "gh-answers.json"); writeFileSync(ANS, "{}");
writeFileSync(path.join(FAKE, "gh"), `#!/usr/bin/env node
const a = process.argv.slice(2), fs = require("fs"), m = JSON.parse(fs.readFileSync(${JSON.stringify(ANS)}, "utf8"));
const r = m[a[2]]; if (a[0] !== "pr" || a[1] !== "view" || !r) { console.error("no pull requests found"); process.exit(1); }
console.log(JSON.stringify(r));
`, {mode: 0o755});
process.env.PATH = FAKE + path.delimiter + process.env.PATH;
const answers = o => writeFileSync(ANS, JSON.stringify(o));
// squash: push branch, merge it into origin/main as a NEW commit (different hash), delete the remote branch, prune
const squashed = name => {
  const p = wt(name); pushed(name, p);
  const sha = G(p, "rev-parse", "HEAD");
  G(repo, "fetch", "-q", "origin"); G(repo, "merge", "-q", "--squash", "origin/" + name); G(repo, "commit", "-q", "-m", "squash " + name); G(repo, "push", "-q", "origin", "main");
  G(origin, "branch", "-q", "-D", name); G(repo, "fetch", "-q", "--prune", "origin");
  return {p, sha};
};

test("squash-merged: remote branch gone, different commit on main, forge head equals HEAD: removed (sweep and cleanup)", () => {
  const a = squashed("sq1"), b = squashed("sq2");
  answers({sq1: {state: "MERGED", headRefOid: a.sha}, sq2: {state: "MERGED", headRefOid: b.sha}});
  assert.ok(worktreeWork(a.p).ok === false, "old rule alone keeps it");
  const row = worktreeSweep(repo).rows.find(r => r.path === a.p);
  assert.equal(row.action, "remove"); assert.match(row.why, /squash-merged/);
  assert.ok(existsSync(a.p), "dry run removes nothing");
  assert.deepEqual(worktreeCleanup(b.p, [], {state: "merged", head: b.sha}), {state: "removed"});
  assert.equal(existsSync(b.p), false);
  const res = worktreeSweep(repo, {apply: true});
  assert.ok(res.rows.find(r => r.path === a.p).removed); assert.equal(existsSync(a.p), false);
  assert.match(G(repo, "branch", "--list", "sq1"), /sq1/, "branch not deleted");
});

test("squash-merged but HEAD moved past the recorded sha, or dirty, or not merged, or forge silent: kept", () => {
  const moved = squashed("sq3"), dirty = squashed("sq4"), open = squashed("sq5"), mute = squashed("sq6");
  const oldSha = moved.sha;
  commit(moved.p, "after.txt", "x\n", "after merge");
  writeFileSync(path.join(dirty.p, "a.txt"), "changed\n");
  answers({sq3: {state: "MERGED", headRefOid: oldSha}, sq4: {state: "MERGED", headRefOid: dirty.sha}, sq5: {state: "OPEN", headRefOid: open.sha}});
  const res = worktreeSweep(repo);
  for (const x of [moved, dirty, open, mute]) assert.equal(res.rows.find(r => r.path === x.p).action, "keep");
  assert.match(res.rows.find(r => r.path === dirty.p).why, /uncommitted/);
  assert.equal(worktreeCleanup(moved.p, [], {state: "merged", head: oldSha}).state, "kept");
  assert.equal(worktreeCleanup(dirty.p, [], {state: "merged", head: dirty.sha}).state, "kept");
  assert.equal(worktreeCleanup(open.p, [], {state: "open", head: open.sha}).state, "kept");
  assert.equal(worktreeCleanup(open.p, [], null).state, "kept");
  for (const x of [moved, dirty, open, mute]) assert.ok(existsSync(x.p));
});
