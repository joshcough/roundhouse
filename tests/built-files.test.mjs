// tests/built-files.test.mjs — the built files (bridge/board/, app/vendor/) are made on main only, so a merge never makes
// the PRs still waiting conflict on them (tools/built-files.mjs, tools/regen-main.sh; docs/setup.md "Generated files and
// the changelog"). Throwaway git repos with a bare "origin" and a tiny generator; nothing real is read or written.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync, readFileSync, realpathSync, chmodSync, existsSync} from "node:fs";
import path from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {BUILT, GUARD_HELP, REGEN_MARK, REGEN_AUTHOR, builtChanges, committedBuiltChanges, restore, dropBuilt, rebuildOnTop, regenBuilt, main, scriptRepo, servedCheckouts} from "../tools/built-files.mjs";
import {tempDir} from "./helpers/temp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = realpathSync(tempDir(test, "rh-built-files-"));
const ENV = {GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null"};
Object.assign(process.env, ENV);
const G = (cwd, ...a) => execFileSync("git", a, {cwd, encoding: "utf8"}).trim();
const write = (dir, f, t) => { mkdirSync(path.dirname(path.join(dir, f)), {recursive: true}); writeFileSync(path.join(dir, f), t); };
const commitAll = (dir, m) => { G(dir, "add", "-A"); G(dir, "commit", "-q", "-m", m); return G(dir, "rev-parse", "HEAD"); };
let n = 0;
// origin (bare) + a clone with main: a source, its built copy, a vendored copy and a changelog.
function setup() {
  const d = path.join(BASE, String(n++)), origin = path.join(d, "origin.git"), repo = path.join(d, "repo");
  mkdirSync(d); G(d, "init", "-q", "--bare", "-b", "main", origin); G(d, "clone", "-q", origin, repo);
  write(repo, ".gitattributes", "CHANGELOG.md merge=union\n");
  write(repo, ".live-regen.json", JSON.stringify({union: ["CHANGELOG.md"]}));
  write(repo, "board/src/a.txt", "a1\n"); write(repo, "bridge/board/board.js", "a1\n"); write(repo, "app/vendor/Board/board.js", "a1\n");
  write(repo, "CHANGELOG.md", "# C\n\n## Unreleased\n\n- old\n");
  commitAll(repo, "main"); G(repo, "push", "-q", "origin", "main");
  return {repo, origin};
}
// A branch the way workers made them before the rule: a source change, its rebuilt output, a changelog line.
function oldStyleBranch(repo, name, text) {
  G(repo, "checkout", "-q", "-b", name, "origin/main");
  write(repo, "board/src/" + name + ".txt", text); write(repo, "bridge/board/board.js", "built with " + name + "\n");
  write(repo, "app/vendor/Board/board.js", "built with " + name + "\n");
  write(repo, "CHANGELOG.md", readFileSync(path.join(repo, "CHANGELOG.md"), "utf8").replace("## Unreleased\n\n", `## Unreleased\n\n- ${name}\n`));
  const sha = commitAll(repo, name); G(repo, "push", "-q", "origin", name); G(repo, "checkout", "-q", "main");
  return sha;
}

test("this checkout's commit changes no built file since origin/main (CI's built-files job runs the same check on every PR)", t => {
  const r = committedBuiltChanges(ROOT);
  if (r.skipped) return t.skip(r.skipped);
  assert.deepEqual(r.files, [], "\n" + GUARD_HELP);
});

// To-do #1418: the fast tier builds the board (rewriting bridge/board/ in the checkout) and then runs the tests; the checkout
// test above counted that uncommitted build as the branch's change and failed every board branch whose tests included this
// file (bridge/files.mjs selects it: "built-files.mjs" contains "files.mjs").
test("the checkout test counts committed built files only: a fresh uncommitted build passes, a committed one fails", () => {
  const {repo} = setup();
  G(repo, "checkout", "-q", "-b", "b");
  write(repo, "board/src/a.txt", "a2\n"); commitAll(repo, "source only");
  write(repo, "bridge/board/board.js", "the fast tier's fresh build\n"); write(repo, "bridge/board/new.js", "new\n");
  assert.deepEqual(committedBuiltChanges(repo).files, []);
  assert.deepEqual(builtChanges(repo).files, ["bridge/board/board.js", "bridge/board/new.js"], "--guard still names them");
  commitAll(repo, "oops, committed the build");
  assert.deepEqual(committedBuiltChanges(repo).files, ["bridge/board/board.js", "bridge/board/new.js"]);
});

test("the built files are bridge/board and the vendored copies, never app/vendor/RoundhouseUI (a hand-kept copy)", () => {
  assert.deepEqual(BUILT, ["bridge/board/", "app/vendor/Board/", "app/vendor/BridgeChat/", "app/vendor/tests/"]);
});

test("--guard names each built file a branch changed and says what to do; --restore puts main's back; sources stay", () => {
  const {repo} = setup();
  G(repo, "checkout", "-q", "-b", "b");
  write(repo, "board/src/a.txt", "a2\n"); write(repo, "bridge/board/board.js", "a2\n"); write(repo, "app/vendor/Board/new.js", "x\n");
  commitAll(repo, "b");
  const out = [], err = [];
  assert.equal(main(["--guard"], {cwd: repo, repo: repo, out: s => out.push(s), err: s => err.push(s)}), 1);
  assert.match(err.join("\n"), /changes 2 built file\(s\) since origin\/main:\n  app\/vendor\/Board\/new\.js\n  bridge\/board\/board\.js\n/);
  assert.match(err.join("\n"), /node tools\/built-files\.mjs --restore/);
  assert.deepEqual(restore(repo).sort(), ["app/vendor/Board/new.js", "bridge/board/board.js"]);
  commitAll(repo, "restore");
  assert.equal(main(["--guard"], {cwd: repo, repo: repo, out: s => out.push(s), err: s => err.push(s)}), 0);
  assert.equal(readFileSync(path.join(repo, "bridge/board/board.js"), "utf8"), "a1\n");
  assert.equal(readFileSync(path.join(repo, "board/src/a.txt"), "utf8"), "a2\n", "the source change stays");
  assert.ok(!existsSync(path.join(repo, "app/vendor/Board/new.js")));
});

test("--drop-built: an old-style PR gets main merged in and main's built files (a pushed fast-forward); its sources and both changelog lines stay", () => {
  const {repo, origin} = setup();
  const x = oldStyleBranch(repo, "x", "x\n");
  oldStyleBranch(repo, "y", "y\n");
  G(repo, "merge", "-q", "--no-edit", "origin/y"); G(repo, "push", "-q", "origin", "main");   // y lands: x now conflicts on the built files
  const r = dropBuilt(repo, "x");
  assert.equal(r.state, "pushed", JSON.stringify(r));
  assert.deepEqual(r.dropped.sort(), ["app/vendor/Board/board.js", "bridge/board/board.js"]);
  const tip = G(origin, "rev-parse", "x");
  assert.equal(tip, r.commit);
  assert.equal(G(origin, "rev-list", "--parents", "-n", "1", tip).split(" ")[1], x, "on top of the old head: never forced");
  assert.equal(G(origin, "show", "x:bridge/board/board.js"), "built with y", "main's build");
  assert.equal(G(origin, "show", "x:board/src/x.txt"), "x");
  assert.match(G(origin, "show", "x:CHANGELOG.md"), /- x\n- y\n- old|- y\n- x\n- old/);
  assert.deepEqual(builtChanges(repo, "origin/main", "origin/x").files, []);
  assert.equal(dropBuilt(repo, "x").state, "current", "a second run has nothing to do");
});

test("--drop-built: a real conflict is left for a person; only the branch's built files go back to its merge base", () => {
  const {repo, origin} = setup();
  G(repo, "checkout", "-q", "-b", "z"); write(repo, "board/src/a.txt", "z\n"); write(repo, "bridge/board/board.js", "z\n"); commitAll(repo, "z"); G(repo, "push", "-q", "origin", "z");
  G(repo, "checkout", "-q", "main"); write(repo, "board/src/a.txt", "main\n"); commitAll(repo, "m"); G(repo, "push", "-q", "origin", "main");
  const before = G(origin, "rev-parse", "z");
  const r = dropBuilt(repo, "z");
  assert.equal(r.state, "conflict"); assert.deepEqual(r.files, ["board/src/a.txt"]); assert.equal(r.pushed, true);
  assert.equal(G(origin, "rev-parse", "z^"), before, "one commit on top, no merge, never forced");
  assert.equal(G(origin, "show", "z:bridge/board/board.js"), "a1");
  assert.equal(G(origin, "show", "z:board/src/a.txt"), "z", "the real change is kept");
  assert.deepEqual(builtChanges(repo, "origin/main", "origin/z").files, []);
});

// live: a generator whose output gen/out must equal the sources; "fresh" says whether it does.
const GEN = {generated: [{name: "gen", paths: ["gen/"], run: ["sh", "-c", "mkdir -p gen && cat src/* > gen/out"], fresh: ["sh", "-c", "test \"$(cat gen/out 2>/dev/null)\" = \"$(cat src/*)\""]}]};
function liveRepo(cfg = GEN) {
  const {repo} = setup();
  write(repo, ".live-regen.json", JSON.stringify(cfg)); write(repo, "src/a", "1"); write(repo, "gen/out", "1");
  return {repo, fresh: commitAll(repo, "gen")};
}

test("live: stale built files are rebuilt in one commit on top; current ones leave the commit as it is; the result is cached", () => {
  const {repo, fresh} = liveRepo();
  assert.deepEqual(rebuildOnTop(repo, fresh), {commit: fresh, rebuilt: []});
  write(repo, "src/b", "2"); const stale = commitAll(repo, "a branch's source only");
  const r = rebuildOnTop(repo, stale);
  assert.deepEqual(r.rebuilt, ["gen"]);
  assert.equal(G(repo, "rev-parse", r.commit + "^"), stale);
  assert.equal(G(repo, "show", r.commit + ":gen/out"), "12");
  assert.deepEqual(G(repo, "diff", "--name-only", stale, r.commit).split("\n"), ["gen/out"]);
  const again = rebuildOnTop(repo, stale);
  assert.equal(again.cached, true); assert.equal(G(repo, "rev-parse", again.commit + "^{tree}"), G(repo, "rev-parse", r.commit + "^{tree}"));
});

test("live: a failed rebuild is said loudly: an error, a log line and ONE for-claude to-do for that tree; live keeps the commit", () => {
  const cfg = {generated: [{...GEN.generated[0], run: ["sh", "-c", "echo no compiler >&2; exit 3"]}]};
  const {repo} = liveRepo(cfg);
  write(repo, "src/b", "2"); const stale = commitAll(repo, "stale");
  const bridge = path.join(BASE, "fake-bridge-" + n + ".mjs"), calls = bridge + ".log";
  writeFileSync(bridge, `import fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`);
  const log = [];
  const r = regenBuilt(repo, stale, {log: s => log.push(s), bridge});
  assert.equal(r.commit, stale); assert.match(r.error, /no compiler/);
  assert.match(log.join("\n"), /LIVE BUILT FILES ARE STALE: .*no compiler/);
  regenBuilt(repo, stale, {log: () => {}, bridge});
  const todos = readFileSync(calls, "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.equal(todos.length, 1, "one to-do, not one per build");
  assert.equal(todos[0][0], "--todo-add"); assert.ok(todos[0].includes("for-claude"));
  assert.match(todos[0].join(" "), /no compiler/);
});

test("live.sh --build runs the rebuild before it moves live", () => {
  const src = readFileSync(path.join(ROOT, "tools/live.mjs"), "utf8");
  assert.match(src, /import \{regenBuilt\} from "\.\/built-files\.mjs";/);
  assert.match(src, /const built = regenBuilt\(repo, cur, \{log\}\);\n\s+cur = built\.commit;\n\s+must\(git\(repo, "update-ref", "-m", "live --build", "refs\/heads\/live", cur\)/);
  const cfg = JSON.parse(readFileSync(path.join(ROOT, ".live-regen.json"), "utf8"));
  assert.deepEqual(cfg.generated.map(g => g.fresh), [["node", "tools/stamp.mjs", "--check"], ["tools/bridgechat-sync.sh", "--fresh"]]);
});

// tools/regen-main.sh with stand-ins for the board stamp check and the vendor sync.
function regenRepo() {
  const {repo, origin} = setup();
  write(repo, "tools/regen-main.sh", readFileSync(path.join(ROOT, "tools/regen-main.sh"), "utf8")); chmodSync(path.join(repo, "tools/regen-main.sh"), 0o755);
  write(repo, "board/tools/stamp.mjs", "");
  write(repo, "app/tools/bridgechat-sync.sh", `#!/bin/sh\ncd "$(dirname "$0")/.."\ncase "$1" in --ensure) cat ../bridge/board/board.js > vendor/Board/board.js ;; esac\n`);
  chmodSync(path.join(repo, "app/tools/bridgechat-sync.sh"), 0o755);
  commitAll(repo, "tools"); G(repo, "push", "-q", "origin", "main");
  return {repo, origin};
}
const regen = repo => spawnSync(path.join(repo, "tools/regen-main.sh"), {cwd: repo, encoding: "utf8", env: {...process.env, ...ENV}});

test("regen-main.sh: commits the rebuilt board and the re-vendored copy as the bot (noreply), pushes without force; then nothing to do", () => {
  const {repo, origin} = regenRepo();
  write(repo, "bridge/board/board.js", "rebuilt\n");   // what npm run build left
  const r = regen(repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const log = G(origin, "log", "-2", "--format=%ae %s", "main").split("\n");
  assert.deepEqual(log, ["41898282+github-actions[bot]@users.noreply.github.com Re-vendor app/vendor from swift/, bridge/board and the test inputs",
    "41898282+github-actions[bot]@users.noreply.github.com Rebuild bridge/board from board/"]);
  assert.equal(G(origin, "show", "main:app/vendor/Board/board.js"), "rebuilt");
  const again = regen(repo);
  assert.equal(again.status, 0); assert.match(again.stdout, /bot's own rebuild: nothing to do/);
});

test("regen-main.sh: nothing changed is no commit; main moved on is no push and no force", () => {
  const {repo, origin} = regenRepo();
  const before = G(repo, "rev-parse", "HEAD");
  const r = regen(repo);
  assert.equal(r.status, 0); assert.match(r.stdout, /nothing to commit/); assert.equal(G(repo, "rev-parse", "HEAD"), before);
  const other = path.join(path.dirname(repo), "other"); G(path.dirname(repo), "clone", "-q", origin, other);
  write(other, "x", "1"); commitAll(other, "someone else"); G(other, "push", "-q", "origin", "main");
  const moved = G(origin, "rev-parse", "main");
  write(repo, "bridge/board/board.js", "rebuilt\n");
  const r2 = regen(repo);
  assert.equal(r2.status, 0, r2.stderr); assert.match(r2.stdout, /main moved on/);
  assert.equal(G(origin, "rev-parse", "main"), moved, "never forced");
});

// To-do #860: a checkout whose origin/main is older than the main its branch was made from (only the branch fetched)
// saw main's own rebuild as the branch's change: 16 built files flagged on a branch whose diff was one test file.
test("--guard with a stale origin/main: main's regen-main.sh rebuild inside the branch is main's, not the branch's; a real change still fails", () => {
  const {repo, origin} = regenRepo();
  const stale = path.join(path.dirname(repo), "stale"); G(path.dirname(repo), "clone", "-q", origin, stale);
  write(repo, "bridge/board/board.js", "rebuilt\n");
  assert.equal(regen(repo).status, 0);   // CI rebuilds on main: two bot commits
  G(repo, "checkout", "-q", "-b", "t", "origin/main");
  write(repo, "tests/one.test.mjs", "x\n"); commitAll(repo, "one test file"); G(repo, "push", "-q", "origin", "t");
  G(stale, "fetch", "-q", "origin", "t"); G(stale, "checkout", "-q", "-b", "t", "origin/t");   // origin/main here: before the rebuild
  assert.notEqual(G(stale, "rev-parse", "origin/main"), G(origin, "rev-parse", "main"), "the stale checkout's origin/main");
  const out = [], err = [];
  assert.equal(main(["--guard"], {cwd: stale, repo: stale, out: s => out.push(s), err: s => err.push(s), fetch: false}), 0, err.join("\n"));
  assert.deepEqual(builtChanges(stale).files, []);
  assert.deepEqual(restore(stale), [], "--restore leaves main's rebuild alone");
  write(stale, "bridge/board/board.js", "the branch's own build\n"); commitAll(stale, "oops");
  assert.deepEqual(builtChanges(stale).files, ["bridge/board/board.js"]);
  assert.deepEqual(restore(stale), ["bridge/board/board.js"]);
  assert.equal(readFileSync(path.join(stale, "bridge/board/board.js"), "utf8"), "rebuilt\n", "back to main's rebuild, not the stale origin/main's");
});

// To-do #1238: PR #241's CI built-files job failed on app/vendor/*/VERSION that the local guard passed. The local guard looked
// at committed files only (an app test run rewrites VERSION, uncommitted until the commit) and against whatever origin/main
// the checkout last fetched; CI has the base as the remote holds it now.
test("--guard counts built files the working tree changed or added but did not commit yet, and --restore puts them back", () => {
  const {repo} = setup();
  G(repo, "checkout", "-q", "-b", "b");
  write(repo, "board/src/a.txt", "a2\n"); commitAll(repo, "source only");
  const out = [], err = [], run = () => main(["--guard"], {cwd: repo, repo: repo, out: s => out.push(s), err: s => err.push(s)});
  assert.equal(run(), 0, err.join("\n"));
  write(repo, "app/vendor/Board/board.js", "rewritten by a test run\n"); write(repo, "app/vendor/Board/VERSION", "content x\n");
  assert.equal(run(), 1);
  assert.match(err.join("\n"), /changes 2 built file\(s\)[^]*app\/vendor\/Board\/VERSION/);
  assert.deepEqual(restore(repo).sort(), ["app/vendor/Board/VERSION", "app/vendor/Board/board.js"]);
  assert.equal(readFileSync(path.join(repo, "app/vendor/Board/board.js"), "utf8"), "a1\n");
  assert.ok(!existsSync(path.join(repo, "app/vendor/Board/VERSION")), "a new untracked built file is removed too");
  assert.equal(run(), 0, err.join("\n"));
});

test("--guard fetches the base first, as CI's full checkout has it: a stale origin/main does not flag main's own newer built files", () => {
  const {repo, origin} = setup();
  const stale = path.join(path.dirname(repo), "stale"); G(path.dirname(repo), "clone", "-q", origin, stale);
  write(repo, "bridge/board/board.js", "main moved\n"); commitAll(repo, "main changes a built file"); G(repo, "push", "-q", "origin", "main");
  G(repo, "checkout", "-q", "-b", "t", "origin/main"); write(repo, "tests/one.test.mjs", "x\n"); commitAll(repo, "one test"); G(repo, "push", "-q", "origin", "t");
  G(stale, "fetch", "-q", "origin", "t"); G(stale, "checkout", "-q", "-b", "t", "origin/t");
  const err = [], run = o => main(["--guard"], {cwd: stale, repo: stale, out: () => {}, err: s => err.push(s), ...o});
  assert.equal(run({fetch: false}), 1, "without the fetch the stale base blames the branch");
  assert.equal(run({}), 0, err.join("\n"));
});

test("the guard knows regen-main.sh's commits by the line and author regen-main.sh writes", () => {
  const src = readFileSync(path.join(ROOT, "tools/regen-main.sh"), "utf8");
  assert.ok(src.includes(REGEN_MARK), "regen-main.sh's commit message carries REGEN_MARK");
  assert.ok(src.includes(REGEN_AUTHOR), "and commits as REGEN_AUTHOR");
});

test("CI: the board job rebuilds on main only (regen-main.sh, contents: write, not for the bot); every PR runs the guard", () => {
  const yml = readFileSync(path.join(ROOT, ".github/workflows/test.yml"), "utf8");
  const job = name => yml.split(`\n  ${name}:\n`)[1]?.split(/\n  [a-z-]+:\n/)[0] ?? "";
  assert.match(job("board"), /permissions: \{ contents: write \}/);
  assert.match(job("board"), /- if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && github\.actor != 'github-actions\[bot\]'\n\s+run: \.\.\/tools\/regen-main\.sh/);
  assert.match(job("built-files"), /if: github\.event_name == 'pull_request'/);
  assert.match(job("built-files"), /fetch-depth: 0/);
  assert.match(job("built-files"), /node tools\/built-files\.mjs --guard origin\/\$\{\{ github\.base_ref \}\}/);
  assert.match(job("ios-app"), /bridgechat-sync\.sh --ensure && \.\.\/tools\/bridgechat-sync\.sh --check/);
  for (const s of ["unittest.sh", "uitest.sh", "build-ipad.sh", "build-mac.sh"]) assert.match(readFileSync(path.join(ROOT, "app/tools", s), "utf8"), /bridgechat-sync\.sh --ensure/, s);
});

// to-do #1510: a worker ran its worktree's copy from the folder a bridge serves from, and the tool reset THAT checkout.
test("--restore refuses a checkout a running bridge serves from, and the shell's folder being another checkout; --guard stays read-only", () => {
  const {repo} = setup();
  G(repo, "checkout", "-q", "-b", "b");
  write(repo, "bridge/board/board.js", "rebuilt\n");
  const err = [], run = (o, argv = ["--restore"]) => main(argv, {out: () => {}, err: s => err.push(s), fetch: false, ...o});
  assert.equal(run({cwd: repo, repo, served: [repo]}), 1);
  assert.match(err.join("\n"), /a running bridge serves from/);
  assert.equal(readFileSync(path.join(repo, "bridge/board/board.js"), "utf8"), "rebuilt\n", "nothing was touched");
  const other = path.join(BASE, "other"); mkdirSync(other); G(other, "init", "-q");
  err.length = 0;
  assert.equal(run({cwd: other, repo, served: []}), 1);
  assert.match(err.join("\n"), /belongs to[^]*run: cd [^]*node tools\/built-files\.mjs --restore/);
  assert.equal(readFileSync(path.join(repo, "bridge/board/board.js"), "utf8"), "rebuilt\n");
  assert.equal(run({cwd: other, repo, served: [repo]}, ["--guard"]), 1, "--guard still reports (exit 1 for the changed file) and writes nothing");
  assert.equal(run({cwd: repo, repo, served: []}), 0);
  assert.equal(readFileSync(path.join(repo, "bridge/board/board.js"), "utf8"), "a1\n");
});

test("with no repo given the tool acts on the repo holding the script, whatever the shell's folder is", () => {
  const {repo} = setup();
  const out = [];
  assert.equal(main(["--guard"], {cwd: repo, out: s => out.push(s), err: () => {}, fetch: false}) >= 0, true);
  assert.equal(scriptRepo(), realpathSync(ROOT), "resolved from import.meta.url, not process.cwd()");
  const r = spawnSync(process.execPath, [path.join(ROOT, "tools/built-files.mjs"), "--guard", "origin/nope"], {cwd: repo, encoding: "utf8"});
  assert.match(r.stdout + r.stderr, /no origin\/nope here|not checked/, "ran against the script's repo from another folder without touching " + repo);
});

test("servedCheckouts reads the serving.json each bridge writes; a dead pid is ignored", () => {
  const a = path.join(BASE, "state-a"), b = path.join(BASE, "state-b");
  write(a, "serving.json", JSON.stringify({checkout: ROOT, pid: process.pid}));
  write(b, "serving.json", JSON.stringify({checkout: "/nowhere", pid: 2 ** 22 - 3}));
  assert.deepEqual(servedCheckouts({stateDirs: [a, b, path.join(BASE, "none")]}), [realpathSync(ROOT)]);
});
