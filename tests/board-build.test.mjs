// The committed web board (bridge/board/) against its sources (board/): the SOURCE stamp matches a hash of board/src,
// board/static and the lock files (so nobody ships a board.js built from other sources), the static files are copies,
// and the routes the board reads still answer in the shapes its decoders were tested on (board/test/fixtures/).
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import {spawn, spawnSync} from "node:child_process";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {sourceHash, sourceFiles, embedBuild, embeddedBuild, STATIC} from "../board/tools/stamp.mjs";
import {capture, nameless} from "../board/tools/fixtures.mjs";
import {launch} from "../board/tools/shots.mjs";
import {testPort} from "./helpers/port.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {scaleText} from "../board/tools/text-scale.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");

// a macOS job hangs on the changes job: `needs: changes` (or a chain link `needs: [changes, <the job before>]` run with
// !cancelled()), then `if:` on its output
const HANGS = "needs: (?:changes|\\[changes, [a-z-]+\\])\\n\\s+if: (?:\\$\\{\\{ !cancelled\\(\\) && )?needs\\.changes\\.outputs\\.";
test("bridge/board was built from the board/ sources in this commit (cd board && npm run build)", t => {
  // Branches never commit bridge/board (tools/built-files.mjs): a branch that changed board/ carries main's build until
  // CI's board job rebuilds it on main after the merge (tools/regen-main.sh, which checks this same stamp before it pushes).
  if (read("bridge/board/SOURCE").trim() !== sourceHash()) return t.skip("board/ changed since main's build: main's CI rebuilds bridge/board after the merge");
  const bytes = p => fs.readFileSync(path.join(ROOT, p));
  assert.deepEqual(fs.readdirSync(path.join(ROOT, "board/static")).sort(), [...STATIC].sort(), "the build copies every static file");
  // board.css is the one static file the build changes (to-do #760: every px text size multiplied by --ts)
  for (const f of STATIC.filter(f => f !== "board.css")) assert.ok(bytes("bridge/board/" + f).equals(bytes("board/static/" + f)), f + " is a copy of board/static/" + f);
  assert.equal(read("bridge/board/board.css"), scaleText(read("board/static/board.css")), "board.css is board/static/board.css with its text sizes scaled");
  assert.ok(fs.statSync(path.join(ROOT, "bridge/board/board.js")).size > 10000, "board.js is a real bundle");
});

// To-do #2031: the board bundles the shared views/*.mjs (its FFI files import them), so the stamp hashes them: an edit to a
// views file alone marks bridge/board stale.
test("#2031: the stamp hashes views/*.mjs: a change to a views file alone changes the hash", t => {
  assert.ok(sourceFiles().some(f => f === path.join(ROOT, "views", "plan-usage.mjs")), "the real views are sources");
  const dir = tempDir(t, "rh-stamp-");
  const board = path.join(dir, "board"), put = (p, s) => { fs.mkdirSync(path.dirname(path.join(dir, p)), {recursive: true}); fs.writeFileSync(path.join(dir, p), s); };
  put("board/src/Main.purs", "module Main where\n"); put("board/static/index.html", "<!doctype html>\n"); put("board/tools/text-scale.mjs", "\n");
  for (const f of ["spago.yaml", "spago.lock", "package.json", "package-lock.json"]) put("board/" + f, "{}\n");
  put("views/words.mjs", "export const a = 1;\n"); put("views/notes.txt", "not a view\n");
  const before = sourceHash(board);
  assert.ok(sourceFiles(board).includes(path.join(dir, "views", "words.mjs")));
  assert.ok(!sourceFiles(board).some(f => f.endsWith("notes.txt")), "only .mjs files");
  put("views/notes.txt", "changed\n");
  assert.equal(sourceHash(board), before, "a non-view file there is not a source");
  put("views/words.mjs", "export const a = 2;\n");
  assert.notEqual(sourceHash(board), before, "an edit to a views file alone marks the build stale");
  const edited = sourceHash(board);
  put("views/thread.mjs", "export const b = 1;\n");
  assert.notEqual(sourceHash(board), edited, "a new views file too");
});

test("#2019: board.js carries its own build (the SOURCE stamp, once), so the page can tell a newer board is served; the build refuses a bundle with no marker or two", () => {
  const js = read("bridge/board/board.js"), stamp = read("bridge/board/SOURCE").trim();
  assert.equal(embeddedBuild(js), stamp);
  assert.equal(js.split("nr-board-build:").length, 2, "one marker in the bundle");
  assert.equal(read("board/src/Utils/Build.js").split("nr-board-build:").length, 2, "one marker in the source");
  assert.match(read("board/src/Utils/Build.js"), /nr-board-build:_{16}/, "the source keeps the placeholder (the hash is never in a hashed file)");
  assert.equal(embedBuild('x("nr-board-build:________________")', "0123456789abcdef"), 'x("nr-board-build:0123456789abcdef")');
  assert.equal(embedBuild('x("nr-board-build:93b7099eddb6c57d")', "0123456789abcdef"), 'x("nr-board-build:0123456789abcdef")', "a rebuilt bundle is restamped");
  assert.throws(() => embedBuild("no marker", "0123456789abcdef"), /0 build markers/);
  assert.throws(() => embedBuild("nr-board-build:________________ nr-board-build:________________", "0123456789abcdef"), /2 build markers/);
});

// every key path in a JSON value (array items merged): what the decoders read; values and times left out
function paths(v, at = "", out = new Set()) {
  if (Array.isArray(v)) for (const x of v) paths(x, at + "[]", out);
  else if (v && typeof v === "object") for (const k of Object.keys(v)) { out.add(at + "." + k); paths(v[k], at + "." + k, out); }
  return out;
}

test("the board's fixtures still have the shape a real bridge serves (node board/tools/fixtures.mjs rewrites them)", async () => {
  const fresh = await capture({port: testPort()});
  for (const [name, v] of Object.entries(fresh)) {
    const had = JSON.parse(read("board/test/fixtures/" + name + ".json"));
    assert.deepEqual([...paths(v)].sort(), [...paths(had)].sort(), name + ".json");
  }
});

test("written fixtures name no real computer and no home folder: the repo is public", () => {
  assert.deepEqual(nameless({rows: [{from: {device: "Sam's Mac", own: true}, text: "/home/sam/x"}, {from: "terminal"}], origin: {device: "Sam's Mac"}}, "/home/sam"),
    {rows: [{from: {device: "Studio Mac", own: true}, text: "/Users/me/x"}, {from: "terminal"}], origin: {device: "Studio Mac"}});
  assert.ok(JSON.parse(read("board/test/fixtures/thread.json")).rows.every(r => !r.from?.device || r.from.device === "Studio Mac"));
});

test("Utils/Meta.js reads the key once and removes its meta element (code review S2): a second read finds nothing", async () => {
  const removed = [], meta = {getAttribute: n => n === "content" ? "KEY123" : null, remove() { removed.push(this); }};
  const had = globalThis.document;
  globalThis.document = {querySelector: q => (q === 'meta[name="board-key"]' && !removed.length ? meta : null)};
  try {
    const {metaContent} = await import("../board/src/Utils/Meta.js");
    assert.equal(metaContent("board-key")(), "KEY123");
    assert.equal(removed.length, 1, "the element is removed after the read");
    assert.equal(metaContent("board-key")(), "", "gone from the document");
  } finally { globalThis.document = had; }
  assert.match(read("bridge/board/board.js"), /\.remove\(\)/, "the committed bundle has the removal");
});

test("CI: every job on a push to main, on every pull request and by hand; each Swift job whenever what it reads changes (to-do #317, #363)", () => {
  const yml = read(".github/workflows/test.yml");
  const on = yml.split("jobs:")[0];
  assert.match(on, /push: \{ branches: \[main\] \}/);
  assert.match(on, /workflow_dispatch:/);
  assert.match(on, /pull_request:/);
  assert.doesNotMatch(on, /schedule:/);
  assert.match(on, /cancel-in-progress: true\n/, "a newer push cancels the older run, on main too: the newest main is tested in full, and merges in a row mail one fault once (to-do #3272)");
  assert.match(yml, /\n  board:\n/, "the board is built on every run");
  assert.doesNotMatch(yml, /git diff --exit-code -- \.\.\/bridge\/board/, "branches carry main's build: no PR is failed for a stale bridge/board");
  // Never again "only by hand": the Swift jobs hang on the changes job alone, and each output watches what its job reads
  // (PRs #11-#18 changed Swift with no Swift build in CI).
  assert.doesNotMatch(yml, /inputs\.swift/);
  const job = name => yml.split(`\n  ${name}:\n`)[1]?.split(/\n  [a-z-]+:\n/)[0] ?? "";
  for (const [name, out] of [["swift", "swift"], ["swift-vendor", "vendor"], ["ios-app", "app"]]) {
    assert.match(job(name), new RegExp(`${HANGS}${out} == 'true'(?: \\}\\})?\\n`), `${name} runs when ${out} changes`);
    assert.match(job(name), /runs-on: macos-/);
  }
  const changes = job("changes");
  for (const [out, dir] of [["swift", "swift/"], ["swift", "tests/fixtures/"], ["swift", "tests/contract/"], ["vendor", "app/vendor/"], ["app", "app/"]])
    assert.ok(changes.split("\n").some(l => l.includes(`watch ${out} `) && l.includes(dir)), `the changes job's ${out} watches ${dir}`);
  assert.match(changes, /workflows\/test\\\.yml/, "a change to this workflow runs every job");
  assert.match(changes, /workflow_dispatch \] \|\| ! git cat-file/, "by hand, or with no usable base: every job");
  assert.match(job("swift"), /run: swift test\n\s+working-directory: swift(\n|$)/);
  assert.match(job("swift-vendor"), /bridgechat-sync\.sh --check/);
  assert.match(job("swift-vendor"), /run: swift test\n\s+working-directory: app\/vendor\/BridgeChat(\n|$)/);
  assert.match(job("ios-app"), /bridgechat-sync\.sh --check/, "the vendor check runs on every app change");
  assert.match(job("ios-app"), /\.\.\/tools\/unittest\.sh/, "the app's unit tests run on a simulator (to-do #316)");
});

test("CI: installing zsh reads only Ubuntu's own apt sources, so another source being down cannot fail the tests (#442)", () => {
  const step = read(".github/workflows/test.yml").split("if ! command -v zsh; then")[1].split("\n          fi\n")[0];
  assert.match(step, /find \/etc\/apt\/sources\.list\.d -type f ! -name 'ubuntu\*' -delete\n[^]*apt-get [^\n]*update[^]*apt-get [^\n]*install [^\n]*zsh/);
});

test("CI: macOS runners only when needed, so a job GitHub never places cannot paint an untouched run red", () => {
  const yml = read(".github/workflows/test.yml");
  const job = name => yml.split(`\n  ${name}:\n`)[1]?.split(/\n  [a-z-]+:\n/)[0] ?? "";
  const mac = [...yml.split("\njobs:\n")[1].matchAll(/^  ([a-z-]+):$/gm)].map(m => m[1]).filter(n => /runs-on: macos-/.test(job(n)));
  assert.deepEqual(mac.sort(), ["install", "ios-app", "ios-ui", "swift", "swift-vendor"], "the macOS jobs");
  for (const n of mac) assert.match(job(n), new RegExp(`${HANGS}[a-z]+ == 'true'(?: \\}\\})?\\n`), `${n} hangs on the changes job`);
  // at most two macOS runners at a time (#267): two chains, each link after the one before even when it failed or was skipped
  assert.match(job("swift-vendor"), /needs: \[changes, install\]\n\s+if: \$\{\{ !cancelled\(\) && /);
  assert.match(job("swift"), /needs: \[changes, swift-vendor\]\n\s+if: \$\{\{ !cancelled\(\) && /);
  assert.match(job("ios-ui"), /needs: \[changes, ios-app\]\n\s+if: \$\{\{ !cancelled\(\) && /);
  const changes = job("changes");
  assert.match(changes, /install: \$\{\{ steps\.diff\.outputs\.install \}\}/);
  assert.ok(changes.split("\n").some(l => l.includes("watch install ") && l.includes("install\\.sh") && l.includes("tools/(install-agent-console")), "install watches the installer");
  assert.doesNotMatch(changes.split("\n").find(l => l.includes("watch install ")), /docs\/|claude\//, "doc and skill text edits do not ask for a macOS runner");
  assert.match(changes, /--diff-filter=DR/, "a deleted or renamed file runs the installer job (it names files across the checkout)");
  // A push to main that a merged PR brought in: that PR's run already ran the macOS jobs on the same change.
  assert.match(changes, /commits\/\$GITHUB_SHA\/pulls/);
  assert.match(changes, /if \[ "\$none" = true \]; then hit=false/);
  assert.match(changes, /pull-requests: read/);
  // The installer's dry run (macOS only) checks docs/setup.md documents it; that line is now checked here, on every shard.
  assert.match(read("docs/setup.md"), /install\.sh --dry-run/, "docs/setup.md still documents the dry run");
});

// board/tools/shots.mjs (code review of #2008): a "browser" that starts but never opens its DevTools port. It writes its
// pid and its --user-data-dir where the test can read them, then waits.
function fakeBrowser() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-shots-test-"));
  const bin = path.join(dir, "fake-browser"), seen = path.join(dir, "seen");
  fs.writeFileSync(bin, `#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) d="\${a#--user-data-dir=}";; esac; done\necho "$$ $d" > '${seen}'\nexec sleep 60\n`, {mode: 0o755});
  // Waits for the fake's whole line (ended by its newline), not 5 s: the second test below starts a node that imports
  // shots.mjs before the fake even starts, and on a loaded Mac that took longer (ENOENT here, to-do #702).
  const line = () => { try { const s = fs.readFileSync(seen, "utf8"); return s.endsWith("\n") ? s : ""; } catch { return ""; } };
  const read = async () => { const end = Date.now() + 60000; while (!line() && Date.now() < end) await new Promise(r => setTimeout(r, 50)); const [pid, ...d] = fs.readFileSync(seen, "utf8").trim().split(" "); return {pid: +pid, profile: d.join(" ")}; };
  return {dir, bin, read};
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async f => { const end = Date.now() + 60000; while (!f() && Date.now() < end) await new Promise(r => setTimeout(r, 50)); return f(); }; // ends when f does; the cap is for a failure

test("shots.mjs: a browser that never comes up is killed and its throwaway profile removed; the profile is a fresh temp dir, never a real one", async () => {
  const f = fakeBrowser();
  try {
    // launch's wait has to outlast the fake's own start (a shell writing one line): at 1.5 s a loaded runner sometimes
    // killed it before that line, and the test had no pid or profile to check
    await assert.rejects(launch([f.bin], 5000));
    const {pid, profile} = await f.read();
    assert.match(path.basename(profile), /^nr-shots-/, "its own temp profile");
    assert.ok(await until(() => !alive(pid)), "the browser is gone");
    assert.equal(fs.existsSync(profile), false, "the profile is gone");
    assert.equal(process.listenerCount("SIGTERM"), 0, "no signal handler left on the caller");
  } finally { fs.rmSync(f.dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("shots.mjs: killed mid-run (a timeout, Ctrl-C), it takes its browser and the profile with it", async () => {
  const f = fakeBrowser();
  try {
    const shots = path.join(ROOT, "board/tools/shots.mjs");
    const child = spawn(process.execPath, ["--input-type=module", "-e", `import {launch} from ${JSON.stringify(shots)}; await launch([${JSON.stringify(f.bin)}], 30000);`], {stdio: "ignore"});
    const {pid, profile} = await f.read();
    assert.ok(alive(pid) && fs.existsSync(profile), "running, with its profile");
    const gone = new Promise(r => child.once("exit", (code, sig) => r([code, sig])));
    child.kill("SIGTERM");
    assert.deepEqual(await gone, [1, null], "it ended by its own handler, which cleans up; killed outright it could not");
    assert.ok(await until(() => !alive(pid)), "the browser is gone");
    assert.equal(fs.existsSync(profile), false, "the profile is gone");
  } finally { fs.rmSync(f.dir, {recursive: true, force: true, maxRetries: 10}); }
});

// The Linux failure (to-do #2094): the fake wrote its line, and the test sent its SIGTERM, before launch had set its signal
// handlers, so the process died with nothing cleaned up. The handlers must be there when the browser starts.
test("shots.mjs: its signal handlers are set before the browser starts, so a kill at any moment cleans up", () => {
  const f = fakeBrowser();
  try {
    const script = `import cp from "node:child_process"; import {syncBuiltinESMExports} from "node:module";
      cp.spawn = () => { console.log(["SIGTERM", "SIGINT", "SIGHUP"].map(s => process.listenerCount(s)).join()); throw new Error("no browser"); };
      syncBuiltinESMExports();
      const {launch} = await import(${JSON.stringify(path.join(ROOT, "board/tools/shots.mjs"))});
      await launch([${JSON.stringify(f.bin)}]).catch(e => console.log(e.message, process.listenerCount("SIGTERM")));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {encoding: "utf8", env: {...process.env, TMPDIR: f.dir}});
    assert.equal(r.stdout, "1,1,1\nno browser 0\n", r.stderr);
    assert.deepEqual(fs.readdirSync(f.dir).filter(n => n.startsWith("nr-shots-")), [], "a browser that cannot start leaves no profile");
  } finally { fs.rmSync(f.dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("the board build refuses an esbuild other than the one package.json pins (run npm ci)", async () => {
  const {esbuildProblem, pinnedEsbuild} = await import("../board/tools/esbuild-pin.mjs");
  const pinned = pinnedEsbuild();
  assert.match(pinned, /^\d+\.\d+\.\d+$/, "pinned exactly, no range");
  assert.equal(esbuildProblem(pinned, pinned), null);
  assert.match(esbuildProblem(pinned, "0.18.3"), /esbuild 0\.18\.3 is on PATH, package\.json pins .*Run: cd board && npm ci/);
  assert.match(esbuildProblem(pinned, ""), /not found/);
  assert.match(JSON.parse(read("board/package.json")).scripts.build, /^node tools\/esbuild-pin\.mjs && spago bundle/);
  // end to end: a PATH whose esbuild says 0.18.3 stops the script with exit 1
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), "fake-esbuild-"));
  fs.writeFileSync(path.join(fake, "esbuild"), "#!/bin/sh\necho 0.18.3\n", {mode: 0o755});
  const r = spawnSync(process.execPath, [path.join(ROOT, "board/tools/esbuild-pin.mjs")], {env: {...process.env, PATH: fake}, encoding: "utf8"});
  fs.rmSync(fake, {recursive: true});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /npm ci/);
});

// To-do #410 (msg #585): WebKit zooms the page in when a text field under 16 px gets focus; on his iPhone the message
// box then ran off the right edge and Send was cut off. The served board.css keeps one floor for every text field on a
// touch screen, and the viewport still lets him pinch-zoom. (The phone sweep: node board/tools/shots.mjs <port> --focus.)
// Read from board/static/, the source the build copies: a branch never carries the built bridge/board/ (#89).
test("#410: on a touch screen every text field is at least 16 px (no zoom on focus); the viewport allows pinch-zoom", () => {
  const css = read("board/static/board.css");
  const m = /@media \(pointer: coarse\) \{\s*([^{}]+)\{([^}]*)\}/.exec(css);
  assert.ok(m, "a (pointer: coarse) block opens with the text-field floor");
  for (const sel of ["textarea", "select", "input:not("]) assert.ok(m[1].includes(sel), `the floor covers ${sel}`);
  assert.match(m[2], /font-size:\s*max\(16px,\s*1em\)\s*!important/);
  const vp = /<meta name="viewport" content="([^"]+)"/.exec(read("board/static/index.html"))[1];
  assert.doesNotMatch(vp, /user-scalable\s*=\s*no|maximum-scale/, "pinch-zoom stays on");
});
