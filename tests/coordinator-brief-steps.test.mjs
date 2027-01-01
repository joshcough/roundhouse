// tests/coordinator-brief-steps.test.mjs: the worker brief shape in claude/skills/coordinator/SKILL.md ends its numbered
// list with two steps (to-do #358, #377, #405, #545): "Record it in live and deploy" (the worker's last step:
// tools/live.sh --try (the fast tier; no whole suite follows, #2770), install or update the bridge from live, report done, then stop: workers never wait on GitHub) and
// "GitHub's tests and merge (done by live-merge, not by you)" (ticked by tools/live-merge.mjs), read by the same parser the
// hook uses (tools/brief-steps.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {briefSteps} from "../tools/brief-steps.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const skill = fs.readFileSync(path.join(root, "claude", "skills", "coordinator", "SKILL.md"), "utf8");
const shape = (skill.split("Use this shape:\n\n```\n")[1] || "").split("\n```")[0];

test("the brief shape ends with 'record it in live and deploy' then live-merge's step, which is not the worker's", () => {
  assert.ok(shape.startsWith("Goal"), "brief shape found");
  const steps = briefSteps(shape);
  assert.ok(steps && steps.length >= 4, "the shape has a numbered list");
  assert.match(steps.at(-2), /^Record it in live and deploy: live\.sh --try, then install on the devices or update the bridge from live$/, "fits a row without clipping");
  assert.match(steps.at(-1), /^GitHub's tests and merge \(done by live-merge, not by you\)\.$/);
});

test("the worker records with live.sh --try (and its step for live-merge to tick), reports done, and does not wait on GitHub", () => {
  assert.match(shape, /tools\/live\.sh <repo> --try <branch> <head sha> --worktree <worktree> --step <the next step's number>/);
  assert.match(shape, /no whole suite follows;\s+GitHub's checks do/);
  assert.match(shape, /^Tests: .*only the tests you wrote and any this brief names, once, then compile\. Never a whole suite, quick or full: it runs at night\./m);
  assert.match(shape, /tools\/live\.sh <repo> --build/);
  assert.match(shape, /report done now \(proof = the fast tier's output\)\. Then STOP: never wait on GitHub/);
  assert.match(shape, /no `gh run watch`, `gh pr checks --watch`, wait loop or background wait on CI, not even for main/);
  assert.match(shape, /worktree add --detach <path> live`\), never in the main checkout/);
  assert.match(shape, /tools\/live-merge\.mjs, for every repo a pass was recorded in: merges the PR once GitHub's checks pass/);
  assert.match(shape, /ticks this step and removes your worktree/);
  assert.ok(!shape.includes("After your push is confirmed"));
  assert.ok(!/Wait for GitHub/i.test(shape), "no step tells a worker to wait for GitHub");
  for (const f of ["tools/live.sh", "tools/live-merge.mjs"]) assert.ok(fs.existsSync(path.join(root, f)), f);
});

test("the skill keeps the waiting-on-GitHub label for briefs without the step", () => {
  assert.ok(skill.includes("waiting on GitHub's tests\" once it pushed or waits on CI"));
});

test("the Dispatch line says how a plan opens, in one short sentence (to-do #3632)", () => {
  const line = skill.split("\n").find(l => l.startsWith("**Dispatch**:")) || "";
  const says = line.match(/A plan opens with[^.]*\./);
  assert.ok(says, "the Dispatch line names the plan's Summary");
  assert.match(says[0], /Summary of at most 10 plain lines/);
  assert.ok(says[0].length <= 80, says[0]);
});
