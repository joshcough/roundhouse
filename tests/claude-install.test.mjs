#!/usr/bin/env node
// tools/install.sh against a throwaway repo copy and a temp HOME (never the real ~/.claude):   node --test tools/install.test.mjs
//   - fresh install writes .installed-sum; repo moved ahead + untouched install copies silently
//   - hand edit stops and copies nothing; an install with no checksum that differs stops like before; --force overwrites
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {tempDir} from "./helpers/temp.mjs";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../claude/tools/install.sh");

function rig(t) {
  const root = tempDir(t, "install-test-");
  const repo = path.join(root, "repo"), home = path.join(root, "home");
  fs.mkdirSync(path.join(repo, "tools"), {recursive: true});
  fs.mkdirSync(path.join(repo, "skills/foo/sub"), {recursive: true});
  fs.mkdirSync(home);
  fs.copyFileSync(SCRIPT, path.join(repo, "tools/install.sh"));
  const set = (file, text) => fs.writeFileSync(path.join(repo, "skills/foo", file), text);
  set("SKILL.md", "v1\n"); set("sub/a.md", "a1\n");
  const dest = path.join(home, ".claude/skills/foo");
  const runWith = (extra, ...args) => {
    const env = {...process.env, HOME: home};
    for (const k of ["CLAUDE_SKILLS_DIR", "CLAUDE_PRIORITIES", "CLAUDE_COORDINATOR_CONFIG", "CLAUDE_CONFIG_DIR"]) delete env[k];
    return spawnSync("bash", [path.join(repo, "tools/install.sh"), ...args], {env: {...env, ...extra}, encoding: "utf8"});
  };
  const run = (...args) => runWith({}, ...args);
  return {set, dest, run, runWith, home, repo, read: f => fs.readFileSync(path.join(dest, f), "utf8")};
}

test("fresh install writes the checksum", t => {
  const r = rig(t);
  const o = r.run();
  assert.equal(o.status, 0, o.stderr);
  assert.equal(r.read("SKILL.md"), "v1\n");
  assert.match(r.read(".installed-sum"), /^[0-9a-f]{64}\n$/);
});

test("repo moved ahead, installed copy untouched: copies, exit 0", t => {
  const r = rig(t);
  r.run();
  r.set("SKILL.md", "v2\n"); r.set("sub/b.md", "b\n");
  const o = r.run();
  assert.equal(o.status, 0, o.stderr);
  assert.match(o.stdout, /updated: foo/);
  assert.equal(r.read("SKILL.md"), "v2\n");
  assert.equal(r.read("sub/b.md"), "b\n");
  assert.equal(r.run().status, 0); // and again: unchanged
});

test("hand-edited install: stops, copies nothing", t => {
  const r = rig(t);
  r.run();
  fs.writeFileSync(path.join(r.dest, "SKILL.md"), "mine\n");
  r.set("SKILL.md", "v2\n");
  const o = r.run();
  assert.equal(o.status, 1);
  assert.match(o.stderr, /Stopped: nothing copied/);
  assert.equal(r.read("SKILL.md"), "mine\n");
});

test("no checksum and differs: stops like before; --force overwrites and writes one", t => {
  const r = rig(t);
  r.run();
  fs.rmSync(path.join(r.dest, ".installed-sum"));
  r.set("SKILL.md", "v2\n");
  const o = r.run();
  assert.equal(o.status, 1);
  assert.equal(r.read("SKILL.md"), "v1\n");
  const f = r.run("--force");
  assert.equal(f.status, 0, f.stderr);
  assert.equal(r.read("SKILL.md"), "v2\n");
  assert.match(r.read(".installed-sum"), /^[0-9a-f]{64}\n$/);
});

test("--force overwrites a hand edit", t => {
  const r = rig(t);
  r.run();
  fs.writeFileSync(path.join(r.dest, "SKILL.md"), "mine\n");
  assert.equal(r.run("--force").status, 0);
  assert.equal(r.read("SKILL.md"), "v1\n");
});

test("CLAUDE_CONFIG_DIR (a second profile): skills, priorities and coordinator config go there, ~/.claude untouched", t => {
  const r = rig(t);
  const cdir = path.join(r.home, ".claude-home");
  fs.mkdirSync(path.join(r.repo, "profiles")); fs.writeFileSync(path.join(r.repo, "profiles/home.yml"), "env: home\n");
  fs.mkdirSync(path.join(r.repo, "templates")); fs.writeFileSync(path.join(r.repo, "templates/coordinator.home.md"), "# c\n");
  const o = r.runWith({CLAUDE_CONFIG_DIR: cdir}, "home", "--config", "home");
  assert.equal(o.status, 0, o.stderr);
  assert.equal(fs.readFileSync(path.join(cdir, "skills/foo/SKILL.md"), "utf8"), "v1\n");
  assert.ok(fs.existsSync(path.join(cdir, "priorities.yml")));
  assert.ok(fs.existsSync(path.join(cdir, "coordinator.md")));
  assert.ok(!fs.existsSync(path.join(r.home, ".claude")));
});

// The dev skills (to-do #535): this repo's real claude/ folder, installed into a temp config dir.
function devRig(t) {
  const root = tempDir(t, "install-dev-");
  const cdir = path.join(root, "claude");
  const run = (...args) => {
    const env = {...process.env, HOME: root, CLAUDE_CONFIG_DIR: cdir};
    for (const k of ["CLAUDE_SKILLS_DIR", "CLAUDE_PRIORITIES", "CLAUDE_COORDINATOR_CONFIG", "CLAUDE_AGENTS_DIR"]) delete env[k];
    return spawnSync("bash", [SCRIPT, ...args], {env, encoding: "utf8"});
  };
  return {cdir, run};
}

test("dev skills: a plain install brings build-loop, review-loop, _loop (with where it came from) and both agents", t => {
  const r = devRig(t);
  const o = r.run();
  assert.equal(o.status, 0, o.stderr);
  for (const s of ["coordinator", "build-loop", "review-loop"]) assert.ok(fs.existsSync(path.join(r.cdir, "skills", s, "SKILL.md")), s);
  assert.ok(fs.existsSync(path.join(r.cdir, "skills/_loop/rules.md")));
  const from = fs.readFileSync(path.join(r.cdir, "skills/_loop/.installed-from"), "utf8").trim();
  assert.ok(fs.existsSync(path.join(from, "tools/loop-ledger.mjs")), from);
  for (const a of ["rh-builder.md", "rh-verifier.md"]) assert.ok(fs.existsSync(path.join(r.cdir, "agents", a)), a);
  // the stories skill comes with every install and knows where tools/stories.mjs is
  const skill = fs.readFileSync(path.join(r.cdir, "skills/stories/SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: stories\ndescription: .{100,}\n---\n/);
  assert.match(skill, /## Story or to-do\?\n\n- \*\*A story\*\*: one outcome the user would notice[\s\S]*- \*\*A to-do only\*\*: a chore/);
  assert.ok(fs.existsSync(path.join(fs.readFileSync(path.join(r.cdir, "skills/stories/.installed-from"), "utf8").trim(), "tools/stories.mjs")));
  const again = r.run();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /unchanged: _loop/);
  assert.match(again.stdout, /unchanged: agent rh-verifier\.md/);
});

test("dev skills: a hand-edited agent stops the install; --force puts the repo's back", t => {
  const r = devRig(t);
  assert.equal(r.run().status, 0);
  const a = path.join(r.cdir, "agents/rh-builder.md");
  fs.appendFileSync(a, "my edit\n");
  const o = r.run();
  assert.equal(o.status, 1);
  assert.match(o.stdout, /rh-builder\.md differs from the repo/);
  assert.match(fs.readFileSync(a, "utf8"), /my edit/);
  assert.equal(r.run("--force").status, 0);
  assert.doesNotMatch(fs.readFileSync(a, "utf8"), /my edit/);
});

test("dev skills: --no-dev-skills leaves the loops and the agents out; naming one with it is refused; naming one brings _loop", t => {
  const r = devRig(t);
  const o = r.run("--no-dev-skills");
  assert.equal(o.status, 0, o.stderr);
  assert.ok(fs.existsSync(path.join(r.cdir, "skills/coordinator/SKILL.md")));
  assert.ok(fs.existsSync(path.join(r.cdir, "skills/stories/SKILL.md")), "stories is not a dev skill");
  for (const s of ["build-loop", "review-loop", "_loop"]) assert.ok(!fs.existsSync(path.join(r.cdir, "skills", s)), s);
  assert.ok(!fs.existsSync(path.join(r.cdir, "agents")));
  assert.equal(r.run("--no-dev-skills", "build-loop").status, 2);
  const one = r.run("review-loop");
  assert.equal(one.status, 0, one.stderr);
  assert.ok(fs.existsSync(path.join(r.cdir, "skills/_loop/rules.md")));
  assert.ok(fs.existsSync(path.join(r.cdir, "agents/rh-verifier.md")));
});

test("--config with a coordinator.md already there: a heading new in the template is appended and named, the user's lines kept; a rerun says kept (story #360)", t => {
  const r = rig(t);
  fs.copyFileSync(path.resolve(path.dirname(SCRIPT), "coordinator-config.mjs"), path.join(r.repo, "tools/coordinator-config.mjs"));
  fs.mkdirSync(path.join(r.repo, "templates"));
  fs.writeFileSync(path.join(r.repo, "templates/coordinator.generic.md"), "## Limits\n\n- workers: 3\n\n## Brand new\n\n- example: x\n");
  const cfg = path.join(r.home, ".claude/coordinator.md"), mine = "bridge_cli: node /x/bridge.mjs\n\n## Repos\n\n- mine: ~/code/mine\n";
  fs.mkdirSync(path.dirname(cfg), {recursive: true}); fs.writeFileSync(cfg, mine);
  const o = r.run("--config", "generic");
  assert.equal(o.status, 0, o.stderr);
  assert.match(o.stdout, /added to .*coordinator\.md: ## Brand new/);
  assert.equal(fs.readFileSync(cfg, "utf8"), mine + "\n## Brand new\n\n- example: x\n");
  const again = r.run("--config", "generic");
  assert.match(again.stdout, /kept: .*coordinator\.md/);
  assert.equal(fs.readFileSync(cfg, "utf8"), mine + "\n## Brand new\n\n- example: x\n");
});
