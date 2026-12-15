// tests/dev-loops-e2e.test.mjs: both loops end to end with fake agents (to-do #535). A throwaway repo with one check; the
// test plays the worker running claude/skills/build-loop then claude/skills/review-loop, calling tools/loop-ledger.mjs
// the way the skills say to (its CLI, never the JSON). The "builder" edits and commits; the "checker" returns the JSON the
// rh-verifier agent defines, which the worker records. No AI, no network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {gitRepo} from "./helpers/git-repo.mjs";

const CLI = new URL("../tools/loop-ledger.mjs", import.meta.url).pathname;
const LIGHT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "rh-e2e-light-"));

function ledger(repo, kind) {
  return (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args, "--repo", repo, ...(kind ? ["--kind", kind] : []), "--coordinator", "/nonexistent/c.md"], {encoding: "utf8", env: {...process.env, LIGHT_DIR}});
    return {code: r.status, out: r.stdout.trim(), err: r.stderr.trim()};
  };
}
const ok = r => { assert.equal(r.code, 0, r.err || r.out); return r.out; };
const recordAll = (L, what, list) => list.map(o => L("record", what, "--json", JSON.stringify(o)));

test("build-loop then review-loop on one branch, with fake builder and checker agents, ends with the gate passing at HEAD", t => {
  const r = gitRepo(t, {
    ".roundhouse.json": JSON.stringify({base: "main", checks: [{name: "unit", command: "node test.js"}]}),
    "math.js": "export const add = (a, b) => a + b;\n",
    "test.js": "import {add} from './math.js';\nif (add(2, 3) !== 5) process.exit(1);\nconsole.log('ok');\n",
    "package.json": JSON.stringify({type: "module"}),
  });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rh-e2e-"));
  t.after(() => fs.rmSync(scratch, {recursive: true, force: true}));
  const task = path.join(scratch, "task.md");
  fs.writeFileSync(task, "Add mul(a, b) to math.js, with a test.\n");

  // ---- build-loop ----
  const B = ledger(r.dir, "build");
  ok(B("init", "--task", task));                                                     // 1. quote the task
  recordAll(B, "criterion", [{text: "math.js exports mul(a, b) returning a*b", judged_by: "check:unit"},
                             {text: "test.js covers mul", judged_by: "diff"}]).forEach(ok); // 2. draft
  ok(B("record", "checker-start", "--json", '{"task":"criteria"}'));                  // 3. checker: no comments
  ok(B("record", "checker-end"));
  ok(B("record", "freeze"));
  ok(B("check", "--all", "--baseline"));                                              // 4. baseline passes

  // round 1: the builder gets mul wrong
  r.commit("round 1: mul", {"math.js": "export const add = (a, b) => a + b;\nexport const mul = (a, b) => a + b;\n",
    "test.js": "import {add, mul} from './math.js';\nif (add(2, 3) !== 5 || mul(2, 3) !== 6) process.exit(1);\nconsole.log('ok');\n"});
  ok(B("record", "round"));
  assert.equal(B("check", "--all").code, 1, "the check fails this round");
  const v1 = B("record", "verdict", "--json", JSON.stringify({id: "C1", status: "met", evidence: "looks right"}));
  assert.equal(v1.code, 1, "a met verdict without a passing check is refused");
  recordAll(B, "verdict", [{id: "C1", status: "not-met", evidence: "unit exit 1"}, {id: "C2", status: "met", evidence: "test.js:2"}]).forEach(ok);
  assert.equal(JSON.parse(ok(B("report"))).status, "in-progress");

  // round 2: a fresh builder repairs C1
  r.commit("round 2: fix mul (C1)", {"math.js": "export const add = (a, b) => a + b;\nexport const mul = (a, b) => a * b;\n"});
  ok(B("record", "round"));
  ok(B("check", "--all"));
  ok(B("record", "verdict", "--json", JSON.stringify({id: "C1", status: "met", evidence: "unit exit 0"})));
  ok(B("record", "checker-start", "--json", '{"task":"final"}'));                     // 6. final pass, nothing reopened
  ok(B("record", "checker-end"));
  ok(B("record", "final"));
  ok(B("gate"));
  const buildReport = JSON.parse(ok(B("report")));
  assert.equal(buildReport.status, "done");
  assert.match(buildReport.proof, /^criteria 2\/2 met; checks at \w{8}: unit exit 0/);

  // ---- review-loop ----
  const R = ledger(r.dir, "review");
  const status = JSON.parse(ok(B("status")));
  ok(R("init", "--task", status.task));
  ok(R("check", "--all"));
  ok(R("record", "checker-start", "--json", '{"task":"find"}'));
  const candidates = [
    {title: "mul ignores non-numbers", file: "math.js", scenario: "mul('2', 3) returns 6 by coercion where a caller expects a type error", severity: "major", confidence: "high", axis: "intent", found_by: "rh-verifier"},
    {title: "no test for negative numbers", file: "test.js", line: 2, scenario: "mul(-2, 3) is never exercised, so a sign bug would pass the suite", severity: "major", confidence: "high", axis: "standards", found_by: "rh-verifier"},
    {title: "name could be multiply", file: "math.js", line: 2, scenario: "a reader looking for multiply would not find mul by name", severity: "minor", confidence: "medium", axis: "standards", found_by: "rh-verifier"},
  ];
  const first = recordAll(R, "finding", candidates);
  assert.equal(first[0].code, 1, "a candidate with no line is refused");
  assert.match(first[0].err, /needs file and line/);
  ok(R("record", "finding", "--json", JSON.stringify({...candidates[0], line: 2})));  // sent back once, now with a line
  ok(R("record", "checker-end"));

  ok(R("record", "checker-start", "--json", '{"task":"triage"}'));                    // 3. a second checker triages
  const down = R("record", "triage", "--json", JSON.stringify({id: "F1", class: "note", confidence: "high", refutable: false, kind: "flaw"}));
  assert.equal(down.code, 1, "a downgrade without a mitigation is refused");
  recordAll(R, "triage", [
    {id: "F1", class: "dismissed", confidence: "high", refutable: false, kind: "flaw", refuted: "the task asks for numbers only; math.js:1 add has the same contract"},
    {id: "F2", class: "blocking", confidence: "high", refutable: false, kind: "flaw"},
    {id: "F3", class: "dismissed", confidence: "medium", refutable: false, kind: "preference"},
  ]).forEach(ok);
  ok(R("record", "checker-end"));
  assert.equal(R("gate").code, 1, "a blocking finding is open");

  // 5. fix round: the builder adds the test, shows it failing on the old head, commits once
  const oldHead = r.head(), failLog = path.join(scratch, "fails-before.log");
  fs.writeFileSync(failLog, "mul(-2, 3) !== -6 on a version with a sign bug: exit 1\n");
  const fix = r.commit("F2: test negative numbers", {"test.js": "import {add, mul} from './math.js';\nif (add(2, 3) !== 5 || mul(2, 3) !== 6 || mul(-2, 3) !== -6) process.exit(1);\nconsole.log('ok');\n"});
  assert.notEqual(fix, oldHead);
  ok(R("record", "response", "--json", JSON.stringify({id: "F2", action: "fixed", commit: fix, fails_before: failLog})));
  ok(R("record", "round"));
  ok(R("check", "--all"));
  ok(R("record", "checker-start", "--json", '{"task":"rule"}'));
  ok(R("record", "ruling", "--json", JSON.stringify({id: "F2", outcome: "resolved", reason: "test.js:2 covers it"})));
  ok(R("record", "checker-end"));
  ok(R("record", "checker-start", "--json", '{"task":"final"}'));
  ok(R("record", "checker-end"));
  ok(R("record", "final"));

  // 6-7. the gate over both ledgers: the review's final pass covers HEAD, the build's criteria still stand
  const both = ledger(r.dir, null);
  assert.match(ok(both("gate")), /^gate passed at [0-9a-f]{40}$/);
  const rep = JSON.parse(ok(both("report")));
  assert.equal(rep.status, "done");
  assert.match(rep.proof, /review: 3 findings \(1 blocking, 0 notes, 0 questions, 2 dismissed\), 1 resolved/);
  assert.match(rep.proof, /gate passed/);

  // a commit after the gate fails it
  r.commit("sneaky", {"math.js": "export const add = (a, b) => a + b;\nexport const mul = (a, b) => 0;\n"});
  const after = both("gate");
  assert.equal(after.code, 1);
  assert.match(after.err, /final pass covered \w{8}, not HEAD/);
});

test("review-loop: a finding reopened twice ends in needs-decision with a default", t => {
  const r = gitRepo(t, {".roundhouse.json": JSON.stringify({checks: []}), "a.txt": "1\n"});
  const R = ledger(r.dir, "review");
  ok(R("init"));
  ok(R("record", "finding", "--json", JSON.stringify({file: "a.txt", line: 1, scenario: "reading a.txt as a number gives 1 where 2 is required", severity: "critical", confidence: "high", found_by: "rh-verifier"})));
  ok(R("record", "triage", "--json", JSON.stringify({id: "F1", class: "blocking", confidence: "high", refutable: false, kind: "flaw"})));
  for (let i = 0; i < 2; i++) {
    const c = r.commit("try " + i, {"a.txt": String(3 + i) + "\n"});
    ok(R("record", "response", "--json", JSON.stringify({id: "F1", action: "fixed", commit: c})));
    ok(R("record", "round"));
    ok(R("record", "ruling", "--json", JSON.stringify({id: "F1", outcome: "reopened", reason: "still not 2"})));
  }
  const rep = JSON.parse(ok(R("report")));
  assert.equal(rep.status, "needs-decision");
  assert.match(rep.question, /F1 reopened 2 times/);
  assert.ok(rep.default);
});
