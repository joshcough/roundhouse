// tests/coordinator-brief-steps.test.mjs: the worker brief shape in claude/skills/coordinator/SKILL.md ends its numbered
// list with two steps (to-do #358, #377): "Record it in live and deploy" (the worker's last step: local tests,
// tools/live.sh --passed, install or update the bridge from live, report done) and "Wait for GitHub's tests and merge your
// PR" (ticked by tools/live-merge.mjs), read by the same parser the hook uses (tools/brief-steps.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {briefSteps} from "../tools/brief-steps.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const skill = fs.readFileSync(path.join(root, "claude", "skills", "coordinator", "SKILL.md"), "utf8");
const shape = (skill.split("Use this shape:\n\n```\n")[1] || "").split("\n```")[0];

test("the brief shape ends with 'record it in live and deploy' then 'wait for GitHub's tests and merge your PR'", () => {
  assert.ok(shape.startsWith("Goal"), "brief shape found");
  const steps = briefSteps(shape);
  assert.ok(steps && steps.length >= 4, "the shape has a numbered list");
  assert.match(steps.at(-2), /^Record it in live and deploy: local tests, live\.sh --passed, then install on the devices or update the bridge from live$/, "fits a row without clipping");
  assert.match(steps.at(-1), /^Wait for GitHub's tests and merge your PR; then remove your worktree\.$/);
});

test("the worker records with live.sh --passed (and its step for live-merge to tick), reports done, and does not wait on GitHub", () => {
  assert.match(shape, /tools\/live\.sh <repo> --passed <branch> <head sha> --worktree <worktree> --step <the next step's number>/);
  assert.match(shape, /tools\/live\.sh <repo> --build/);
  assert.match(shape, /report done now \(proof = the local tests\)\. Do not wait for GitHub\./);
  assert.match(shape, /tools\/live-merge\.mjs merges the PR once GitHub's checks pass and ticks this step/);
  assert.ok(!shape.includes("After your push is confirmed"));
  assert.equal(shape.split("Wait for GitHub's tests").length - 1, 1);
  for (const f of ["tools/live.sh", "tools/live-merge.mjs"]) assert.ok(fs.existsSync(path.join(root, f)), f);
});

test("the skill keeps the waiting-on-GitHub label for briefs without the step", () => {
  assert.ok(skill.includes("waiting on GitHub's tests\" once it pushed or waits on CI"));
});
