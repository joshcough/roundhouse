#!/usr/bin/env node
// tools/repo-config.mjs: what the build and review loops need to know about a repo (to-do #535). Plain Node, no AI.
// Read in this order, the first that answers wins for each key:
//   1. <repo>/.roundhouse.json, committed by the repo's owner (every key optional; see docs/dev-skills.md);
//   2. the coordinator config's `## Repos` line for this repo (its test command becomes the one check);
//   3. discovery: Makefile targets, package.json scripts, Cargo, Go, SwiftPM, Python. Files are read, nothing is run.
// The defaults it picked are listed in `notes`, so a worker's report can say what it assumed.
//   node tools/repo-config.mjs <repo> [--coordinator <file>]              the resolved config as JSON
//   node tools/repo-config.mjs <repo> --pick build|review [--dispatch <skill>] [--skills-dir <dir>]
//                                                                         which loop a worker runs, and why
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";

export const CONFIG_FILE = ".roundhouse.json";
// Keys read now, and keys kept for later phases (accepted, not used yet). Anything else is a note, not an error.
const USED = new Set(["base", "checks", "format", "loop", "criteria", "extra_finders", "max_rounds"]);
const LATER = new Set(["fast_check", "prepush", "errors", "app", "stack", "gate"]);
export const DEFAULT_LOOPS = {build: "build-loop", review: "review-loop"};
const NAME = /^[A-Za-z0-9][\w.-]{0,39}$/;

const read = f => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const git = (repo, ...args) => { try { return execFileSync("git", ["-C", repo, ...args], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]}).trim(); } catch { return ""; } };
const tilde = p => p.replace(/^~(?=\/|$)/, os.homedir());
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// The repo's main checkout (a worktree's own path is not what `## Repos` names).
export function mainCheckout(repo) {
  const common = git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return common && path.basename(common) === ".git" ? path.dirname(common) : real(repo);
}

// Checks one .roundhouse.json; throws on a file that would make a loop run the wrong thing.
export function validateConfig(cfg) {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new Error(`${CONFIG_FILE} must hold one JSON object`);
  const notes = [];
  for (const k of Object.keys(cfg)) {
    if (LATER.has(k)) notes.push(`${CONFIG_FILE}: "${k}" is read by a later phase, ignored for now`);
    else if (!USED.has(k)) notes.push(`${CONFIG_FILE}: unknown key "${k}" ignored`);
  }
  if (cfg.base !== undefined && (typeof cfg.base !== "string" || !cfg.base.trim())) throw new Error(`${CONFIG_FILE}: "base" must be a branch name`);
  if (cfg.checks !== undefined) {
    if (!Array.isArray(cfg.checks)) throw new Error(`${CONFIG_FILE}: "checks" must be a list`);
    const seen = new Set();
    for (const c of cfg.checks) {
      if (!c || typeof c.name !== "string" || !NAME.test(c.name)) throw new Error(`${CONFIG_FILE}: each check needs a "name" (letters, digits, . _ -)`);
      if (typeof c.command !== "string" || !c.command.trim()) throw new Error(`${CONFIG_FILE}: check "${c.name}" needs a "command"`);
      if (seen.has(c.name)) throw new Error(`${CONFIG_FILE}: two checks are named "${c.name}"`);
      if (c.lock !== undefined && (typeof c.lock !== "string" || !NAME.test(c.lock))) throw new Error(`${CONFIG_FILE}: check "${c.name}": "lock" must be a name`);
      seen.add(c.name);
    }
  }
  if (cfg.loop !== undefined) {
    if (!cfg.loop || typeof cfg.loop !== "object" || Array.isArray(cfg.loop)) throw new Error(`${CONFIG_FILE}: "loop" must be {"build": "<skill>", "review": "<skill>"}`);
    for (const [k, v] of Object.entries(cfg.loop)) if (!(k in DEFAULT_LOOPS) || typeof v !== "string" || !v.trim()) throw new Error(`${CONFIG_FILE}: "loop" takes "build" and "review", each a skill name`);
  }
  if (cfg.criteria !== undefined && !["ask", "auto"].includes(cfg.criteria)) throw new Error(`${CONFIG_FILE}: "criteria" is "ask" or "auto"`);
  if (cfg.extra_finders !== undefined && !(Array.isArray(cfg.extra_finders) && cfg.extra_finders.every(s => typeof s === "string"))) throw new Error(`${CONFIG_FILE}: "extra_finders" must be a list of names`);
  if (cfg.max_rounds !== undefined && !(Number.isInteger(cfg.max_rounds) && cfg.max_rounds >= 1 && cfg.max_rounds <= 20)) throw new Error(`${CONFIG_FILE}: "max_rounds" must be a whole number from 1 to 20`);
  if (cfg.format !== undefined && typeof cfg.format !== "string") throw new Error(`${CONFIG_FILE}: "format" must be a command`);
  return notes;
}

// The `## Repos` section of a coordinator config: "- <name>: <path> - test `<command>` - push `...`".
export function reposFromCoordinator(text) {
  if (!text) return [];
  const sec = text.split(/^## /m).find(s => /^Repos\s*\n/.test(s));
  if (!sec) return [];
  const out = [];
  for (const line of sec.split("\n").slice(1)) {
    const m = /^\s*[-*]\s+([\w.-]+):\s+(\S+)(.*)$/.exec(line);
    if (!m) continue;
    const test = /\btest\s+`([^`]+)`/.exec(m[3]);
    out.push({name: m[1], path: m[2], test: test ? test[1] : null});
  }
  return out;
}

const PLACEHOLDER = /<[^>]+>/;
export function checkFromRepos(repo, coordinatorText, notes) {
  const main = real(mainCheckout(repo)), name = path.basename(main);
  const hit = reposFromCoordinator(coordinatorText).find(r => real(tilde(r.path)) === main) || reposFromCoordinator(coordinatorText).find(r => r.name === name);
  if (!hit || !hit.test) return null;
  if (PLACEHOLDER.test(hit.test)) { notes.push(`## Repos test command for ${hit.name} has placeholders (${hit.test}); not used as a check`); return null; }
  notes.push(`checks: the ## Repos test command for ${hit.name}`);
  return [{name: "test", command: hit.test}];
}

// Discovery: read the build files, pick the usual commands. Never runs anything.
export function discoverChecks(repo, notes) {
  const has = f => fs.existsSync(path.join(repo, f));
  const mk = read(path.join(repo, "Makefile"));
  if (mk) {
    const targets = new Set([...mk.matchAll(/^([A-Za-z][\w-]*):/gm)].map(m => m[1]));
    const picked = ["build", "lint", "check", "test"].filter(t => targets.has(t));
    if (picked.length) { notes.push(`checks: discovered Makefile targets ${picked.join(", ")}`); return picked.map(t => ({name: t, command: `make ${t}`})); }
  }
  const pkgText = read(path.join(repo, "package.json"));
  if (pkgText) {
    let scripts = {};
    try { scripts = JSON.parse(pkgText).scripts || {}; } catch { notes.push("package.json does not parse; skipped"); }
    const runner = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : "npm";
    const picked = ["build", "typecheck", "lint", "test"].filter(s => typeof scripts[s] === "string" && !/no test specified/.test(scripts[s]));
    if (picked.length) { notes.push(`checks: discovered package.json scripts ${picked.join(", ")} (${runner})`); return picked.map(s => ({name: s, command: s === "test" && runner === "npm" ? "npm test" : `${runner} run ${s}`})); }
  }
  const fixed = [
    ["Cargo.toml", [["build", "cargo build"], ["test", "cargo test"]]],
    ["go.mod", [["build", "go build ./..."], ["test", "go test ./..."]]],
    ["Package.swift", [["build", "swift build"], ["test", "swift test"]]],
    ["pyproject.toml", [["test", "python3 -m pytest"]]],
    ["pytest.ini", [["test", "python3 -m pytest"]]],
  ];
  for (const [file, cmds] of fixed) if (has(file)) { notes.push(`checks: discovered ${file}`); return cmds.map(([name, command]) => ({name, command})); }
  notes.push("checks: none found (no config, no ## Repos test command, no known build file)");
  return [];
}

export function defaultBase(repo) {
  const head = git(repo, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD").replace(/^refs\/remotes\/origin\//, "");
  if (head) return head;
  for (const b of ["main", "master"]) if (git(repo, "rev-parse", "--verify", "--quiet", "refs/heads/" + b) || git(repo, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/" + b)) return b;
  return "main";
}

export function coordinatorFile(env = process.env) {
  const dir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  return env.CLAUDE_COORDINATOR_CONFIG || path.join(dir, "coordinator.md");
}

// The resolved config: {repo, base, checks, format, loop, criteria, extra_finders, max_rounds, source, notes}.
export function readRepoConfig(repo, {coordinator = coordinatorFile()} = {}) {
  repo = path.resolve(repo);
  const notes = [];
  const raw = read(path.join(repo, CONFIG_FILE));
  let cfg = {}, source = "discovery";
  if (raw !== null) {
    try { cfg = JSON.parse(raw); } catch (e) { throw new Error(`${CONFIG_FILE} is not valid JSON: ${e.message}`); }
    notes.push(...validateConfig(cfg));
    source = CONFIG_FILE;
  }
  let checks = cfg.checks;
  if (!checks) {
    checks = checkFromRepos(repo, read(coordinator), notes);
    if (checks) source = source === CONFIG_FILE ? source : "## Repos";
    else checks = discoverChecks(repo, notes);
  }
  const base = cfg.base || defaultBase(repo);
  if (!cfg.base) notes.push(`base: ${base} (default)`);
  return {
    repo, base, checks: checks.map(c => ({name: c.name, command: c.command, ...(c.lock ? {lock: c.lock} : {})})),
    format: cfg.format || null, loop: cfg.loop || {}, criteria: cfg.criteria || "auto",
    extra_finders: cfg.extra_finders || [], max_rounds: cfg.max_rounds || null, source, notes,
  };
}

// Which loop a worker runs for a kind of job (design section 7). The coordinator's `## Dispatch` wins; then the repo's
// "loop"; then Roundhouse's own loop when it is installed; else none (the coordinator's checklist).
export function pickLoop({kind, dispatch, repoConfig, installed = () => true}) {
  if (!(kind in DEFAULT_LOOPS)) throw new Error(`kind is build or review, not ${kind}`);
  if (dispatch && dispatch.trim()) return {skill: dispatch.trim(), from: "dispatch"};
  const fromRepo = repoConfig && repoConfig.loop && repoConfig.loop[kind];
  if (fromRepo) return {skill: fromRepo, from: "repo"};
  if (installed(DEFAULT_LOOPS[kind])) return {skill: DEFAULT_LOOPS[kind], from: "default"};
  return {skill: null, from: "none"};
}

export function skillInstalled(skillsDir) {
  return name => fs.existsSync(path.join(skillsDir, name, "SKILL.md"));
}

function main(argv) {
  const opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const repo = argv.find((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1].startsWith("--")));
  if (!repo || argv.includes("--help")) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 10).map(l => l.replace(/^\/\/ ?/, "")).join("\n")); return repo ? 0 : 2; }
  try {
    const cfg = readRepoConfig(repo, opt("--coordinator") ? {coordinator: opt("--coordinator")} : undefined);
    if (opt("--pick")) {
      const dir = opt("--skills-dir") || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "skills");
      console.log(JSON.stringify(pickLoop({kind: opt("--pick"), dispatch: opt("--dispatch"), repoConfig: cfg, installed: skillInstalled(dir)})));
    } else console.log(JSON.stringify(cfg, null, 2));
    return 0;
  } catch (e) { console.error("repo-config: " + e.message); return 1; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) process.exit(main(process.argv.slice(2)));
