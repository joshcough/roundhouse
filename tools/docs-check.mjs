#!/usr/bin/env node
// tools/docs-check.mjs: the docs cannot drift from the code (to-do #278). Every doc a person or a session reads (README,
// docs/**, the skills and briefs under claude/, the session-start hook's text in tools/bridge-hook.mjs) is checked against
// the code it names, and tests/docs-check.test.mjs fails with file:line on any of:
//   1. a CLI command or flag (`bridge.mjs --say --app chat`, `$BRIDGE --todo-add ...`, `--agent-done`) the CLI's one
//      command table (bridge/cli.mjs COMMANDS) does not accept, or a flag given to a command that does not take it;
//   2. a repo path (tools/x.sh, bridge/..., app/..., relay/...) that does not exist;
//   3. an env var (BRIDGE_*, ROUNDHOUSE_*) that no code reads;
//   4. docs/cli.md, the one reference page for every command and flag, differs from what COMMANDS generates.
//   node tools/docs-check.mjs            list the problems (exit 1 if any)
//   node tools/docs-check.mjs --write    rewrite docs/cli.md from COMMANDS
// CHANGELOG.md files and their entry files (changelog.d/) are history and are not checked. An intentional mention that would fail goes in IGNORE, with why.
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {COMMANDS, GLOBAL_FLAGS, SERVE_FLAGS, cliUsage} from "../bridge/cli.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CLI_DOC = "docs/cli.md";

// Intentional mentions, each [file, text on that line, why]. Keep it small: fix the doc instead when the doc is wrong.
export const IGNORE = [
  ["docs/one-ai-brief.md", "tools/test.sh one", "the home layout's brief: the app repo's own test script, not this repo's"],
  ["tools/bridge-hook.mjs", "Use tools/test.sh one", "the test guard's message: the app repo's own test script"],
];
const ignored = (file, line) => IGNORE.some(([f, t]) => f === file && line.includes(t));

// The docs: every tracked .md but the changelogs and their entries, and the hook whose text each session starts with.
export function docFiles(root = ROOT) {
  let files;
  try { files = execFileSync("git", ["-C", root, "ls-files", "*.md"], {encoding: "utf8"}).split("\n").filter(Boolean); }
  catch { files = walk(root, root).filter(f => f.endsWith(".md")); }
  return [...new Set([...files, CLI_DOC])].filter(f => fs.existsSync(path.join(root, f))).filter(f => !/(^|\/)CHANGELOG\.md$/.test(f) && !/(^|\/)changelog\.d\//.test(f) && !/(^|\/)node_modules\//.test(f) && !f.startsWith("board/.spago/")).concat("tools/bridge-hook.mjs").sort();
}
function walk(dir, root) {
  const out = [];
  for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "output" || e.name === "vendor") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, root)); else out.push(path.relative(root, p));
  }
  return out;
}

// ---- 4. the reference page ----
const GROUPS = [
  ["Notes and answers", ["--say", "--done", "--ask", "--react", "--read", "--forward", "--peer-send", "--status", "--status-clear", "--deploy-in", "--deploy-wait", "--install-ask", "--install-done", "--install-go", "--installs"]],
  ["The Agents panel", c => c.startsWith("--agent-")],
  ["The To-do panel", c => c.startsWith("--todo-") || c.startsWith("--question-")],
  ["The Changes panel", c => c.startsWith("--change")],
  ["The Jira lane", c => c.startsWith("--jira-")],
  ["Watchers", ["--service-beat"]],
  ["Other", () => true],
];
export function cliReference() {
  const left = new Set(Object.keys(COMMANDS));
  const out = [
    "# The CLI: every command and flag",
    "",
    "<!-- Generated from bridge/cli.mjs COMMANDS by `node tools/docs-check.mjs --write`; do not edit by hand. -->",
    "",
    "`node tools/bridge.mjs <command> [flags]`, one command per line. Text is a named positional: it may come before or after",
    "the flags. A value that starts with `--` goes as `--flag=value`; `--` ends the flags. `--help` prints this list.",
    "",
    "Flags every command takes: " + Object.keys(GLOBAL_FLAGS).map(f => "`" + f + "`").join(", ") + ".",
  ];
  for (const [title, pick] of GROUPS) {
    const cmds = [...left].filter(c => typeof pick === "function" ? pick(c) : pick.includes(c));
    if (!cmds.length) continue;
    out.push("", "## " + title, "");
    for (const c of cmds) { left.delete(c); out.push("- `" + cliUsage(c) + "`"); }
  }
  out.push("", "With no command at all, the line is the server's (`--serve`), as the launch agents run it.", "");
  return out.join("\n");
}

// ---- 1. CLI commands and flags ----
const ALL_CLI = new Set([...Object.keys(COMMANDS), ...Object.keys(GLOBAL_FLAGS), ...Object.keys(SERVE_FLAGS), ...Object.values(COMMANDS).flatMap(c => Object.keys(c.flags)), "-h"]);
// A CLI invocation: `node <path>/bridge.mjs`, a bare `tools/bridge.mjs`, `$BRIDGE` (the skill's name for it) or
// `{{CLI}}` (the brief's, filled in by the hook). A quote just before it closes the invocation's words (--bridge "node ...").
const INVOKE = /(["']?)(?:node\s+)?["']?[^\s"'`]*\b(?:claude-)?bridge\.mjs["']?(?=\s|$)|\$BRIDGE\b|\{\{CLI\}\}/;
const OTHER_SCRIPT = /[\w.-]+\.(?:mjs|sh)\b/; // an unmarked piece that runs another script holds that script's flags
// A word that can only be a CLI command: the command families' prefixes.
const FAMILY = /^--(agent|todo|change|changes|jira|question|deploy|peer|feedback|worktree|status)-/;
// the --words of a text, without <placeholders> and without globs (`--change-*`)
const flagsIn = s => [...s.replace(/<[^>]*>/g, " ").matchAll(/(?<![\w-])--[a-z][a-z0-9-]*(?![\w*-])/g)].map(m => m[0]);

// The checked pieces of a line: its code spans, and in a fenced block or prose with an invocation, the line.
// Each piece → {text, marked}: marked when it holds an invocation (text is then the words after it).
export function segments(line, fenced) {
  const pieces = fenced ? [line] : [...line.matchAll(/`([^`]+)`/g)].map(m => m[1]);
  const bare = line.replace(/`[^`]*`/g, " ");
  if (!fenced && INVOKE.test(bare)) pieces.push(bare);
  return pieces.map(p => {
    const m = INVOKE.exec(p);
    if (!m) return {text: p, marked: false};
    // a path handed to another tool as a value (--cli "$SRC/.../bridge.mjs" --state ...) is not an invocation
    if (/^["']/.test(m[0]) && !/node\s/.test(m[0]) && p.slice(0, m.index).trim()) return {text: "", marked: true};
    let rest = p.slice(m.index + m[0].length);
    if (m[1]) { const close = rest.indexOf(m[1]); if (close >= 0) rest = rest.slice(0, close); }
    return {text: rest, marked: true};
  });
}

export function checkSegment({text, marked}) {
  const words = flagsIn(text), problems = [];
  if (!words.length || (!marked && (!COMMANDS[words[0]] || OTHER_SCRIPT.test(text)))) return problems;
  if (marked && !words.some(w => COMMANDS[w])) { // the server's form: server and global flags only
    for (const w of words) if (!(w in SERVE_FLAGS) && !(w in GLOBAL_FLAGS)) problems.push(w + " is not a command or server flag the CLI accepts");
    return problems;
  }
  let cmd = words.find(w => COMMANDS[w]);
  for (const w of words) {
    if (w in GLOBAL_FLAGS || w in COMMANDS[cmd].flags) continue; // --change-filters takes --change-list as a flag
    if (COMMANDS[w]) { cmd = w; continue; }
    problems.push(ALL_CLI.has(w) ? w + " is not a flag of " + cmd : w + " is not a flag the CLI accepts");
  }
  return problems;
}

// A .mjs doc (the hook) is checked for the text it prints, not its comments.
const docLine = (file, raw) => file.endsWith(".mjs") ? raw.replace(/(^|\s)\/\/\s.*$/, "").replace(/\\`/g, "`") : raw;

export function checkFlags(file, text) {
  const out = [];
  let fenced = false;
  text.split("\n").forEach((raw, i) => {
    const line = docLine(file, raw);
    if (/^\s*```/.test(line)) { fenced = !fenced; return; }
    if (ignored(file, line)) return;
    const seen = new Set();
    for (const seg of segments(line, fenced)) for (const p of checkSegment(seg)) if (!seen.has(p)) { seen.add(p); out.push({file, line: i + 1, problem: p}); }
    // a command-family word anywhere on the line (prose too) must be a real command or flag
    for (const w of flagsIn(line)) if (FAMILY.test(w) && !ALL_CLI.has(w) && !seen.has(w)) { seen.add(w); out.push({file, line: i + 1, problem: w + " is not a command or flag the CLI accepts"}); }
  });
  return out;
}

// ---- 2. repo paths ----
const TOP = ["tools", "bridge", "board", "app", "relay", "swift", "claude", "docs", "tests", "bin"];
const PATH_RE = new RegExp("(?<=^|[\\s`\"'(\\[]|roundhouse/)((?:" + TOP.join("|") + ")/[\\w.@/-]*[\\w/])", "g");
export function checkPaths(file, text, root = ROOT) {
  const out = [];
  text.split("\n").forEach((raw, i) => {
    const line = docLine(file, raw);
    if (ignored(file, line)) return;
    for (const m of line.matchAll(PATH_RE)) {
      const p = m[1].replace(/[.]+$/, "");
      if (/\.\.\.|[*{}<>]/.test(line.slice(m.index, m.index + m[0].length + 3))) continue; // app/... and globs name no one file
      // a file the reader makes from its .example (app/App/Signing.local.xcconfig) counts as there
      if (!fs.existsSync(path.join(root, p)) && !fs.existsSync(path.join(root, p + ".example"))) out.push({file, line: i + 1, problem: p + " does not exist in the repo"});
    }
  });
  return out;
}

// ---- 3. env vars ----
const ENV_RE = /\b(?:BRIDGE|ROUNDHOUSE)_[A-Z0-9_]*[A-Z0-9]\b/g;
const CODE_EXT = /\.(mjs|js|cjs|sh|swift|purs|ts|toml|plist)$/;
export function codeText(root = ROOT) {
  let files;
  try { files = execFileSync("git", ["-C", root, "ls-files"], {encoding: "utf8"}).split("\n").filter(Boolean); }
  catch { files = walk(root, root); }
  // the code that runs: not the tests (a test may name a var no code reads), not the generated board bundle
  return files.filter(f => CODE_EXT.test(f) && !f.startsWith("tests/") && !f.startsWith("bridge/board/") && f !== "tools/docs-check.mjs")
    .map(f => { try { return fs.readFileSync(path.join(root, f), "utf8"); } catch { return ""; } }).join("\n");
}
export function checkEnv(file, text, code) {
  const out = [];
  text.split("\n").forEach((raw, i) => {
    const line = docLine(file, raw);
    if (ignored(file, line)) return;
    for (const v of new Set(line.match(ENV_RE) || [])) if (!code.includes(v)) out.push({file, line: i + 1, problem: v + " is not read anywhere in the code"});
  });
  return out;
}

export function checkAll(root = ROOT) {
  const code = codeText(root), out = [];
  for (const f of docFiles(root)) {
    const text = fs.readFileSync(path.join(root, f), "utf8");
    out.push(...checkFlags(f, text), ...checkPaths(f, text, root), ...checkEnv(f, text, code));
  }
  const ref = fs.existsSync(path.join(root, CLI_DOC)) ? fs.readFileSync(path.join(root, CLI_DOC), "utf8") : "";
  if (ref !== cliReference()) out.push({file: CLI_DOC, line: 1, problem: "differs from bridge/cli.mjs COMMANDS (run node tools/docs-check.mjs --write)"});
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--write")) { fs.writeFileSync(path.join(ROOT, CLI_DOC), cliReference()); console.log("wrote " + CLI_DOC); }
  const problems = checkAll();
  for (const p of problems) console.log(`${p.file}:${p.line}: ${p.problem}`);
  process.exit(problems.length ? 1 : 0);
}
