// tests/install-dry-run.test.mjs — the documented install still runs (to-do #278): `./install.sh --dry-run`, exactly as
// docs/setup.md gives it, from this checkout with a throwaway HOME and Claude config dir, must get through every step and
// exit 0, writing nothing. Only `claude` (not on a CI runner) and `launchctl` (so the Mac's own launch agents cannot make
// the run differ) are stand-ins; git, curl, node and the shell are real. macOS only, like the installer: CI runs it on a
// macOS runner (.github/workflows/test.yml, job install).
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, mkdirSync, writeFileSync, chmodSync, readdirSync, readFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const darwin = process.platform === "darwin" ? false : "the installer is macOS only";

test("install: ./install.sh --dry-run (the documented command) completes on a fresh HOME and writes nothing", {skip: darwin}, () => {
  assert.match(readFileSync(path.join(ROOT, "docs/setup.md"), "utf8"), /install\.sh --dry-run/, "docs/setup.md still documents the dry run");
  const home = mkdtempSync(path.join(tmpdir(), "rh-install-dry-")), bin = path.join(home, "fakebin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "claude"), "#!/bin/sh\necho '2.0.0 (Claude Code)'\n");
  writeFileSync(path.join(bin, "launchctl"), "#!/bin/sh\n[ \"$1\" = print ] && exit 1\nexit 0\n"); // no launch agents loaded
  for (const f of ["claude", "launchctl"]) chmodSync(path.join(bin, f), 0o755);
  try {
    // On a Mac someone works on, a fixed port keeps the run off the bridges that listen there; CI picks one as a new user would.
    const port = process.env.CI ? [] : ["--port", "18996"];
    const env = {HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: tmpdir()};
    const r = spawnSync("sh", [path.join(ROOT, "install.sh"), "--dry-run", ...port], {cwd: home, env, encoding: "utf8", timeout: 120000});
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /dry run: nothing is changed/);
    assert.match(r.stdout, /ok: macOS, node/);
    assert.deepEqual(readdirSync(home), ["fakebin"], "the dry run wrote nothing to HOME");
  } finally { rmSync(home, {recursive: true, force: true}); }
});
