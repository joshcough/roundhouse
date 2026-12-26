// tests/watch-changes.test.mjs: the Changes watcher (to-do #510, docs/plans/2026-12-15-watchers.md phase 5): its settings
// (bridge/watchers.mjs), the one-time takeover of the old Changes poll (a launch agent's plist or the profile's
// coordinator.md), tools/watch-changes.mjs's arguments for the template, and a real throwaway bridge running it with a
// fake gh and a fake glab: rows written through --change-sync-file, a lookup kept between passes, a merge seen, GitLab's
// shape, a failing pass on the Watchers line, and a poll started by hand stepping aside.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, chmodSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {watchersConfigLoad, watchersConfigPatch, watcherSettingsView, watchersLoad, changesFromPoll, changesMigrateFind, plistInfo, WATCHER_TABLE} from "../bridge/watchers.mjs";
import {pollArgs} from "../tools/watch-changes.mjs";
import {boardRouteOk} from "../bridge/board.mjs";
import {configDir} from "../tools/bridge-target.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOLS = path.join(ROOT, "tools");
const tmp = t => { const d = tempDir(t, "nr-wc-"); return d; };

test("settings: Changes is off by default (GitHub, review on, 14 days, nothing watched); a bad setting is refused by name", t => {
  const dir = tmp(t);
  assert.ok(WATCHER_TABLE.some(w => w.id === "changes" && w.script === "watch-changes.mjs" && w.config && !w.rows));
  for (const w of WATCHER_TABLE) assert.ok(boardRouteOk("POST", "/v1/watchers/" + w.id) && boardRouteOk("POST", "/v1/watchers/" + w.id + "/run"), "the Mac's board may switch " + w.id);
  assert.equal(boardRouteOk("POST", "/v1/watchers/nope"), false); assert.equal(boardRouteOk("GET", "/v1/watchers/changes"), true, "its card (to-do #710)"); assert.equal(boardRouteOk("GET", "/v1/watchers/changes/run"), false);
  let c = watchersConfigLoad(dir).changes;
  assert.deepEqual(c, {on: false, everySec: 300, forge: "github", review: true, recentDays: 14, watch: [], gitlabHost: ""});
  c = watchersConfigPatch(dir, "changes", {on: true, forge: "gitlab", gitlabHost: "git.example.com", watch: ["grp/sub/svc", "grp/sub/svc", "me/app"], recentDays: 0, review: false}).changes;
  assert.deepEqual(c, {on: true, everySec: 300, forge: "gitlab", review: false, recentDays: 0, watch: ["grp/sub/svc", "me/app"], gitlabHost: "git.example.com"});
  assert.deepEqual(watcherSettingsView(watchersConfigLoad(dir)).changes, c, "served as it is (no secrets in it)");
  for (const [p, rx] of [[{forge: "bitbucket"}, /forge is/], [{watch: ["a"]}, /watch is a list/], [{watch: ["a/../b"]}, /watch is a list/], [{watch: ["-x/y"]}, /watch is a list/], [{recentDays: 91}, /recentDays/], [{recentDays: 1.5}, /recentDays/],
    [{review: "yes"}, /review is/], [{gitlabHost: "https://x"}, /gitlabHost/], [{owners: ["me"]}, /not a setting here/], [{everySec: 30}, /every is/]]) {
    assert.throws(() => watchersConfigPatch(dir, "changes", p), rx, JSON.stringify(p));
  }
});

test("tools/watch-changes.mjs: the template's arguments from the settings (no coordinator.md; one round; the cache)", () => {
  const a = pollArgs({forge: "gitlab", review: false, recentDays: 7, watch: ["g/s/r", "o/r"]}, {node: "/n/node", bridge: "/r/tools/bridge.mjs", cache: "/s/c.json"});
  assert.deepEqual(a, ["--bridge", "/n/node /r/tools/bridge.mjs", "--forge", "gitlab", "--config", "/dev/null", "--once", "--recent-days", "7", "--review-list", "none", "--watch", "g/s/r", "--watch", "o/r", "--cache", "/s/c.json"]);
  assert.deepEqual(pollArgs({}, {node: "n", bridge: "b"}).slice(2), ["--forge", "github", "--config", "/dev/null", "--once", "--recent-days", "14"], "the defaults: GitHub, 14 days, the review list on");
});

const COORD = `# Coordinator
bridge_cli: node ~/rh/tools/bridge.mjs

## Changes
- poll: node /x/claude-skills/tools/github-changes-poll.mjs
- one: PR
- watch: none   # every PR is listed already
- watch: org/api, grp/sub/svc  # two more
- watch: bad name

## Repos
- watch: not/this
`;

test("migration: the ready-made poll's settings (forge, watch lines, recent days, review list); a poll of its own is left alone", () => {
  assert.deepEqual(changesFromPoll(COORD), {on: true, forge: "github", review: true, recentDays: 14, watch: ["org/api", "grp/sub/svc"]});
  const tpl = "## Changes\n- poll: node ~/bin/changes-poll.example.mjs --bridge \"node b.mjs\" --review-list none --watch a/b\n- forge: gitlab\n";
  assert.deepEqual(changesFromPoll(tpl, null, {GITLAB_HOST: "git.example.com"}), {on: true, forge: "gitlab", review: false, recentDays: 0, watch: ["a/b"], gitlabHost: "git.example.com"}, "the template: no recent days unless named");
  assert.equal(changesFromPoll("## Changes\n- poll: node ~/bin/my-poll.mjs\n"), null, "a script of its own");
  assert.equal(changesFromPoll("## Changes\n- poll: node ~/t/changes-poll.example.mjs --list \"tea pulls\"\n"), null, "its own list command");
  assert.equal(changesFromPoll("## Changes\n- poll: node ~/t/changes-poll.example.mjs --review-list \"x y\"\n"), null);
  assert.equal(changesFromPoll("## Changes\n- poll: node ~/t/changes-poll.example.mjs --forge gitea\n"), null);
  assert.equal(changesFromPoll("## Changes\n- poll:\n- one: PR\n"), null, "an empty poll line");
  assert.equal(changesFromPoll("# nothing here"), null);
  assert.deepEqual(changesFromPoll("", ["/s/github-changes-poll.mjs", "--recent-days", "30"]), {on: true, forge: "github", review: true, recentDays: 30, watch: []}, "a launch agent's arguments with no coordinator.md");
  assert.deepEqual(plistInfo(`<plist><dict><key>EnvironmentVariables</key><dict><key>BRIDGE_URL</key><string>http://127.0.0.1:9</string><key>A</key><string>x &amp; y</string></dict><key>ProgramArguments</key><array><string>/n/node</string><string>/a/b.mjs</string></array></dict></plist>`),
    {env: {BRIDGE_URL: "http://127.0.0.1:9", A: "x & y"}, args: ["/n/node", "/a/b.mjs"]});
});

const plist = (env, prog) => `<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>x</string><key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join("")}</dict><key>ProgramArguments</key><array>${prog.map(a => `<string>${a}</string>`).join("")}</array></dict></plist>`;

test("migration: found through the old launch agent that names THIS bridge (its port or state folder), else the bridge's own profile; once", t => {
  const home = tmp(t), agents = path.join(home, "Library/LaunchAgents"), prof = path.join(home, ".claude-x"), other = path.join(home, ".claude");
  mkdirSync(agents, {recursive: true}); mkdirSync(prof); mkdirSync(other);
  writeFileSync(path.join(prof, "coordinator.md"), COORD);
  writeFileSync(path.join(other, "coordinator.md"), "## Changes\n- poll: node /o/github-changes-poll.mjs\n- forge: gitlab\n");
  const state = path.join(home, "state");
  const find = o => changesMigrateFind({agentsDir: agents, home, port: 4321, stateDir: state, profileDir: env => configDir({env}), ...o});
  assert.equal(find(), null, "no agent, no own profile");
  writeFileSync(path.join(agents, "com.nrchat.changes.plist"), plist({BRIDGE_PORT: "9999"}, ["/n/node", "/o/github-changes-poll.mjs"]));
  assert.equal(find(), null, "another bridge's poll is not ours");
  writeFileSync(path.join(agents, "com.roundhouse.changes.x.plist"), plist({CLAUDE_CONFIG_DIR: prof, BRIDGE_URL: "http://127.0.0.1:4321"}, ["/n/node", "/x/github-changes-poll.mjs"]));
  assert.deepEqual(find(), {changes: {on: true, forge: "github", review: true, recentDays: 14, watch: ["org/api", "grp/sub/svc"]}, from: "coordinator.md"});
  rmSync(path.join(agents, "com.roundhouse.changes.x.plist"));
  writeFileSync(path.join(agents, "com.nrchat.changes.x.plist"), plist({NR_HOOK_STATE: "~/state"}, ["/n/node", "/x/github-changes-poll.mjs", "--recent-days", "3"]));
  assert.equal(find().changes.recentDays, 3, "by its state folder, ~ for home; no CLAUDE_CONFIG_DIR: ~/.claude's coordinator.md");
  assert.equal(find().changes.forge, "gitlab");
  rmSync(path.join(agents, "com.nrchat.changes.x.plist"));
  assert.equal(find({ownConfigDir: prof, ownIsThis: false}), null, "the bridge's own profile only when it names this bridge");
  assert.deepEqual(find({ownConfigDir: prof, ownIsThis: true}).changes.watch, ["org/api", "grp/sub/svc"]);

  // watchersConfigLoad: no "changes" part → taken once and written; afterwards the file decides
  const dir = path.join(home, "st"); mkdirSync(dir);
  writeFileSync(path.join(dir, "watchers.json"), JSON.stringify({ci: {on: true, owners: ["me"]}}));
  let asked = 0;
  const ctx = {changesFrom: () => { asked++; return {changes: {on: true, forge: "github", review: true, recentDays: 14, watch: ["org/api"]}, from: "coordinator.md"}; }};
  let c = watchersConfigLoad(dir, ctx);
  assert.deepEqual([c.changes.on, c.changes.watch, c.ci.on, c.migrated.from], [true, ["org/api"], true, ["coordinator.md"]]);
  const file = JSON.parse(readFileSync(path.join(dir, "watchers.json"), "utf8"));
  assert.equal(file.changes.on, true, "written at once");
  watchersConfigPatch(dir, "changes", {on: false}, ctx);
  c = watchersConfigLoad(dir, ctx);
  assert.equal(c.changes.on, false, "his off stays off: the takeover is once");
  assert.equal(asked, 1);
  // no file at all: folded together with the older migrations
  const d2 = path.join(home, "st2"); mkdirSync(d2);
  writeFileSync(path.join(d2, "ci-watch.json"), JSON.stringify({owners: ["me"]}));
  c = watchersConfigLoad(d2, ctx);
  assert.deepEqual([c.ci.on, c.changes.on, c.migrated.from], [true, true, ["ci-watch.json", "coordinator.md"]]);
  const d3 = path.join(home, "st3"); mkdirSync(d3);
  c = watchersConfigLoad(d3, {changesFrom: () => null});
  assert.equal(c.changes.on, false); assert.equal(existsSync(path.join(d3, "watchers.json")), false, "nothing found: nothing written");
  writeFileSync(path.join(d3, "watchers.json"), "{bad");
  assert.equal(watchersConfigLoad(d3, ctx).bad, true, "a broken file is never migrated over");
});

// ---------------------------------------------------------------- a real throwaway bridge, fake gh and glab
// The fakes read <dir>/world.json each call and append each call's arguments (and GITLAB_HOST) to <dir>/calls.log.
const FAKE = name => `#!${process.execPath}
const fs = require("fs"), path = require("path");
const dir = ${JSON.stringify("__DIR__")};
const a = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.log"), ${JSON.stringify(name)} + " " + a.join(" ") + (process.env.GITLAB_HOST ? " [host " + process.env.GITLAB_HOST + "]" : "") + "\\n");
const w = JSON.parse(fs.readFileSync(path.join(dir, "world.json"), "utf8"));
if (w.fail) { console.error(w.fail); process.exit(1); }
const out = v => { process.stdout.write(JSON.stringify(v === undefined ? [] : v)); process.exit(0); };
${name === "gh" ? `
if (a[0] === "api" && a[1] === "graphql") out({data: {viewer: {login: "me"}}}); // the review pass (story #178): no comments here
if (a[0] === "search" && a.includes("--review-requested")) out(w.review);
if (a[0] === "search" && a.includes("--closed")) out(w.recent);
if (a[0] === "search") out(w.mine);
if (a[0] === "pr" && a[1] === "list") out((w.watch || {})[a[a.indexOf("-R") + 1]]);
if (a[0] === "pr" && a[1] === "view") { const v = (w.view || {})[a[2]]; if (!v) { console.error("no such pull request"); process.exit(1); } out(v); }
` : `
const p = a[a.length - 1];
if (p === "user") out({username: "me"});
if (p.startsWith("merge_requests?scope=created_by_me&state=opened")) out(w.glMine);
if (p.startsWith("merge_requests?")) out([]);
const m = /merge_requests\\/(\\d+)(\\/.*)?$/.exec(p);
if (m && m[2] === "/discussions?per_page=100") out(w.glDiscussions || []);
if (m && m[2] === "/discussions?per_page=100&page=1") out(w.glDiscussions || []); // the review pass (story #178)
if (m && String(m[2] || "").startsWith("/discussions?per_page=100&page=")) out([]);
if (m && m[2] === "/approvals") out(w.glApprovals || {});
if (m) out(w.glView);
`}
console.error("fake ${name}: unknown call " + a.join(" ")); process.exit(1);
`;

function raw(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {...(data ? {"content-type": "application/json"} : {}), ...headers}}, res => {
      let text = ""; res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({status: res.statusCode, json, text}); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
}

test("bridge: the Changes watcher fills the panel with a fake gh, keeps a lookup, sees a merge, reads GitLab, shows a failure; a poll by hand steps aside", async t => {
  const fake = tmp(t), dir = tmp(t), agents = tmp(t), port = testPort();
  for (const n of ["gh", "glab"]) { writeFileSync(path.join(fake, n), FAKE(n).replace(JSON.stringify("__DIR__"), JSON.stringify(fake))); chmodSync(path.join(fake, n), 0o755); }
  const now = new Date().toISOString();
  const pr = {repository: {name: "app", nameWithOwner: "me/app"}, number: 5, title: "Add a thing", url: "https://github.com/me/app/pull/5", state: "OPEN", isDraft: false, updatedAt: now, author: {login: "me"}, commentsCount: 1};
  const view = {number: 5, title: "Add a thing", url: pr.url, state: "OPEN", isDraft: false, headRefName: "thing", baseRefName: "main", updatedAt: now, author: {login: "me"}, mergeable: "MERGEABLE",
    statusCheckRollup: [{workflowName: "CI", name: "test", conclusion: "SUCCESS", startedAt: now}], comments: [{author: {login: "rev"}, body: "looks fine", createdAt: now}], reviews: []};
  const watched = {number: 9, title: "Theirs", url: "https://github.com/me/watched/pull/9", state: "OPEN", isDraft: false, headRefName: "x", baseRefName: "main", updatedAt: now, author: {login: "other"}, statusCheckRollup: []};
  const world = w => writeFileSync(path.join(fake, "world.json"), JSON.stringify(w));
  world({mine: [pr], recent: [], review: [], watch: {"me/watched": [watched]}, view: {[pr.url]: view}});
  const st = path.join(dir, "jobs", "state");
  mkdirSync(st, {recursive: true});
  writeFileSync(path.join(st, "watchers.json"), JSON.stringify({disk: {on: false}, worktrees: {on: false}, processes: {on: false}, changes: {on: true, watch: ["me/watched"]}}));
  const env = {...process.env, PATH: fake + path.delimiter + process.env.PATH, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TICK_MS: "200",
    BRIDGE_WATCHERS_GH: path.join(fake, "no-such-gh"), BRIDGE_WATCHERS_LAUNCH_AGENTS: agents};
  delete env.WATCHER_BY_BRIDGE;
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"], {env, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  stopFirst(t, child);
  await bridgeUp(child, () => out);
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const until = async (f, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out:\n" + out); await new Promise(r => setTimeout(r, 100)); } };
  const entry = () => watchersLoad(path.join(st, "watchers-state.json")).watchers.changes;
  const runNow = async () => { const at = (entry() || {}).at || 0; const r = await raw(port, "POST", "/v1/watchers/changes/run", board, {}); assert.equal(r.status, 200, r.text); await until(() => { const e = entry(); return e && e.at > at && !e.pid; }); return entry(); };
  const rows = async () => (await raw(port, "GET", "/v1/changes")).json;
  const calls = () => existsSync(path.join(fake, "calls.log")) ? readFileSync(path.join(fake, "calls.log"), "utf8") : "";

  let e = await runNow();
  assert.equal(e.error, undefined, "a good pass:\n" + out);
  let j = await rows();
  assert.equal(j.polledBy, "bridge", "GET /v1/changes says the bridge polls");
  const mine = j.changes.find(c => c.id === "app#5"), theirs = j.changes.find(c => c.id === "watched#9");
  assert.ok(mine, JSON.stringify(j.changes));
  assert.deepEqual([mine.state, mine.source, mine.target, mine.pipeline, mine.role, mine.comments.total], ["open", "thing", "main", "passed", "mine", 1]);
  assert.deepEqual([theirs.state, theirs.role], ["open", "watch"]);
  assert.match(calls(), /gh search prs --author @me --closed >=\d{4}-\d\d-\d\d/, "the recent list: 14 days by default");
  assert.match(calls(), /gh search prs --review-requested @me/);
  assert.equal(calls().split("\n").filter(l => l.startsWith("gh pr view")).length, 1);
  const cache = path.join(st, "watch-changes-cache.json");
  assert.ok(existsSync(cache)); assert.equal(readFileSync(cache, "utf8").includes("thing"), true);

  e = await runNow();
  assert.equal(e.error, undefined);
  assert.equal(calls().split("\n").filter(l => l.startsWith("gh pr view")).length, 1, "unchanged since the last pass: not looked up again (the cache)");
  assert.equal((await rows()).changes.find(c => c.id === "app#5").source, "thing", "and still complete");

  world({mine: [], recent: [], review: [], watch: {"me/watched": [watched]}, view: {[pr.url]: {...view, state: "MERGED"}}});
  await runNow();
  assert.equal((await rows()).changes.find(c => c.id === "app#5").state, "merged", "dropped off the list: looked up, merged");

  // a poll started by hand (or by an old launch agent) steps aside while the bridge runs the watcher: no forge call
  const before = calls();
  const hand = spawnSync(process.execPath, [path.join(ROOT, "claude/templates/changes-poll.example.mjs"), "--bridge", `${process.execPath} ${path.join(TOOLS, "bridge.mjs")}`, "--config", "/dev/null", "--once"],
    {env: {...Object.fromEntries(Object.entries(env).filter(([k]) => !/^BRIDGE_/.test(k))), BRIDGE_URL: `http://127.0.0.1:${port}`, NR_HOOK_STATE: st}, encoding: "utf8"});
  assert.equal(hand.status, 0, hand.stderr);
  assert.match(hand.stdout, /the bridge runs the Changes watcher now \(Settings > Watchers\); round skipped/);
  assert.equal(calls(), before, "it asked the forge nothing");

  // GitLab: glab with its own login, a self-managed host, the MR shape
  const glUrl = "https://git.example.com/grp/sub/svc/-/merge_requests/7";
  const mr = {iid: 7, title: "Fix the thing", web_url: glUrl, state: "opened", draft: false, source_branch: "fix", target_branch: "main", source_project_id: 1, target_project_id: 1, updated_at: now, author: {username: "me"}, user_notes_count: 0, references: {full: "grp/sub/svc!7"}};
  world({glMine: [mr], glView: {...mr, head_pipeline: {status: "failed"}}, glApprovals: {approvals_required: 1, approved_by: []}});
  // the service follows the bridge's code host (story #175): the bridge is switched to GitLab, then its host named
  const host = await raw(port, "POST", "/v1/code-host", board, {host: "gitlab"});
  assert.equal(host.status, 200, host.text);
  const patch = await raw(port, "POST", "/v1/watchers/changes", board, {gitlabHost: "git.example.com", watch: []});
  assert.equal(patch.status, 200, patch.text);
  e = await runNow();
  assert.equal(e.error, undefined, out);
  const gl = (await rows()).changes.find(c => c.id === "grp/sub/svc!7");
  assert.ok(gl, JSON.stringify((await rows()).changes.map(c => c.id)));
  assert.deepEqual([gl.state, gl.source, gl.pipeline, gl.approvals], ["open", "fix", "failed", {have: 0, need: 1}]);
  assert.match(calls(), /glab api merge_requests\?scope=created_by_me&state=opened&per_page=100 \[host git\.example\.com\]/, "GITLAB_HOST from the settings");
  assert.match(calls(), /glab api merge_requests\?scope=all&state=opened&per_page=100&reviewer_username=me/);

  // a failing pass: its reason on the Watchers line, one line, no prefix
  world({fail: "HTTP 401: Bad credentials (https://git.example.com/api/v4/user)"});
  e = await runNow();
  assert.match(e.error, /^glab: HTTP 401: Bad credentials.* \(asked git\.example\.com\)$/, "glab's own line and the host asked (to-do #999)");
  const w = (await raw(port, "GET", "/v1/watchers")).json.watchers.find(x => x.id === "changes");
  assert.deepEqual([w.state, w.label], ["error", "Merge requests"], "to-do #974: named for its host, as in Settings");

  // turned off: the panel no longer says the bridge polls, and a poll by hand runs again
  assert.equal((await raw(port, "POST", "/v1/watchers/changes", board, {on: false})).status, 200);
  assert.equal((await rows()).polledBy, undefined);
});
