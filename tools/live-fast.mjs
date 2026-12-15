// tools/live-fast.mjs — the fast tier (to-do #545): what `tools/live.sh <repo> --try` needs before a branch goes into live
// as "trying". No simulator and not the whole suite: the full suite runs queued after (tools/live-suite.mjs).
//   node tools/live-fast.mjs <checkout> [--base <ref>]      run it on the checkout's HEAD; exit 0 and a stamp when it passed
// The tier, from the files changed since the merge base with <ref> (default origin/main):
//   - board/ changed: the board build (board/: npm run build; npm ci first when board/node_modules is missing), then the
//     built files must equal the committed bridge/board/ and the SOURCE stamp must match (node board/tools/stamp.mjs
//     --check), as CI's board job checks;
//   - a Swift package changed (swift/, app/vendor/<pkg>/): `swift build` in it; app/App changed: an xcodebuild build for
//     the generic simulator platform (it compiles; no simulator boots, no test runs);
//   - the node tests for the changed files (testsFor): a changed test file, the tests whose name starts with a changed
//     file's base name, and the tests whose text names the changed file (an import or a path); plus ALWAYS the contract and
//     parity tests (ALWAYS), all in one tools/test-clean-home.sh run (an empty env and HOME, as CI runs them).
// Like the whole-suite stamp, a pass counts only on a commit with no uncommitted change to a tracked file, the same before
// and after: it stamps <git common dir>/live/fast/<sha>. Every step runs under nice -n 15.
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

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
  if (changed.some(f => f.startsWith("board/") || f.startsWith("bridge/board/"))) for (const t of ["tests/board-build.test.mjs", "tests/board.test.mjs"]) if (tests.includes(t)) out.add(t);
  return [...out].sort();
}

// The build steps for the changed files: [{name, cmd, args, cwd}] (cwd relative to the checkout).
export function buildsFor(changed, exists = () => true) {
  const steps = [];
  if (changed.some(f => f.startsWith("board/"))) {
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
    steps.push({name: "app compile (no simulator)", cmd: "sh", args: ["-c", "[ -f Sources/Secrets.swift ] || printf 'enum Secrets {\\n    static let bridgeURL: String? = nil\\n}\\n' > Sources/Secrets.swift; " +
      "xcodegen generate >/dev/null && xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -destination 'generic/platform=iOS Simulator' -derivedDataPath build/fast build CODE_SIGNING_ALLOWED=NO ARCHS=arm64 COMPILER_INDEX_STORE_ENABLE=NO -quiet"], cwd: "app/App"});
  }
  return steps;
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
  for (const b of builds) {
    log(`fast: ${b.name}`);
    const r = runStep ? runStep(b, root) : run(NICE[0], [...NICE.slice(1), b.cmd, ...b.args], path.join(root, b.cwd));
    out.push(`== ${b.name}\n${r.out}\n${r.err}`);
    if (!r.ok) return res(false, {failed: [b.name], why: `${b.name} failed: ${errorLines(r.out + "\n" + r.err)}`});
  }
  log(`fast: ${tests.length} test file${tests.length === 1 ? "" : "s"}: ${tests.map(t => path.basename(t, ".test.mjs")).join(", ")}`);
  const r = runTests ? runTests(tests, root) : run(NICE[0], [...NICE.slice(1), "sh", "tools/test-clean-home.sh", ...tests], root);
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
