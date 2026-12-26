// tests/watcher-cards.test.mjs — a watcher's card (to-do #710): each watcher keeps its last passes (what it checked, what
// it found, what it did, with the to-dos and links), the bridge adds what it did for the pass (a row watcher's rows, a
// --todo-sync-file sent during the CI watcher's pass, the failing row), a job outside the bridge says it in its beat, and
// GET /v1/watchers/<id> serves it all with the to-dos as they are now (both boards; read only).
import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {spawn} from "node:child_process";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {writeFileSync, mkdirSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {watcherScheduler, watcherSummaryLine, watcherSummaryParse, watcherAction, watcherPass, watcherHistoryAdd, watcherHistoryLoad, watcherSettingsView, watchersConfigCheck, watcherResultLine,
  WATCHER_PASSES_MAX, WATCHER_ACTIONS_MAX, WATCHER_FAILS_ROW} from "../bridge/watchers.mjs";
import {watcherArgs} from "../bridge/server.mjs";
import {watcherAbout} from "../views/watchers.mjs";
import {beatArgs} from "../tools/service-beat.mjs";
import {passSummary} from "../tools/ci-watch.mjs";
import {roundSummary} from "../tools/todo-sources-poll.mjs";
import {beatActions} from "../tools/live-merge.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const T = Date.parse("2026-12-15T12:00:00Z"), MIN = 60000;
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const HERE = path.dirname(fileURLToPath(import.meta.url));

test("summary line and actions: checked, bounded; a bad action is left out, never a failed pass", () => {
  const out = "log\n" + watcherSummaryLine({checked: "1 repo"}) + "\n" + watcherSummaryLine({checked: "4 repos, 12 runs", found: "2 red", actions: [{did: "filed", text: "CI failed: a", todo: 7, url: "https://github.com/a/b/actions/runs/1"}, {did: "Filed!", text: "x"}, {did: "ticked", text: ""}, {did: "ticked", text: "b", url: "javascript:alert(1)", todo: -1}]}) + "\n";
  assert.deepEqual(watcherSummaryParse(out), {checked: "4 repos, 12 runs", found: "2 red", actions: [{did: "filed", text: "CI failed: a", todo: 7, url: "https://github.com/a/b/actions/runs/1"}, {did: "ticked", text: "b"}]}, "the last line counts");
  assert.deepEqual(watcherSummaryParse("WATCHER-SUMMARY {nope"), {});
  assert.deepEqual(watcherSummaryParse("nothing"), {});
  assert.equal(watcherAction({did: "merged", text: "x".repeat(500)}).text.length, 160);
  const p = watcherPass({at: T, startedAt: T - 5000, actions: Array.from({length: 30}, (_, i) => ({did: "filed", text: "row " + i, todo: i + 1}))});
  assert.equal(p.actions.length, WATCHER_ACTIONS_MAX); assert.equal(p.more, 30 - WATCHER_ACTIONS_MAX); assert.equal(p.ok, true); assert.equal(p.startedAt, T - 5000);
  assert.deepEqual(watcherPass({at: T, error: "gh: HTTP 401"}), {at: T, ok: false, error: "gh: HTTP 401"});
  assert.deepEqual(watcherPass({at: T, interrupted: true}), {at: T, ok: false, interrupted: true});
});

test("history: newest first, at most 20 a watcher, written 600; a broken file is none; a beat's id the bridge forgot goes", t => {
  const f = path.join(tempDir(t, "nr-wh-"), "watchers-history.json");
  assert.deepEqual(watcherHistoryLoad(f), {});
  for (let i = 0; i < WATCHER_PASSES_MAX + 5; i++) watcherHistoryAdd(f, "ci", {at: T + i, found: "pass " + i});
  watcherHistoryAdd(f, "old-job", {at: T});
  let h = watcherHistoryLoad(f);
  assert.equal(h.ci.length, WATCHER_PASSES_MAX); assert.equal(h.ci[0].found, "pass 24"); assert.equal(h.ci.at(-1).found, "pass 5");
  watcherHistoryAdd(f, "disk", {at: T}, new Set(["ci", "disk"]));
  h = watcherHistoryLoad(f);
  assert.deepEqual(Object.keys(h).sort(), ["ci", "disk"]);
  writeFileSync(f, "{broken"); assert.deepEqual(watcherHistoryLoad(f), {});
});

test("about (views/watchers.mjs, thin bridge M8): what each watcher watches and what its next pass looks at, from its served settings", () => {
  const sv = watcherSettingsView(watchersConfigCheck({ci: {on: true, owners: ["me", "org"], repos: ["x/y"], branches: "default"}, issues: {on: true, github: [{}], plans: [{}, {}]}, changes: {on: true, watch: ["a/b"]}}));
  const about = id => watcherAbout(id, sv[id]);
  const ci = about("ci");
  assert.match(ci.about, /fail become For Claude to-dos/); assert.match(ci.next, /^the repos of me, org and x\/y, default branch only/);
  assert.equal(about("issues").next, "1 GitHub repo, 2 plans folders");
  assert.match(about("changes").next, /every open one in a\/b/);
  assert.match(about("minutes").next, /me, org/, "the CI watcher's owners");
  assert.match(about("live-merge").about, /Lands what is in live/);
  assert.match(about("someone-elses").about, /outside the bridge/);
});

test("the passes' own words: ci-watch, todo-sources-poll, live-merge, a beat's CLI flags", () => {
  const res = {ok: true, filed: ["a"], green: ["b x main: green again"], skipped: [], repos: 4, read: 2, runs: 37};
  assert.deepEqual(passSummary(res, {red: {k1: {repo: "me/app"}, k2: {repo: "me/app"}}, billing: {}}), {checked: "4 repos watched, 2 read (37 runs)", found: "2 workflows red in me/app; 1 key green again or gone"});
  assert.deepEqual(passSummary({...res, green: []}, {red: {}, billing: {}}).found, "every workflow green");
  assert.equal(roundSummary({issue: {repos: 3, rows: 5}, plan: {repos: 1, rows: 1}}), 'WATCHER-SUMMARY {"checked":"3 issue sources, 1 plans folder","found":"5 open issues, 1 open plan line"}');
  assert.deepEqual(beatActions("roundhouse", [{branch: "b", pr: 9, what: "merged", url: "https://github.com/me/r/pull/9"}, {branch: "c", pr: 10, what: "failed: test"}]),
    [{did: "merged", text: "roundhouse PR #9 b", url: "https://github.com/me/r/pull/9"}, {did: "dropped", text: "roundhouse PR #10 c (failed: test)"}]);
  const words = beatArgs({id: "live-merge", label: "Live merger", everySec: 120, checked: "1 repo", found: "nothing waiting", actions: [{did: "merged", text: "x"}]});
  assert.deepEqual(words.slice(-3), ["--checked=1 repo", "--found=nothing waiting", '--actions-json=[{"did":"merged","text":"x"}]']);
  assert.deepEqual(watcherArgs(words, "--service-beat").body, {id: "live-merge", label: "Live merger", everySec: 120, checked: "1 repo", found: "nothing waiting", actions: [{did: "merged", text: "x"}]});
  assert.throws(() => watcherArgs(["--service-beat", "x", "--label", "X", "--actions-json", "{}"], "--service-beat"), /JSON list/);
});

// A scheduler world with fake children, a history file and an onRows that answers its actions.
function world(t, cfg) {
  const dir = tempDir(t, "nr-wc-");
  writeFileSync(path.join(dir, "watchers.json"), JSON.stringify({work: {on: false}, merge: {on: false}, decisions: {on: false}, plan: {on: false}, ...cfg}));
  const kids = [];
  let clock = T, next = 100;
  const spawnF = () => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 3000 + kids.length;
    c.finish = (code, out = "", err = "") => { if (out) c.stdout.emit("data", out); if (err) c.stderr.emit("data", err); c.emit("exit", code, null); c.emit("close", code, null); };
    kids.push(c); return c;
  };
  const history = path.join(dir, "watchers-history.json");
  const s = watcherScheduler({stateFile: path.join(dir, "watchers-state.json"), historyFile: history, configDir: dir, toolsDir: "/tools", node: "/node", env: {}, spawn: spawnF, kill: () => {}, now: () => clock,
    setTimer: () => ({}), clearTimer: () => {}, onFailing: () => 77,
    onRows: (id, label, rows, have) => { const out = {}, actions = []; for (const r of rows) { out[r.key] = have[r.key] || ++next; if (!have[r.key]) actions.push({did: "filed", text: r.title, todo: out[r.key]}); } for (const [k, n] of Object.entries(have)) if (!out[k]) actions.push({did: "ticked", text: k, todo: n}); return {out, actions}; }});
  return {dir, s, kids, tick: ms => { clock += ms; }, passes: id => watcherHistoryLoad(history)[id] || []};
}

test("scheduler: each pass is kept with its words and what came of it; report() adds what the bridge did while it ran; the failing row and the recovery are actions", t => {
  const w = world(t, {disk: {on: true}, ci: {on: true, owners: ["me"]}});
  w.s.runNow("disk");
  w.tick(4000);
  w.kids[0].finish(0, watcherSummaryLine({checked: "the disk of /"}) + "\n" + watcherResultLine({rows: [{key: "disk", title: "Disk space low: 9 GB free"}], note: "low: 9 GB free (4%)"}) + "\n");
  let p = w.passes("disk")[0];
  assert.deepEqual(p, {at: T + 4000, startedAt: T, ok: true, checked: "the disk of /", found: "low: 9 GB free (4%)", actions: [{did: "filed", text: "Disk space low: 9 GB free", todo: 101}]});
  w.s.runNow("disk"); w.kids[1].finish(0, watcherResultLine({rows: []}) + "\n");
  assert.deepEqual(w.passes("disk")[0].actions, [{did: "ticked", text: "disk", todo: 101}]);
  assert.equal(w.passes("disk")[0].found, "nothing to report");
  // the CI watcher: its sync goes through the bridge while it runs (report), its own line says what it read
  w.s.runNow("ci");
  assert.equal(w.s.report("disk", {actions: [{did: "filed", text: "not running"}]}), false, "only the one running");
  assert.equal(w.s.report("ci", {actions: [{did: "filed", text: "CI failed: me/app CI on main", todo: 5}]}), true);
  w.kids[2].finish(0, "2026 ci-watch: me/app CI main 1: filed\n" + watcherSummaryLine({checked: "3 repos watched, 1 read (30 runs)", found: "1 workflow red in me/app"}) + "\n");
  p = w.passes("ci")[0];
  assert.deepEqual([p.checked, p.found, p.actions], ["3 repos watched, 1 read (30 runs)", "1 workflow red in me/app", [{did: "filed", text: "CI failed: me/app CI on main", todo: 5}]]);
  // failing: the error is kept; the third in a row files the row (an action); the next good pass ticks it
  for (let i = 0; i < WATCHER_FAILS_ROW; i++) { w.s.runNow("ci"); w.kids.at(-1).finish(1, "", "ci-watch: gh: HTTP 401\n"); }
  p = w.passes("ci")[0];
  assert.deepEqual([p.ok, p.error, p.actions], [false, "gh: HTTP 401", [{did: "filed", text: "added after 3 failed runs in a row", todo: 77}]]);
  w.s.runNow("ci"); w.kids.at(-1).finish(0, "");
  assert.deepEqual(w.passes("ci")[0].actions, [{did: "ticked", text: "works again: its failing row", todo: 77}]);
  assert.equal(w.passes("ci").length, 5, "newest first, one per pass");
});

test("scheduler: Run now while that watcher's pass runs is not lost: one more pass follows it, at once", t => {
  const w = world(t, {disk: {on: true, everySec: 300}, worktrees: {on: false}, processes: {on: false}});
  w.s.runNow("disk");
  assert.equal(w.kids.length, 1);
  assert.deepEqual(w.s.runNow("disk"), {started: false, running: true}, "the pass that runs may have read before this ask");
  w.s.runNow("disk");
  assert.equal(w.s.tick(), null, "one pass at a time");
  w.tick(1000); w.kids[0].finish(0, watcherResultLine({rows: []}) + "\n");
  assert.equal(w.s.tick(), "disk", "due at once, not in five minutes");
  assert.equal(w.kids.length, 2);
  w.tick(1000); w.kids[1].finish(0, watcherResultLine({rows: []}) + "\n");
  assert.equal(w.s.tick(), null, "asked twice while it ran: still one more pass, then its own interval");
  assert.equal(w.passes("disk").length, 2);
});

test("scheduler: a pass lost to a bridge restart is kept as interrupted", t => {
  const w = world(t, {disk: {on: true}});
  w.s.runNow("disk");
  const again = watcherScheduler({stateFile: path.join(w.dir, "watchers-state.json"), historyFile: path.join(w.dir, "watchers-history.json"), configDir: w.dir, toolsDir: "/tools", spawn: () => { throw new Error("no"); }, kill: () => { throw Object.assign(new Error("gone"), {code: "ESRCH"}); }, now: () => T + MIN});
  again.start();
  assert.deepEqual(w.passes("disk")[0], {at: T + MIN, startedAt: T, ok: false, interrupted: true});
});

function raw(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {...(data ? {"content-type": "application/json"} : {}), ...headers}}, res => {
      let text = ""; res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({status: res.statusCode, json, text}); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
}

// A CI watcher that sends one red key through the bridge's sync (as ci-watch does with --todo-sync-file) and says its words.
const FAKE_CI = `import http from "node:http";
import fs from "node:fs";
const u = new URL(process.env.BRIDGE_URL);
const red = fs.existsSync(process.env.NR_HOOK_STATE + "/green") ? [] : [{ext: "ci:github:me/app:1:main", repo: "me/app", title: "CI failed: me/app CI on main", url: "https://github.com/me/app/actions/runs/1"}];
const body = JSON.stringify({source: "ci", repos: ["me/app"], rows: red});
const req = http.request({host: u.hostname, port: u.port, method: "POST", path: "/v1/todos/sync", agent: false, headers: {"content-type": "application/json", "content-length": Buffer.byteLength(body)}}, res => {
  res.resume(); res.on("end", () => { console.log("WATCHER-SUMMARY " + JSON.stringify({checked: "1 repo watched, 1 read (3 runs)", found: red.length ? "1 workflow red in me/app" : "every workflow green"})); process.exit(0); });
});
req.end(body);
`;

test("bridge: GET /v1/watchers/<id> serves the card: its settings (the board words about and next from them), the passes with the to-dos the CI watcher's sync filed and ticked, its open failures with who is on them; a beat's words; both boards read it, only the Mac's runs it", async t => {
  const tools = tempDir(t, "nr-wctools-");
  writeFileSync(path.join(tools, "ci-watch.mjs"), FAKE_CI);
  const dir = tempDir(t, "nr-wcards-"), port = testPort(), st = path.join(dir, "jobs", "state");
  mkdirSync(st, {recursive: true});
  writeFileSync(path.join(st, "watchers.json"), JSON.stringify({disk: {on: false}, worktrees: {on: false}, processes: {on: false}}));
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools, BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh")}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const until = async (f, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out:\n" + out); await new Promise(r => setTimeout(r, 100)); } };
  const card = async (id, h = board) => raw(port, "GET", "/v1/watchers/" + id, h);

  assert.equal((await card("nope")).status, 404);
  let c = await card("ci");
  assert.equal(c.status, 200, c.text);
  assert.deepEqual([c.json.watcher.state, c.json.passes, c.json.open, c.json.editable], ["off", [], [], true]);
  assert.equal(c.json.about, undefined, "the words are the board's (views/watchers.mjs)");
  assert.match(watcherAbout("ci", c.json.settings).about, /For Claude to-dos/);
  assert.equal((await raw(port, "POST", "/v1/watchers/ci", board, {on: true, owners: ["me"]})).status, 200);
  c = await until(async () => { const r = await card("ci"); return r.json.passes.length && r; });
  const p = c.json.passes[0];
  assert.equal(p.ok, true, JSON.stringify(p)); assert.equal(p.checked, "1 repo watched, 1 read (3 runs)"); assert.equal(p.found, "1 workflow red in me/app");
  assert.equal(p.actions.length, 1); assert.equal(p.actions[0].did, "filed"); assert.equal(p.actions[0].text, "CI failed: me/app CI on main");
  const id = p.actions[0].todo;
  assert.deepEqual(c.json.open, [id], "the open failure");
  assert.deepEqual(c.json.todos[id], {id, title: "CI failed: me/app CI on main", done: false, kind: "for-claude", url: "https://github.com/me/app/actions/runs/1"}, "no worker on it yet");
  assert.match(watcherAbout("ci", c.json.settings).next, /^the repos of me, every branch/);
  // a worker whose brief names it ("To-do: #n") picks it up: the card says who (a CI row never gets a work link of its own)
  const hook = b => raw(port, "POST", "/v1/agents/auto", {"content-type": "application/json"}, b);
  assert.equal((await hook({event: "spawn", session: "s1", toolUseId: "tu1", description: "Fix me/app CI", agentType: "general-purpose", prompt: "To-do: #" + id, todos: [id]})).status, 200);
  const ag = await hook({event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"});
  assert.equal(ag.status, 200, ag.text);
  const work = await until(async () => (await card("ci")).json.todos[id].work);
  assert.equal(work.label, "Fix me/app CI"); assert.equal(work.state, "running");
  // green again: the next pass ticks it
  writeFileSync(path.join(st, "green"), "");
  assert.equal((await raw(port, "POST", "/v1/watchers/ci/run", board, {})).status, 200);
  c = await until(async () => { const r = await card("ci"); return r.json.passes.length > 1 && r.json.passes[0].found === "every workflow green" && r; });
  assert.deepEqual(c.json.passes[0].actions.map(a => [a.did, a.todo]), [["ticked", id]]);
  assert.deepEqual(c.json.open, []); assert.equal(c.json.todos[id].done, true);
  // the app's board reads it too (read only)
  const app = await card("ci", {"x-nr-board": "app", "x-nr-app": "chat"});
  assert.equal(app.status, 200, app.text); assert.equal(app.json.editable, false);
  assert.equal((await raw(port, "POST", "/v1/watchers/ci", {"x-nr-board": "app", "x-nr-app": "chat"}, {runNow: true})).status, 403, "Run now stays the Mac's");
  // a job outside the bridge: its beat's words and actions
  const beat = await raw(port, "POST", "/v1/watchers", {}, {id: "live-merge", label: "Live merger", everySec: 120, checked: "1 repo, 2 branches in live", found: "1 trying", actions: [{did: "merged", text: "roundhouse PR #9 b", url: "https://github.com/me/r/pull/9"}]});
  assert.equal(beat.status, 200, beat.text);
  c = await card("live-merge");
  assert.equal(c.status, 200, c.text);
  assert.equal(c.json.settings, undefined, "a job outside the bridge has no settings here");
  assert.match(watcherAbout("live-merge", c.json.settings).about, /Lands what is in live/);
  assert.deepEqual(c.json.passes[0].actions, [{did: "merged", text: "roundhouse PR #9 b", url: "https://github.com/me/r/pull/9"}]);
  assert.equal(c.json.passes[0].checked, "1 repo, 2 branches in live");
});
