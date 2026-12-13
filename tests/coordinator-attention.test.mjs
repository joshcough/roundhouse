// tests/coordinator-attention.test.mjs: claude/skills/coordinator/SKILL.md names --attention and every Catch up reason,
// the same list as bridge/catchup.mjs CATCH_UP_REASONS (one source: the skill must not drift from the bridge).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {CATCH_UP_REASONS} from "../bridge/catchup.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const skill = fs.readFileSync(path.join(root, "claude", "skills", "coordinator", "SKILL.md"), "utf8");

test("the coordinator skill names --attention <reason> and every reason bridge/catchup.mjs takes", () => {
  assert.ok(skill.includes("--attention <reason>"));
  assert.ok(CATCH_UP_REASONS.length >= 6);
  for (const r of CATCH_UP_REASONS) assert.ok(skill.includes("`" + r + "`"), r);
});
