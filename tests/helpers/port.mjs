// tests/helpers/port.mjs — a TCP port for a test's bridge (or fake server) that no other test in this run holds.
// `node --test` runs every test file in its own process at once, and each used to pick `base + random` from ranges that
// overlap (21000-24000 in board.test.mjs, 21000-21900 in agents.test.mjs and doctor.test.mjs, ...). Two bridges on one
// port: the second never starts, and its test fails with ECONNREFUSED or a missing reply only under load (the "flaky"
// agents/doctor/stems/parts/board/keeper tests). Here a port is claimed with an O_EXCL lock file shared by every test
// process, so no two tests get the same one; the files go when the process exits. The range sits below every OS's
// ephemeral ports (macOS 49152+, Linux 32768+), so an outgoing connection never holds it either.
// A lock file holds its owner's pid and is taken back only once that process is gone. It used to be taken back by age
// (30 min), so a test process hung for hours kept listening on a port whose lock another run had taken back and
// released, and the next test given that port could not listen (EADDRINUSE, to-do #896). Ports something else listens
// on (a hung or killed run's bridge, Docker's Postgres on 15432, ...) are skipped too: one child process tries to listen
// on a batch of candidates, and only the ones it could are handed out.
import {closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {tmpdir} from "node:os";
import path from "node:path";

// One folder for every run on this machine, not the run's own TMPDIR: tools/test-clean-home.sh gives each run a fresh
// TMPDIR, so two suites at once (two worktrees) used to hand out the same port to two bridges. NR_TEST_PORTS_DIR overrides.
const DIR = process.env.NR_TEST_PORTS_DIR || (process.platform === "win32" ? path.join(tmpdir(), "nr-bridge-test-ports") : "/tmp/nr-bridge-test-ports");
const LOW = 12000, HIGH = 32000, BATCH = 32, OLD_STYLE_MS = 30 * 60 * 1000;
const mine = [];

const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
function create(f) { const fd = openSync(f, "wx"); try { writeSync(fd, String(process.pid)); } finally { closeSync(fd); } mine.push(f); }
function claim(f) {
  try { create(f); return true; } catch { /* held: maybe by a process that is gone */ }
  try {
    const pid = +readFileSync(f, "utf8").trim();
    if (pid > 0 ? pidAlive(pid) : Date.now() - statSync(f).mtimeMs < OLD_STYLE_MS) return false; // no pid: an older run's file, or one being written
    unlinkSync(f); create(f); return true;
  } catch { return false; }
}

// Listens on each port (127.0.0.1, then every IPv4 and IPv6 address) and prints the ones nothing held.
const PROBE = `const net = require("net");
const ports = JSON.parse(process.argv[1]), free = [];
const tryOn = (port, host) => new Promise(ok => { const s = net.createServer(); s.once("error", e => ok(e.code !== "EADDRINUSE" && e.code !== "EACCES")); s.listen({port, host, exclusive: true}, () => s.close(() => ok(true))); });
(async () => { for (const p of ports) if (await tryOn(p, "127.0.0.1") && await tryOn(p, "0.0.0.0") && await tryOn(p, "::")) free.push(p); process.stdout.write(JSON.stringify(free)); })();`;
let free = [];
function candidates() {
  const ports = Array.from({length: BATCH}, () => LOW + Math.floor(Math.random() * (HIGH - LOW)));
  const r = spawnSync(process.execPath, ["-e", PROBE, JSON.stringify(ports)], {encoding: "utf8", timeout: 60000});
  try { const ok = JSON.parse(r.stdout); if (Array.isArray(ok)) return ok; } catch { /* the probe failed */ }
  return ports; // the lock files alone, as before
}

export function testPort() {
  mkdirSync(DIR, {recursive: true});
  for (let i = 0; i < 5000; i++) {
    if (!free.length) free = candidates();
    const p = free.pop();
    if (p != null && claim(path.join(DIR, String(p)))) return p;
  }
  throw new Error("testPort: no free test port in " + LOW + "-" + HIGH + " (" + DIR + ")");
}

process.on("exit", () => { for (const f of mine) { try { unlinkSync(f); } catch { /* gone */ } } });
