// tests/docs-check.test.mjs — the docs cannot drift from the code (to-do #278, tools/docs-check.mjs): every CLI command and
// flag the docs, skills, briefs and the session-start hook name is one the CLI accepts (for that command), every repo
// path they name exists, every BRIDGE_* / ROUNDHOUSE_* var they name is read by some code, and docs/cli.md is exactly
// what bridge/cli.mjs COMMANDS generates. Fix a docs/cli.md drift with `node tools/docs-check.mjs --write`.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {COMMANDS, GLOBAL_FLAGS} from "../bridge/cli.mjs";
import {ROOT, CLI_DOC, IGNORE, checkAll, checkFlags, checkPaths, checkEnv, cliReference, docFiles} from "../tools/docs-check.mjs";

const fmt = ps => ps.map(p => `${p.file}:${p.line}: ${p.problem}`).join("\n");

test("docs check: no doc names a flag, path or env var the code does not have, and docs/cli.md is current", () => {
  const problems = checkAll();
  assert.equal(problems.length, 0, "\n" + fmt(problems));
});

test("docs check: the docs it reads are the README, docs/**, the skills and briefs and the hook; never a CHANGELOG", () => {
  const files = docFiles();
  for (const f of ["README.md", "docs/setup.md", "docs/install.md", "docs/cli.md", "claude/skills/coordinator/SKILL.md", "claude/templates/coordinator.generic.md", "tools/bridge-hook.mjs"]) assert.ok(files.includes(f), f);
  assert.ok(!files.some(f => /CHANGELOG\.md$/.test(f)));
  assert.ok(IGNORE.length <= 5, "the ignore list stays small: fix the doc instead");
});

test("docs check: docs/cli.md names every command and every flag in the CLI's table", () => {
  const ref = readFileSync(path.join(ROOT, CLI_DOC), "utf8");
  assert.equal(ref, cliReference());
  for (const [cmd, spec] of Object.entries(COMMANDS)) {
    assert.ok(ref.includes("`" + cmd), cmd);
    for (const f of Object.keys(spec.flags)) assert.match(ref.split("\n").find(l => l.startsWith("- `" + cmd + " ") || l === "- `" + cmd + "`"), new RegExp(f + "\\b"), cmd + " " + f);
  }
  for (const f of Object.keys(GLOBAL_FLAGS)) assert.ok(ref.includes("`" + f + "`"), f);
});

test("flags: a made-up flag, a flag of another command and a made-up command fail with file and line; real ones pass", () => {
  const doc = [
    "Reply with `node ~/src/roundhouse/tools/bridge.mjs --say \"hi\" --app chat --closes 4`.", // 1 ok
    "Or `$BRIDGE --say \"hi\" --frobnicate`.", // 2 made up
    "Add a row: `$BRIDGE --todo-add \"t\" --report x`.", // 3 --report is --agent-done's
    "Then `--agent-frob w1` and, in prose, --todo-zap 3.", // 4 made-up commands
    "```sh",
    "node \"$SRC/roundhouse/tools/bridge.mjs\" --done 12 \"answer\" --from x", // 6 ok
    "node tools/bridge.mjs --repo ~/code --no-claude --bogus", // 7 the server form: --bogus is no server flag
    "```",
    "`--change-*` commands and `--agent-*` globs, `tools/other.mjs --say`, `{{CLI}} --read 3`, `tools/bridge-agent.mjs --status --label x`", // 9 ok
    "  --bridge \"node $SRC/roundhouse/tools/bridge.mjs --port <port>\" --once", // 10 ok: --once is the outer tool's
  ].join("\n");
  const got = checkFlags("docs/x.md", doc).map(p => `${p.line}: ${p.problem}`);
  assert.deepEqual(got, [
    "2: --frobnicate is not a flag the CLI accepts",
    "3: --report is not a flag of --todo-add",
    "4: --agent-frob is not a command or flag the CLI accepts",
    "4: --todo-zap is not a command or flag the CLI accepts",
    "7: --bogus is not a command or server flag the CLI accepts",
  ]);
});

test("flags: the hook's printed text is checked, its comments are not", () => {
  const src = "// old: `bridge.mjs --say --gone`\nconst t = \"ask with \\`$BRIDGE --say --gone2\\`\";";
  assert.deepEqual(checkFlags("tools/bridge-hook.mjs", src).map(p => p.line + ": " + p.problem), ["2: --gone2 is not a flag the CLI accepts"]);
});

test("paths: a repo path that is not there fails; real ones, globs, app/... and .example-made files pass", () => {
  const doc = "Run `tools/term-watch.sh` and `zsh ~/src/roundhouse/tools/nope.sh`.\nSee bridge/server.mjs, app/..., tools/*.mjs, `app/App/Signing.local.xcconfig`, ~/.claude/hooks/x.sh.";
  assert.deepEqual(checkPaths("docs/x.md", doc).map(p => p.line + ": " + p.problem), ["1: tools/nope.sh does not exist in the repo"]);
});

test("env: a BRIDGE_ / ROUNDHOUSE_ var no code reads fails", () => {
  const code = "process.env.BRIDGE_TOKEN; ROUNDHOUSE_DIR=";
  assert.deepEqual(checkEnv("docs/x.md", "Set BRIDGE_TOKEN, ROUNDHOUSE_DIR and BRIDGE_NOPE.", code).map(p => p.problem), ["BRIDGE_NOPE is not read anywhere in the code"]);
});
