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
