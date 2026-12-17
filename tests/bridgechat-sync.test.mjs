// Flow test for tools/bridgechat-sync.sh with a stub `swift` on PATH (never runs the real swift test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "app", "tools", "bridgechat-sync.sh");
const git = (cwd, ...a) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8" });

function setup(swiftExit) {
  const root = mkdtempSync(join(tmpdir(), "bcsync-"));
  const bridge = join(root, "bridge-src");
  for (const d of ["swift", "bridge/board", "tests/fixtures", "tests/contract"]) mkdirSync(join(bridge, d), { recursive: true });
  writeFileSync(join(bridge, "swift/Package.swift"), "// stub\n");
  copyFileSync(join(dirname(script), "..", "..", "swift", "check-usage-keys.sh"), join(bridge, "swift/check-usage-keys.sh"));
  mkdirSync(join(bridge, "swift/Sources/BridgeChat"), { recursive: true });
  writeFileSync(join(bridge, "swift/Sources/BridgeChat/Relay.swift"), "let f: SecAccessControlCreateFlags = [.biometryCurrentSet]\n");
  writeFileSync(join(bridge, "bridge/board/board.js"), "x // nr-board-build:0123456789abcdef\n");
  writeFileSync(join(bridge, "bridge/board/SOURCE"), "0123456789abcdef\n");
  writeFileSync(join(bridge, "tests/fixtures/f.json"), "{}\n");
  writeFileSync(join(bridge, "tests/contract/served.json"), "{}\n");
  git(bridge, "init", "-q");
  git(bridge, "-c", "user.email=t@t", "-c", "user.name=t", "add", "-A");
  git(bridge, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x");
  const repo = join(root, "repo");
  mkdirSync(join(repo, "tools"), { recursive: true });
  mkdirSync(join(repo, "App/Sources"), { recursive: true });
  writeFileSync(join(repo, "App/project.yml"), "        NSFaceIDUsageDescription: Face ID signs the pairing.\n");
  copyFileSync(script, join(repo, "tools/bridgechat-sync.sh"));
  const bin = join(root, "bin"); mkdirSync(bin);
  const log = join(root, "swift.log");
  writeFileSync(join(bin, "swift"), `#!/bin/sh\necho "$PWD :: $@" >> "${log}"\nexit ${swiftExit}\n`);
  chmodSync(join(bin, "swift"), 0o755);
  const run = (...args) => {
    // fetch needs an origin; point origin at itself
    git(bridge, "remote", "add", "origin", bridge);
    return spawnSync("bash", [join(repo, "tools/bridgechat-sync.sh"), ...args], {
      encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CLAUDE_BRIDGE: bridge },
    });
  };
  return { run, log, repo, bridge, root };
}

test("sync runs swift test with --jobs 2 after vendoring", () => {
  const { run, log, repo } = setup(0);
  const r = run("--ref", "HEAD");
  assert.equal(r.status, 0, r.stderr);
  const l = readFileSync(log, "utf8");
  assert.match(l, /vendor\/BridgeChat :: test --jobs 2/);
  assert.ok(existsSync(join(repo, "vendor/tests/contract/served.json")), "the served-rows contract is vendored beside the fixtures (ServedContractTests reads it)");
});

test("failing swift test fails the sync loudly", () => {
  const { run } = setup(1);
  const r = run("--ref", "HEAD");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /SYNC FAILED/);
});

test("--no-test skips swift and warns", () => {
  const { run, log } = setup(1);
  const r = run("--ref", "HEAD", "--no-test");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(log));
  assert.match(r.stderr, /--no-test/);
});

test("--check compares content, so a squash merge (a new commit, same files) still passes; an edited vendored file fails", () => {
  const { run, repo, bridge } = setup(0);
  assert.equal(run("--ref", "HEAD").status, 0);
  const first = readFileSync(join(repo, "vendor/BridgeChat/VERSION"), "utf8").split("\n");
  assert.match(first[0], /^content [0-9a-f]{64}$/);
  assert.match(first[2], /^from [0-9a-f]{40}$/);
  // the same files under a different commit, as a squash merge leaves them
  git(bridge, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--amend", "-m", "squashed");
  const ok = run("--check");
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.match(ok.stdout, /match their VERSION/);
  writeFileSync(join(repo, "vendor/Board/board.js"), "x // nr-board-build:0123456789abcdef\n// edited\n");
  const bad = run("--check");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /MISMATCH/);
});

test("a fresh clone of this repo passes --check (the vendored copy matches the VERSION it carries)", () => {
  const root = join(dirname(script), "..", "..");
  const tmp = mkdtempSync(join(tmpdir(), "bcsync-clone-"));
  const dir = join(tmp, "repo");
  // file:// clones through git's pack protocol: a plain-path clone copies the object folder file by file and failed when
  // another git process (a commit in another worktree of the same repo) wrote and renamed a temp object meanwhile
  const clone = spawnSync("git", ["clone", "--quiet", "file://" + root, dir], { encoding: "utf8" });
  assert.equal(clone.status, 0, clone.stderr);
  const r = spawnSync("bash", [join(dir, "app", "tools", "bridgechat-sync.sh"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /ok: vendor\/BridgeChat, vendor\/Board, vendor\/tests\/fixtures and vendor\/tests\/contract match their VERSION/);
});

// msg #462 / #538: the vendored relay signs with a Face ID key; an app with no NSFaceIDUsageDescription is killed by iOS at
// the first pairing. The vendored swift/check-usage-keys.sh refuses the sync (and --check) instead.
test("a vendored Face ID use with no NSFaceIDUsageDescription in the app fails --ref and --check", () => {
  const { run, repo } = setup(0);
  assert.equal(run("--ref", "HEAD").status, 0);
  assert.equal(run("--check").status, 0);
  writeFileSync(join(repo, "App/project.yml"), "        NSCameraUsageDescription: scan\n");
  const bad = run("--check");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /MISSING NSFaceIDUsageDescription/);
  assert.match(bad.stderr, /Relay\.swift/);
  const sync = run("--ref", "HEAD", "--no-test");
  assert.notEqual(sync.status, 0);
  assert.match(sync.stderr, /MISSING NSFaceIDUsageDescription/);
});

test("check-usage-keys.sh reads a plist and the app's own sources after --", () => {
  const root = mkdtempSync(join(tmpdir(), "usagekeys-"));
  // a copy beside a stub package's Sources (the script always scans the Sources next to it)
  const pkg = join(root, "BridgeChat"); mkdirSync(join(pkg, "Sources/BridgeChat"), { recursive: true });
  const chk = join(pkg, "check-usage-keys.sh");
  copyFileSync(join(dirname(script), "..", "..", "swift", "check-usage-keys.sh"), chk);
  writeFileSync(join(pkg, "Sources/BridgeChat/Relay.swift"), "let f: SecAccessControlCreateFlags = [.biometryCurrentSet]\n");
  const src = join(root, "Sources"); mkdirSync(src);
  writeFileSync(join(src, "Scan.swift"), "let d = AVCaptureDevice.default(for: .video)\n");
  const plist = join(root, "Info.plist");
  writeFileSync(plist, "<dict>\n\t<key>NSFaceIDUsageDescription</key>\n\t<string>Face ID signs.</string>\n</dict>\n");
  const r = (...a) => spawnSync("bash", [chk, ...a], { encoding: "utf8" });
  assert.equal(r(plist).status, 0, "the package's own Face ID use is covered");
  const miss = r(plist, "--", src);
  assert.notEqual(miss.status, 0);
  assert.match(miss.stderr, /MISSING NSCameraUsageDescription[\s\S]*Scan\.swift/);
  writeFileSync(plist, "<dict>\n\t<key>NSFaceIDUsageDescription</key>\n\t<string></string>\n</dict>\n");
  assert.notEqual(r(plist).status, 0, "an empty string does not count");
});

// Branches never commit app/vendor (tools/built-files.mjs): --fresh tells live's rebuild whether the copy is behind the
// sources, and --ensure (unittest.sh, build-ipad.sh, CI's ios-app) re-vendors from HEAD, with no fetch and no swift test.
test("--fresh says whether the copy equals the sources; --ensure re-vendors from HEAD only when it does not", () => {
  const { run, repo, bridge, log } = setup(0);
  assert.equal(run("--ref", "HEAD", "--no-test").status, 0);
  assert.equal(run("--fresh").status, 0, "just vendored");
  assert.match(run("--ensure").stdout, /ok: the vendored copy equals this checkout's sources/);
  writeFileSync(join(bridge, "swift/Sources/BridgeChat/New.swift"), "let x = 1\n");
  git(bridge, "-c", "user.email=t@t", "-c", "user.name=t", "add", "-A");
  git(bridge, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "branch change");
  assert.equal(run("--fresh").status, 1, "the branch changed swift/");
  const e = run("--ensure");
  assert.equal(e.status, 0, e.stderr + e.stdout);
  assert.match(e.stdout, /re-vendored from HEAD for this build; do not commit it on a branch/);
  assert.ok(existsSync(join(repo, "vendor/BridgeChat/Sources/BridgeChat/New.swift")));
  assert.equal(run("--fresh").status, 0);
  assert.equal(run("--check").status, 0);
  assert.ok(!existsSync(log), "no swift test ran");
});

// To-do #1238: the app tests' --ensure re-vendored app/vendor from HEAD and left VERSION rewritten in the checkout, where it got
// committed (PR #241). The scripts that --ensure now run --release on exit, which puts it back (and only when --ensure wrote it).
test("--release puts app/vendor back as HEAD has it after an --ensure that re-vendored; a copy --ensure found current is left alone", () => {
  const root = mkdtempSync(join(tmpdir(), "bcsync-rel-"));
  const app = join(root, "app");
  for (const d of ["swift/Sources/BridgeChat", "bridge/board", "tests/fixtures", "tests/contract", "app/tools", "app/App/Sources", "app/vendor/BridgeChat", "app/vendor/Board"]) mkdirSync(join(root, d), { recursive: true });
  copyFileSync(script, join(app, "tools/bridgechat-sync.sh"));
  copyFileSync(join(dirname(script), "..", "..", "swift", "check-usage-keys.sh"), join(root, "swift/check-usage-keys.sh"));
  writeFileSync(join(app, "App/project.yml"), "        NSFaceIDUsageDescription: Face ID signs the pairing.\n");
  writeFileSync(join(root, "swift/Package.swift"), "// stub\n");
  writeFileSync(join(root, "swift/Sources/BridgeChat/Relay.swift"), "let f: SecAccessControlCreateFlags = [.biometryCurrentSet]\n");
  writeFileSync(join(root, "bridge/board/board.js"), "x // nr-board-build:0123456789abcdef\n");
  writeFileSync(join(root, "tests/fixtures/f.json"), "{}\n"); writeFileSync(join(root, "tests/contract/served.json"), "{}\n");
  writeFileSync(join(app, "vendor/BridgeChat/VERSION"), "content old\n2020-01-01\nfrom 0\n");
  writeFileSync(join(app, "vendor/Board/VERSION"), "content old\n2020-01-01\nfrom 0\n");
  const c = (...a) => git(root, "-c", "user.email=t@t", "-c", "user.name=t", ...a);
  c("init", "-q"); c("add", "-A"); c("commit", "-qm", "x");
  const sync = (...a) => spawnSync("bash", [join(app, "tools/bridgechat-sync.sh"), ...a], { encoding: "utf8" });
  const dirty = () => git(root, "status", "--porcelain").stdout.trim();
  assert.equal(dirty(), "");
  assert.equal(sync("--release").status, 0);   // no --ensure ran: nothing to undo
  const e = sync("--ensure");
  assert.equal(e.status, 0, e.stderr);
  assert.match(dirty(), /app\/vendor\/BridgeChat\/VERSION/, "--ensure re-vendored: VERSION is rewritten");
  const r = sync("--release");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(dirty(), "", "after --release the checkout is as HEAD has it");
  assert.equal(readFileSync(join(app, "vendor/BridgeChat/VERSION"), "utf8"), "content old\n2020-01-01\nfrom 0\n");
});

test("the scripts that run --ensure run --release on exit", () => {
  for (const s of ["unittest.sh", "uitest.sh", "build-ipad.sh", "build-mac.sh"])
    assert.match(readFileSync(join(dirname(script), s), "utf8"), /bridgechat-sync\.sh --ensure[^\n]*\ntrap '\.\.\/tools\/bridgechat-sync\.sh --release' EXIT/, s);
});
