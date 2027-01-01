// tests/loop-ledger.test.mjs: the rules tools/loop-ledger.mjs enforces (to-do #535), on an in-memory ledger, and its gate
// and report on a real throwaway git repo. The rules: a finding needs file:line and a failure scenario; a downgrade needs
// mitigated_by; data-loss, security and money are never downgraded; weak findings cannot block; frozen criteria stay
// frozen; a met verdict needs evidence; the gate covers exactly HEAD.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {applyRecord, Refused, init, record, runCheck, gate, report, gateProblems, classFor, main, storyTicks} from "../tools/loop-ledger.mjs";
import {gitRepo} from "./helpers/git-repo.mjs";
import {tempDir} from "./helpers/temp.mjs";

process.env.LIGHT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "rh-loop-light-"));
process.env.LIGHT_BATTERY_CMD = "true"; // nor its battery
const NO_COORD = "/nonexistent/coordinator.md";
const H = "a".repeat(40);
const blank = kind => ({kind, frozen: kind === "review", criteria: [], findings: [], rounds: [], runs: [], baseline: {}, checks: [{name: "unit", command: "true"}], max_rounds: 4, start_head: "0".repeat(40), events: [], final_head: null});
const rec = (led, what, o) => applyRecord(led, what, o, {head: H});
const refused = (fn, re) => assert.throws(fn, e => e instanceof Refused && re.test(e.message), String(re));
const FIND = {title: "drops the last row", file: "src/x.js", line: 12, scenario: "when the list has one row the loop exits before writing it", severity: "major", confidence: "high", axis: "intent", found_by: "finder-1"};

test("a finding with no file, no line or no failure scenario is refused", () => {
  const led = blank("review");
  refused(() => rec(led, "finding", {...FIND, file: ""}), /needs file and line/);
  refused(() => rec(led, "finding", {...FIND, line: 0}), /needs file and line/);
  refused(() => rec(led, "finding", {...FIND, line: "x"}), /needs file and line/);
  refused(() => rec(led, "finding", {...FIND, scenario: undefined}), /failure scenario/);
  refused(() => rec(led, "finding", {...FIND, scenario: "bad"}), /too short/);
  refused(() => rec(led, "finding", {...FIND, severity: "huge"}), /severity must be one of/);
  refused(() => rec(led, "finding", {...FIND, found_by: ""}), /found_by/);
  assert.equal(rec(led, "finding", FIND), "F1");
  assert.equal(led.findings[0].status, "candidate");
});

test("triage: a downgrade needs mitigated_by; the class a severity calls for needs none", () => {
  const led = blank("review");
  rec(led, "finding", FIND);
  const base = {id: "F1", confidence: "high", refutable: false, kind: "flaw"};
  refused(() => rec(led, "triage", {...base, class: "note"}), /downgrade needs "mitigated_by"/);
  refused(() => rec(led, "triage", {...base, class: "blocking", severity: "minor"}), /downgrade/);
  assert.equal(rec(led, "triage", {...base, class: "note", mitigated_by: "the caller already rejects one-row lists (src/y.js:40)"}), "F1 note");
  assert.equal(classFor("minor"), "note");
  const l2 = blank("review"); rec(l2, "finding", FIND);
  assert.equal(rec(l2, "triage", {...base, class: "blocking"}), "F1 blocking");
});

test("data-loss, security and money findings are never downgraded, even with a mitigation; they can be refuted", () => {
  for (const category of ["data-loss", "security", "money"]) {
    const led = blank("review");
    rec(led, "finding", {...FIND, category, severity: "critical"});
    const base = {id: "F1", confidence: "high", refutable: false, kind: "flaw"};
    refused(() => rec(led, "triage", {...base, class: "note", mitigated_by: "backups"}), new RegExp(`a ${category} finding is never downgraded`));
    refused(() => rec(led, "triage", {...base, class: "blocking", severity: "major", mitigated_by: "backups"}), /never downgraded/);
    refused(() => rec(led, "triage", {...base, class: "dismissed"}), /needs "refuted"/);
    assert.equal(rec(led, "triage", {...base, class: "dismissed", refuted: "the path is unreachable: src/x.js:10 returns first"}), "F1 dismissed");
  }
});

test("only high confidence that the author could not refute may block; low is a question; taste is dropped", () => {
  const led = blank("review");
  rec(led, "finding", FIND);
  refused(() => rec(led, "triage", {id: "F1", class: "blocking", confidence: "medium", refutable: false, kind: "flaw"}), /only a high-confidence/);
  refused(() => rec(led, "triage", {id: "F1", class: "blocking", confidence: "high", refutable: true, kind: "flaw"}), /only a high-confidence/);
  refused(() => rec(led, "triage", {id: "F1", class: "note", confidence: "low", refutable: false, kind: "flaw", mitigated_by: "x"}), /low-confidence finding is an open question/);
  refused(() => rec(led, "triage", {id: "F1", class: "note", confidence: "high", refutable: false, kind: "preference", mitigated_by: "x"}), /preference is not a finding/);
  refused(() => rec(led, "triage", {id: "F1", class: "blocking", confidence: "high", kind: "flaw"}), /"refutable" is required/);
  assert.equal(rec(led, "triage", {id: "F1", class: "question", confidence: "low", refutable: true, kind: "flaw", mitigated_by: "unclear if reachable"}), "F1 question");
});

test("responses and rulings: a blocking finding cannot be deferred; resolving it needs fails_before or a reason; two reopens escalate", () => {
  const led = blank("review");
  rec(led, "finding", FIND);
  refused(() => rec(led, "response", {id: "F1", action: "fixed", commit: "abc"}), /not triaged/);
  rec(led, "triage", {id: "F1", class: "blocking", confidence: "high", refutable: false, kind: "flaw"});
  refused(() => rec(led, "response", {id: "F1", action: "deferred", note: "later"}), /cannot be deferred/);
  refused(() => rec(led, "response", {id: "F1", action: "fixed"}), /names its commit/);
  rec(led, "response", {id: "F1", action: "fixed", commit: "abc"});
  refused(() => rec(led, "ruling", {id: "F1", outcome: "resolved"}), /needs fails_before/);
  rec(led, "ruling", {id: "F1", outcome: "reopened", reason: "symptom only"});
  rec(led, "response", {id: "F1", action: "fixed", commit: "def"});
  rec(led, "ruling", {id: "F1", outcome: "reopened", reason: "still drops it"});
  assert.equal(led.findings[0].reopened, 2);
  assert.ok(gateProblems(led, H).some(p => /needs a decision: F1 reopened 2 times/.test(p)));
});

test("criteria: only before freeze, judged one known way; met needs evidence, a passing check at HEAD, or an artifact for by-hand", () => {
  const led = blank("build");
  refused(() => rec(led, "criterion", {text: "x", judged_by: "vibes"}), /judged_by/);
  refused(() => rec(led, "criterion", {text: "x", judged_by: "check:e2e"}), /no check named e2e/);
  refused(() => rec(led, "round", {}), /freeze the criteria/);
  refused(() => rec(led, "freeze", {}), /no criteria/);
  assert.equal(rec(led, "criterion", {text: "the export keeps the last row", judged_by: "check:unit"}), "C1");
  rec(led, "criterion", {text: "the button reads Export", judged_by: "by-hand"});
  rec(led, "freeze", {});
  refused(() => rec(led, "criterion", {text: "late", judged_by: "diff"}), /frozen/);
  refused(() => rec(led, "verdict", {id: "C1", status: "met"}), /needs evidence/);
  refused(() => rec(led, "verdict", {id: "C1", status: "met", evidence: "trust me"}), /passing run of that check at HEAD/);
  led.runs.push({name: "unit", head: H, exit: 0, log: "/x.log"});
  assert.equal(rec(led, "verdict", {id: "C1", status: "met", evidence: "/x.log"}), "C1 met");
  refused(() => rec(led, "verdict", {id: "C2", status: "met", evidence: "/no/such/shot.png"}), /artifact file that exists/);
});

test("init, rounds and the gate on a real repo: one commit per round, a clean tree, the gate covers HEAD and only HEAD", async t => {
  const r = gitRepo(t, {".roundhouse.json": JSON.stringify({checks: [{name: "unit", command: "test -f ok.txt"}]})});
  const {led, resumed} = init(r.dir, {kind: "build", coordinator: NO_COORD});
  assert.equal(resumed, false);
  assert.equal(led.base_sha, r.git("rev-parse", "main"));
  assert.equal(init(r.dir, {kind: "build", coordinator: NO_COORD}).resumed, true, "a second init resumes");
  record(r.dir, "criterion", {text: "ok.txt exists", judged_by: "check:unit"});
  record(r.dir, "freeze", {});
  assert.equal(runCheck(r.dir, "unit", {baseline: true}).exit, 1, "the base fails the check");
  assert.equal(r.git("worktree", "list").split("\n").length, 1, "the baseline's scratch worktree is gone");
  assert.throws(() => record(r.dir, "round", {}), /HEAD has not moved/);
  r.commit("round 1", {"ok.txt": "ok\n"});
  r.write("ok.txt", "dirty\n");
  assert.throws(() => record(r.dir, "round", {}), /uncommitted changes/);
  r.write("ok.txt", "ok\n");
  record(r.dir, "round", {});
  assert.equal(runCheck(r.dir, "unit").exit, 0);
  record(r.dir, "verdict", {id: "C1", status: "met", evidence: "unit exit 0"});
  assert.match(gate(r.dir).problems.join(";"), /no final pass yet/);
  record(r.dir, "final", {});
  assert.deepEqual(gate(r.dir), {ok: true, head: r.head(), problems: []});
  const rep = report(r.dir);
  assert.equal(rep.status, "done");
  assert.match(rep.proof, /criteria 1\/1 met; checks at \w{8}: unit exit 0 \(logs: .*\); baseline failures: unit; rounds 1\/8; gate passed/);
  r.commit("after the gate", {"late.txt": "x\n"});
  const g = gate(r.dir);
  assert.equal(g.ok, false, "a commit after the final pass fails the gate");
  assert.match(g.problems.join(";"), /final pass covered \w{8}, not HEAD/);
  assert.match(g.problems.join(";"), /check unit has no run at HEAD/);
});

test("checker-start / checker-end: a checker that changes the tree has its task voided", t => {
  const r = gitRepo(t, {".roundhouse.json": JSON.stringify({checks: []})});
  init(r.dir, {kind: "review", coordinator: NO_COORD});
  record(r.dir, "checker-start", {task: "find"});
  assert.equal(record(r.dir, "checker-end", {}), "checker ended clean");
  record(r.dir, "checker-start", {task: "find"});
  r.write("scratch.txt", "the checker wrote this\n");
  assert.throws(() => record(r.dir, "checker-end", {}), /the checker changed the repo/);
  const led = JSON.parse(fs.readFileSync(path.join(r.git("rev-parse", "--path-format=absolute", "--git-common-dir"), "roundhouse/loops/feature.review.json"), "utf8"));
  assert.equal(led.checker, null, "the checker is closed");
  assert.deepEqual(led.events.filter(e => e.violation).map(e => e.task), ["find"], "the violation is kept");
});

test("CLI: refusals exit 1 with the reason; bad JSON is refused; report prints JSON", t => {
  const r = gitRepo(t, {".roundhouse.json": JSON.stringify({checks: []})});
  const out = [], err = [];
  const cli = (...a) => main(["--repo", r.dir, "--coordinator", NO_COORD, ...a], s => out.push(s), s => err.push(s));
  assert.equal(cli("init", "--kind", "review"), 0);
  assert.equal(cli("record", "finding", "--json", JSON.stringify({...FIND, line: undefined})), 1);
  assert.match(err.at(-1), /^loop-ledger: refused: a finding needs file and line/);
  assert.equal(cli("record", "finding", "--json", "{oops"), 1);
  assert.match(err.at(-1), /not valid JSON/);
  assert.equal(cli("gate"), 1);
  assert.equal(cli("report"), 0);
  assert.equal(JSON.parse(out.at(-1)).status, "in-progress");
});

// Stories (docs/stories.md, "How the working skills use a story"): a criterion and a finding may name a story's criterion.
const STORY = "acme/widgets#150";
test("story_ac: only owner/repo#n ACk is taken, normalised, once per ledger", () => {
  const led = blank("build");
  for (const bad of ["#150 AC1", "acme/widgets#150", "acme/widgets#150 C1", "acme/widgets#0 AC1", "AC1"])
    refused(() => rec(led, "criterion", {text: "x", judged_by: "diff", story_ac: bad}), /"story_ac" is the story and one criterion/);
  assert.equal(rec(led, "criterion", {text: "the list is ranked", judged_by: "diff", story_ac: `  ${STORY}   ac3 `}), "C1");
  assert.equal(led.criteria[0].story_ac, `${STORY} AC3`);
  refused(() => rec(led, "criterion", {text: "again", judged_by: "diff", story_ac: `${STORY} AC3`}), /already a criterion/);
  assert.equal(rec(led, "criterion", {text: "the code's own", judged_by: "diff"}), "C2");
  assert.equal("story_ac" in led.criteria[1], false);
});

test("a finding that a story criterion is not met blocks or is refuted; it is never a note or a question", () => {
  const led = blank("review");
  rec(led, "finding", {...FIND, severity: "minor", confidence: "medium", story_ac: `${STORY} AC2`});
  const base = {id: "F1", confidence: "medium", refutable: true, kind: "flaw", mitigated_by: "x"};
  refused(() => rec(led, "triage", {...base, class: "note"}), /story criterion acme\/widgets#150 AC2 is not met: it blocks/);
  refused(() => rec(led, "triage", {...base, class: "question"}), /it blocks, or it is refuted/);
  refused(() => rec(led, "triage", {...base, class: "dismissed"}), /needs "refuted"/);
  assert.equal(rec(led, "triage", {...base, class: "blocking"}), "F1 blocking", "blocks even at medium confidence: the criterion is the user's");
  refused(() => rec(led, "response", {id: "F1", action: "deferred", note: "later"}), /cannot be deferred/);
});

test("story-ticks: refused before the gate; after it ticks each met story criterion with the evidence and commit, lists the rest", async t => {
  const r = gitRepo(t, {".roundhouse.json": JSON.stringify({checks: [{name: "unit", command: "test -f ok.txt"}]})});
  const side = tempDir(t, "rh-loop-stories-"), calls = path.join(side, "ticks.jsonl"), fake = path.join(side, "fake-stories.mjs");
  fs.writeFileSync(fake, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");`);
  init(r.dir, {kind: "build", coordinator: NO_COORD});
  record(r.dir, "criterion", {text: "ok.txt exists", judged_by: "check:unit", story_ac: `${STORY} AC1`});
  record(r.dir, "criterion", {text: "the screen reads OK", judged_by: "by-hand", story_ac: `${STORY} AC2`});
  record(r.dir, "criterion", {text: "no story", judged_by: "check:unit"});
  record(r.dir, "freeze", {});
  r.commit("round 1", {"ok.txt": "ok\n"});
  record(r.dir, "round", {});
  runCheck(r.dir, "unit");
  record(r.dir, "verdict", {id: "C1", status: "met", evidence: "unit exit 0 (test ok_exists)"});
  record(r.dir, "verdict", {id: "C3", status: "met", evidence: "unit exit 0"});
  assert.throws(() => storyTicks(r.dir, {storiesCli: fake}), /the gate has not passed/);
  assert.equal(fs.existsSync(calls), false, "nothing ticked before the gate");
  record(r.dir, "final", {});
  const res = storyTicks(r.dir, {storiesCli: fake, pr: "https://example.invalid/pull/7"});
  assert.deepEqual(res.ticked, [`${STORY} AC1`]);
  assert.deepEqual(res.not_ticked, [`${STORY} AC2: C2 judged by hand, no artifact`]);
  const argv = fs.readFileSync(calls, "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(argv, [["tick", STORY, "AC1", "--proof", `unit exit 0 (test ok_exists) (commit ${r.head().slice(0, 12)}, https://example.invalid/pull/7)`]]);
  assert.deepEqual(storyTicks(r.dir, {storiesCli: fake}).ticked, [`${STORY} AC1 (already)`], "a second run ticks nothing twice");
  const rep = report(r.dir);
  assert.match(rep.proof, /story criteria: acme\/widgets#150 AC1 \(C1 met, ticked\), acme\/widgets#150 AC2 \(C2 open\)/);
  assert.match(rep.not_done, /story criteria not met: acme\/widgets#150 AC2/);
});
