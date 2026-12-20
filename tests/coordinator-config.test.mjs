// tests/coordinator-config.test.mjs: claude/tools/coordinator-config.mjs (story #360) on fixtures, never a real profile.
// A heading new in the template is appended with its body; the user's lines stay byte for byte; a second run adds
// nothing; a baseline heading the user deleted is not brought back; an unclosed fence never makes it repeat.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {BASELINE, manifestSum, mergeConfig, newTemplateHeadings, sections} from "../claude/tools/coordinator-config.mjs";
import {tempDir} from "./helpers/temp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, "../claude/tools/coordinator-config.mjs");
const REAL_TEMPLATE = fs.readFileSync(path.join(HERE, "../claude/templates/coordinator.generic.md"), "utf8");

const TEMPLATE = `# Coordinator config

bridge_cli: node <path>/bridge.mjs

## Dispatch

- feature -> build-loop

## Limits

- workers: 3

## Opening files

- editor: code


## Changes

Optional: only if you track pull requests.
`;

const USER = `# Coordinator config: my Mac

bridge_cli: node /opt/rh/tools/bridge.mjs --port 9000

## Dispatch

- feature -> my-own-skill
- my extra line
`;

test("a heading new in the template is appended with its body; every user line stays as it was", () => {
  const {text, added} = mergeConfig(USER, TEMPLATE);
  assert.deepEqual(added, ["Opening files"]);
  assert.ok(text.startsWith(USER), "the user's text is a byte-for-byte prefix");
  assert.equal(text.slice(USER.length), "\n## Opening files\n\n- editor: code\n");
});

test("baseline headings the user deleted (## Limits, ## Changes) are not brought back", () => {
  const {added} = mergeConfig(USER, TEMPLATE);
  assert.ok(!added.includes("Limits") && !added.includes("Changes"));
});

test("merging twice adds nothing the second time", () => {
  const once = mergeConfig(USER, TEMPLATE).text;
  const twice = mergeConfig(once, TEMPLATE);
  assert.deepEqual(twice.added, []);
  assert.equal(twice.text, once);
});

test("no final newline gets a blank line before the new heading; CRLF files get CRLF; an empty file starts with the heading", () => {
  assert.equal(mergeConfig("## Dispatch\n- x", TEMPLATE).text, "## Dispatch\n- x\n\n## Opening files\n\n- editor: code\n");
  const crlf = "## Dispatch\r\n- x\r\n";
  assert.equal(mergeConfig(crlf, TEMPLATE).text, crlf + "\r\n## Opening files\r\n\r\n- editor: code\r\n");
  assert.equal(mergeConfig("", TEMPLATE).text, "## Opening files\n\n- editor: code\n");
});

test("an unclosed fence in the user's file: the heading is added once, and three merges in a row add it only the first time", () => {
  let text = "## Dispatch\n\n```\n- an example never closed\n";
  const first = mergeConfig(text, TEMPLATE);
  assert.deepEqual(first.added, ["Opening files"]);
  text = first.text;
  for (let i = 0; i < 2; i++) { const r = mergeConfig(text, TEMPLATE); assert.deepEqual(r.added, []); assert.equal(r.text, text); }
});

test("a heading in the user's file counts whatever its case or spacing; a template heading inside a fence is not a section", () => {
  assert.deepEqual(mergeConfig("##   opening   FILES\n", TEMPLATE).added, []);
  assert.deepEqual(sections("## A\n```\n## Not one\n```\n## B\n").map(s => s.heading), ["A", "B"]);
});

test("newTemplateHeadings: [] when the config or the template is missing; names the new ones otherwise", t => {
  const dir = tempDir(t, "coord-config-");
  const tpl = path.join(dir, "t.md"), cfg = path.join(dir, "c.md");
  assert.deepEqual(newTemplateHeadings(cfg, tpl), []);
  fs.writeFileSync(tpl, TEMPLATE);
  assert.deepEqual(newTemplateHeadings(cfg, tpl), []);
  fs.writeFileSync(cfg, USER);
  assert.deepEqual(newTemplateHeadings(cfg, tpl), ["Opening files"]);
});

test("manifestSum: an untouched installed file takes the merged sum (uninstall still removes it); an edited one keeps the old sum (kept)", () => {
  assert.equal(manifestSum("aaa", "aaa", "bbb"), "bbb");
  assert.equal(manifestSum("aaa", "edited", "bbb"), "aaa");
});

test("today's template has exactly the baseline headings, so today's configs get nothing added", () => {
  assert.deepEqual(sections(REAL_TEMPLATE).map(s => s.heading), BASELINE);
  assert.deepEqual(mergeConfig("## Repos\n- mine\n", REAL_TEMPLATE).added, []);
});

test("the CLI writes the merge and prints what it added; a second run prints nothing", t => {
  const dir = tempDir(t, "coord-config-");
  const tpl = path.join(dir, "coordinator.generic.md"), cfg = path.join(dir, "coordinator.md");
  fs.writeFileSync(tpl, TEMPLATE); fs.writeFileSync(cfg, USER);
  const run = () => spawnSync(process.execPath, [TOOL, "--merge", tpl, cfg], {encoding: "utf8"});
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^added to .*coordinator\.md: ## Opening files/);
  assert.ok(fs.readFileSync(cfg, "utf8").startsWith(USER));
  assert.equal(run().stdout, "");
});
