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
  writeFileSync(join(bridge, "bridge/board/board.js"), "x // nr-board-build:0123456789abcdef\n");
  writeFileSync(join(bridge, "bridge/board/SOURCE"), "0123456789abcdef\n");
  writeFileSync(join(bridge, "tests/fixtures/f.json"), "{}\n");
  writeFileSync(join(bridge, "tests/contract/served.json"), "{}\n");
  git(bridge, "init", "-q");
  git(bridge, "-c", "user.email=t@t", "-c", "user.name=t", "add", "-A");
  git(bridge, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x");
  const repo = join(root, "repo");
  mkdirSync(join(repo, "tools"), { recursive: true });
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
  return { run, log, repo, bridge };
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
  const clone = spawnSync("git", ["clone", "--quiet", "--no-hardlinks", root, dir], { encoding: "utf8" });
  assert.equal(clone.status, 0, clone.stderr);
  const r = spawnSync("bash", [join(dir, "app", "tools", "bridgechat-sync.sh"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /ok: vendor\/BridgeChat, vendor\/Board, vendor\/tests\/fixtures and vendor\/tests\/contract match their VERSION/);
});
