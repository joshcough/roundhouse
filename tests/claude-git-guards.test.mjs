#!/usr/bin/env node
// hooks/no-var-git.sh, hooks/no-cd-git.sh and tools/install-git-guards.sh:   node --test tools/git-guards.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../claude");
const run = (hook, command) => spawnSync("bash", [path.join(ROOT, "hooks", hook)], {input: JSON.stringify({tool_input: {command}}), encoding: "utf8"});

const VAR_REFUSE = [
  "R=/x; git -C $R log", "git -C ${R} log", "git -C $(pwd) status", "echo hi && git -C $R status",
  "rtk git -C $R log", "x=1\ngit -C $x log", "(git -C $R log)", "ls | git -C $R apply", `git commit -m "cost $5"`.replace("$5", "$X"),
];
const VAR_PASS = [
  "git -C /abs/path status", "echo $HOME", "ls $(pwd)", "git commit -m 'costs $5 and ${x}'", "echo git $HOME",
  "git -C /a log --format='%H $x'", "grep -r foo $HOME/src",
];
for (const c of VAR_REFUSE) test(`no-var-git refuses: ${JSON.stringify(c)}`, () => {
  const r = run("no-var-git.sh", c); assert.equal(r.status, 2); assert.match(r.stderr, /absolute/);
});
for (const c of VAR_PASS) test(`no-var-git passes: ${JSON.stringify(c)}`, () => assert.equal(run("no-var-git.sh", c).status, 0));
test("no-var-git ignores malformed input", () => {
  const r = spawnSync("bash", [path.join(ROOT, "hooks/no-var-git.sh")], {input: "not json", encoding: "utf8"});
  assert.equal(r.status, 0);
});

const CD_REFUSE = ["cd /x && git status", "cd /x; git log", "ls && cd /x && git diff", "cd /x &&\ngit status", "cd '/a b' && git status"];
const CD_PASS = ["git -C /x status", "cd /x && ls", "echo 'cd /x && git status'", "git -C /x commit -m 'cd /y && git z'", "cd /x\nls"];
for (const c of CD_REFUSE) test(`no-cd-git refuses: ${JSON.stringify(c)}`, () => assert.equal(run("no-cd-git.sh", c).status, 2));
for (const c of CD_PASS) test(`no-cd-git passes: ${JSON.stringify(c)}`, () => assert.equal(run("no-cd-git.sh", c).status, 0));

test("install-git-guards: copies, prints, --write merges once with a backup", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "git-guards-"));
  try {
    const env = {...process.env, CLAUDE_CONFIG_DIR: dir};
    const inst = (...a) => spawnSync("bash", [path.join(ROOT, "tools/install-git-guards.sh"), ...a], {env, encoding: "utf8"});
    let r = inst(); assert.equal(r.status, 0);
    assert.ok(fs.existsSync(path.join(dir, "hooks/no-var-git.sh")));
    assert.ok(!fs.existsSync(path.join(dir, "settings.json")), "print mode writes no settings");
    assert.match(r.stdout, /PreToolUse/);
    const settings = path.join(dir, "settings.json");
    fs.writeFileSync(settings, JSON.stringify({env: {A: "1"}, hooks: {PreToolUse: [{matcher: "Edit", hooks: [{type: "command", command: "/x/y.sh"}]}]}}));
    r = inst("--write"); assert.equal(r.status, 0, r.stderr);
    const once = fs.readFileSync(settings, "utf8");
    const cfg = JSON.parse(once);
    assert.equal(cfg.env.A, "1"); assert.equal(cfg.hooks.PreToolUse.length, 2);
    assert.equal(fs.readdirSync(dir).filter(f => f.startsWith("settings.json.bak-")).length, 1);
    r = inst("--write", settings); assert.equal(r.status, 0);
    assert.equal(fs.readFileSync(settings, "utf8"), once, "second run changes nothing");
    assert.equal(fs.readdirSync(dir).filter(f => f.startsWith("settings.json.bak-")).length, 1, "no second backup");
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("install-git-guards and install-load-guard: --write leaves a settings.json with ~ paths unchanged", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "guards-home-"));
  try {
    const cfgDir = path.join(home, ".claude"); fs.mkdirSync(cfgDir);
    const env = {...process.env, HOME: home, CLAUDE_CONFIG_DIR: cfgDir};
    const settings = path.join(cfgDir, "settings.json");
    const cmd = n => ({type: "command", command: "~/.claude/hooks/" + n});
    fs.writeFileSync(settings, JSON.stringify({hooks: {PreToolUse: [{matcher: "Bash", hooks: [cmd("no-var-git.sh"), cmd("no-cd-git.sh"), {type: "command", command: "$HOME/.claude/hooks/no-load-gen.sh"}]}]}}, null, 2) + "\n");
    const before = fs.readFileSync(settings, "utf8");
    for (const s of ["install-git-guards.sh", "install-load-guard.sh"]) {
      const r = spawnSync("bash", [path.join(ROOT, "tools", s), "--write"], {env, encoding: "utf8"});
      assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /already has/);
    }
    assert.equal(fs.readFileSync(settings, "utf8"), before, "settings unchanged");
    assert.equal(fs.readdirSync(cfgDir).filter(f => f.includes(".bak-")).length, 0, "no backup");
  } finally { fs.rmSync(home, {recursive: true, force: true}); }
});
