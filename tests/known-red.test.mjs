// tests/known-red.test.mjs: a run is green with a failed test only when main's last finished run failed the same test
// (tools/known-red.mjs, to-do #3272); every other failure stays red. No real GitHub: gh is a function here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {decide, mainFailures, readFailed, REMIND_MS} from "../tools/known-red.mjs";
import {tempDir} from "./helpers/temp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.parse("2026-01-10T12:00:00Z"), HOUR = 3600e3, ago = ms => new Date(NOW - ms).toISOString();
const A = {name: "a", file: "tests/a.test.mjs"}, B = {name: "b", file: "tests/b.test.mjs"};
const run = o => decide({status: 1, failed: [A], complete: true, before: [{...A, since: ago(HOUR)}], main: false, now: NOW, ...o});

test("green only when every failed test failed on main too", () => {
  assert.deepEqual([run({}).exit, run({}).known, run({}).fresh], [0, [A], []]);
  assert.equal(run({failed: [A, B]}).exit, 1, "one new failure: red");
  assert.deepEqual(run({failed: [A, B]}).fresh, [B]);
  assert.equal(run({failed: [{...A, file: "tests/b.test.mjs"}]}).exit, 1, "the same name in another file is another test");
  assert.equal(run({before: []}).exit, 1, "main was clean");
  assert.equal(run({before: null}).exit, 1, "main's run could not be read");
});

test("a crash, an early end or a suite that could not start is never a known fault", () => {
  const F = {name: "tests/a.test.mjs", file: "tests/a.test.mjs"};
  assert.equal(run({failed: [F], before: [{...F, since: ago(HOUR)}]}).exit, 1, "a file that crashed");
  assert.equal(run({complete: false}).exit, 1, "the reporter never reached the end");
  assert.equal(run({status: 75}).exit, 75, "the suite lock");
  assert.equal(run({failed: []}).exit, 1, "red with no failed test named");
  assert.equal(run({status: 0, failed: [], before: []}).exit, 0);
});

test("main keeps the time it last went red, is red again after a day, and a pull request is not", () => {
  const since = ago(HOUR), old = [{...A, since: ago(REMIND_MS)}];
  assert.deepEqual([run({main: true}).exit, run({main: true}).out], [0, [{...A, since}]]);
  assert.deepEqual([run({main: true, before: old}).exit, run({main: true, before: old}).out], [1, [{...A, since: ago(0)}]], "red once, and the day starts again");
  assert.equal(run({before: old}).exit, 0);
});

test("main's failures come from its last finished run, all shards, never from this run or a cancelled one", t => {
  const dir = tempDir(t, "known-red-"), calls = [];
  const runs = [{databaseId: 9, conclusion: "failure"}, {databaseId: 8, conclusion: "cancelled"}, {databaseId: 7, conclusion: ""}, {databaseId: 6, conclusion: "success"}, {databaseId: 5, conclusion: "failure"}];
  const gh = a => {
    calls.push(a);
    if (a[1] === "list") return {ok: true, out: JSON.stringify(runs)};
    for (const [d, l] of [["red-tests-1", []], ["known-red-2", [A]], ["red-tests-3", [B]]]) { fs.mkdirSync(path.join(dir, d)); fs.writeFileSync(path.join(dir, d, "red-tests.json"), JSON.stringify(l)); }
    return {ok: true, out: ""};
  };
  assert.deepEqual(mainFailures({gh, repo: "o/r", runId: "9", dir}).map(x => x.name).sort(), ["a", "b"]);
  assert.equal(calls[1][2], "6");
  assert.equal(mainFailures({gh: () => ({ok: false, out: ""}), repo: "o/r", runId: "9", dir}), null);
});

test("the reporter names each failed test once with its file, leaves a passed, skipped or to-do test out, and says when it ended", t => {
  const dir = tempDir(t, "known-red-"), f = path.join(dir, "x.test.mjs"), out = path.join(dir, "failed.ndjson");
  fs.writeFileSync(f, `import test from "node:test";
test("ok", () => {}); test("bad", () => { throw new Error("no"); });
test("outer", async t => { await t.test("inner", () => { throw new Error("no"); }); });
test("later", {todo: true}, () => { throw new Error("no"); }); test("off", {skip: true}, () => {});
`);
  const env = {...process.env}; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-reporter-destination=stdout", "--test-reporter=./tools/known-red.mjs", "--test-reporter-destination=" + out, path.join(dir, "*.test.mjs")], {cwd: ROOT, env, encoding: "utf8"});
  assert.equal(r.status, 1, r.stderr);
  const got = readFailed(fs.readFileSync(out, "utf8"));
  assert.equal(got.complete, true);
  assert.deepEqual(got.failed.map(x => [x.name, path.basename(x.file)]), [["bad", "x.test.mjs"], ["outer", "x.test.mjs"]]);
  // the second half, as the workflow calls it, with no gh to ask: red stays red, green stays green
  const cli = status => spawnSync(process.execPath, ["tools/known-red.mjs", "--status", String(status), "--failed", out, "--out", path.join(dir, "red-tests.json")], {cwd: ROOT, env: {PATH: "/nonexistent", RUNNER_TEMP: dir}, encoding: "utf8"});
  assert.equal(cli(1).status, 1);
  assert.match(cli(1).stdout, /::error title=Failed test::.*x\.test\.mjs > bad/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "red-tests.json"), "utf8")).map(x => x.name), ["bad", "outer"]);
  assert.equal(cli(0).status, 0);
});

test("the workflow: every shard goes through it, only a push to main leaves its failures, and the token is read-only", () => {
  const job = fs.readFileSync(path.join(ROOT, ".github/workflows/test.yml"), "utf8").split("\n  test:\n")[1].split(/\n  [a-z-]+:\n/)[0];
  assert.match(job, /permissions: \{ contents: read, actions: read \}/);
  assert.match(job, /--test-reporter=\.\/tools\/known-red\.mjs --test-reporter-destination="\$RUNNER_TEMP\/failed\.ndjson" \|\| status=\$\?\n\s+node tools\/known-red\.mjs --status "\$status"/);
  assert.match(job, /github\.event_name == 'push'[^\n]*\n\s+uses: actions\/upload-artifact@v4/);
  assert.doesNotMatch(job, /continue-on-error/);
});
