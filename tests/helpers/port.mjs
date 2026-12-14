// tests/helpers/port.mjs — a TCP port for a test's bridge (or fake server) that no other test in this run holds.
// `node --test` runs every test file in its own process at once, and each used to pick `base + random` from ranges that
// overlap (21000-24000 in board.test.mjs, 21000-21900 in agents.test.mjs and doctor.test.mjs, ...). Two bridges on one
// port: the second never starts, and its test fails with ECONNREFUSED or a missing reply only under load (the "flaky"
// agents/doctor/stems/parts/board/keeper tests). Here a port is claimed with an O_EXCL lock file shared by every test
// process, so no two tests get the same one; the files go when the process exits (one left by a killed run is taken
// back after 30 minutes). The range sits below every OS's ephemeral ports (macOS 49152+, Linux 32768+), so an outgoing
// connection never holds it either.
import {closeSync, mkdirSync, openSync, statSync, unlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";

// One folder for every run on this machine, not the run's own TMPDIR: tools/test-clean-home.sh gives each run a fresh
// TMPDIR, so two suites at once (two worktrees) used to hand out the same port to two bridges. NR_TEST_PORTS_DIR overrides.
const DIR = process.env.NR_TEST_PORTS_DIR || (process.platform === "win32" ? path.join(tmpdir(), "nr-bridge-test-ports") : "/tmp/nr-bridge-test-ports");
const LOW = 12000, HIGH = 32000, STALE_MS = 30 * 60 * 1000;
const mine = [];

function claim(f) {
  try { closeSync(openSync(f, "wx")); mine.push(f); return true; } catch { /* held: maybe stale */ }
  try {
    if (Date.now() - statSync(f).mtimeMs < STALE_MS) return false;
    unlinkSync(f); closeSync(openSync(f, "wx")); mine.push(f); return true;
  } catch { return false; }
}

export function testPort() {
  mkdirSync(DIR, {recursive: true});
  for (let i = 0; i < 5000; i++) {
    const p = LOW + Math.floor(Math.random() * (HIGH - LOW));
    if (claim(path.join(DIR, String(p)))) return p;
  }
  throw new Error("testPort: no free test port in " + LOW + "-" + HIGH + " (" + DIR + ")");
}

process.on("exit", () => { for (const f of mine) { try { unlinkSync(f); } catch { /* gone */ } } });
