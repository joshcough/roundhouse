// tools/suite-lock.mjs — one test suite at a time per repo (to-do #562). Two whole suites at once on one Mac (load ~750)
// made tests hit their timeouts. tools/test-clean-home.sh runs itself through this, so no whole-suite run can skip it:
//   node tools/suite-lock.mjs whole|files -- <command> [args...]
// It takes a lock in the repo's git common dir (shared by every worktree of the repo), runs the command, and frees the
// lock when the command ends (a signal to this process is passed on to the command first):
//   whole  <git common dir>/live/suite.lock: the whole suite (and shard or name-filtered runs, which load every file).
//          The same lock tools/live-suite.mjs holds for its queued full suites.
//   files  <git common dir>/live/suite-files.lock: a run limited to named test files (the fast tier, tools/live-fast.mjs).
//          A separate limit of one, so --try never queues behind a whole suite: at most one whole suite and one
//          file-limited run at a time.
// A second run prints one line ("waiting for the other test suite (pid N)") and waits, up to RH_SUITE_LOCK_WAIT_MS
// (default 60 min), then fails (exit 75) and runs nothing. A lock whose holder died is taken over.
// The command gets RH_SUITE_LOCK=<this pid>: test-clean-home.sh started by the lock's holder (this, or live-suite.mjs,
// which holds suite.lock itself) runs at once instead of waiting for itself.
// Outside a git repo (a tarball) there is nothing to share a lock with: the command just runs.
import path from "node:path";
import {spawn, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {acquireLock} from "./file-lock.mjs";

export const SUITE_LOCK_WAIT_MS = 60 * 60 * 1000;
export const KINDS = {
  whole: {file: "suite.lock", waiting: "the other test suite"},
  files: {file: "suite-files.lock", waiting: "the other file-limited test run"},
};
export const suiteLockPath = (common, kind) => path.join(common, "live", KINDS[kind].file);
const commonDir = cwd => {
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {cwd, encoding: "utf8"});
  return r.status === 0 ? r.stdout.trim() : null;
};

function main(argv) {
  const kind = argv[0], sep = argv.indexOf("--"), cmd = sep >= 0 ? argv.slice(sep + 1) : [];
  if (!KINDS[kind] || sep !== 1 || !cmd.length) { console.error("usage: node tools/suite-lock.mjs whole|files -- <command> [args...]"); process.exit(2); }
  const common = commonDir(process.cwd());
  let release = () => {};
  if (common) {
    const waitMs = Number(process.env.RH_SUITE_LOCK_WAIT_MS) || SUITE_LOCK_WAIT_MS;
    const f = suiteLockPath(common, kind), what = KINDS[kind].waiting;
    try {
      release = acquireLock(f, `test-clean-home (${kind}) in ${process.cwd()}`, {waitMs, name: "suite lock",
        log: s => console.error("test-clean-home: " + s),
        waiting: cur => `waiting for ${what} (pid ${cur.pid})`,
        timedOut: cur => `gave up after ${Math.round(waitMs / 60000)} min waiting for ${what} (${cur ? `pid ${cur.pid}, since ${cur.at}` : "unknown"}; ${f}); nothing ran`});
    } catch (e) { console.error("test-clean-home: " + e.message); process.exit(75); }
  }
  const child = spawn(cmd[0], cmd.slice(1), {stdio: "inherit", env: {...process.env, RH_SUITE_LOCK: String(process.pid)}});
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { try { child.kill(sig); } catch { /* gone */ } });
  child.on("error", e => { release(); console.error(`test-clean-home: ${cmd[0]}: ${e.message}`); process.exit(127); });
  child.on("exit", (code, sig) => { release(); process.exit(code ?? 128 + (sig ? ({SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15}[sig] || 0) : 0)); });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
