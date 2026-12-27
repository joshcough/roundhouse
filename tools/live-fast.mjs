// tools/live-fast.mjs — the fast tier (to-do #545): what `tools/live.sh <repo> --try` needs before a branch goes into live
// as passed. No simulator and not the whole suite: that runs once a night, on main (tools/nightly-suites.mjs).
//   node tools/live-fast.mjs <checkout> [--base <ref>]      run it on the checkout's HEAD; exit 0 and a stamp when it passed
// The tier, from the files changed since the merge base with <ref> (default origin/main):
//   - board/ or a shared views/*.mjs changed (the board bundles them, to-do #2031): the board build (board/: npm run build; npm ci first when board/node_modules is missing), then the
//     built files must equal the committed bridge/board/ and the SOURCE stamp must match (node board/tools/stamp.mjs
//     --check), as CI's board job checks; the commit must change no built file (BUILT_CHECKOUT_SKIP, to-do #1418);
//   - a Swift package changed (swift/, app/vendor/<pkg>/): `swift build` in it; app/App changed: an xcodebuild build for
//     the generic simulator platform (it compiles; no simulator boots, no test runs), in a throwaway copy of the commit's
//     app/ with app/vendor re-vendored from the commit's own swift/ and bridge/board (appCopy): a branch never commits
//     app/vendor, so the checkout's copy is main's, and a branch that changes swift/ and app/ together must compile
//     against its own swift/ (to-do #860). The checkout is never touched;
//   - the node tests for the changed files (testsFor): a changed test file, the tests whose name starts with a changed
//     file's base name, and the tests whose text names the changed file (an import or a path); plus ALWAYS the contract and
//     parity tests (ALWAYS), all in one tools/test-clean-home.sh run (an empty env and HOME, as CI runs them).
// Like the whole-suite stamp, a pass counts only on a commit with no uncommitted change to a tracked file, the same before
// and after: it stamps <git common dir>/live/fast/<sha>. Every step runs under nice -n 15.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {committedBuiltChanges, GUARD_HELP} from "./built-files.mjs";

// After the board build the checkout holds a fresh, uncommitted bridge/board/. A branch made before to-do #1418 carries a
// tests/built-files.test.mjs whose checkout test counts the working tree and so blames the tier's own build: the tier skips
// that one test (by name, old and new) and runs its check on the commit itself (committedBuiltChanges), as CI does.
export const BUILT_CHECKOUT_SKIP = "--test-skip-pattern=^this checkout(?:'s commit)? changes no built file";

export const ALWAYS = ["tests/cli-contract.test.mjs", "tests/served-contract.test.mjs", "tests/relay-parity.test.mjs", "tests/docs-check.test.mjs", "tests/scrub.test.mjs"];
export const NICE = ["nice", "-n", "15"];

const run = (cmd, args, cwd, opts = {}) => {
  const r = spawnSync(cmd, args, {cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts});
  return {ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()};
};
const git = (dir, ...a) => run("git", ["-C", dir, ...a]);

export const fastFile = (common, sha) => path.join(common, "live", "fast", sha);
export const commonDir = dir => git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir").out;
const state = dir => git(dir, "rev-parse", "HEAD").out + "\n" + git(dir, "status", "--porcelain", "--untracked-files=no").out;

export function changedFiles(dir, base = "origin/main") {
  const mb = git(dir, "merge-base", base, "HEAD");
  if (!mb.ok) throw new Error(`no merge base with ${base}: ${mb.err}`);
  return git(dir, "diff", "--name-only", mb.out, "HEAD").out.split("\n").filter(Boolean);
}

// The node tests for a list of changed files. tests: every tests/*.test.mjs path; read(t): its text.
export function testsFor(changed, tests, read) {
  const out = new Set(ALWAYS.filter(t => tests.includes(t)));
  const texts = new Map();
  const text = t => { if (!texts.has(t)) { try { texts.set(t, read(t)); } catch { texts.set(t, ""); } } return texts.get(t); };
  for (const f of changed) {
    if (tests.includes(f)) { out.add(f); continue; }
    const base = path.basename(f), stem = base.replace(/\.[^.]+$/, "");
    if (!stem) continue;
    for (const t of tests) {
      const tb = path.basename(t, ".test.mjs");
      if (tb === stem || tb.startsWith(stem + "-")) { out.add(t); continue; }
      // the file named in the test (an import "../tools/x.mjs", a path "claude/skills/x/SKILL.md", a fixture "x.json")
      const needle = /^(SKILL|README|index|rules)\.md$/.test(base) || base.length < 6 ? f : base;
      if (text(t).includes(needle)) out.add(t);
    }
  }
  if (changed.some(f => boardSource(f) || f.startsWith("bridge/board/"))) for (const t of ["tests/board-build.test.mjs", "tests/board.test.mjs"]) if (tests.includes(t)) out.add(t);
  return [...out].sort();
}

// A file the board's build reads: board/, or a shared views/*.mjs its FFI files bundle (to-do #2031; the stamp hashes them).
export const boardSource = f => f.startsWith("board/") || /^views\/[^/]+\.mjs$/.test(f);

// The build steps for the changed files: [{name, cmd, args, cwd}] (cwd relative to the checkout).
export function buildsFor(changed, exists = () => true) {
  const steps = [];
  if (changed.some(boardSource)) {
    if (!exists("board/node_modules")) steps.push({name: "board npm ci", cmd: "npm", args: ["ci", "--no-audit", "--no-fund"], cwd: "board"});
    steps.push({name: "board build", cmd: "npm", args: ["run", "build"], cwd: "board"});
    // no "built files committed" check: since #89 a branch never commits bridge/board (main's CI and live.sh --build make it)
    steps.push({name: "board stamp", cmd: "node", args: ["tools/stamp.mjs", "--check"], cwd: "board"});
  }
  const pkgs = new Set();
  for (const f of changed) {
    if (f.startsWith("swift/")) pkgs.add("swift");
    const v = /^app\/vendor\/([^/]+)\//.exec(f);
    if (v && exists(`app/vendor/${v[1]}/Package.swift`)) pkgs.add(`app/vendor/${v[1]}`);
  }
  for (const p of [...pkgs].sort()) steps.push({name: `swift build (${p})`, cmd: "swift", args: ["build"], cwd: p});
  if (changed.some(f => f.startsWith("app/App/")) && exists("app/App/project.yml")) {
    // as tools/unittest.sh builds it (Secrets.swift is not committed; CI's ARCHS=arm64), but only compiled: no simulator
    // copy "app": it runs in appCopy's throwaway copy (cwd relative to it); the compile output stays in the checkout's
    // app/App/build/fast (LIVE_FAST_DERIVED, ignored by git), so the next run reuses it
    steps.push({name: "app compile (no simulator)", copy: "app", cmd: "sh", args: ["-c", "[ -f Sources/Secrets.swift ] || printf 'enum Secrets {\\n    static let bridgeURL: String? = nil\\n}\\n' > Sources/Secrets.swift; " +
      "xcodegen generate >/dev/null && xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -destination 'generic/platform=iOS Simulator' -derivedDataPath \"${LIVE_FAST_DERIVED:-build/fast}\" build CODE_SIGNING_ALLOWED=NO ARCHS=arm64 COMPILER_INDEX_STORE_ENABLE=NO -quiet"], cwd: "app/App"});
  }
  return steps;
}

// A throwaway copy of HEAD's app/ (git archive: committed files only) with app/vendor re-vendored from HEAD's own swift/,
// bridge/board and tests inputs (app/tools/bridgechat-sync.sh --ensure, CLAUDE_BRIDGE=root: no fetch, no swift test).
// The uncommitted Secrets.swift and Signing.local.xcconfig come along when the checkout has them. Answers {dir, remove};
// throws when the copy or the re-vendor fails. Nothing in the checkout is written.
export function appCopy(root, {tmp = os.tmpdir()} = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, "live-fast-app-"));
  const remove = () => fs.rmSync(dir, {recursive: true, force: true});
  try {
    const tar = path.join(dir, "app.tar");
    const a = git(root, "archive", "--format=tar", "-o", tar, "HEAD", "app");
    if (!a.ok) throw new Error("git archive HEAD app: " + a.err);
    const x = run("tar", ["-xf", tar, "-C", dir]);
    if (!x.ok) throw new Error("tar: " + x.err);
    fs.rmSync(tar);
    for (const f of ["app/App/Sources/Secrets.swift", "app/App/Signing.local.xcconfig"]) {
      if (fs.existsSync(path.join(root, f)) && !fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(root, f), path.join(dir, f));
    }
    const sync = path.join(dir, "app/tools/bridgechat-sync.sh");
    if (fs.existsSync(sync)) {
      const r = run("bash", [sync, "--ensure"], path.join(dir, "app"), {env: {...process.env, CLAUDE_BRIDGE: root}});
      if (!r.ok) throw new Error("re-vendor (bridgechat-sync.sh --ensure) failed: " + errorLines(r.out + "\n" + r.err));
    }
    return {dir, remove};
  } catch (e) { remove(); throw e; }
}

// A failed build's first error lines (compilers' "error:"), else its last lines; short, for one line of output.
export function errorLines(text, max = 3) {
  const lines = String(text).split("\n").map(l => l.trim()).filter(Boolean);
  const errs = [...new Set(lines.filter(l => /\berror\b[:\]]/i.test(l) && l.length < 400))];
  return (errs.length ? errs.slice(0, max) : lines.slice(-max).map(l => l.slice(0, 300))).join(" | ");
}

// The failing tests named in node --test's output ("not ok N - name" lines, deepest first), at most `max`.
export function failingTests(output, max = 8) {
  const names = [];
  for (const l of String(output).split("\n")) {
    const m = /^\s*not ok \d+ - (.+?)\s*(?:#.*)?$/.exec(l);
    if (m && !names.includes(m[1])) names.push(m[1]);
  }
  return names.slice(0, max);
}

// Run the tier on dir's HEAD. Answers {ok, sha, tests, builds, failed?, why?, log}. runStep(step, dir) replaces a build
// step and runTests(files, dir) the test run (the tests).
export function fastTier(dir, {base = "origin/main", log = () => {}, runStep, runTests} = {}) {
  const root = git(dir, "rev-parse", "--show-toplevel").out;
  if (!root) throw new Error("not a git checkout: " + dir);
  const sha = git(root, "rev-parse", "HEAD").out;
  const before = state(root);
  if (git(root, "status", "--porcelain", "--untracked-files=no").out) throw new Error(`${root} has uncommitted changes to tracked files: commit them, then --try that commit`);
  const changed = changedFiles(root, base);
  const builds = buildsFor(changed, f => fs.existsSync(path.join(root, f)));
  const all = fs.readdirSync(path.join(root, "tests")).filter(f => f.endsWith(".test.mjs")).map(f => "tests/" + f);
  const tests = testsFor(changed, all, t => fs.readFileSync(path.join(root, t), "utf8"));
  const out = [];
  const res = (ok, extra = {}) => ({ok, sha, changed, builds: builds.map(b => b.name), tests, log: out.join("\n"), ...extra});
  // the board build rewrites bridge/board/, which a branch never commits (built files are made on main only, #89): the
  // tests run on the fresh build, then the checkout gets the committed copy back, so the run leaves it as it found it
  const built = builds.some(b => b.name === "board build");
  try { return tier(); } finally { if (built) git(root, "checkout", "HEAD", "--", "bridge/board"); }
  function tier() {
  if (built) {
    const c = committedBuiltChanges(root, base);
    if (c.files?.length) return res(false, {failed: ["built files committed"], why: `the commit changes ${c.files.length} built file(s): ${c.files.slice(0, 3).join(", ")}. ${GUARD_HELP}`});
  }
  for (const b of builds) {
    log(`fast: ${b.name}`);
    // runStep gets the step with dir, the folder it runs in (a throwaway copy for copy: "app")
    let copy = null, r;
    try {
      if (b.copy === "app") {
        try { copy = appCopy(root); } catch (e) { r = {ok: false, out: "", err: e.message}; }
      }
      if (!r) {
        const cwd = path.join(copy ? copy.dir : root, b.cwd);
        const env = {...process.env, LIVE_FAST_DERIVED: path.join(root, "app/App/build/fast")};
        r = runStep ? runStep({...b, dir: cwd}, root) : run(NICE[0], [...NICE.slice(1), b.cmd, ...b.args], cwd, {env});
      }
    } finally { if (copy) copy.remove(); }
    out.push(`== ${b.name}\n${r.out}\n${r.err}`);
    if (!r.ok) return res(false, {failed: [b.name], why: `${b.name} failed: ${errorLines(r.out + "\n" + r.err)}`});
  }
  log(`fast: ${tests.length} test file${tests.length === 1 ? "" : "s"}: ${tests.map(t => path.basename(t, ".test.mjs")).join(", ")}`);
  const args = built ? [BUILT_CHECKOUT_SKIP, ...tests] : tests;
  const r = runTests ? runTests(tests, root, args) : run(NICE[0], [...NICE.slice(1), "sh", "tools/test-clean-home.sh", ...args], root);
  out.push(`== tests\n${r.out}\n${r.err}`);
  if (!r.ok) { const failed = failingTests(r.out + "\n" + r.err); return res(false, {failed: failed.length ? failed : tests, why: `tests failed: ${failed.join(", ") || "see the log"}`}); }
  if (built) git(root, "checkout", "HEAD", "--", "bridge/board");
  if (state(root) !== before) return res(false, {why: "a tracked file changed during the run: no stamp"});
  const f = fastFile(commonDir(root), sha);
  fs.mkdirSync(path.dirname(f), {recursive: true});
  fs.writeFileSync(f, "");
  return res(true);
  }
}

export function main(argv) {
  const dir = argv.find(a => !a.startsWith("--") && argv[argv.indexOf(a) - 1] !== "--base");
  const i = argv.indexOf("--base");
  if (!dir) { console.error("usage: live-fast.mjs <checkout> [--base <ref>]"); return 2; }
  try {
    const r = fastTier(path.resolve(dir), {base: i < 0 ? undefined : argv[i + 1], log: s => console.log(s)});
    console.log(r.ok ? `fast tier passed on ${r.sha.slice(0, 9)} (stamped for tools/live.sh --try)` : `fast tier failed on ${r.sha.slice(0, 9)}: ${r.why}`);
    if (!r.ok) console.log(r.log.split("\n").filter(l => l.length < 400).slice(-40).join("\n"));
    return r.ok ? 0 : 1;
  } catch (e) { console.error("live-fast: " + e.message); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
