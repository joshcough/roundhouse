// tests/repo-config.test.mjs: tools/repo-config.mjs (to-do #535): .roundhouse.json first, then the coordinator's
// ## Repos test command, then discovery from build files (read, never run); which loop a worker runs (Dispatch wins).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {readRepoConfig, validateConfig, reposFromCoordinator, pickLoop, discoverChecks} from "../tools/repo-config.mjs";
import {gitRepo} from "./helpers/git-repo.mjs";

const NO_COORD = "/nonexistent/coordinator.md";

test(".roundhouse.json wins: its checks, base and loop are used and nothing is discovered", t => {
  const r = gitRepo(t, {"package.json": JSON.stringify({scripts: {test: "node t.js"}}),
    ".roundhouse.json": JSON.stringify({base: "develop", checks: [{name: "unit", command: "make unit", lock: "db"}], loop: {review: "team-review"}, criteria: "ask"})});
  const c = readRepoConfig(r.dir, {coordinator: NO_COORD});
  assert.equal(c.source, ".roundhouse.json");
  assert.equal(c.base, "develop");
  assert.deepEqual(c.checks, [{name: "unit", command: "make unit", lock: "db"}]);
  assert.deepEqual(c.loop, {review: "team-review"});
  assert.equal(c.criteria, "ask");
});

test("a bad .roundhouse.json stops with the reason instead of guessing", t => {
  const r = gitRepo(t, {".roundhouse.json": "{nope"});
  assert.throws(() => readRepoConfig(r.dir, {coordinator: NO_COORD}), /not valid JSON/);
  assert.throws(() => validateConfig({checks: [{name: "a b", command: "x"}]}), /each check needs a "name"/);
  assert.throws(() => validateConfig({checks: [{name: "a", command: ""}]}), /needs a "command"/);
  assert.throws(() => validateConfig({checks: [{name: "a", command: "x"}, {name: "a", command: "y"}]}), /two checks/);
  assert.throws(() => validateConfig({loop: {ship: "x"}}), /"loop" takes "build" and "review"/);
  assert.throws(() => validateConfig({criteria: "maybe"}), /"ask" or "auto"/);
  assert.throws(() => validateConfig({max_rounds: 0}), /max_rounds/);
  assert.deepEqual(validateConfig({app: {}, frob: 1}), ['.roundhouse.json: "app" is read by a later phase, ignored for now', '.roundhouse.json: unknown key "frob" ignored']);
});

test("no config file: the coordinator's ## Repos test command for this repo is the check", t => {
  const r = gitRepo(t, {"package.json": JSON.stringify({scripts: {test: "node t.js"}})});
  const coord = path.join(r.dir, "..", path.basename(r.dir) + "-coord.md");
  fs.writeFileSync(coord, `# c\n\n## Repos\n\n- other: /x/other - test \`make\`\n- mine: ${r.dir} - test \`npm run ci\` - push \`git push\`\n\n## Models\n`);
  t.after(() => fs.rmSync(coord, {force: true}));
  const c = readRepoConfig(r.dir, {coordinator: coord});
  assert.equal(c.source, "## Repos");
  assert.deepEqual(c.checks, [{name: "test", command: "npm run ci"}]);
  assert.ok(c.notes.some(n => /## Repos test command for mine/.test(n)));
});

test("## Repos lines parse; a command with <placeholders> is not used as a check", t => {
  assert.deepEqual(reposFromCoordinator("## Repos\n- a: ~/a - test `x y` - push `z`\n- b: /b\n## Next\n- c: /c - test `q`"), [{name: "a", path: "~/a", test: "x y"}, {name: "b", path: "/b", test: null}]);
  const r = gitRepo(t, {"Makefile": "test:\n\techo ok\n"});
  const coord = path.join(r.dir, "..", path.basename(r.dir) + "-coord2.md");
  fs.writeFileSync(coord, `## Repos\n- ${path.basename(r.dir)}: /elsewhere - test \`tools/test.sh <names>\`\n`);
  t.after(() => fs.rmSync(coord, {force: true}));
  const c = readRepoConfig(r.dir, {coordinator: coord});
  assert.deepEqual(c.checks, [{name: "test", command: "make test"}], "fell through to discovery");
  assert.ok(c.notes.some(n => /placeholders/.test(n)));
});

test("discovery reads Makefile, package.json, Cargo, Go, SwiftPM and Python files; with none, no checks and a note", t => {
  const r = gitRepo(t);
  const notes = [];
  assert.deepEqual(discoverChecks(r.dir, notes), []);
  assert.match(notes[0], /none found/);
  r.write("package.json", JSON.stringify({scripts: {build: "tsc", test: "echo \"Error: no test specified\" && exit 1", lint: "eslint ."}}));
  assert.deepEqual(discoverChecks(r.dir, []), [{name: "build", command: "npm run build"}, {name: "lint", command: "npm run lint"}]);
  r.write("pnpm-lock.yaml", "");
  assert.equal(discoverChecks(r.dir, [])[0].command, "pnpm run build");
  r.write("Makefile", "build:\n\tx\ntest: build\n\ty\n");
  assert.deepEqual(discoverChecks(r.dir, []).map(c => c.command), ["make build", "make test"], "Makefile first");
  const g = gitRepo(t, {"go.mod": "module x\n"});
  assert.deepEqual(discoverChecks(g.dir, []).map(c => c.command), ["go build ./...", "go test ./..."]);
});

test("the base defaults to main when nothing names one, and says so", t => {
  const r = gitRepo(t);
  const c = readRepoConfig(r.dir, {coordinator: NO_COORD});
  assert.equal(c.base, "main");
  assert.ok(c.notes.includes("base: main (default)"));
});

test("pickLoop: Dispatch wins over the repo file; the repo file over Roundhouse's default; nothing installed is none", () => {
  const repoConfig = {loop: {build: "team-build"}};
  assert.deepEqual(pickLoop({kind: "build", dispatch: "my-skill", repoConfig}), {skill: "my-skill", from: "dispatch"});
  assert.deepEqual(pickLoop({kind: "build", repoConfig}), {skill: "team-build", from: "repo"});
  assert.deepEqual(pickLoop({kind: "review", repoConfig}), {skill: "review-loop", from: "default"});
  assert.deepEqual(pickLoop({kind: "review", repoConfig, installed: () => false}), {skill: null, from: "none"});
  assert.throws(() => pickLoop({kind: "ship"}), /build or review/);
});

test("CLI: prints the config, and --pick with a skills dir", t => {
  const r = gitRepo(t, {".roundhouse.json": JSON.stringify({checks: [{name: "t", command: "true"}]})});
  const cli = new URL("../tools/repo-config.mjs", import.meta.url).pathname;
  const a = spawnSync(process.execPath, [cli, r.dir, "--coordinator", NO_COORD], {encoding: "utf8"});
  assert.equal(a.status, 0, a.stderr);
  assert.equal(JSON.parse(a.stdout).checks[0].name, "t");
  const empty = path.join(r.dir, ".git", "no-skills");
  const b = spawnSync(process.execPath, [cli, r.dir, "--coordinator", NO_COORD, "--pick", "build", "--skills-dir", empty], {encoding: "utf8"});
  assert.deepEqual(JSON.parse(b.stdout), {skill: null, from: "none"});
});
