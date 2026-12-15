// tests/dev-skills-words.test.mjs: the dev skills ship in a public repo (to-do #535). Their files name no person, company,
// product, host or private path, and credit only the one outside source whose licence requires it (oh-my-claudecode,
// MIT). Each adapted file carries the one-line credit; THIRD-PARTY-NOTICES.md holds that licence in full.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {skillSteps} from "../tools/brief-steps.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILES = ["claude/skills/build-loop/SKILL.md", "claude/skills/review-loop/SKILL.md", "claude/skills/_loop/rules.md",
  "claude/agents/rh-builder.md", "claude/agents/rh-verifier.md", "tools/loop-ledger.mjs", "tools/repo-config.mjs", "docs/dev-skills.md",
  "claude/skills/stories/SKILL.md", "tools/stories.mjs", "tools/stories-format.mjs", "docs/stories.md"];
// tests/scrub.test.mjs already keeps names of people and products out of the whole tree; this adds devices, workplace
// tools, private paths, and any "who it came from" wording
const BANNED = /\biPad\b|\biPhone\b|\bFable\b|\bJira\b|Confluence|Slack|GitLab\.com|\.claude-home|\/Users\/|colleague|co-?worker|teammate|\bteam'?s (?:skill|plugin|workflow)|work skill|dev-workflow|worktree plugin|ralph/i;
const CREDIT = "Review method adapted from oh-my-claudecode (MIT; see THIRD-PARTY-NOTICES.md)";

test("the dev skills' files name no person, workplace, product or private path", () => {
  const hits = [];
  for (const f of FILES) fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((l, i) => { if (BANNED.test(l)) hits.push(`${f}:${i + 1}: ${l.trim()}`); });
  assert.deepEqual(hits, []);
});

test("the adapted files carry the credit line at their top; the notice holds the MIT text; README and NOTICE point to it", () => {
  for (const f of ["claude/agents/rh-verifier.md", "claude/skills/review-loop/SKILL.md"]) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    const body = text.replace(/^---\n[\s\S]*?\n---\n\n?/, "");
    assert.ok(body.startsWith(CREDIT), f + " starts with the credit right after its front matter");
  }
  const notice = fs.readFileSync(path.join(ROOT, "THIRD-PARTY-NOTICES.md"), "utf8");
  assert.match(notice, /oh-my-claudecode/);
  assert.match(notice, /Copyright \(c\) \d{4} \S/);
  assert.match(notice, /Permission is hereby granted, free of charge/);
  assert.match(notice, /THE SOFTWARE IS PROVIDED "AS IS"/);
  assert.match(fs.readFileSync(path.join(ROOT, "NOTICE"), "utf8"), /oh-my-claudecode \(MIT License\); see THIRD-PARTY-NOTICES\.md/);
  assert.match(fs.readFileSync(path.join(ROOT, "README.md"), "utf8"), /## Acknowledgements[\s\S]*oh-my-claudecode[\s\S]*THIRD-PARTY-NOTICES\.md/);
});

test("both loop skills have a numbered Steps list for the brief (tools/brief-steps.mjs --skill)", () => {
  for (const s of ["build-loop", "review-loop"]) {
    const steps = skillSteps(fs.readFileSync(path.join(ROOT, "claude/skills", s, "SKILL.md"), "utf8"));
    assert.ok(steps && steps.length >= 5, s);
    for (const st of steps) assert.ok(st.length <= 60, `${s}: "${st}" stays a short row label`);
  }
});

test("the checker agent cannot edit: its tool list is Read, Glob, Grep, Bash; the builder has edit tools", () => {
  const tools = f => /^tools:\s*(.+)$/m.exec(fs.readFileSync(path.join(ROOT, "claude/agents", f), "utf8"))[1].split(/,\s*/).sort();
  assert.deepEqual(tools("rh-verifier.md"), ["Bash", "Glob", "Grep", "Read"]);
  assert.ok(tools("rh-builder.md").includes("Edit") && tools("rh-builder.md").includes("Write"));
});
