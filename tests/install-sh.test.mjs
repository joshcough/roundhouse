// tests/install-sh.test.mjs: install.sh picks the right installer. Run from a clone it uses that clone; run as the
// one-liner (sh -c "$(curl ...)" -- args, where $0 is "--") it must NOT take the current folder for a clone. Stand-in
// installers print which one ran; nothing is cloned, installed or reached over the network.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";

const INSTALL = path.resolve("install.sh");
const fake = (dir, tag) => {
  mkdirSync(path.join(dir, "tools"), {recursive: true});
  const f = path.join(dir, "tools/install-agent-console.sh");
  writeFileSync(f, `#!/bin/sh\necho "RAN ${tag} $*"\n`); chmodSync(f, 0o755);
};
const sandbox = () => {
  const root = mkdtempSync(path.join(tmpdir(), "nr-install-sh-"));
  const clone = path.join(root, "clone"), cwd = path.join(root, "elsewhere"), dest = path.join(root, "src/roundhouse");
  mkdirSync(cwd, {recursive: true});
  const env = {PATH: process.env.PATH, HOME: root, ROUNDHOUSE_DIR: dest};
  return {root, clone, cwd, dest, env};
};

test("install.sh run from a clone uses that clone's installer", () => {
  const s = sandbox(); fake(s.clone, "CLONE"); copyFileSync(INSTALL, path.join(s.clone, "install.sh"));
  const r = spawnSync("sh", [path.join(s.clone, "install.sh"), "--dry-run"], {cwd: s.cwd, env: s.env, encoding: "utf8"});
  assert.equal(r.stdout.trim(), "RAN CLONE --dry-run", r.stderr);
  rmSync(s.root, {recursive: true, force: true});
});

test("the one-liner (sh -c with --) never takes the current folder for a clone; it uses the one at ROUNDHOUSE_DIR", () => {
  const s = sandbox(); fake(s.cwd, "CWD"); fake(s.dest, "DEST");
  const r = spawnSync("sh", ["-c", readFileSync(INSTALL, "utf8"), "--", "--dry-run"], {cwd: s.cwd, env: s.env, encoding: "utf8"});
  assert.equal(r.stdout.trim(), "RAN DEST --src " + path.dirname(s.dest) + " --dry-run", r.stdout + r.stderr);
  rmSync(s.root, {recursive: true, force: true});
});

test("the one-liner from inside a clone's folder still does not run that folder's installer", () => {
  const s = sandbox(); fake(s.cwd, "CWD");
  const r = spawnSync("sh", ["-c", readFileSync(INSTALL, "utf8"), "--"], {cwd: s.cwd, env: {...s.env, ROUNDHOUSE_REPO_URL: path.join(s.root, "no-such-repo")}, encoding: "utf8"});
  assert.doesNotMatch(r.stdout, /RAN CWD/);
  assert.match(r.stderr, /git clone .* failed\. Nothing was changed\./);
  rmSync(s.root, {recursive: true, force: true});
});
