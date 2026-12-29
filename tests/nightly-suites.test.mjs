#!/usr/bin/env node
// tools/nightly-suites.mjs with throwaway repos, a throwaway state folder and light.sh slots of its own; whether the Mac
// is idle and on power comes from commands the test names. No bridge, no simulator, no launch agent.
//   node --test tests/nightly-suites.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {execFileSync, spawn, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {configCheck, hoursEnd, quietOn, inOrder, planParts, partsList, partResults, pruneLogs, testClasses, whatBroke, madeSims, report, switchOff} from "../tools/nightly-suites.mjs";
import {watcherResultParse} from "../bridge/watchers.mjs";
import {watcherRowsApply} from "../bridge/todos.mjs";
import {tempDir, stopFirst} from "./helpers/temp.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), TOOL = path.join(ROOT, "tools", "nightly-suites.mjs");
const GIT = {GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null"};
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRIDGE_|LIGHT_|NIGHTLY_|NR_)/.test(k) && k !== "CLAUDE_CONFIG_DIR" && k !== "NODE_TEST_CONTEXT"));
const G = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], {encoding: "utf8", env: {...clean, ...GIT}}).trim();
const wait = async (ok, what, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (ok()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail("waited too long for " + what); };

function world(t) {
  const dir = fs.realpathSync(tempDir(t, "nightly-suites-")), state = path.join(dir, "state"), out = path.join(dir, "out");
  for (const d of [state, out]) fs.mkdirSync(d);
  const idle = path.join(dir, "idle"), power = path.join(dir, "power"), todos = path.join(dir, "todos"), cli = path.join(dir, "cli.mjs"), sims = path.join(dir, "sims.log"), bin = path.join(dir, "bin");
  fs.writeFileSync(idle, "999999\n"); fs.writeFileSync(power, ""); fs.writeFileSync(todos, "");
  fs.writeFileSync(cli, `import fs from "node:fs"; process.stdout.write(fs.readFileSync(${JSON.stringify(todos)}, "utf8"));`);
  fs.mkdirSync(bin);
  // a Mac with two simulators, and the delete that sim-silent.sh does
  fs.writeFileSync(path.join(bin, "xcrun"), "#!/bin/sh\necho '    Mine (AAAAAAAA-0000-0000-0000-000000000001) (Shutdown)'\necho '    Somebody (BBBBBBBB-0000-0000-0000-000000000002) (Booted)'\n", {mode: 0o755});
  fs.writeFileSync(path.join(bin, "sim-silent"), `#!/bin/sh\necho "$@" >> ${sims}\n`, {mode: 0o755});
  const repo = name => {
    const origin = path.join(dir, name + ".git"), at = path.join(dir, name);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    execFileSync("git", ["clone", "-q", origin, at], {stdio: "ignore"});
    G(at, "checkout", "-q", "-b", "main");
    const push = (file, text, msg) => { fs.writeFileSync(path.join(at, file), text); G(at, "add", "."); G(at, "commit", "-q", "-m", msg); G(at, "push", "-q", "origin", "main"); return G(at, "rev-parse", "HEAD"); };
    push("a.txt", "one\n", "first");
    return {at, push};
  };
  const conf = (repos, more = {}) => fs.writeFileSync(path.join(state, "nightly-suites.json"), JSON.stringify({start: "00:00", end: "00:00", quiet: {idleMinutes: 30, power: true}, root: path.join(dir, "root"), repos, ...more}));
  const env = {...clean, ...GIT, PATH: bin + ":" + process.env.PATH, OUT: out, NR_HOOK_STATE: state, LIGHT_POLL_SECS: "1", NIGHTLY_POLL_MS: "100", NIGHTLY_IDLE_CMD: `cat ${idle}`, NIGHTLY_POWER_CMD: `test -f ${power}`, NIGHTLY_CLI: cli, NIGHTLY_SIM_SILENT: path.join(bin, "sim-silent")};
  const go = (...a) => spawnSync(process.execPath, [TOOL, ...a], {encoding: "utf8", env});
  const start = (more = {}, ...a) => { const p = spawn(process.execPath, [TOOL, ...a], {env: {...env, ...more}, stdio: ["ignore", "pipe", "pipe"], detached: true}); p.text = ""; p.stdout.on("data", d => p.text += d); p.stderr.on("data", d => p.text += d); p.done = new Promise(r => p.once("exit", c => r(c))); stopFirst(t, p); return p; };
  const st = () => JSON.parse(fs.readFileSync(path.join(state, "nightly-suites-state.json"), "utf8"));
  const pass = () => { const r = go("--report"); assert.equal(r.status, 0, r.stderr); return watcherResultParse(r.stdout); };
  return {dir, state, out, idle, power, todos, sims, repo, conf, go, start, st, pass, said: f => { try { return fs.readFileSync(path.join(out, f), "utf8"); } catch { return ""; } }};
}
const nothingLeft = (w, ...repos) => {
  assert.deepEqual(fs.existsSync(path.join(w.dir, "root")) ? fs.readdirSync(path.join(w.dir, "root")) : [], [], "no worktree folder is left");
  for (const r of repos) assert.equal(G(r.at, "worktree", "list").split("\n").length, 1, "git knows no other worktree");
  assert.ok(!fs.existsSync(path.join(w.state, "nightly-suites.lock")), "its own lock is gone");
  assert.equal(w.st().current, undefined);
};

test("a night: origin's main in a worktree of its own beside the repo it needs, one after another; green, red, then unchanged", t => {
  const w = world(t), good = w.repo("good"), bad = w.repo("bad"), kit = w.repo("kit");
  const head = good.push("a.txt", "two\n", "second");
  G(good.at, "checkout", "-q", "-b", "half-done", "HEAD~1");
  fs.writeFileSync(path.join(good.at, "a.txt"), "not committed\n");
  w.conf([
    {name: "good", path: good.at, beside: [kit.at], env: {WHERE: "{root}/kit"}, command: 'cat a.txt ../kit/a.txt > "$OUT/good"; pwd >> "$OUT/good"; echo "$WHERE" >> "$OUT/good"; echo "$LIGHT_HELD" >> "$OUT/good"; echo good >> "$OUT/order"'},
    {name: "bad", path: bad.at, command: 'echo bad >> "$OUT/order"; echo "✖ adds two numbers (3.1ms)"; echo "x.swift:4: error: boom"; exit 3'},
  ]);
  let r = w.go();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const [one, two, cwd, where, slot] = w.said("good").trim().split("\n");
  assert.deepEqual([one, two], ["two", "one"], "origin's main, not the checkout's branch or its uncommitted file");
  assert.equal(cwd, path.join(w.dir, "root", "good", "good"));
  assert.equal(where, path.join(w.dir, "root", "good", "kit"));
  assert.match(slot, /slot\.1$/, "through light.sh");
  assert.equal(w.said("order"), "good\nbad\n");
  assert.equal(fs.readFileSync(path.join(good.at, "a.txt"), "utf8"), "not committed\n", "the checkout is as it was");
  assert.equal(G(good.at, "branch", "--show-current"), "half-done");
  nothingLeft(w, good, bad, kit);
  assert.equal(w.st().repos.good.good.sha, head);
  const p = w.pass();
  assert.equal(p.rows.length, 1);
  assert.deepEqual([p.rows[0].key, p.rows[0].title, p.rows[0].kind], ["bad", "Nightly tests red: bad", "for-claude"]);
  assert.match(p.rows[0].detail, /is red at [0-9a-f]{9}: exit 3\.\n\nWhat broke:\n✖ adds two numbers\nx\.swift:4: error: boom\n/);
  assert.match(p.note, /: 1 green, 1 red$/);

  // the next night: nothing new in good, so only bad runs
  r = w.go();
  assert.equal(r.status, 1);
  assert.equal(w.said("order"), "good\nbad\nbad\n");
  assert.match(w.pass().note, /1 red, 1 unchanged$/);
  // a change in the repo beside it counts
  kit.push("a.txt", "three\n", "kit moves");
  w.go("--only", "good");
  assert.equal(w.said("order"), "good\nbad\nbad\ngood\n");
});

test("a red repo is one for-claude row: updated while it stays red, back when somebody ticked it too early, ticked when it is green", t => {
  const w = world(t), a = w.repo("a");
  w.conf([{name: "a", path: a.at, command: 'grep -q fixed a.txt || { echo "FAIL: $(cat a.txt)"; exit 1; }'}]);
  const box = {next: 0, last: 0, todos: []};
  let have = {};
  const pass = () => { const p = w.pass(); have = watcherRowsApply(box, "own-nightly-tests", "Nightly tests", p.rows, have, "").out; fs.writeFileSync(w.todos, box.todos.filter(x => !x.done).map(x => `#${x.id} [for Claude] ${x.title} · high priority\n`).join("")); };
  a.push("a.txt", "fixed\n", "good start"); w.go(); pass();
  assert.equal(box.todos.length, 0);
  a.push("a.txt", "one broke\n", "the change that broke it"); w.go(); pass();
  assert.deepEqual(box.todos.map(x => [x.title, x.kind, !!x.done]), [["Nightly tests red: a", "for-claude", false]]);
  assert.match(box.todos[0].detail, /FAIL: one broke/);
  assert.match(box.todos[0].detail, /New since it was last green \([0-9a-f]{9}\):\n[0-9a-f]+ the change that broke it/);
  a.push("a.txt", "two broke\n", "more"); w.go(); pass();
  assert.equal(box.todos.length, 1, "never a second");
  assert.match(box.todos[0].detail, /2 nights in a row[\s\S]*FAIL: two broke/);
  // ticked by hand while it is still red: the next red night brings one open row back (its period is the minute of the run)
  box.todos[0].done = true; box.todos[0].doneBy = "user"; fs.writeFileSync(w.todos, "");
  const f = path.join(w.state, "nightly-suites-state.json"), s = JSON.parse(fs.readFileSync(f, "utf8")); s.repos.a.red.since = "2026-01-01T0200"; box.todos[0].watch.period = "2026-01-01T0200"; fs.writeFileSync(f, JSON.stringify(s));
  w.go(); pass();
  assert.equal(box.todos.filter(x => !x.done).length, 1);
  a.push("a.txt", "fixed\n", "repair");
  assert.equal(w.go().status, 0); pass();
  assert.equal(box.todos.filter(x => !x.done).length, 0, "green: it ticks itself");
});

test("somebody touches the Mac in the middle: the suite and all it started end, its lock and its simulator go, nothing is red, the rest waits for the next night", async t => {
  const w = world(t), a = w.repo("a"), b = w.repo("b"), lock = path.join(w.dir, "test.lock"), other = path.join(w.dir, "other.lock");
  fs.mkdirSync(other); fs.writeFileSync(path.join(other, "pid"), String(process.pid));
  // a suite that dies without its own clean-up (KILL), so the freeing is the night's own work
  const script = `mkdir ${lock}; echo $$ > ${lock}/pid; echo "created simulator Mine (AAAAAAAA-0000-0000-0000-000000000001) from x"; trap "" TERM; sleep 300 & echo $! > "$OUT/child"; echo $$ > "$OUT/up"; while :; do sleep 1; done`;
  w.conf([{name: "a", path: a.at, command: script}, {name: "b", path: b.at, command: 'echo ran > "$OUT/b"'}], {locks: [lock, other]});
  const p = w.start({NIGHTLY_GRACE_MS: "1500"});
  await wait(() => w.said("up"), "the suite");
  assert.ok(fs.existsSync(path.join(lock, "pid")));
  fs.writeFileSync(w.idle, "0\n");
  assert.equal(await p.done, 0, p.text);
  for (const f of ["up", "child"]) assert.throws(() => process.kill(+w.said(f), 0), /ESRCH/, f + " is gone");
  assert.ok(!fs.existsSync(lock), "the lock it held is free");
  assert.ok(fs.existsSync(other), "a lock of somebody else is left alone");
  assert.equal(fs.readFileSync(w.sims, "utf8"), "delete AAAAAAAA-0000-0000-0000-000000000001\n", "only the simulator it made");
  nothingLeft(w, a, b);
  assert.equal(w.said("b"), "", "b did not run");
  assert.deepEqual(w.st().last.ran.map(x => [x.name, x.result]), [["a", "stopped"]]);
  const rep = w.pass();
  assert.deepEqual(rep.rows, []);
  assert.match(rep.note, /: 1 not finished, 1 not run; stopped because somebody used the Mac$/);
  // a went first and was cut short: that was its turn, so b goes first the next night
  const c = configCheck(JSON.parse(fs.readFileSync(path.join(w.state, "nightly-suites.json"), "utf8")));
  assert.deepEqual(inOrder(c.repos, w.st()).map(r => r.name), ["b", "a"]);
});

test("it waits while the Mac is in use or on battery, then runs; the power going away stops it; so does the switch", async t => {
  const w = world(t), a = w.repo("a");
  w.conf([{name: "a", path: a.at, command: 'echo up >> "$OUT/up"; exec sleep 300'}]);
  fs.writeFileSync(path.join(w.state, "watchers.json"), JSON.stringify({own: [{id: "own-x", on: true}]}));
  fs.writeFileSync(w.idle, "60\n"); fs.rmSync(w.power);
  let p = w.start({NIGHTLY_WATCHER: "own-x"});
  await wait(() => /waiting: the Mac is not on power/.test(p.text), "the power rule");
  fs.writeFileSync(w.power, "");
  await wait(() => /waiting: the Mac was used less than 30 minutes ago/.test(p.text), "the idle rule");
  assert.equal(w.said("up"), "");
  fs.writeFileSync(w.idle, "999999\n");
  await wait(() => w.said("up"), "the suite");
  fs.rmSync(w.power);
  assert.equal(await p.done, 0);
  assert.equal(w.st().last.ended, "the Mac went off power");
  fs.writeFileSync(w.power, "");
  p = w.start({NIGHTLY_WATCHER: "own-x"});
  await wait(() => w.said("up") === "up\nup\n", "the second suite");
  fs.writeFileSync(path.join(w.state, "watchers.json"), JSON.stringify({own: [{id: "own-x", on: false}]}));
  assert.equal(await p.done, 0);
  assert.match(w.st().last.ended, /switched off/);
  nothingLeft(w, a);
  assert.match(switchOff(w.state, "own-y"), /is gone/, "deleted there: off too");
});

test("a suite past its time limit is red and names it; one that finds the test lock taken all along is not red; a failed set-up is", t => {
  const w = world(t), a = w.repo("a");
  w.conf([
    {name: "slow", path: a.at, timeoutMinutes: 0.01, command: "sleep 300"},
    {name: "busy", path: a.at, command: 'echo "gave up waiting for the test lock held by pid 1" >&2; exit 1'},
    {name: "setup", path: a.at, prepare: "echo no network; false", command: 'echo ran > "$OUT/setup"'},
    {name: "gone", path: a.at, branch: "nope", command: "true"},
  ]);
  assert.equal(w.go().status, 1);
  assert.deepEqual(w.st().last.ran.map(x => [x.name, x.result]), [["slow", "red"], ["busy", "waiting"], ["setup", "red"], ["gone", "red"]]);
  assert.equal(w.said("setup"), "");
  const rows = Object.fromEntries(w.pass().rows.map(r => [r.key, r.detail]));
  assert.deepEqual(Object.keys(rows), ["slow", "setup", "gone"]);
  assert.match(rows.slow, /ran longer than its 0\.01 minutes/);
  assert.match(rows.setup, /could not be set up \(echo no network; false\)/);
  assert.match(rows.gone, /has no origin\/nope/);
  nothingLeft(w, a);
});

test("a repo whose copy of sim-silent.sh is stale: the to-do's first line says so", t => {
  const w = world(t), a = w.repo("a");
  w.conf([{name: "a", path: a.at, command: 'echo "check-sim-silent: tools/sim-silent.sh differs from /x/tools/sim-silent.sh"; echo "  fix: cp /x /y"; exit 2'}]);
  w.go();
  assert.match(w.pass().rows[0].detail.split("\n")[0], /is red at [0-9a-f]{9}: stale copy of tools\/sim-silent\.sh, so tests did not run \(exit 2/);
});

test("a run that was killed outright: the next one clears its worktree and its simulator; a simulator that is not silent ends the night", async t => {
  const w = world(t), a = w.repo("a"), b = w.repo("b");
  w.conf([{name: "a", path: a.at, command: 'if [ -f "$OUT/up" ]; then echo "NOT silent"; exit 70; fi; echo "created simulator Mine (AAAAAAAA-0000-0000-0000-000000000001)"; echo $$ > "$OUT/up"; exec sleep 300'}, {name: "b", path: b.at, command: 'echo ran > "$OUT/b"'}]);
  const p = w.start();
  await wait(() => w.said("up"), "the suite");
  process.kill(p.pid, "SIGKILL"); await p.done;
  process.kill(+w.said("up"), "SIGKILL");
  assert.ok(fs.existsSync(path.join(w.dir, "root", "a")));
  const r = w.go("--only", "a");
  assert.match(r.stdout, /the last run ended in the middle of a; clearing/);
  assert.equal(fs.readFileSync(w.sims, "utf8"), "delete AAAAAAAA-0000-0000-0000-000000000001\n");
  assert.equal(w.st().last.ended, "a simulator was not silent");
  assert.match(w.pass().rows[0].detail, /a simulator was not silent \(exit 70\)/);
  nothingLeft(w, a, b);
});

test("--dry-run says what it would run and where, and starts nothing", t => {
  const w = world(t), a = w.repo("a");
  w.conf([{name: "a", path: a.at, prepare: "npm ci", command: 'echo ran > "$OUT/a"', timeoutMinutes: 5}]);
  const r = w.go("--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Right now: it may run\na: would test [0-9a-f]{9} \(main\)\n    in .*root\/a\/a; at most 5 minutes\n    first: npm ci\n    echo ran/);
  assert.equal(w.said("a"), "");
  assert.ok(!fs.existsSync(path.join(w.dir, "root")));
  assert.ok(!fs.existsSync(path.join(w.state, "nightly-suites-state.json")));
});

test("the config: the example passes, mistakes are named; the hours, the last day of the quiet rules", () => {
  const c = configCheck(JSON.parse(fs.readFileSync(path.join(ROOT, "docs/examples/nightly-suites.json"), "utf8")));
  assert.deepEqual(c.repos.map(r => [r.name, r.branch, r.lane, r.timeoutMinutes]), [["web", "main", "small", 60], ["ui-kit", "master", "big", 60], ["ipad-app", "main", "big", 240]]);
  assert.deepEqual(c.repos[2].beside.map(b => b.watch), [true, false]);
  const ok = {name: "a", path: "/x", command: "true"};
  for (const [j, rx] of [[{repos: []}, /1 to 20/], [{repos: [{...ok, command: ""}]}, /a needs a "command"/], [{repos: [{...ok, path: "x"}]}, /absolute/], [{repos: [ok, ok]}, /two repos/], [{repos: [{...ok, cmd: "x"}]}, /unknown key "cmd"/], [{start: "2", repos: [ok]}, /"start"/], [{repos: [{...ok, dir: "../x"}]}, /inside the repo/]]) assert.throws(() => configCheck(j), rx);
  const at = (d, h, m = 0) => new Date(2030, 0, d, h, m), h = {start: "02:00", end: "07:00"}, over = {start: "23:00", end: "05:00"};
  assert.equal(hoursEnd(h, at(5, 1, 59)), null); assert.equal(hoursEnd(h, at(5, 7)), null);
  assert.deepEqual(hoursEnd(h, at(5, 2)), at(5, 7));
  assert.deepEqual(hoursEnd(over, at(5, 23)), at(6, 5)); assert.deepEqual(hoursEnd(over, at(6, 1)), at(6, 5)); assert.equal(hoursEnd(over, at(6, 12)), null);
  assert.ok(quietOn(c, at(31, 2))); assert.equal(quietOn(c, new Date(2030, 1, 1, 2)), null);
});

test("what broke, by name, in every runner's words; the created simulators by full id only", () => {
  assert.deepEqual(whatBroke([
    "Test Case '-[Foo testBar]' passed (0.1 seconds).", "Test Case '-[Foo testBaz]' failed (0.512 seconds).", "  FAILED: testTap(): no button", "✘ Test \"adds\" failed after 0.1 seconds.",
    "ok 1 - fine", "not ok 2 - tests/x.test.mjs", "not ok 3 - later # TODO", "✖ failing tests:", "✖ the widget (1.2ms)", "✖ the widget (1.4ms)", "0 errors", "FAIL: swift test in x"].join("\n")),
  ["Test Case '-[Foo testBaz]' failed", "FAILED: testTap(): no button", "✘ Test \"adds\" failed after 0.1 seconds.", "not ok 2 - tests/x.test.mjs", "✖ the widget", "FAIL: swift test in x"]);
  assert.deepEqual(madeSims("created simulator NR (5) (AAAAAAAA-0000-0000-0000-000000000001) from x\ncreated simulator all (all)\ndeleted simulator x (BBBBBBBB-0000-0000-0000-000000000002)"), ["AAAAAAAA-0000-0000-0000-000000000001"]);
  const c = {repos: [{name: "a"}]};
  assert.equal(report(c, {}).note, "no night has run yet");
  assert.match(report(c, {repos: {}, last: {startedAt: 0, ran: [], notRun: ["a"], ended: "it was 07:00"}}, 1e12).note, /^nothing ran last night; before that, .*1 not run; stopped because it was 07:00$/);
});

// ---------------------------------------------------------------- turns, parts and kept logs
const DAY = 864e5, NIGHT1 = new Date(2030, 0, 5, 2).getTime();
/** Nights on paper: suites {name, takes, limit}, one after another in inOrder's order until the hours are over.
 *  Answers the names that got their turn, a list a night. */
function nights(suites, count, hours = 360) {
  const repos = suites.map(s => ({name: s.name, timeoutMinutes: s.limit ?? 60})), st = {repos: {}}, out = [];
  for (let n = 0; n < count; n++) {
    const at = NIGHT1 + n * DAY; let left = hours; out.push([]);
    for (const r of inOrder(repos, st)) {
      if (left <= 0) break;
      const s = suites.find(x => x.name === r.name), e = st.repos[r.name] ||= {}, takes = Math.min(s.takes, r.timeoutMinutes);
      if (takes > left) { if (left === hours) e.turn = at; break; }
      left -= takes; e.turn = at; e.minutes = takes; out[n].push(r.name);
    }
  }
  return out;
}

test("turns: who got none comes first the next night; of equals the shortest; the state file of before is understood", () => {
  const at = n => NIGHT1 + n * DAY, repos = ["a", "b", "c", "d"].map(name => ({name, timeoutMinutes: 60}));
  const order = r => inOrder(repos, {repos: r}).map(x => x.name).join("");
  assert.equal(order({}), "abcd", "all equal: as listed");
  assert.equal(order({a: {turn: at(0), minutes: 5}, b: {turn: at(0) + 36e5, minutes: 200}, d: {turn: at(0) + 72e5, minutes: 9}}), "cadb", "c never ran; the rest ran in the same night: shortest first");
  assert.equal(order({a: {turn: at(1), minutes: 1}, b: {turn: at(0), minutes: 200}, c: {turn: at(1), minutes: 2}, d: {turn: at(1), minutes: 3}}), "bacd", "an earlier night goes before shortness");
  assert.equal(order({a: {triedAt: at(0), result: "stopped"}, b: {triedAt: at(0), result: "red"}, c: {triedAt: at(0), result: "green"}}), "adbc", "the state file of before");
});

test("one long suite never keeps the others from running for more than two nights, not even one that never gets through", () => {
  for (const long of [{takes: 240, limit: 240}, {takes: 500, limit: 500}]) {
    const suites = [{name: "long", ...long}, ...Array.from({length: 15}, (_, i) => ({name: "s" + i, takes: 10 + i * 3}))];
    const out = nights(suites, 12);
    for (const s of suites.slice(1)) for (let n = 0; n + 2 < 12; n++)
      assert.ok(out.slice(n, n + 3).some(x => x.includes(s.name)), `${s.name} ran in nights ${n + 1} to ${n + 3}: ${JSON.stringify(out)}`);
    if (long.takes === 240) for (let n = 0; n + 2 < 12; n++) assert.ok(out.slice(n, n + 3).some(x => x.includes("long")), "and the long one gets its turn too");
  }
});

test("a night cut short by the clock on the real run: the next night begins with the suites that got no turn", async t => {
  const w = world(t), a = w.repo("a");
  const say = n => ({name: n, path: a.at, command: `echo ${n} >> "$OUT/order"; [ -f "$OUT/all" ] || [ ${n} != b ] || exec sleep 300; exit 1`});
  w.conf(["a", "b", "c", "d"].map(say));
  const p = w.start(); await wait(() => /b/.test(w.said("order")), "b"); fs.writeFileSync(w.idle, "0\n"); await p.done;
  const f = path.join(w.state, "nightly-suites-state.json"), s = w.st();
  assert.ok(s.repos.a.turn && !s.repos.b.turn, "b was cut short and did not go first: that was no turn");
  for (const e of Object.values(s.repos)) if (e.turn) e.turn -= DAY;
  fs.writeFileSync(f, JSON.stringify(s)); fs.writeFileSync(w.idle, "999999\n"); fs.writeFileSync(path.join(w.out, "all"), ""); fs.rmSync(path.join(w.out, "order"));
  w.go();
  assert.equal(w.said("order"), "b\nc\nd\na\n");
});

test("tonight's parts: red ones and changed ones first for at most half the time, then whichever waited longest; green on this code is left out", () => {
  const list = partsList("a 10 T/a.swift\nb 10 T/b.swift\nc 10\nd 10 Core/\n\ne 10\nf 10\n"), g = (at, more) => ({at, key: "old", result: "green", ...more});
  assert.deepEqual(list[0], {name: "a", minutes: 10, files: ["T/a.swift"]});
  const plan = (had, minutes, changed = []) => planParts(list, had, {key: "k", minutes, changed: p => changed.includes(p.name)}).join("");
  assert.equal(plan({}, 1000), "abcdef");
  assert.equal(plan({a: g(5), b: g(4), c: g(3), d: g(2), e: g(1), f: g(6)}, 30), "edc");
  assert.equal(plan({a: g(5), b: g(4), c: g(3), d: g(2), e: g(1), f: g(6)}, 40, ["a", "b", "f"]), "baed", "half the time for the changed ones, the oldest of them first");
  assert.equal(plan({a: g(5), b: g(4, {result: "red"}), c: g(3), d: g(2), e: g(1), f: g(6, {key: "k"})}, 1000), "bedca", "f is green on this code");
  assert.equal(plan({a: g(1, {minutes: 500}), b: g(2)}, 30), "cde", "what never ran waited longest");
  assert.equal(plan(Object.fromEntries("abcdef".split("").map((n, i) => [n, g(i + 1, {minutes: 500})])), 30), "a", "one that never fits still gets its turn");
  assert.throws(() => partsList("a 1\na 2"), /twice: a/); assert.throws(() => partsList("a"), /no part/); assert.throws(() => partsList("\n"), /no part/);
});

const xc = (cls, name, how) => `Test Case '-[UITests.${cls} ${name}]' started.\n` + (how ? `Test Case '-[UITests.${cls} ${name}]' ${how} (30.0 seconds).\n` : "");
test("an XCTest log: what each class came to, a crash, and a log that was cut off", () => {
  const text = xc("A", "testOne", "passed") + xc("A", "testTwo", "failed") + "Test Suite 'A' failed at 2030-01-05.\n" + xc("B", "testCrash") + "Restarting after unexpected exit, crash, or test timeout in B/testCrash(); summary will include totals from previous launches.\n" + xc("B", "testAfter", "passed") + xc("C", "testSkip", "skipped") + xc("C", "testRunning");
  const r = Object.fromEntries(testClasses(text));
  assert.deepEqual(r.A, {done: true, sec: 60, red: ["A/testTwo"]});
  assert.deepEqual(r.B, {done: true, sec: 30, red: ["B/testCrash (crash)"]});
  assert.deepEqual([r.C.done, r.C.red], [false, []], "cut off in the middle: no result, not red");
  assert.deepEqual(testClasses(text + "** TEST FAILED **\n").get("C"), {done: true, sec: 30, red: ["C/testRunning (crash)"]});
});

test("a suite in parts over several nights: cut off by its time limit it is not red, the rest goes on the next night; a red part makes the row, green only when all are; the test logs outlive the worktree", t => {
  const w = world(t), a = w.repo("a");
  a.push("parts.txt", "core 0 Core/\nA 0 A.swift\nB 0 B.swift\nC 0\n", "parts");
  // a pretend xcodebuild: writes its log where every app's test script does; hangs before the class named in $OUT/hang
  a.push("run.sh", `d=App/build/test-results; mkdir -p $d; echo "$NIGHTLY_PARTS" >> "$OUT/ran"
for p in $NIGHTLY_PARTS; do
  [ "$p" = "$(cat "$OUT/hang" 2>/dev/null)" ] && { echo "Test Case '-[UI.$p testX]' started." >> $d/ui-1.log; exec sleep 300; }
  [ $p = core ] && { echo "nightly-part core green 0"; continue; }
  how=passed; grep -q $p "$OUT/red" 2>/dev/null && how=failed
  printf "Test Case '-[UI.%s testX]' started.\\nTest Case '-[UI.%s testX]' $how (0.1 seconds).\\nTest Suite '%s' $how at x\\n" $p $p $p >> $d/ui-1.log
done
! grep -q failed $d/ui-1.log\n`, "runner");
  w.conf([{name: "a", path: a.at, parts: "cat parts.txt", command: "bash run.sh", timeoutMinutes: 0.05}]);
  const file = path.join(w.state, "nightly-suites-state.json"), put = (f, x) => fs.writeFileSync(path.join(w.out, f), x);
  put("hang", "B"); put("red", "A");
  assert.equal(w.go().status, 1);
  let e = w.st().repos.a;
  assert.deepEqual(Object.entries(e.parts).map(([n, p]) => [n, p.result]).sort(), [["A", "red"], ["core", "green"]]);
  let row = w.pass().rows[0].detail;
  assert.match(row, /is red at [0-9a-f]{9}: 1 of its 4 parts is red\.\nIn parts: 1 of 4 parts green, 2 never run, oldest result /);
  assert.match(row, /\nFailing tests \(1\): A\/testX\n/);
  assert.match(fs.readFileSync(path.join(e.red.testLogs, "ui-1.log"), "utf8"), /UI\.A testX\]' failed[\s\S]*UI\.B testX\]' started/, "the log of the run that was cut off");
  assert.ok(row.includes(e.red.testLogs), row);
  nothingLeft(w, a);
  // the next night: the red one first, then those that never ran; core, green on this code, is left out
  put("hang", ""); put("red", "");
  assert.equal(w.go().status, 0);
  assert.deepEqual(w.said("ran").trim().split("\n"), ["core A B C", "A B C"]);
  assert.equal(w.st().repos.a.result, "green"); assert.deepEqual(w.pass().rows, []);
  assert.match(w.pass().note, /; a: 4 of 4 parts green, oldest result \d{4}-\d\d-\d\d at [0-9a-f]{9}$/);
  w.go(); assert.equal(w.said("ran").trim().split("\n").length, 2, "nothing new: skipped");
  // B's file changes and the night ends before B: not green, not red
  a.push("B.swift", "new\n", "b moves"); put("hang", "B");
  const s = w.st(); s.repos.a.parts.B.at += 1e9; fs.writeFileSync(file, JSON.stringify(s));
  w.go();
  assert.match(w.said("ran"), /\nB core A C\n$/, "the changed one first, however late it ran");
  assert.equal(w.st().repos.a.result, "red", "nothing got through in the whole time: that is red");
  put("hang", "C"); w.go();
  assert.equal(w.st().repos.a.result, "green", "C waits, but nothing of its own changed: its older green stands");
  assert.equal(w.st().repos.a.good.key, "", "and it is not skipped the next night");
});

test("a part that ran no test is red; a suite without parts names its failing tests from the log it kept", t => {
  const w = world(t), a = w.repo("a");
  w.conf([{name: "a", path: a.at, parts: "echo Gone 1", command: "true"}, {name: "b", path: a.at, command: `mkdir -p build/test-results; echo "Test Case '-[UI.K testY]' failed (1.0 seconds)." > build/test-results/ui.log; exit 1`}, {name: "c", path: a.at, parts: "false", command: "true"}]);
  w.go();
  const rows = Object.fromEntries(w.pass().rows.map(r => [r.key, r.detail]));
  assert.match(rows.a, /Failing tests \(1\): Gone \(ran no test\)/);
  assert.match(rows.b, /Failing tests \(1\): K\/testY\n/);
  assert.match(rows.c, /could not be set up: "parts" failed/);
});

test("old logs go: by number, age and size, a run's folder with its log; the newest run stays", t => {
  const d = tempDir(t, "nightly-logs-"), now = Date.now(), left = () => fs.readdirSync(d).sort().join(" ");
  const make = (n, day) => { fs.writeFileSync(path.join(d, `${n}@2030-01-0${day}T0200-1.log`), "x".repeat(100)); const k = path.join(d, `${n}@2030-01-0${day}T0200-1.d`); fs.mkdirSync(k); fs.writeFileSync(path.join(k, "ui.log"), "x".repeat(900)); };
  for (const day of [1, 2, 3, 4]) make("a", day);
  make("b", 1); fs.writeFileSync(path.join(d, "notes.txt"), "mine");
  pruneLogs(d, {keep: 3, now}); assert.equal(left(), [2, 3, 4].flatMap(n => [`a@2030-01-0${n}T0200-1.d`, `a@2030-01-0${n}T0200-1.log`]).join(" ") + " b@2030-01-01T0200-1.d b@2030-01-01T0200-1.log notes.txt");
  pruneLogs(d, {bytes: 2500, now}); assert.equal(left(), "a@2030-01-03T0200-1.d a@2030-01-03T0200-1.log a@2030-01-04T0200-1.d a@2030-01-04T0200-1.log notes.txt");
  pruneLogs(d, {now: now + 30 * DAY}); assert.equal(left(), "a@2030-01-04T0200-1.d a@2030-01-04T0200-1.log notes.txt");
});

test("part results from the output and the logs: only tonight's parts, only finished ones, the failing tests of the part's own log", t => {
  const d = tempDir(t, "nightly-parts-"), f = (n, x) => { fs.writeFileSync(path.join(d, n), x); return path.join(d, n); };
  const kept = [f("unit-1.log", xc("Model", "testAdd", "failed")), f("ui-1.log", xc("A", "testX", "passed") + xc("B", "testX", "passed") + xc("C", "testX"))];
  assert.deepEqual(partResults(["unit", "A", "C"], "nightly-part unit red 19.2 unit-1.log\nnightly-part other green 1\n", kept),
    {A: {result: "green", minutes: 0.5, tests: []}, unit: {result: "red", minutes: 19.2, tests: ["Model/testAdd"]}});
});
