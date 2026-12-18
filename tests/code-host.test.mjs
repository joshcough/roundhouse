// tests/code-host.test.mjs: story #175 (docs/plans/2026-12-16-code-host.md): each bridge has one code host, GitHub or
// GitLab, and its watchers, their settings and its add-ons offer only what works with it. Each test names the criterion
// it proves. The pure parts first (bridge/codehost.mjs, bridge/watchers.mjs, bridge/addons.mjs,
// tools/todo-sources-poll.mjs), then a throwaway bridge switched from GitHub to GitLab and back, with a fake gh and glab
// and fake watcher scripts (never the real CLIs, never a live bridge).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {CODE_HOSTS, CODE_HOST_FILE, codeHostLoad, codeHostSave, codeHostCheck, codeHostView} from "../bridge/codehost.mjs";
import {watchersConfigLoad, watchersConfigPatch, watchersConfigFile, watcherSettingsView, watchersViewAll, watcherAbout, watchersHostSwitch, codeHostStopped, watcherScheduler, watcherOnHost, WATCHER_TABLE} from "../bridge/watchers.mjs";
import {addonManifestCheck, createAddons, ADDON_HOSTS, CORE_ROUTES} from "../bridge/addons.mjs";
import {forHost} from "../tools/todo-sources-poll.mjs";
import {addonsBridge, FIXTURES, until} from "./helpers/addons-bridge.mjs";
import {tempDir} from "./helpers/temp.mjs";

const HOSTED = new URL("./fixtures/addons-hosted", import.meta.url).pathname;
const read = f => JSON.parse(fs.readFileSync(f, "utf8"));
const write = (f, j) => { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, JSON.stringify(j)); };

test("AC1: the code host is one setting, GitHub or GitLab: saved, read back, guessed from a GitLab Changes watcher, GitHub by default", t => {
  const dir = tempDir(t, "rh-ch-");
  assert.deepEqual(CODE_HOSTS.map(h => h.id), ["github", "gitlab"]);
  assert.deepEqual(ADDON_HOSTS, CODE_HOSTS.map(h => h.id), "add-on manifests name the same hosts");
  assert.deepEqual(codeHostLoad(dir), {host: "github", from: "default"});
  write(path.join(dir, "watchers.json"), {changes: {on: true, forge: "gitlab"}});
  assert.deepEqual(codeHostLoad(dir), {host: "gitlab", from: "guess"}, "a bridge already on GitLab is a GitLab bridge");
  codeHostSave(dir, "github");
  assert.deepEqual(codeHostLoad(dir), {host: "github", from: "file"});
  assert.equal(fs.statSync(path.join(dir, CODE_HOST_FILE)).mode & 0o777, 0o600);
  assert.throws(() => codeHostCheck("bitbucket"), /github.*gitlab/);
  assert.throws(() => codeHostSave(dir, "x"));
  fs.writeFileSync(path.join(dir, CODE_HOST_FILE), "{nope");
  const bad = codeHostLoad(dir);
  assert.equal(bad.host, "gitlab"); assert.match(bad.bad, /does not name GitHub or GitLab/);
  const v = codeHostView({host: "gitlab", from: "file"}, true);
  assert.deepEqual([v.label, v.editable, v.hosts.map(h => h.label)], ["GitLab", true, ["GitHub", "GitLab"]]);
  assert.ok(CORE_ROUTES.includes("code-host"), "no add-on may take /v1/code-host");
});

test("AC2: on a GitLab bridge the GitHub-only watchers are off, not served, refused, and come back as they were on GitHub", t => {
  const dir = tempDir(t, "rh-ch-");
  watchersConfigPatch(dir, "ci", {on: true, owners: ["acme"]});
  watchersConfigPatch(dir, "stories", {on: true, repos: ["acme/app"]});
  const gl = {host: "gitlab"}, gh = {host: "github"};
  const cfg = watchersConfigLoad(dir, gl);
  for (const id of ["stories", "minutes"]) { assert.equal(cfg[id].on, false, id + " off on GitLab"); assert.equal(cfg[id].offHost, true); assert.equal(watcherOnHost(id, "gitlab"), false); }
  for (const id of ["ci", "issues", "changes", "relay", "disk", "worktrees", "work"]) assert.equal(watcherOnHost(id, "gitlab"), true, id + " works on GitLab");
  assert.equal(cfg.ci.on, true, "to-do #974: CI failures works on GitLab too (its pipelines)");
  assert.deepEqual(Object.keys(watcherSettingsView(cfg, "gitlab")).sort(), ["changes", "ci", "disk", "issues", "relay", "work", "worktrees"]);
  assert.deepEqual(watchersViewAll({watchers: {}}, cfg, Date.now()).watchers.map(w => w.id).sort(), ["changes", "ci", "disk", "issues", "relay", "work", "worktrees"]);
  assert.equal(cfg.changes.forge, "gitlab", "the Changes service follows the host");
  assert.throws(() => watchersConfigPatch(dir, "stories", {on: true}, gl), e => e.code === 409 && /Stories works with GitHub only; this bridge's code host is GitLab/.test(e.message));
  assert.throws(() => watchersConfigPatch(dir, "changes", {forge: "github"}, gl), /follows the bridge's code host/);
  // a change to another watcher on GitLab writes the file; CI's own on survives it
  watchersConfigPatch(dir, "disk", {minFreePct: 5}, gl);
  const file = read(path.join(dir, "watchers.json"));
  assert.equal(file.stories.on, true, "his Stories switch is kept in the file"); assert.equal(file.stories.offHost, undefined); assert.equal(file.minutes.on, undefined, "minutes still follows its default");
  const back = watchersConfigLoad(dir, gh);
  assert.deepEqual([back.ci.on, back.stories.on, back.minutes.on, back.changes.forge], [true, true, true, "github"], "back on GitHub, as he left it");
  assert.deepEqual(Object.keys(watcherSettingsView(back, "github")).length, WATCHER_TABLE.length);
  assert.deepEqual(codeHostStopped(cfg, "gitlab"), ["Stories", "Actions minutes"]);
  // the issues watcher's counts and card name only the host's list; its poll reads only that list
  watchersConfigPatch(dir, "issues", {}, gh);
  const j = read(path.join(dir, "watchers.json")); j.issues = {on: true, github: ["acme/app", "acme/lib"], gitlab: [{host: "gitlab.example.com", project: "g/p"}]}; write(path.join(dir, "watchers.json"), j);
  const c2 = watchersConfigLoad(dir, gl);
  assert.deepEqual(watcherSettingsView(c2, "gitlab").issues.sources, {github: 0, gitlab: 1, plans: 0, jira: false});
  assert.deepEqual(watcherSettingsView(c2, "github").issues.sources, {github: 2, gitlab: 0, plans: 0, jira: false});
  assert.equal(watcherAbout("issues", c2, "gitlab").next, "1 GitLab project");
  assert.ok(codeHostStopped(c2, "gitlab").includes("2 GitHub repos of Issues and plans"));
  const both = {github: ["a/b"], gitlab: [{host: "h", project: "g/p"}], plans: [], jira: null};
  assert.deepEqual([forHost(both, "gitlab").github, forHost(both, "github").gitlab, forHost(both, undefined).github], [[], [], ["a/b"]]);
});

test("AC2: the scheduler never runs an off-host watcher, refuses Run now for one, and tells each pass its host", t => {
  const dir = tempDir(t, "rh-ch-");
  watchersConfigPatch(dir, "ci", {on: true, owners: ["acme"]});
  watchersConfigPatch(dir, "stories", {on: true, repos: ["acme/app"]});
  watchersConfigPatch(dir, "changes", {on: true});
  let host = "gitlab";
  const spawned = [];
  const spawn = (cmd, args, o) => { spawned.push({args, env: o.env}); const kid = {pid: 4242, on() {}, stdout: null, stderr: null}; return kid; };
  const s = watcherScheduler({stateFile: path.join(dir, "watchers-state.json"), configDir: dir, toolsDir: "/tools", node: "/node", spawn, kill: () => {}, now: () => 1, configCtx: () => ({host}), setTimer: () => 0, clearTimer: () => {}});
  assert.throws(() => s.runNow("stories"), e => e.code === 409);
  assert.deepEqual(s.runNow("changes"), {started: true});
  const pass = spawned[0];
  assert.ok(pass.args.some(a => a.endsWith("watch-changes.mjs")));
  assert.equal(pass.env.WATCHER_HOST, "gitlab");
  assert.equal(JSON.parse(pass.env.WATCHER_CONFIG).forge, "gitlab");
  // to-do #974: CI failures on a GitLab bridge runs the GitLab pipelines script, on GitHub the Actions one
  s.stop(); fs.rmSync(path.join(dir, "watchers-state.json"), {force: true});
  assert.deepEqual(s.runNow("ci"), {started: true});
  assert.ok(spawned[1].args.some(a => a.endsWith("gitlab-ci-watch.mjs")), spawned[1].args.join(" "));
  s.stop(); host = "github"; fs.rmSync(path.join(dir, "watchers-state.json"), {force: true});
  assert.deepEqual(s.runNow("ci"), {started: true});
  assert.ok(spawned[2].args.some(a => /\/ci-watch\.mjs$/.test(a)), spawned[2].args.join(" "));
  assert.doesNotThrow(() => s.stop());
});

test("AC2: an add-on whose manifest names other code hosts is not listed, cannot be changed, and its routes answer 503", async t => {
  const base = {id: "xx", name: "X", version: "1", api: 1};
  assert.deepEqual(addonManifestCheck({...base, hosts: ["gitlab"]}).manifest.hosts, ["gitlab"]);
  for (const h of [[], ["svn"], "github", ["github", "github"]]) assert.match(addonManifestCheck({...base, hosts: h}).error, /hosts is a list of code hosts/);
  assert.equal(addonManifestCheck(base).manifest.hosts, undefined, "no hosts: every host");
  const dir = tempDir(t, "rh-ch-");
  let host = "gitlab";
  const a = createAddons({stateDir: dir, dirs: [{dir: HOSTED, source: "builtin"}, {dir: FIXTURES, source: "builtin"}], host: () => host});
  await a.load();
  assert.deepEqual(a.view().addons.map(x => x.id), ["echo"], "GitLab: the GitHub-only add-on is not offered");
  assert.equal(a.isOn("hubonly"), false);
  assert.throws(() => a.patch("hubonly", {on: true}), e => e.code === 404);
  host = "github";
  assert.deepEqual(a.view().addons.map(x => x.id).sort(), ["echo", "hubonly"]);
});

test("watchKept: a host change moves the Changes watcher's watched repos with the host, and leaves a broken file alone", t => {
  const dir = tempDir(t, "rh-ch-");
  watchersConfigPatch(dir, "changes", {on: true, watch: ["acme/app"]}, {host: "github"});
  assert.equal(watchersHostSwitch(dir, "github", "gitlab"), true);
  let c = watchersConfigLoad(dir, {host: "gitlab"});
  assert.deepEqual([c.changes.watch, c.changes.watchKept], [[], {github: ["acme/app"]}]);
  assert.equal(watcherSettingsView(c, "gitlab").changes.watchKept, undefined, "never served");
  watchersConfigPatch(dir, "changes", {watch: ["grp/sub/proj"]}, {host: "gitlab"});
  watchersHostSwitch(dir, "gitlab", "github");
  c = watchersConfigLoad(dir, {host: "github"});
  assert.deepEqual([c.changes.watch, c.changes.watchKept], [["acme/app"], {gitlab: ["grp/sub/proj"]}]);
  assert.deepEqual(watchersConfigFile(c).changes.watchKept, {gitlab: ["grp/sub/proj"]});
  fs.writeFileSync(path.join(dir, "watchers.json"), "{broken");
  assert.equal(watchersHostSwitch(dir, "github", "gitlab"), false);
  assert.equal(fs.readFileSync(path.join(dir, "watchers.json"), "utf8"), "{broken");
});

// A throwaway bridge with fake gh and glab and fake watcher scripts: the Changes pass writes what it was given.
function fakes(t) {
  const tools = tempDir(t, "rh-ch-tools-");
  const ok = `console.log("WATCHER-RESULT " + JSON.stringify({rows: []}));\n`;
  for (const f of ["watch-disk.mjs", "watch-worktrees.mjs", "watch-relay.mjs", "watch-minutes.mjs", "ci-watch.mjs", "gitlab-ci-watch.mjs", "todo-sources-poll.mjs", "stories-poll.mjs"]) fs.writeFileSync(path.join(tools, f), ok);
  fs.writeFileSync(path.join(tools, "watch-changes.mjs"), `import fs from "node:fs";
// The bridge spawns this detached, so killing the bridge at the end of a test does not kill a pass still starting up
// (slow on a loaded Mac): it is then an orphan (parent 1) and must not write into a state folder that is being removed
// (an ENOTEMPTY hook failure, to-do #1406).
if (process.ppid !== 1) try { fs.writeFileSync(process.env.NR_HOOK_STATE + "/changes-pass.json", JSON.stringify({config: JSON.parse(process.env.WATCHER_CONFIG || "{}"), host: process.env.WATCHER_HOST || ""})); } catch { /* the folder is gone */ }
`);
  const gh = path.join(tools, "fake-gh"), glab = path.join(tools, "fake-glab");
  fs.writeFileSync(gh, "#!/bin/sh\ncase \"$*\" in *orgs*) echo acme;; *) echo hubber;; esac\n", {mode: 0o755});
  fs.writeFileSync(glab, "#!/bin/sh\necho '{\"username\": \"labber\"}'\n", {mode: 0o755});
  return {BRIDGE_WATCHERS_TOOLS: tools, BRIDGE_WATCHERS_GH: gh, BRIDGE_WATCHERS_GLAB: glab, BRIDGE_WATCHERS_TICK_MS: "200"};
}

test("AC1 AC2 AC4: a throwaway bridge switched to GitLab turns on the Changes watcher for GitLab, runs its pass at once, and offers nothing GitHub-only; back on GitHub all is as it was", async t => {
  const b = await addonsBridge(t, {env: fakes(t), dirs: [FIXTURES, HOSTED], before: s => write(path.join(s, "watchers.json"), {ci: {on: true, owners: ["acme"]}, changes: {watch: ["acme/app"]}})});
  let r = await b.req("GET", "/v1/code-host");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.host, r.json.from, r.json.editable, r.json.stopped], ["github", "default", false, []]);
  let w = (await b.keyed("GET", "/v1/watchers?settings=1")).json;
  assert.deepEqual([w.host.id, w.gh.login, w.glab], ["github", "hubber", undefined]);
  assert.deepEqual([w.codeHost.host, w.codeHost.editable, w.codeHost.hosts.length], ["github", true, 2], "the board reads the setting on its Watchers page");
  assert.deepEqual(w.codeHost.preview, {gitlab: {hides: ["Stories", "Actions minutes", "Merge queue", "Decisions files"], turnsOn: ["changes"], shows: [], restores: {}}}, "what a change would do, said before it is made");
  assert.ok(w.settings.ci && w.settings.stories && w.settings.minutes);
  assert.equal(w.settings.changes.on, false, "off until something turns it on");
  assert.ok((await b.keyed("GET", "/v1/addons")).json.addons.some(a => a.id === "hubonly"));
  // the app's board may not change it
  assert.equal((await b.app("POST", "/v1/code-host", {host: "gitlab"})).status, 403);
  assert.equal((await b.keyed("POST", "/v1/code-host", {host: "svn"})).status, 400);

  r = await b.keyed("POST", "/v1/code-host", {host: "gitlab"});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.host, r.json.label, r.json.from, r.json.turnedOn], ["gitlab", "GitLab", "file", ["changes"]]);
  assert.deepEqual(r.json.stopped, ["Actions minutes"]);
  // AC4: its first pass ran at once, for GitLab, with no GitHub repo left to watch
  const pass = await until(() => { try { return read(path.join(b.state, "changes-pass.json")); } catch { return null; } }, 15000);
  assert.deepEqual([pass.host, pass.config.forge, pass.config.on, pass.config.watch], ["gitlab", "gitlab", true, []]);
  // AC2: nothing GitHub-only is served or accepted
  w = (await b.keyed("GET", "/v1/watchers?settings=1")).json;
  assert.deepEqual([w.host.id, w.glab.login, w.gh], ["gitlab", "labber", undefined]);
  assert.deepEqual(Object.keys(w.settings).sort(), ["changes", "ci", "disk", "issues", "relay", "work", "worktrees"]);
  assert.ok(!w.watchers.some(x => ["stories", "minutes"].includes(x.id)));
  assert.deepEqual(w.host, {id: "gitlab", label: "GitLab", plan: false, hiddenTabs: [], dismissedFinished: []}, "to-do #974: no Plan lane where stories cannot work");
  assert.deepEqual((await b.keyed("GET", "/v1/watchers")).json.host, {id: "gitlab", label: "GitLab", plan: false, hiddenTabs: [], dismissedFinished: []}, "the plain list the boards poll says it too");
  assert.equal((await b.keyed("POST", "/v1/watchers/stories", {on: true})).status, 409);
  assert.equal((await b.keyed("POST", "/v1/watchers/stories/run", {})).status, 409);
  assert.equal((await b.keyed("GET", "/v1/watchers/stories")).status, 404);
  assert.ok(!(await b.keyed("GET", "/v1/addons")).json.addons.some(a => a.id === "hubonly"));
  assert.equal((await b.req("GET", "/v1/hubonly")).status, 503);
  assert.match(b.out(), /code host: GitHub → GitLab; turned on: changes/);

  // the same host again changes nothing
  assert.deepEqual((await b.keyed("POST", "/v1/code-host", {host: "gitlab"})).json.turnedOn, []);
  // back to GitHub: CI as he left it, the watched repo back
  assert.deepEqual(read(path.join(b.state, "code-host.json")).back, {github: {changes: false}});
  assert.deepEqual((await b.keyed("GET", "/v1/watchers?settings=1")).json.codeHost.preview.github, {hides: [], turnsOn: [], shows: ["Stories", "Actions minutes", "Merge queue", "Decisions files"], restores: {changes: false}}, "the way back says what it brings back and puts back");
  r = await b.keyed("POST", "/v1/code-host", {host: "github"});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.turnedOn, r.json.restored], [[], ["changes"]], "a host tried and left again leaves nothing on");
  assert.equal(read(path.join(b.state, "code-host.json")).back, undefined);
  const cfg = read(path.join(b.state, "watchers.json"));
  assert.deepEqual([cfg.ci.on, cfg.changes.watch, cfg.changes.watchKept], [true, ["acme/app"], undefined]);
  w = (await b.keyed("GET", "/v1/watchers?settings=1")).json;
  assert.ok(w.settings.ci.on && w.settings.stories); assert.equal(w.settings.changes.forge, "github"); assert.equal(w.settings.changes.on, false, "off again, as it was before GitLab was tried");
});

test("a host change drops the old host's open changes from the Changes panel and never rewrites a broken watchers.json", async t => {
  const rows = {last: 3, changes: [
    {id: "acme/app#1", title: "gh open", state: "open", url: "https://github.com/acme/app/pull/1", repo: "acme/app"},
    {id: "acme/app#2", title: "gh merged", state: "merged", url: "https://github.com/acme/app/pull/2", repo: "acme/app"},
    {id: "grp/proj!3", title: "gl open", state: "open", url: "https://gitlab.example.com/grp/proj/-/merge_requests/3", repo: "grp/proj"},
  ]};
  const b = await addonsBridge(t, {env: fakes(t), before: s => { write(path.join(s, "changes.json"), rows); fs.mkdirSync(s, {recursive: true}); fs.writeFileSync(path.join(s, "watchers.json"), "{broken"); }});
  const r = await b.keyed("POST", "/v1/code-host", {host: "gitlab"});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.turnedOn, [], "a broken watchers.json: nothing turned on");
  assert.match(r.json.watchersBad, /does not parse/);
  assert.equal(fs.readFileSync(path.join(b.state, "watchers.json"), "utf8"), "{broken", "left as it was");
  // the broken file kept the rest of the switch from running; with a good file the old host's open rows go
  write(path.join(b.state, "watchers.json"), {});
  await b.keyed("POST", "/v1/code-host", {host: "github"});
  write(path.join(b.state, "changes.json"), rows);
  await b.keyed("POST", "/v1/code-host", {host: "gitlab"});
  assert.deepEqual(read(path.join(b.state, "changes.json")).changes.map(c => c.id), ["acme/app#2", "grp/proj!3"]);
});
