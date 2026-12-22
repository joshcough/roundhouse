// Story #460 (AC5): the coordinator puts a multi-PR job on one to-do with parts, never on several rows. Its skill says so
// with the bridge's own flags (one source: a renamed flag fails here, not in a coordinator's turn).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {COMMANDS} from "../bridge/cli.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const skill = fs.readFileSync(path.join(root, "claude", "skills", "coordinator", "SKILL.md"), "utf8");

test("the coordinator skill: a job of several PRs is one row with --part per PR, parked with --todo-part --park", () => {
  const line = skill.split("\n").find(l => l.includes("Multi-PR job"));
  assert.ok(line, "a line about a multi-PR job");
  assert.match(line, /ONE row/);
  assert.match(line, /never a row each/);
  assert.ok(line.includes('--part "<title>"') && line.includes("--todo-part <row> <n> --park"));
  assert.ok(COMMANDS["--todo-add"].flags["--part"], "--todo-add takes --part");
  assert.ok(COMMANDS["--todo-part"].flags["--park"], "--todo-part takes --park");
});

// Story #460 (AC7, AC8): a story's parts are made by one script command, and run one worker per part, in order, each
// brief tied to its part by "Part: <n>"; the next starts on the row's TODO READY (the settle, no model turn).
import {COMMANDS as STORY_COMMANDS} from "../tools/stories.mjs";
import {briefPart} from "../tools/brief-steps.mjs";
test("the skills: STORIES parts makes the parts; one worker per part with 'Part: <n>'; build-loop builds only that part", () => {
  assert.match(skill, /`STORIES parts <ref> --part "<title>"\.\.\.`/);
  assert.match(skill, /one worker per part in order: brief `Part: <n>`, PR `Closes #<sub-issue>`; the next on the row's TODO READY/);
  assert.equal(briefPart("Part: 2"), 2, "the brief line the skill names is the one the hook reads");
  assert.ok(STORY_COMMANDS.parts && STORY_COMMANDS.parts.flags["--part"] === "m");
  const stories = fs.readFileSync(path.join(root, "claude", "skills", "stories", "SKILL.md"), "utf8");
  assert.match(stories, /`STORIES parts <ref> --part "<title>" --part \.\.\.`/);
  const loop = fs.readFileSync(path.join(root, "claude", "skills", "build-loop", "SKILL.md"), "utf8");
  assert.match(loop, /A `Part: <n>` line: build only that part/);
});
