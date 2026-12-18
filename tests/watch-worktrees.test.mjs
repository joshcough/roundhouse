// tests/watch-worktrees.test.mjs: the worktree cleanup watcher (tools/watch-worktrees.mjs, to-do #501) against real git
// repos in a temp folder (a bare "remote", a clone, linked worktrees) with a fake gh, glab and lsof: what counts as
// merged (git, then the forge), every safety rule, dry run, the stuck row after stuckDays, and its settings.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync, realpathSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {worktreesPass, forgeAsk, processCwds, agentWorktrees, reposOf, runner, STATE_FILE} from "../tools/watch-worktrees.mjs";
import {watchersConfigLoad, watchersConfigPatch, watcherSettingsView, watcherResultParse} from "../bridge/watchers.mjs";
import {tempDir} from "./helpers/temp.mjs";

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools");
const DAY = 24 * 3600 * 1000;
const GIT_ENV = {GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_NOSYSTEM: "1"};
const tmp = t => { const d = realpathSync(tempDir(t, "nr-wt-")); return d; };

// A world: <d>/remote.git, <d>/repo (main checkout), <d>/wt/<name> worktrees; fake gh / glab answer from <d>/forge.json
// ({gh: {<branch>: [...]}, glab: {...}, ghFails: bool}); fake lsof prints <d>/lsof.txt.
function world(t) {
  const d = tmp(t), home = path.join(d, "home"), state = path.join(d, "state");
  mkdirSync(home); mkdirSync(state);
  const env = {PATH: process.env.PATH, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"), ...GIT_ENV};
  writeFileSync(env.GIT_CONFIG_GLOBAL, "");
  const g = (cwd, ...args) => { const r = spawnSync("git", ["-C", cwd, ...args], {env, encoding: "utf8"}); if (r.status !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr); return r.stdout.trim(); };
  g(d, "init", "-q", "--bare", "-b", "main", "remote.git");
  g(d, "clone", "-q", path.join(d, "remote.git"), "repo");
  const repo = path.join(d, "repo");
  writeFileSync(path.join(repo, "a.txt"), "a\n"); g(repo, "add", "."); g(repo, "commit", "-qm", "first"); g(repo, "push", "-q", "origin", "main");
  g(repo, "remote", "set-head", "origin", "main");
  const forge = path.join(d, "forge.json"); writeFileSync(forge, "{}");
  const lsof = path.join(d, "lsof.txt"); writeFileSync(lsof, "p1\ncsh\nfcwd\nn/\n");
  const fake = (name, body) => { const f = path.join(d, name); writeFileSync(f, "#!" + process.execPath + "\n" + body); chmodSync(f, 0o755); return f; };
  const ghF = fake("gh", `const fs=require("fs"),j=JSON.parse(fs.readFileSync(${JSON.stringify(forge)},"utf8")),a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(path.join(d, "calls.log"))},"gh "+a.join(" ")+"\\n");if(j.ghFails){console.error("none of the git remotes configured for this repository point to a known GitHub host");process.exit(1)}console.log(JSON.stringify((j.gh||{})[a[a.indexOf("--head")+1]]||[]))`);
  const glabF = fake("glab", `const fs=require("fs"),j=JSON.parse(fs.readFileSync(${JSON.stringify(forge)},"utf8")),a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(path.join(d, "calls.log"))},"glab "+a.join(" ")+"\\n");console.log(JSON.stringify((j.glab||{})[a[a.indexOf("--source-branch")+1]]||[]))`);
  const lsofF = fake("lsof", `process.stdout.write(require("fs").readFileSync(${JSON.stringify(lsof)},"utf8"))`);
  Object.assign(env, {WATCH_WT_GH: ghF, WATCH_WT_GLAB: glabF, WATCH_WT_LSOF: lsofF});
  // a worktree on a new branch with one commit; push: also push the branch
  const wt = (name, {push = false} = {}) => {
    const p = path.join(d, "wt", name);
    g(repo, "worktree", "add", "-q", "-b", name, p, "origin/main");
    writeFileSync(path.join(p, name + ".txt"), name + "\n"); g(p, "add", "."); g(p, "commit", "-qm", name);
    if (push) g(p, "push", "-q", "-u", "origin", name);
    return p;
  };
  const mergeToMain = name => { g(repo, "fetch", "-q", "origin"); g(repo, "merge", "-q", "--no-edit", name); g(repo, "push", "-q", "origin", "main"); };
  const setForge = j => writeFileSync(forge, JSON.stringify(j));
  const pass = (cfg = {}, opts = {}) => {
    const out = [];
    const r = worktreesPass({cfg: {repos: [repo], minIdleHours: 0, ...cfg}, dir: state, env}, {run: runner(env), home, protectedPaths: [], print: s => out.push(s), ...opts});
    return {...r, text: out.join("\n")};
  };
  const row = (r, name) => r.text.split("\n").find(l => l.includes("/wt/" + name + " ") || l.endsWith("/wt/" + name));
  return {d, repo, state, env, g, wt, mergeToMain, setForge, lsof, pass, row, calls: () => { try { return readFileSync(path.join(d, "calls.log"), "utf8"); } catch { return ""; } }};
}

test("merged into the default branch, clean, pushed: removed, branch deleted, pruned; an unmerged one stays", t => {
  const w = world(t);
  const a = w.wt("done-a", {push: true}); w.mergeToMain("done-a");
  const b = w.wt("open-b", {push: true});
  const r = w.pass();
  assert.match(w.row(r, "done-a"), /removed .*in origin\/main; branch deleted/);
  assert.match(w.row(r, "open-b"), /skipped .*: not merged/);
  assert.equal(existsSync(a), false); assert.equal(existsSync(b), true);
  assert.equal(w.g(w.repo, "branch", "--list", "done-a"), "", "the merged branch is deleted (-d)");
  assert.doesNotMatch(w.g(w.repo, "worktree", "list"), /done-a/);
  assert.deepEqual(r.rows, []);
  assert.equal(r.note, "removed 1 (done-a); skipped 1; 1 repo");
  assert.equal(w.g(w.repo, "worktree", "list").split("\n")[0].split(/\s+/)[0], w.repo, "the main checkout is never touched");
});

test("dry run: decides and reports, removes nothing", t => {
  const w = world(t);
  const a = w.wt("done-a", {push: true}); w.mergeToMain("done-a");
  const r = w.pass({dryRun: true});
  assert.match(w.row(r, "done-a"), /would-remove/);
  assert.equal(existsSync(a), true);
  assert.match(r.note, /^dry run: would remove 1 \(done-a\)/);
  assert.match(r.text, /^DRY RUN/);
});

test("safety: untracked files, commits on no remote, a process inside, a running agent, a hook, recent activity each keep a merged worktree", t => {
  const w = world(t);
  const names = ["dirty", "unpushed", "proc", "agent", "hooked", "recent"];
  const p = Object.fromEntries(names.map(n => [n, w.wt(n, {push: true})]));
  for (const n of names) w.mergeToMain(n);
  writeFileSync(path.join(p.dirty, "scratch.txt"), "x\n"); // untracked only
  writeFileSync(path.join(p.unpushed, "more.txt"), "x\n"); w.g(p.unpushed, "add", "."); w.g(p.unpushed, "commit", "-qm", "local only"); w.g(w.repo, "push", "-q", "origin", "--delete", "unpushed"); // merged, then its branch deleted: a later local commit is on no remote
  writeFileSync(w.lsof, `p4242\nczsh\nfcwd\nn${p.proc}/sub\n`);
  writeFileSync(path.join(w.state, "agents.json"), JSON.stringify({agents: [{id: "a1", label: "builder", state: "running", worktree: p.agent}, {id: "a2", state: "done", worktree: p.dirty}]}));
  let r = w.pass({}, {protectedPaths: [path.join(p.hooked, "tools", "hook.mjs")]});
  assert.match(w.row(r, "dirty"), /1 uncommitted or untracked file/);
  assert.match(w.row(r, "unpushed"), /1 commit on no remote/);
  assert.match(w.row(r, "proc"), /a process works in it \(zsh 4242\)/);
  assert.match(w.row(r, "agent"), /a running agent's worktree \(builder\)/);
  assert.match(w.row(r, "hooked"), /a hook or launch agent runs from/);
  assert.match(w.row(r, "recent"), /removed/, "minIdleHours 0: no idle rule");
  for (const n of names.slice(0, 5)) assert.equal(existsSync(p[n]), true, n);
  const w2 = world(t);
  const q = w2.wt("fresh", {push: true}); w2.mergeToMain("fresh");
  r = w2.pass({minIdleHours: 2});
  assert.match(w2.row(r, "fresh"), /git activity in the last 2 h/);
  assert.equal(existsSync(q), true);
  // lsof gives nothing: no removal at all
  writeFileSync(w2.lsof, "");
  r = w2.pass();
  assert.match(w2.row(r, "fresh"), /cannot list processes' folders/);
  // agents.json unreadable: no removal
  writeFileSync(w2.lsof, "p1\ncsh\nfcwd\nn/\n");
  writeFileSync(path.join(w2.state, "agents.json"), "{nope");
  r = w2.pass();
  assert.match(w2.row(r, "fresh"), /cannot read the bridge's agents/);
});

test("the forge: a squash merge whose branch is gone (gh, head = the merged head) goes; an open PR stays; glab when gh does not know the remote", t => {
  const w = world(t);
  const sq = w.wt("squashed", {push: true});
  const head = w.g(sq, "rev-parse", "HEAD");
  // squash onto main by hand (another commit), and the remote branch deleted, then fetch --prune by the pass
  w.g(w.repo, "merge", "-q", "--squash", "squashed"); w.g(w.repo, "commit", "-qm", "squash"); w.g(w.repo, "push", "-q", "origin", "main");
  w.g(w.repo, "push", "-q", "origin", "--delete", "squashed");
  const op = w.wt("still-open", {push: true});
  w.setForge({gh: {squashed: [{number: 12, state: "MERGED", headRefOid: head}], "still-open": [{number: 13, state: "OPEN", headRefOid: "x"}]}});
  let r = w.pass();
  assert.match(w.row(r, "squashed"), /removed .*its remote branch is gone \(its head is the merged head\); branch kept/, "git -d keeps a squashed branch");
  assert.match(w.row(r, "still-open"), /skipped .*open PR #13/);
  assert.equal(existsSync(sq), false); assert.equal(existsSync(op), true);
  // a merged PR whose head is another commit is not proof
  const other = w.wt("other-head", {push: true});
  w.g(w.repo, "push", "-q", "origin", "--delete", "other-head");
  w.setForge({gh: {"other-head": [{number: 14, state: "MERGED", headRefOid: "0".repeat(40)}]}});
  r = w.pass();
  assert.match(w.row(r, "other-head"), /1 commit on no remote/);
  assert.equal(existsSync(other), true);
  // GitLab: gh refuses, glab answers a closed MR at this tip (branch still on the remote: nothing unpushed)
  const gl = w.wt("gl-closed", {push: true});
  w.setForge({ghFails: true, glab: {"gl-closed": [{iid: 3, state: "closed", sha: w.g(gl, "rev-parse", "HEAD")}]}});
  r = w.pass();
  assert.match(w.row(r, "gl-closed"), /removed .*MR !3 closed/);
  assert.match(w.calls(), /glab mr list --source-branch gl-closed --all -F json/);
  assert.match(w.calls(), /gh pr list --head gl-closed --state all/);
});

test("forgeAsk: gh, then glab, then none (asked once a repo); open wins; a merged request at another head is no answer", () => {
  const calls = [];
  const run = (cmd, args) => { calls.push(cmd[0]); return cmd[0] === "gh" ? {ok: false, out: "", err: "not GitHub"} : {ok: true, out: JSON.stringify([{iid: 1, state: "merged", sha: "abc"}, {iid: 2, state: "opened", sha: "def"}])}; };
  const memo = {};
  assert.deepEqual(forgeAsk({run, gh: ["gh"], glab: ["glab"], wt: "/x", branch: "b", head: "abc", memo}), {kind: "open", ref: "MR !2"});
  assert.equal(memo.tool, "glab");
  calls.length = 0; forgeAsk({run, gh: ["gh"], glab: ["glab"], wt: "/x", branch: "c", head: "abc", memo});
  assert.deepEqual(calls, ["glab"], "the repo's forge is remembered");
  const none = {};
  assert.equal(forgeAsk({run: () => ({ok: false, out: "", err: "x"}), gh: ["gh"], glab: ["glab"], wt: "/x", branch: "b", head: "abc", memo: none}), null);
  assert.equal(none.tool, "none");
  const gh = (list) => () => ({ok: true, out: JSON.stringify(list)});
  assert.equal(forgeAsk({run: gh([{number: 1, state: "MERGED", headRefOid: "zzz"}]), gh: ["gh"], glab: ["glab"], wt: "/x", branch: "b", head: "abc", memo: {}}), null);
  assert.deepEqual(forgeAsk({run: gh([{number: 1, state: "CLOSED", headRefOid: "abc"}]), gh: ["gh"], glab: ["glab"], wt: "/x", branch: "b", head: "abc", memo: {}}), {kind: "closed", ref: "PR #1"});
});

test("helpers: lsof's cwd lines; running agents only; repos from the registry, the list and the roots", t => {
  assert.deepEqual(processCwds(() => ({ok: false, out: "p10\ncnode\nfcwd\nn/a/b\np11\ncvim\nfcwd\nn/c\n"})), [{pid: 10, cmd: "node", cwd: "/a/b"}, {pid: 11, cmd: "vim", cwd: "/c"}]);
  assert.equal(processCwds(() => ({ok: false, out: ""})), null);
  const w = world(t);
  assert.deepEqual(agentWorktrees(w.state), [], "no agents.json: none");
  writeFileSync(path.join(w.state, "agents.json"), JSON.stringify({agents: [{id: "x", state: "waiting", worktree: "/w/1"}, {id: "y", state: "failed", worktree: "/w/2"}], young: [{id: "z", label: "Z", state: "running", worktree: "/w/3"}]}));
  assert.deepEqual(agentWorktrees(w.state).map(a => a.path), ["/w/1", "/w/3"]);
  const git = (args, cwd) => runner(w.env)(["git"], ["-C", cwd, ...args]);
  assert.deepEqual(reposOf({repos: [], roots: []}, w.state, {home: w.d, env: {}, git}), []);
  w.wt("x1");
  writeFileSync(path.join(w.state, "live-repos.json"), JSON.stringify({repos: {[w.repo]: {at: "x"}, "/no/such/repo": {at: "x"}}}));
  assert.deepEqual(reposOf({}, w.state, {home: w.d, env: {}, git}), [w.repo], "the registry");
  assert.deepEqual(reposOf({roots: ["~"], repos: [path.join(w.d, "wt", "x1")]}, path.join(w.d, "none"), {home: w.d, env: {}, git}), [w.repo], "a worktree path and a root both name the repo once");
});

test("stuck: a merged worktree kept more than stuckDays files one row listing it; it ticks when it is gone", t => {
  const w = world(t);
  const p = w.wt("dirty", {push: true}); w.mergeToMain("dirty");
  writeFileSync(path.join(p, "scratch.txt"), "x\n");
  const T0 = Date.now();
  let r = w.pass({}, {now: T0});
  assert.deepEqual(r.rows, [], "not yet stuck for a week");
  assert.equal(JSON.parse(readFileSync(path.join(w.state, STATE_FILE), "utf8")).stuck[p].since, T0);
  r = w.pass({}, {now: T0 + 8 * DAY});
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].key, "worktrees-stuck");
  assert.equal(r.rows[0].title, "1 merged worktree stuck for over 7 days");
  assert.match(r.rows[0].detail, /\[dirty\]: 1 uncommitted or untracked file/);
  assert.deepEqual(w.pass({stuckDays: 30}, {now: T0 + 8 * DAY}).rows, [], "stuckDays is a setting");
  rmSync(path.join(p, "scratch.txt"));
  r = w.pass({}, {now: T0 + 9 * DAY});
  assert.deepEqual(r.rows, []);
  assert.equal(existsSync(p), false);
  assert.deepEqual(JSON.parse(readFileSync(path.join(w.state, STATE_FILE), "utf8")).stuck, {});
});

test("worker scratch (warm-wait's <log>.state.json, logs, .branch-*.diff) does not keep a merged worktree; it goes first, by path; any other file still keeps it (to-do #1593)", t => {
  const w = world(t);
  const s = w.wt("scratch-only", {push: true}); w.mergeToMain("scratch-only");
  const k = w.wt("scratch-and-real", {push: true}); w.mergeToMain("scratch-and-real");
  const scratch = ["build.log", "build.log.state.json", ".app-build.log.state.json", ".branch-app.diff", "sub/t1.log"];
  for (const p of [s, k]) { mkdirSync(path.join(p, "sub")); for (const f of scratch) writeFileSync(path.join(p, f), "x\n"); }
  writeFileSync(path.join(k, "sub", "notes.md"), "real work\n");
  let r = w.pass({dryRun: true});
  assert.match(w.row(r, "scratch-only"), /would-remove .*in origin\/main; 5 scratch files/);
  assert.equal(existsSync(path.join(s, "build.log")), true, "a dry run deletes nothing");
  r = w.pass();
  assert.match(w.row(r, "scratch-only"), /removed .*in origin\/main; 5 scratch files deleted; branch deleted/);
  assert.equal(existsSync(s), false);
  assert.match(w.row(r, "scratch-and-real"), /skipped .*1 uncommitted or untracked file \(sub\/notes\.md\)/);
  for (const f of [...scratch, "sub/notes.md"]) assert.equal(existsSync(path.join(k, f)), true, "nothing deleted from a kept worktree: " + f);
  // a changed tracked file named like scratch is real work
  const m = w.wt("tracked-log", {push: true});
  writeFileSync(path.join(m, "x.log"), "1\n"); w.g(m, "add", "."); w.g(m, "commit", "-qm", "log"); w.g(m, "push", "-q"); w.mergeToMain("tracked-log");
  writeFileSync(path.join(m, "x.log"), "2\n");
  r = w.pass();
  assert.match(w.row(r, "tracked-log"), /skipped .*1 uncommitted or untracked file \(x\.log\)/);
});

test("ignored build folders do not keep a merged worktree and go with it (to-do #1593)", t => {
  const w = world(t);
  writeFileSync(path.join(w.repo, ".gitignore"), ".build/\nandroid/build/\n"); w.g(w.repo, "add", "."); w.g(w.repo, "commit", "-qm", "ignore"); w.g(w.repo, "push", "-q", "origin", "main");
  const p = w.wt("built", {push: true}); w.mergeToMain("built");
  mkdirSync(path.join(p, ".build", "deep"), {recursive: true}); writeFileSync(path.join(p, ".build", "deep", "big.bin"), "b".repeat(4096));
  mkdirSync(path.join(p, "android", "build"), {recursive: true}); writeFileSync(path.join(p, "android", "build", "app.apk"), "apk");
  writeFileSync(path.join(p, "run.log.state.json"), "{}");
  const r = w.pass();
  assert.match(w.row(r, "built"), /removed .*in origin\/main/);
  assert.equal(existsSync(p), false, "the folder, ignored build output and all, is gone");
});

test("a detached install checkout in <repo>-wt at a commit on the remote goes; one elsewhere, or with a local-only commit, stays (to-do #1593)", t => {
  const w = world(t);
  const inst = path.join(w.d, "repo-wt", "install-1218"), local = path.join(w.d, "repo-wt", "install-local"), away = path.join(w.d, "cache", "nightly");
  for (const p of [inst, local, away]) w.g(w.repo, "worktree", "add", "-q", "--detach", p, "origin/main");
  writeFileSync(path.join(inst, "install.log"), "x\n");
  writeFileSync(path.join(local, "l.txt"), "l\n"); w.g(local, "add", "."); w.g(local, "commit", "-qm", "local");
  const r = w.pass();
  assert.match(r.text, /removed .*repo-wt\/install-1218: detached at a commit on the remote; 1 scratch file deleted/);
  assert.match(r.text, /skipped .*repo-wt\/install-local: 1 commit on no remote/);
  assert.match(r.text, /skipped .*cache\/nightly: detached HEAD \(no branch to judge\)/);
  assert.equal(existsSync(inst), false); assert.equal(existsSync(local), true); assert.equal(existsSync(away), true);
});

test("no roots set: every repo with worktrees beside the live repos is watched, not just the registry's (to-do #1593)", t => {
  const w = world(t);
  // another repo in the same parent folder, never in the registry or the list
  w.g(w.d, "clone", "-q", path.join(w.d, "remote.git"), "other");
  const other = path.join(w.d, "other");
  const p = path.join(w.d, "other-wt", "fret-done");
  w.g(other, "worktree", "add", "-q", "-b", "fret-done", p, "origin/main");
  writeFileSync(path.join(p, "f.txt"), "f\n"); w.g(p, "add", "."); w.g(p, "commit", "-qm", "f"); w.g(p, "push", "-q", "-u", "origin", "fret-done");
  w.g(other, "fetch", "-q"); w.g(other, "merge", "-q", "--no-edit", "origin/fret-done"); w.g(other, "push", "-q", "origin", "main");
  writeFileSync(path.join(w.state, "live-repos.json"), JSON.stringify({repos: {[w.repo]: {at: "x"}}}));
  const git = (args, cwd) => runner(w.env)(["git"], ["-C", cwd, ...args]);
  assert.deepEqual(reposOf({repos: [], roots: []}, w.state, {home: w.d, env: {}, git}), [w.repo, other]);
  assert.deepEqual(reposOf({repos: [], roots: [path.join(w.d, "nowhere")]}, w.state, {home: w.d, env: {}, git}), [w.repo], "roots set: only those");
  const r = w.pass({repos: []});
  assert.match(r.text, /removed .*other-wt\/fret-done \[fret-done\]: in origin\/main/);
  assert.equal(existsSync(p), false);
  assert.equal(existsSync(other), true, "the main checkout stays");
});

test("shared repos (claude-bridge, night-roll-chat, claude-skills) and any \"skip\" path are never listed or touched, even with a merged clean worktree", t => {
  const w = world(t);
  const mk = name => {
    w.g(w.d, "clone", "-q", path.join(w.d, "remote.git"), name);
    const r = path.join(w.d, name), p = path.join(w.d, name + "-wt", "done");
    w.g(r, "worktree", "add", "-q", "-b", "done-" + name, p, "origin/main");
    writeFileSync(path.join(p, "f.txt"), name); w.g(p, "add", "."); w.g(p, "commit", "-qm", name); w.g(p, "push", "-q", "-u", "origin", "done-" + name);
    w.g(r, "fetch", "-q"); w.g(r, "merge", "-q", "--no-edit", "origin/done-" + name); w.g(r, "push", "-q", "origin", "main");
    return {r, p};
  };
  const shared = mk("claude-skills"), mine = mk("mine"), custom = mk("custom");
  const git = (args, cwd) => runner(w.env)(["git"], ["-C", cwd, ...args]);
  assert.deepEqual(reposOf({repos: [shared.r, mine.r], roots: [w.d]}, w.state, {home: w.d, env: {}, git}), [mine.r, custom.r], "a listed or found shared repo is dropped");
  assert.deepEqual(reposOf({repos: [custom.r], roots: [w.d], skip: [custom.r]}, w.state, {home: w.d, env: {}, git}), [mine.r], "skip: a path");
  const r = w.pass({repos: [shared.r], roots: [w.d], skip: [custom.r]});
  assert.doesNotMatch(r.text, /claude-skills-wt|custom-wt/);
  assert.match(r.text, /removed .*mine-wt\/done/);
  assert.equal(existsSync(shared.p), true); assert.equal(existsSync(custom.p), true); assert.equal(existsSync(mine.p), false);
});

test("settings: on by default every hour, dry run off; dryRun, stuckDays, minIdleHours, repos and roots checked", t => {
  const dir = tmp(t);
  let c = watchersConfigLoad(dir);
  assert.deepEqual(c.worktrees, {on: true, auto: true, everySec: 3600, stuckDays: 7, minIdleHours: 2, dryRun: false, repos: [], roots: [], skip: []});
  c = watchersConfigPatch(dir, "worktrees", {dryRun: true, roots: ["~/dev"], repos: ["/abs/repo"], stuckDays: 14});
  assert.deepEqual([c.worktrees.on, c.worktrees.dryRun, c.worktrees.roots, c.worktrees.repos, c.worktrees.stuckDays], [true, true, ["~/dev"], ["/abs/repo"], 14]);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "watchers.json"), "utf8")).worktrees.on, undefined, "the default on is not written");
  assert.equal(watcherSettingsView(c).worktrees.dryRun, true);
  for (const [p, rx] of [[{dryRun: "yes"}, /dryRun is true or false/], [{roots: ["rel/dir"]}, /folders/], [{repos: ["/a/../b"]}, /folders/], [{stuckDays: 0}, /stuckDays/], [{minIdleHours: 500}, /minIdleHours/], [{owners: []}, /not a setting here/]]) {
    assert.throws(() => watchersConfigPatch(dir, "worktrees", p), rx, JSON.stringify(p));
  }
});

test("a pass by hand prints its report and the result line; --help is the header", t => {
  const w = world(t);
  w.wt("done-a", {push: true}); w.mergeToMain("done-a");
  const r = spawnSync(process.execPath, [path.join(TOOLS, "watch-worktrees.mjs"), "--once", "--dry-run", "--repo", w.repo], {cwd: w.d, env: {...w.env, NR_HOOK_STATE: w.state, WATCHER_CONFIG: JSON.stringify({minIdleHours: 0})}, encoding: "utf8"});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /would-remove .*done-a/);
  assert.match(watcherResultParse(r.stdout).note, /^dry run: would remove 1 \(done-a\)/);
  const h = spawnSync(process.execPath, [path.join(TOOLS, "watch-worktrees.mjs"), "--help"], {encoding: "utf8"});
  assert.match(h.stdout, /the worktree cleanup watcher/); assert.doesNotMatch(h.stdout, /^import/m);
});
