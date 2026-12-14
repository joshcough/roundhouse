// app/tools/pick-sim.sh (to-do #317): with a stub `xcrun` on PATH it picks a booted iPhone, else the first available one,
// and always says which; no iPhone is a named failure, never a silent exit.
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "app", "tools", "pick-sim.sh");
const A = "AAAAAAAA-0000-0000-0000-000000000001", B = "BBBBBBBB-0000-0000-0000-000000000002", C = "CCCCCCCC-0000-0000-0000-000000000003";

function pick(listing, env = {}) {
  const bin = mkdtempSync(join(tmpdir(), "picksim-"));
  writeFileSync(join(bin, "listing"), listing);
  writeFileSync(join(bin, "xcrun"), `#!/bin/sh\ncat '${join(bin, "listing")}'\n`);
  chmodSync(join(bin, "xcrun"), 0o755);
  return spawnSync("bash", ["-c", `set -eo pipefail; source '${script}'; echo "SIM=$SIM"`], {
    encoding: "utf8", env: {...process.env, PATH: `${bin}:/usr/bin:/bin`, SIM: "", ...env},
  });
}

const header = "== Devices ==\n-- iOS 27.2 --\n";

test("pick-sim: the first available iPhone when none is booted, named on stderr", () => {
  const r = pick(header + `    iPad Pro (${C}) (Shutdown) \n    iPhone 18 Pro (${A}) (Shutdown) \n    iPhone 17 (${B}) (Shutdown) \n`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`SIM=${A}`));
  assert.match(r.stderr, /simulator: iPhone 18 Pro/);
});

test("pick-sim: a booted iPhone wins over the first one", () => {
  const r = pick(header + `    iPhone 18 Pro (${A}) (Shutdown) \n    iPhone 17 (${B}) (Booted) \n`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`SIM=${B}`));
});

test("pick-sim: SIM given is kept and printed", () => {
  const r = pick(header + `    iPhone 17 (${B}) (Booted) \n`, {SIM: A});
  assert.match(r.stdout, new RegExp(`SIM=${A}`));
  assert.match(r.stderr, new RegExp(`simulator: SIM=${A}`));
});

test("pick-sim: no iPhone is a named failure", () => {
  const r = pick(header + `    iPad Pro (${C}) (Shutdown) \n`);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no available iPhone simulator/);
  assert.doesNotMatch(r.stdout, /SIM=/);
});
