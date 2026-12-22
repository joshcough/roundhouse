// tests/changelog.test.mjs — changelog entries are one file per change (tools/changelog.mjs), so PRs waiting together never
// conflict on CHANGELOG.md on GitHub (which ignores merge=union). docs/setup.md, "Generated files and the changelog".
import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync} from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {ROOT, DIRS, checkEntries, unreleased, release} from "../tools/changelog.mjs";
import {docFiles} from "../tools/docs-check.mjs";
import {tempDir} from "./helpers/temp.mjs";

const BASE = tempDir(test, "rh-changelog-");
let n = 0;
function repo(entries = {}) {
  const d = path.join(BASE, String(n++));
  mkdirSync(path.join(d, "changelog.d"), {recursive: true});
  writeFileSync(path.join(d, "CHANGELOG.md"), "# Changelog\n\nIntro.\n\n## Unreleased\n\n- old line\n\n## 1.0\n\n- first\n");
  for (const [f, t] of Object.entries(entries)) writeFileSync(path.join(d, "changelog.d", f), t);
  return d;
}

test("this repo's changelog entry files are well formed (node tools/changelog.mjs --check)", () => {
  for (const d of DIRS) assert.deepEqual(checkEntries(path.join(ROOT, d)), [], d);
  assert.match(execFileSync(process.execPath, [path.join(ROOT, "tools/changelog.mjs"), "--check"], {encoding: "utf8"}), /^ok:/);
});

test("both changelogs tell a change to add an entry file, not a line under Unreleased", () => {
  for (const d of DIRS) assert.match(readFileSync(path.join(ROOT, d, "CHANGELOG.md"), "utf8").split("## Unreleased")[0], /changelog\.d\/<branch>\.md/, d);
});

test("unreleased: the Unreleased lines, then each entry file's lines in name order", () => {
  const d = repo({"b-two.md": "- b\n", "a-one.md": "- a1\n- a2\n\n"});
  assert.deepEqual(unreleased(d), ["- old line", "- a1", "- a2", "- b"]);
});

test("--check: a bad name, an empty file, a non-entry line or a heading is refused with the file named", () => {
  const d = repo({"ok.md": "- fine\n", "empty.md": "\n", "prose.md": "Some words\n", "head.md": "- x\n## 2.0\n", "bad name.md": "- y\n"});
  const p = checkEntries(d).join("\n");
  assert.doesNotMatch(p, /ok\.md/);
  for (const f of ["empty.md: empty", "prose.md: each entry", "head.md: no headings", "bad name.md: name it"]) assert.match(p, new RegExp(f), f);
});

test("--release: Unreleased and the entry files become the new version's section, Unreleased is left empty, the files go", () => {
  const d = repo({"x.md": "- x entry\n"});
  assert.deepEqual(release(d, "1.1 (2026-12-15)"), {lines: 2, files: 1});
  assert.equal(readFileSync(path.join(d, "CHANGELOG.md"), "utf8"),
    "# Changelog\n\nIntro.\n\n## Unreleased\n\n## 1.1 (2026-12-15)\n\n- old line\n- x entry\n\n## 1.0\n\n- first\n");
  // The folder stays (the docs name it): only a .gitkeep is left, so git keeps it.
  assert.deepEqual(readdirSync(path.join(d, "changelog.d")), [".gitkeep"]);
  assert.throws(() => release(d, "1.2"), /nothing unreleased/);
  assert.throws(() => release(repo(), "Unreleased"), /heading/);
});

test("--release refuses while an entry file is malformed, and changes nothing", () => {
  const d = repo({"x.md": "not a line\n"});
  const before = readFileSync(path.join(d, "CHANGELOG.md"), "utf8");
  assert.throws(() => release(d, "1.1"), /x\.md/);
  assert.equal(readFileSync(path.join(d, "CHANGELOG.md"), "utf8"), before);
  assert.ok(existsSync(path.join(d, "changelog.d/x.md")));
});

test("the docs check skips entry files the way it skips the changelogs (they are history, not docs)", () => {
  assert.ok(!docFiles().some(f => /(^|\/)changelog\.d\//.test(f)));
});
