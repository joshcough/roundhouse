// tests/coordinator-brief-steps.test.mjs: the worker brief shape in claude/skills/coordinator/SKILL.md ends its numbered
// list with the merge step (to-do #358), so waiting on GitHub's tests is a step the worker ticks, read by the same
// parser the hook uses (tools/brief-steps.mjs), and no separate trailing push line repeats it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {briefSteps} from "../tools/brief-steps.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const skill = fs.readFileSync(path.join(root, "claude", "skills", "coordinator", "SKILL.md"), "utf8");
const shape = (skill.split("Use this shape:\n\n```\n")[1] || "").split("\n```")[0];

test("the brief shape's last numbered step is push, open the PR, wait for GitHub's tests, merge", () => {
  assert.ok(shape.startsWith("Goal"), "brief shape found");
  const steps = briefSteps(shape);
  assert.ok(steps && steps.length >= 2, "the shape has a numbered list");
  assert.match(steps.at(-1), /^Push, open the PR, wait for GitHub's tests, merge\b/);
});

test("no separate trailing push/PR line duplicates the merge step", () => {
  assert.ok(!shape.includes("After your push is confirmed"));
  assert.equal(shape.split("wait for GitHub's tests").length - 1, 1);
});

test("the skill keeps the waiting-on-GitHub label for briefs without the step", () => {
  assert.ok(skill.includes("waiting on GitHub's tests\" once it pushed or waits on CI"));
});
