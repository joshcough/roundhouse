#!/usr/bin/env node
// tools/install.sh against a throwaway repo copy and a temp HOME (never the real ~/.claude):   node --test tools/install.test.mjs
//   - fresh install writes .installed-sum; repo moved ahead + untouched install copies silently
//   - hand edit stops and copies nothing; an install with no checksum that differs stops like before; --force overwrites
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../claude/tools/install.sh");

function rig(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "install-test-"));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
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
