// tests/suite-lock.test.mjs — one test suite at a time per repo (to-do #562): tools/test-clean-home.sh runs itself under
// tools/suite-lock.mjs. Each test copies the script into a throwaway git repo whose "suite" is one tiny test file that logs
// when it starts and ends, so two whole-suite runs take about a second, not the real suite twice.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn, spawnSync, execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {removeAfter} from "./helpers/temp.mjs";
import {waitFor} from "./helpers/wait.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const COPY = ["tools/test-clean-home.sh", "tools/suite-lock.mjs", "tools/file-lock.mjs", "tests/helpers/node-on-path.mjs"];
const ID = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];

// A repo whose suite is tests/slow.test.mjs: it appends "start <ms>" and "end <ms>" to <dir>/../runs.log. While
// <dir>/../hold exists it stays between the two until <dir>/../go exists (the test decides when a run ends; the script
// runs the suite with an empty environment, so the switch is a file).
function world(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rh-suite-lock-")));
  removeAfter(t, base);
  const repo = path.join(base, "repo"), runs = path.join(base, "runs.log"), hold = path.join(base, "hold"), go = path.join(base, "go");
  const git = (...a) => execFileSync("git", ["-C", repo, ...ID, ...a], {encoding: "utf8"}).trim();
  fs.mkdirSync(repo);
  for (const f of COPY) { fs.mkdirSync(path.dirname(path.join(repo, f)), {recursive: true}); fs.copyFileSync(path.join(ROOT, f), path.join(repo, f)); }
  fs.chmodSync(path.join(repo, "tools/test-clean-home.sh"), 0o755);
  fs.writeFileSync(path.join(repo, "tests/slow.test.mjs"), `import test from "node:test"; import fs from "node:fs";
test("slow", async () => { fs.appendFileSync(${JSON.stringify(runs)}, "start " + Date.now() + "\\n"); if (fs.existsSync(${JSON.stringify(hold)})) while (!fs.existsSync(${JSON.stringify(go)})) await new Promise(r => setTimeout(r, 20)); fs.appendFileSync(${JSON.stringify(runs)}, "end " + Date.now() + "\\n"); });
`);
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "suite");
  const common = path.join(repo, ".git");
  return {base, repo, runs, hold, go, git, lock: path.join(common, "live", "suite.lock"), filesLock: path.join(common, "live", "suite-files.lock")};
}
// → {done: a promise of {status, out, err}, err(): its stderr so far}
const runAsync = (cwd, args = [], env = {}) => {
  const c = spawn(path.join(cwd, "tools/test-clean-home.sh"), args, {cwd, env: {...process.env, ...env}});
  let out = "", err = "";
  c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
  return {err: () => err, done: new Promise(resolve => c.on("close", status => resolve({status, out, err})))};
};
const runSync = (cwd, args = [], env = {}) => { const r = spawnSync(path.join(cwd, "tools/test-clean-home.sh"), args, {cwd, encoding: "utf8", env: {...process.env, ...env}}); return {status: r.status, out: r.stdout, err: r.stderr}; };
const intervals = runs => {
  const lines = fs.existsSync(runs) ? fs.readFileSync(runs, "utf8").trim().split("\n").filter(Boolean) : [];
  const out = [];
  for (let i = 0; i < lines.length; i += 2) out.push([Number(lines[i].split(" ")[1]), Number((lines[i + 1] || "end NaN").split(" ")[1])]);
  return {lines, out};
};
const deadPid = () => { const r = spawnSync(process.execPath, ["-e", "0"]); return r.pid; };
// A live pid that is not an ancestor of the script (a sibling): a real other holder.
const sibling = t => { const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], {stdio: "ignore"}); t.after(() => c.kill()); return c.pid; };
const hold = (f, pid) => { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, JSON.stringify({pid, at: new Date().toISOString(), what: "test"}) + "\n"); };

test("two whole-suite starts at once, one from a worktree of the same repo: they run one after the other, the second says it waits", async t => {
  const {repo, runs, git, lock, base, hold, go} = world(t);
  const wt = path.join(base, "wt");
  git("worktree", "add", "-q", "--detach", wt, "HEAD");
  // The first suite is held open until the other run has said it waits. With a 600 ms suite instead, a loaded Mac now
  // and then started the second script only after the first had finished: nobody waited, and "exactly one waited" failed.
  fs.writeFileSync(hold, "");
  const ra = runAsync(repo), rb = runAsync(wt);
  try { await waitFor(() => /waiting for the other test suite/.test(ra.err() + rb.err()), 120000); } finally { fs.writeFileSync(go, ""); }
  const [a, b] = await Promise.all([ra.done, rb.done]);
  assert.equal(a.status, 0, a.err); assert.equal(b.status, 0, b.err);
  const {lines, out} = intervals(runs);
  assert.deepEqual(lines.map(l => l.split(" ")[0]), ["start", "end", "start", "end"], "never two starts in a row: " + lines.join(", "));
  assert.ok(out[1][0] >= out[0][1], "the second started after the first ended");
  const waited = [a, b].filter(r => /waiting for the other test suite \(pid \d+\)/.test(r.err));
  assert.equal(waited.length, 1, "exactly one waited");
  assert.equal(waited[0].err.match(/waiting for/g).length, 1, "one line, not one per poll");
  assert.ok(!fs.existsSync(lock), "the lock is gone after both runs");
});

test("a lock left by a dead run is taken over; a live holder is waited for up to RH_SUITE_LOCK_WAIT_MS, then the run fails and runs nothing", t => {
  const {repo, runs, lock} = world(t);
  hold(lock, deadPid());
  const s = runSync(repo);
  assert.equal(s.status, 0, s.err);
  assert.match(s.err, /took over a stale suite lock/);
  assert.equal(intervals(runs).out.length, 1);
  hold(lock, sibling(t));   // alive, and not the script's ancestor
  const w = runSync(repo, ["--test-concurrency=1"], {RH_SUITE_LOCK_WAIT_MS: "500"});
  assert.equal(w.status, 75);
  assert.match(w.err, /waiting for the other test suite \(pid \d+\)/);
  assert.match(w.err, /gave up after .* nothing ran/);
  assert.equal(intervals(runs).out.length, 1, "the suite did not run");
  const shard = runSync(repo, ["--test-shard=1/1"], {RH_SUITE_LOCK_WAIT_MS: "500"});
  assert.equal(shard.status, 75, "a shard loads every file: it takes the whole-suite lock too");
  fs.rmSync(lock);
});

test("a file-limited run (the fast tier) has its own limit of one: it does not wait for a whole suite, but does for another file-limited run", t => {
  const {repo, runs, lock, filesLock} = world(t);
  hold(lock, sibling(t));
  const f = runSync(repo, ["tests/slow.test.mjs"], {RH_SUITE_LOCK_WAIT_MS: "500"});
  assert.equal(f.status, 0, f.err);
  assert.equal(intervals(runs).out.length, 1);
  hold(filesLock, sibling(t));
  const g = runSync(repo, ["tests/slow.test.mjs"], {RH_SUITE_LOCK_WAIT_MS: "500"});
  assert.equal(g.status, 75);
  assert.match(g.err, /waiting for the other file-limited test run \(pid \d+\)/);
  fs.rmSync(lock); fs.rmSync(filesLock);
});

// Exactly what tools/live-suite.mjs does (on main, with no environment variable): take suite.lock, then run
// nice -n 15 sh tools/test-clean-home.sh in a worktree of the repo. The nested script must not wait for its own parent.
test("the lock's holder running the script under it (tools/live-suite.mjs) does not wait for itself; another live holder is waited for", t => {
  const {repo, runs, lock, git, base} = world(t);
  const wt = path.join(base, "wt");
  git("worktree", "add", "-q", "--detach", wt, "HEAD");
  const holder = `import {acquireLock} from ${JSON.stringify(path.join(ROOT, "tools/file-lock.mjs"))};
import {spawnSync} from "node:child_process";
const release = acquireLock(${JSON.stringify(lock)}, "suite holder", {waitMs: 1000});
const r = spawnSync("nice", ["-n", "15", "sh", "tools/test-clean-home.sh"], {cwd: ${JSON.stringify(wt)}, stdio: "inherit"});
release(); process.exit(r.status ?? 1);`;
  const env = {...process.env, RH_SUITE_LOCK_WAIT_MS: "2000"};
  delete env.RH_SUITE_LOCK;
  const own = spawnSync(process.execPath, ["--input-type=module", "-e", holder], {encoding: "utf8", env});
  assert.equal(own.status, 0, own.stderr);
  assert.doesNotMatch(own.stderr, /waiting for/);
  assert.equal(intervals(runs).out.length, 1, "the suite ran once, at once");
  assert.ok(!fs.existsSync(lock));
  hold(lock, sibling(t));
  const other = runSync(wt, [], {RH_SUITE_LOCK_WAIT_MS: "500"});
  assert.equal(other.status, 75, "a holder that is not an ancestor is still waited for");
  assert.equal(intervals(runs).out.length, 1);
  fs.rmSync(lock);
});

test("the whole-suite stamp still works under the lock: the script's exit status and stamp pass through", t => {
  const {repo, git} = world(t);
  const s = runSync(repo);
  assert.equal(s.status, 0, s.err);
  assert.match(s.err, /the whole suite passed on [0-9a-f]{40}/);
  assert.ok(fs.existsSync(path.join(repo, ".git", "live", "tested", git("rev-parse", "HEAD"))));
  fs.writeFileSync(path.join(repo, "tests/bad.test.mjs"), 'import test from "node:test"; test("bad", () => { throw new Error("no"); });\n');
  assert.equal(runSync(repo).status, 1, "a failing suite still fails");
});

// To-do #3626: the clean-up ran under set -e, so a read-only folder a test left (tests/sim-silent.test.mjs makes them)
// turned a run whose every test passed into exit 1, and the folder stayed in the temp dir for good.
test("a read-only folder a test left behind: the run still answers for its tests alone, and its temp folder is gone", t => {
  const {base, repo, git} = world(t), left = path.join(base, "left"), temp = path.join(base, "temp"), file = path.join(repo, "tests/ro.test.mjs");
  const suite = ok => { fs.writeFileSync(file, `import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
test("ro", () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "ro-")); fs.writeFileSync(path.join(d, "f"), ""); fs.chmodSync(d, 0o555); fs.appendFileSync(${JSON.stringify(left)}, d + "\\n"); assert.ok(${ok}); });
`); git("add", "-A"); git("commit", "-q", "-m", "ro " + ok); };
  fs.mkdirSync(temp);
  suite(true);
  const good = runSync(repo, [], {TMPDIR: temp});
  assert.equal(good.status, 0, good.err);
  suite(false);
  const bad = runSync(repo, [], {TMPDIR: temp});
  assert.equal(bad.status, 1, "a failed test is still a failed run");
  const dirs = fs.readFileSync(left, "utf8").trim().split("\n");
  assert.equal(dirs.length, 2);
  for (const d of dirs) assert.ok(!fs.existsSync(d), d + " is removed");
});
