#!/usr/bin/env node
// tools/ci-watch.mjs with a fake gh and a fake bridge CLI (node scripts that log their calls), plus the bridge's
// --todo-append action it uses (bridge/todos.mjs). No real gh, bridge or launch agent is touched.
//   node --test tests/ci-watch.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {makeWatcher, emptyState, errorLines, readConfig, loadState} from "../tools/ci-watch.mjs";
import {todosAdd, todosAct, TODO_DETAIL_MAX} from "../bridge/todos.mjs";

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools");
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "ci-watch-test-")); t.after(() => fs.rmSync(d, {recursive: true, force: true})); return d; };
const T0 = Date.parse("2026-01-10T12:00:00Z");
const iso = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const FAKE_TOKEN = "ghp_" + "A".repeat(36);

// world: {runs: {"o/r": [run]}, jobs: {id: [job]}, logs: {id: text}, repos: {owner: ["o/r"]}, fail: ["o/r"]}
function rig(t, world = {}, {appendFails = false, open = ""} = {}) {
  const root = tmp(t), worldF = path.join(root, "world.json"), ghLog = path.join(root, "gh.log"), cliLog = path.join(root, "cli.log");
  const openF = path.join(root, "open.txt"), nF = path.join(root, "n.txt");
  const setWorld = w => fs.writeFileSync(worldF, JSON.stringify({runs: {}, jobs: {}, logs: {}, repos: {}, fail: [], ...w}));
  setWorld(world); fs.writeFileSync(openF, open); fs.writeFileSync(nF, "40");
  const gh = path.join(root, "gh.mjs");
  fs.writeFileSync(gh, `import fs from "node:fs";
const a = process.argv.slice(2), w = JSON.parse(fs.readFileSync(${JSON.stringify(worldF)}, "utf8"));
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(a) + "\\n");
const R = a[a.indexOf("-R") + 1];
if (a[0] === "repo" && a[1] === "list") { console.log(JSON.stringify((w.repos[a[2]] || []).map(n => ({nameWithOwner: n})))); process.exit(0); }
if (w.fail.includes(R)) { console.error("HTTP 502"); process.exit(1); }
if (a[0] === "run" && a[1] === "list") { console.log(JSON.stringify(w.runs[R] || [])); process.exit(0); }
if (a[0] === "run" && a[1] === "view" && a.includes("--log-failed")) { process.stdout.write(w.logs[a[2]] || ""); process.exit(0); }
if (a[0] === "run" && a[1] === "view") { console.log(JSON.stringify({jobs: w.jobs[a[2]] || []})); process.exit(0); }
if (a[0] === "pr" && a[1] === "list") { console.log(JSON.stringify([{number: 7, url: "https://github.com/" + R + "/pull/7"}])); process.exit(0); }
console.error("fake gh: unknown " + a.join(" ")); process.exit(1);
`);
  const cli = path.join(root, "bridge.mjs");
  fs.writeFileSync(cli, `import fs from "node:fs";
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(cliLog)}, JSON.stringify(a) + "\\n");
if (a[0] === "--todo-list") { process.stdout.write(fs.readFileSync(${JSON.stringify(openF)}, "utf8")); process.exit(0); }
if (a[0] === "--todo-append") { if (${appendFails}) { console.error("action is done, undo"); process.exit(1); } console.log("ok"); process.exit(0); }
if (a[0] === "--todo-add") { const n = +fs.readFileSync(${JSON.stringify(nF)}, "utf8") + 1; fs.writeFileSync(${JSON.stringify(nF)}, String(n)); console.log("to-do #" + n + " added: " + a[1]); process.exit(0); }
process.exit(1);
`);
  const lines = f => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []);
  const warns = [];
  const liveFile = path.join(root, "live-repos.json");
  const w = makeWatcher({gh: ["node", gh], bridge: ["node", cli], log: () => {}, warn: m => warns.push(m), liveFile});
  return {root, w, gh, cli, liveFile, setWorld, warns, ghCalls: () => lines(ghLog), cliCalls: () => lines(cliLog), setOpen: s => fs.writeFileSync(openF, s)};
}
const runOf = (id, o = {}) => ({databaseId: id, attempt: 1, status: "completed", conclusion: "failure", workflowName: "tests", headBranch: "feature-x", headSha: "abcdef1234567", event: "pull_request", url: "https://github.com/o/r/actions/runs/" + id, updatedAt: iso(T0 + 60000), displayTitle: "Add the thing", ...o});
const LOG = [
  "test\tRun tests\t2026-01-10T12:00:01.0000000Z ##[group]Run npm test",
  "test\tRun tests\t2026-01-10T12:00:02.0000000Z ok 1 - passes",
  "test\tRun tests\t2026-01-10T12:00:03.0000000Z not ok 2 - parses the header",
  "test\tRun tests\t2026-01-10T12:00:03.1000000Z   AssertionError: expected 1 to equal 2 token=" + FAKE_TOKEN,
  "test\tRun tests\t2026-01-10T12:00:04.0000000Z ##[error]Process completed with exit code 1.",
].join("\n");
const JOBS = [{name: "test", conclusion: "failure", steps: [{name: "Run tests", conclusion: "failure"}]}, {name: "lint", conclusion: "success", steps: [{name: "x"}]}];
const CFG = {owners: [], repos: ["o/r"], exclude: []};
const started = () => { const s = emptyState(); s.repos["o/r"] = {since: T0}; return s; };

test("a new failure: ONE for-claude to-do naming repo, workflow, branch and PR, the failed job, the first errors and the link; tokens masked", t => {
  const r = rig(t, {runs: {"o/r": [runOf(101)]}, jobs: {101: JOBS}, logs: {101: LOG}});
  const s = started();
  const res = r.w.pass(CFG, s, {now: T0 + 120000});
  assert.equal(res.ok, true, r.warns.join("\n"));
  const calls = r.cliCalls();
  assert.equal(calls.length, 1);
  const [cmd, title, ...rest] = calls[0];
  assert.equal(cmd, "--todo-add");
  assert.equal(title, "CI failed: o/r tests on feature-x (PR #7)");
  assert.equal(rest[rest.indexOf("--kind") + 1], "for-claude");
  const detail = rest[rest.indexOf("--detail") + 1];
  assert.match(detail, /o\/r: workflow "tests" failure on branch feature-x \(PR #7\), commit abcdef12/);
  assert.match(detail, /Failed jobs: test\n/);
  assert.match(detail, /not ok 2 - parses the header\n.*AssertionError: expected 1 to equal 2/);
  assert.match(detail, /Process completed with exit code 1/);
  assert.doesNotMatch(detail, /ok 1 - passes|##\[group\]/, "only the error lines");
  assert.doesNotMatch(detail, /ghp_A/, "a token-shaped string never reaches the bridge");
  assert.match(detail, /Run: https:\/\/github\.com\/o\/r\/actions\/runs\/101/);
  assert.deepEqual(s.rows["o/r|tests|feature-x"].todo, 41);
  assert.deepEqual(res.filed, ["o/r tests feature-x 101: filed #41"]);
  assert.equal(r.ghCalls().filter(a => a[0] === "run" && a[1] === "list").length, 1, "one run list per repo per pass");
});

test("a duplicate: the same run on the next pass files nothing", t => {
  const r = rig(t, {runs: {"o/r": [runOf(101)]}, jobs: {101: JOBS}, logs: {101: LOG}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 120000});
  r.w.pass(CFG, s, {now: T0 + 420000});
  assert.equal(r.cliCalls().length, 1);
});

test("cancelled, green, still running, older than the last check, and runner-shortage runs are ignored", t => {
  const runs = [
    runOf(201, {conclusion: "cancelled"}), runOf(202, {conclusion: "success"}), runOf(203, {status: "in_progress", conclusion: ""}),
    runOf(204, {updatedAt: iso(T0 - 60000)}), runOf(205, {conclusion: "timed_out"}), runOf(206, {conclusion: "skipped"}),
    runOf(207, {workflowName: "other"}),
  ];
  const r = rig(t, {runs: {"o/r": runs}, jobs: {205: [{name: "build", conclusion: "timed_out", steps: []}], 207: [{name: "a", conclusion: "success", steps: [{}]}, {name: "install", conclusion: "cancelled", steps: []}]}});
  const s = started();
  const res = r.w.pass(CFG, s, {now: T0 + 120000});
  assert.deepEqual(r.cliCalls(), []);
  assert.deepEqual(res.skipped, ["o/r tests feature-x 205: no runner ran its failed jobs", "o/r other feature-x 207: only cancelled jobs (no runner, or stopped)"]);
  assert.ok(s.seen["205/1"], "a skipped run is not looked at again");
});

test("a branch the live merger tracks is skipped (its own row comes from live-merge)", t => {
  const r = rig(t, {runs: {"O/R": [runOf(301, {headBranch: "merger-branch"}), runOf(302, {headBranch: "other"})]}, jobs: {301: JOBS, 302: JOBS}, logs: {}});
  const repo = path.join(r.root, "repo");
  spawnSync("git", ["init", "-q", repo]);
  spawnSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:O/R.git"]);
  fs.mkdirSync(path.join(repo, ".git", "live"), {recursive: true});
  fs.writeFileSync(path.join(repo, ".git", "live", "passed.json"), JSON.stringify({branches: {"merger-branch": {sha: "abc", at: "2026-01-10T11:00:00Z"}}}));
  fs.writeFileSync(r.liveFile, JSON.stringify({repos: {[repo]: {at: "2026-01-10T11:00:00Z"}}}));
  const s = emptyState(); s.repos["O/R"] = {since: T0};
  const res = r.w.pass({owners: [], repos: ["O/R"], exclude: []}, s, {now: T0 + 120000});
  assert.deepEqual(res.skipped, ["O/R tests merger-branch 301: the live merger tracks this branch"]);
  assert.deepEqual(r.cliCalls().map(c => c[1]), ["CI failed: O/R tests on other (PR #7)"]);
});

test("the same workflow + branch failing again is appended to the open row, not a new row", t => {
  const r = rig(t, {runs: {"o/r": [runOf(401)]}, jobs: {401: JOBS, 402: JOBS}, logs: {401: LOG, 402: LOG}});
  const s = started();
  r.w.pass(CFG, s, {now: T0 + 120000});
  r.setWorld({runs: {"o/r": [runOf(402, {updatedAt: iso(T0 + 300000), headSha: "fedcba987"}), runOf(401)]}, jobs: {401: JOBS, 402: JOBS}, logs: {402: LOG}});
  const res = r.w.pass(CFG, s, {now: T0 + 420000});
  const calls = r.cliCalls();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].slice(0, 2), ["--todo-append", "41"]);
  assert.match(calls[1][2], /^Again .*failure, commit fedcba98, jobs: test\n[\s\S]*Run: https:\/\/github\.com\/o\/r\/actions\/runs\/402$/);
  assert.deepEqual(res.filed, ["o/r tests feature-x 402: appended to #41"]);
  assert.deepEqual(s.rows["o/r|tests|feature-x"].runs, [401, 402]);
});

test("a repeat whose row was closed gets a new row; an older bridge without append keeps an open row as it is", t => {
  const world = {runs: {"o/r": [runOf(501)]}, jobs: {501: JOBS, 502: JOBS}, logs: {}};
  const second = {runs: {"o/r": [runOf(502, {updatedAt: iso(T0 + 300000)})]}, jobs: {501: JOBS, 502: JOBS}, logs: {}};
  { // closed: append refused, not in --todo-list → a new row
    const r = rig(t, world, {appendFails: true, open: "#12 [for you] something else\n"});
    const s = started();
    r.w.pass(CFG, s, {now: T0 + 120000});
    r.setWorld(second);
    r.w.pass(CFG, s, {now: T0 + 420000});
    assert.deepEqual(r.cliCalls().map(c => c[0]), ["--todo-add", "--todo-append", "--todo-list", "--todo-add"]);
    assert.equal(s.rows["o/r|tests|feature-x"].todo, 42);
  }
  { // still open on a bridge that cannot append: no second row
    const r = rig(t, world, {appendFails: true, open: "#41 [for Claude] CI failed: o/r tests on feature-x (PR #7)\n"});
    const s = started();
    r.w.pass(CFG, s, {now: T0 + 120000});
    r.setWorld(second);
    const res = r.w.pass(CFG, s, {now: T0 + 420000});
    assert.deepEqual(r.cliCalls().map(c => c[0]), ["--todo-add", "--todo-append", "--todo-list"]);
    assert.match(res.filed[0], /#41 is open; this bridge cannot append/);
  }
});

test("a repo seen for the first time starts now; a gh error keeps its last check and backs off", t => {
  const r = rig(t, {runs: {"o/r": [runOf(601)]}, jobs: {601: JOBS}, repos: {someone: ["o/r", "o/gone"]}, fail: ["o/gone"]});
  const s = emptyState();
  const cfg = {owners: ["someone"], repos: [], exclude: []};
  r.w.pass(cfg, s, {now: T0 + 120000});
  assert.deepEqual(r.cliCalls(), [], "the first pass only notes where to start");
  assert.equal(s.repos["o/r"].since, T0 + 120000);
  const res = r.w.pass(cfg, s, {now: T0 + 420000});
  assert.equal(res.ok, false);
  assert.equal(s.repos["o/gone"].since, T0 + 120000, "kept: nothing lost");
  assert.equal(s.repos["o/gone"].until, T0 + 420000 + 5 * 60000);
  assert.match(r.warns.join("\n"), /o\/gone: HTTP 502; next try in 5 min/);
  const before = r.ghCalls().length;
  r.w.pass(cfg, s, {now: T0 + 480000});
  assert.equal(r.ghCalls().filter((a, i) => i >= before && a.includes("o/gone")).length, 0, "backing off");
  assert.equal(r.ghCalls().filter(a => a[0] === "repo").length, 1, "the owner's repo list is cached for an hour");
});

test("--repo --since replays one past failure through the CLI, with the config and state files", t => {
  const r = rig(t, {runs: {"o/r": [runOf(701, {updatedAt: "2026-01-10T12:01:00Z"}), runOf(700, {updatedAt: "2026-01-10T11:00:00Z"})]}, jobs: {701: JOBS}, logs: {701: LOG}});
  const cfgF = path.join(r.root, "cfg.json"), stF = path.join(r.root, "state.json");
  fs.writeFileSync(cfgF, JSON.stringify({owners: [], repos: ["o/r"]}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BRIDGE_") && !k.startsWith("CI_WATCH") && k !== "NODE_TEST_CONTEXT"));
  const go = (...a) => spawnSync(process.execPath, [path.join(TOOLS, "ci-watch.mjs"), "--once", "--config", cfgF, "--state-file", stF, "--gh", "node " + r.gh, "--bridge", "node " + r.cli, ...a], {encoding: "utf8", env: {...env, LIVE_REPOS_FILE: r.liveFile}});
  const p = go("--repo", "o/r", "--since", "2026-01-10T12:00:00Z");
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /ci-watch: o\/r tests feature-x 701: filed #41/);
  assert.equal(r.cliCalls().length, 1, "exactly one row: the run before --since is not reported");
  const st = loadState(stF);
  assert.ok(st.seen["701/1"]);
  const p2 = go();
  assert.equal(p2.status, 0, p2.stderr);
  assert.equal(r.cliCalls().filter(c => c[0] !== "--service-beat").length, 1, "a normal pass after it reports nothing old");
  // a full pass ends with one beat for the board's Watchers line (bridge/watchers.mjs); the --repo replay sent none
  assert.deepEqual(r.cliCalls().filter(c => c[0] === "--service-beat"), [["--service-beat", "ci-watch", "--label", "CI failures", "--every", "300"]]);
  assert.equal(fs.statSync(stF).mode & 0o777, 0o600);
});

test("a pass that cannot read a repo ends with a failing beat naming it (the Watchers line shows it as an error)", t => {
  const r = rig(t, {fail: ["o/r"]});
  const cfgF = path.join(r.root, "cfg.json"), stF = path.join(r.root, "state.json");
  fs.writeFileSync(cfgF, JSON.stringify({owners: [], repos: ["o/r"]}));
  fs.writeFileSync(stF, JSON.stringify({repos: {"o/r": {since: T0}}, seen: {}, rows: {}, lists: {}}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BRIDGE_") && !k.startsWith("CI_WATCH") && k !== "NODE_TEST_CONTEXT"));
  const p = spawnSync(process.execPath, [path.join(TOOLS, "ci-watch.mjs"), "--once", "--config", cfgF, "--state-file", stF, "--gh", "node " + r.gh, "--bridge", "node " + r.cli], {encoding: "utf8", env: {...env, LIVE_REPOS_FILE: r.liveFile}});
  assert.equal(p.status, 1);
  assert.deepEqual(r.cliCalls(), [["--service-beat", "ci-watch", "--label", "CI failures", "--every", "300", "--error=o/r: HTTP 502; next try in 5 min"]]);
});

test("readConfig checks owners and repos; errorLines falls back to the log's last lines", t => {
  const d = tmp(t), f = path.join(d, "c.json");
  fs.writeFileSync(f, JSON.stringify({owners: ["a", "a"], repos: ["a/b"]}));
  assert.deepEqual(readConfig(f), {owners: ["a"], repos: ["a/b"], exclude: []});
  fs.writeFileSync(f, JSON.stringify({owners: ["a/b"]}));
  assert.throws(() => readConfig(f), /owners is a list of GitHub owners/);
  assert.deepEqual(errorLines("j\ts\t2026-01-01T00:00:00Z one\nj\ts\t2026-01-01T00:00:00Z two"), ["one", "two"]);
});

test("--todo-append (bridge store): adds to an open plain row; refuses done, why/steps and source rows; a long detail keeps its start and newest end", () => {
  const box = {last: 0, next: 0, todos: []};
  const t = todosAdd(box, {title: "CI failed", kind: "for-claude", detail: "first run"}, 1);
  const r = todosAct(box, t.id, "append", 2, {text: "Again: second run\n"});
  assert.equal(r.changed, true);
  assert.equal(t.detail, "first run\n\nAgain: second run");
  assert.throws(() => todosAct(box, t.id, "append", 2, {text: "  "}), /append needs the text/);
  for (let i = 0; i < 12; i++) todosAct(box, t.id, "append", 3, {text: "run " + i + " " + "x".repeat(1500)});
  assert.ok(Buffer.byteLength(t.detail) <= TODO_DETAIL_MAX + 8);
  assert.match(t.detail, /^first run\n/);
  assert.match(t.detail, /run 11 x+$/);
  const p = todosAdd(box, {title: "Parts", kind: "for-claude", why: "w", steps: ["a"]}, 1);
  assert.throws(() => todosAct(box, p.id, "append", 2, {text: "x"}), /has why \/ steps/);
  todosAct(box, t.id, "done", 4);
  assert.throws(() => todosAct(box, t.id, "append", 5, {text: "x"}), /is done/);
});

test("install-ci-watch.sh --print: a 5-minute, niced, Standard launch agent that runs the checkout's script or its copy", t => {
  const d = tmp(t), home = path.join(d, "home");
  fs.mkdirSync(home);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BRIDGE_") && k !== "CLAUDE_CONFIG_DIR" && k !== "NR_HOOK_STATE" && k !== "NODE_TEST_CONTEXT"));
  const p = spawnSync("bash", [path.join(TOOLS, "install-ci-watch.sh"), "--print", "--checkout", path.join(TOOLS, "..")], {encoding: "utf8", env: {...env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude-x"), BRIDGE_PORT: "9999", NR_HOOK_STATE: path.join(home, "state")}});
  assert.equal(p.status, 0, p.stderr);
  const x = p.stdout;
  assert.match(x, /<key>Label<\/key><string>com\.nrchat\.ci-watch\.x<\/string>/);
  assert.match(x, /<key>StartInterval<\/key><integer>300<\/integer>/);
  assert.match(x, /<key>Nice<\/key><integer>15<\/integer>/);
  assert.match(x, /<key>ProcessType<\/key><string>Standard<\/string>/);
  assert.match(x, /tools\/ci-watch\.mjs<\/string>/);
  assert.match(x, /Application Support\/com\.nrchat\.ci-watch\.x\/ci-watch\.mjs<\/string>/);
  assert.match(x, /Library\/Logs\/com\.nrchat\.ci-watch\.x\.log/);
  assert.match(x, /<key>BRIDGE_PORT<\/key><string>9999<\/string>/);
  assert.doesNotMatch(x, /BRIDGE_TOKEN/);
});
