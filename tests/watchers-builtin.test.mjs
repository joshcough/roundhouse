// tests/watchers-builtin.test.mjs: the row watchers of to-do #485 (Actions minutes, relay usage, disk space): their
// settings and defaults (bridge/watchers.mjs), the WATCHER-RESULT line and the scheduler's rows, each pass with fakes
// (tools/watch-minutes.mjs with a fake gh, tools/watch-relay.mjs with the bridge's count, tools/watch-disk.mjs with a
// fake disk), the CI watcher handing its billing row over, and one real throwaway bridge filing and ticking a row.
import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {spawn, spawnSync} from "node:child_process";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {writeFileSync, readFileSync, existsSync, mkdirSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {watcherConfigCheck, watchersConfigLoad, watchersConfigPatch, watchersConfigCheck, watcherSettingsView, watcherScheduler, watchersLoad, watchersViewAll, watcherResultLine, watcherResultParse, WATCHER_ROWS_MAX} from "../bridge/watchers.mjs";
import {formatRows, wakes} from "../tools/ear-core.mjs";
import {diskLow, diskPass, diskRow, halfDeleted, GB} from "../tools/watch-disk.mjs";
import {relayPass} from "../tools/watch-relay.mjs";
import {minutesPass, billedOwners, fromUsageReport, NA_RETRY_MS} from "../tools/watch-minutes.mjs";
import {makeWatcher} from "../tools/ci-watch.mjs";
import {watcherRowsApply, todosAdd} from "../bridge/todos.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const T = Date.parse("2026-12-15T12:00:00Z"), MIN = 60000;
const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools");
const tmp = t => { const d = tempDir(t, "nr-wb-"); return d; };

test("settings: disk is on by default; minutes when CI watches owners (or its own); relay when the phone relay is on; a default is never written", t => {
  const dir = tmp(t);
  let c = watchersConfigLoad(dir);
  assert.deepEqual([c.disk.on, c.minutes.on, c.relay.on], [true, false, false]);
  assert.deepEqual([c.disk.minFreePct, c.disk.minFreeGB, c.minutes.threshold, c.relay.threshold, c.minutes.everySec, c.relay.everySec, c.disk.everySec], [10, 20, 80, 80, 3600, 900, 900]);
  assert.equal(watchersConfigLoad(dir, {relay: true}).relay.on, true, "the relay is set up: on");
  c = watchersConfigPatch(dir, "ci", {on: true, owners: ["me"]});
  assert.equal(c.minutes.on, true, "CI watches owners: minutes on");
  const file = JSON.parse(readFileSync(path.join(dir, "watchers.json"), "utf8"));
  assert.equal(file.minutes.on, undefined, "the default is left out of the file, so it follows the setup");
  assert.equal(file.disk.on, undefined);
  c = watchersConfigPatch(dir, "disk", {on: false, minFreePct: 5});
  assert.deepEqual([c.disk.on, c.disk.minFreePct, c.disk.minFreeGB], [false, 5, 20]);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "watchers.json"), "utf8")).disk.on, false, "his own off is kept");
  c = watchersConfigPatch(dir, "ci", {on: false});
  assert.equal(c.minutes.on, false, "CI off: minutes follows");
  c = watchersConfigPatch(dir, "minutes", {owners: ["an-org"], threshold: 90});
  assert.deepEqual([c.minutes.on, c.minutes.owners, c.minutes.threshold], [true, ["an-org"], 90], "its own owners: on");
  assert.deepEqual(watcherSettingsView(c).minutes.watched, ["an-org"]);
  assert.equal(watcherSettingsView(c).disk.auto, undefined, "auto is not served");
  for (const [id, p, rx] of [["disk", {minFreePct: 0}, /minFreePct is a whole number, 1 to 50/], ["disk", {minFreeGB: 1.5}, /minFreeGB/], ["relay", {threshold: 101}, /threshold/], ["relay", {owners: []}, /not a setting here/], ["minutes", {owners: ["a/b"]}, /owners/], ["disk", {threshold: 50}, /not a setting here/]]) {
    assert.throws(() => watchersConfigPatch(dir, id, p), rx, JSON.stringify(p));
  }
  writeFileSync(path.join(dir, "watchers.json"), "{nope");
  c = watchersConfigLoad(dir, {relay: true});
  assert.deepEqual([c.bad, c.disk.on, c.relay.on], [true, false, false], "a broken file: every watcher off, defaults too");
});

test("the result line: rows and a note, checked; a bad one is no result", () => {
  const ok = watcherResultParse("noise\n" + watcherResultLine({rows: [{key: "disk", title: "Disk  low", detail: "x\r\ny"}], note: "n"}) + "\n");
  assert.deepEqual(ok, {rows: [{key: "disk", title: "Disk low", detail: "x\ny"}], note: "n"});
  assert.equal(watcherResultParse("nothing"), null);
  for (const rows of [[{key: "bad key", title: "x"}], [{key: "a", title: ""}], [{key: "a", title: "x"}, {key: "a", title: "y"}], Array.from({length: WATCHER_ROWS_MAX + 1}, (_, i) => ({key: "k" + i, title: "x"}))]) {
    assert.equal(watcherResultParse(watcherResultLine({rows})), null, JSON.stringify(rows).slice(0, 80));
  }
});

// A scheduler world with fake children that print to stdout and close.
function world(t, cfg) {
  const dir = tmp(t);
  writeFileSync(path.join(dir, "watchers.json"), JSON.stringify(cfg));
  const kids = [], calls = [];
  let next = 0, have = {};
  const spawnF = (cmd, args, opts) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    c.pid = 2000 + kids.length; c.args = args; c.opts = opts;
    c.finish = (code, out = "") => { if (out) c.stdout.emit("data", out); c.emit("exit", code, null); c.emit("close", code, null); };
    kids.push(c); return c;
  };
  const s = watcherScheduler({stateFile: path.join(dir, "watchers-state.json"), configDir: dir, toolsDir: "/tools", node: "/node", env: {}, spawn: spawnF, kill: () => {}, now: () => T,
    setTimer: () => ({}), clearTimer: () => {}, configCtx: () => ({relay: true}), envFor: id => id === "relay" ? {RELAY_ON: "1"} : {},
    onRows: (id, label, rows, h) => { calls.push({id, label, keys: rows.map(r => r.key), have: h}); const m = {}; for (const r of rows) m[r.key] = h[r.key] || ++next; have = m; return m; }});
  return {dir, s, kids, calls, state: () => watchersLoad(path.join(dir, "watchers-state.json")).watchers};
}

test("scheduler: a row watcher gets its settings in its environment; its result's rows go to onRows and are kept by key; no result line is a failed pass; off ticks them", t => {
  const w = world(t, {disk: {minFreeGB: 30}, relay: {threshold: 70}});
  assert.deepEqual(w.s.runNow("disk"), {started: true});
  const c = w.kids[0];
  assert.deepEqual(c.args.slice(3), ["/tools/watch-disk.mjs", "--once"]);
  assert.deepEqual(JSON.parse(c.opts.env.WATCHER_CONFIG), {on: true, everySec: 900, minFreePct: 10, minFreeGB: 30});
  c.finish(0, "hello\n" + watcherResultLine({rows: [{key: "disk", title: "Disk space low"}], note: "low: 3 GB free"}) + "\n");
  assert.deepEqual(w.calls.at(-1), {id: "disk", label: "Disk space", keys: ["disk"], have: {}});
  let e = w.state().disk;
  assert.deepEqual([e.rows, e.note, e.error], [{disk: 1}, "low: 3 GB free", undefined]);
  const v = watchersViewAll(watchersLoad(path.join(w.dir, "watchers-state.json")), watchersConfigLoad(w.dir), T).watchers.find(x => x.id === "disk");
  assert.deepEqual([v.note, v.open], ["low: 3 GB free", 1], "the line carries the note and how many rows are open");
  w.s.runNow("disk"); w.kids[1].finish(0, watcherResultLine({rows: []}) + "\n");
  assert.deepEqual(w.calls.at(-1).have, {disk: 1}, "the rows it had, so the bridge ticks the one left out");
  e = w.state().disk;
  assert.deepEqual([e.rows, e.note], [undefined, undefined]);
  w.s.runNow("disk"); w.kids[2].finish(0, "no result here\n");
  assert.equal(w.state().disk.error, "the pass ended without its result line");
  assert.equal(w.calls.length, 2, "no result: the rows are left as they were");
  w.s.runNow("relay");
  assert.equal(w.kids[3].opts.env.RELAY_ON, "1", "envFor's words reach the pass");
  assert.equal(JSON.parse(w.kids[3].opts.env.WATCHER_CONFIG).threshold, 70);
  w.kids[3].finish(0, watcherResultLine({rows: [{key: "relay", title: "Relay usage at 90%"}]}));
  assert.deepEqual(w.state().relay.rows, {relay: 2});
  w.s.clearRows("relay");
  assert.deepEqual(w.calls.at(-1), {id: "relay", label: "Relay usage", keys: [], have: {relay: 2}});
  assert.equal(w.state().relay.rows, undefined);
});

test("scheduler: the minutes pass is given the owners it watches (its own, else CI's)", t => {
  const w = world(t, {ci: {on: true, owners: ["me", "org"]}});
  w.s.runNow("minutes");
  assert.deepEqual(JSON.parse(w.kids[0].opts.env.WATCHER_CONFIG).owners, ["me", "org"]);
});

test("disk: low only below both thresholds; the row names the biggest folders", t => {
  assert.equal(diskLow({total: 1000 * GB, free: 50 * GB}).low, false, "5% but 50 GB: not low");
  assert.equal(diskLow({total: 100 * GB, free: 15 * GB}).low, false, "15 GB but 15%: not low");
  assert.equal(diskLow({total: 256 * GB, free: 12 * GB}).low, true);
  const statfs = free => () => ({blocks: 256 * 1024, bsize: 1024 ** 2, bavail: free * 1024});
  const dir = tmp(t);
  let r = diskPass({cfg: {minFreePct: 10, minFreeGB: 20}, dir}, {statfs: statfs(100), hintsOf: () => { throw new Error("not asked when there is room"); }});
  assert.deepEqual(r.rows, []); assert.match(r.note, /100 GB free \(39%\)/);
  r = diskPass({cfg: {minFreePct: 10, minFreeGB: 20}, dir}, {statfs: statfs(12), hintsOf: () => [{path: dir + "/jobs", why: "in the bridge's state folder", bytes: 3 * GB}]});
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].key, "disk"); assert.equal(r.rows[0].title, "Disk space low: 12 GB free (5%)");
  assert.match(r.rows[0].detail, /3 GB +.*\/jobs: in the bridge's state folder/);
  assert.match(diskRow({pct: 5, freeGB: 1}, [], dir, {minFreePct: 10, minFreeGB: 20}).detail, /No Roundhouse folder is big/);
});

test("disk: the session is told once when free space falls under 60 GB, again only after it was back at 65; a pass by hand tells nobody", t => {
  const dir = tmp(t), sims = tmp(t); mkdirSync(path.join(sims, "Deleting-1")); mkdirSync(path.join(sims, "Deleting-2")); mkdirSync(path.join(sims, "AAAA"));
  assert.equal(halfDeleted(sims), 2); assert.equal(halfDeleted(path.join(sims, "none")), 0);
  const pass = (free, env = {WATCHER_BY_BRIDGE: "1"}) => diskPass({cfg: {}, dir, env}, {statfs: () => ({blocks: 1000 * 1024, bsize: 1024 ** 2, bavail: free * 1024}), hintsOf: () => [], simulators: sims});
  assert.equal(pass(59, {}).lines, undefined, "by hand");
  assert.deepEqual([80, 60, 59, 40, 12, 62, 59, 65, 59].map(n => (pass(n).lines || []).length), [0, 0, 1, 0, 0, 0, 0, 0, 1]);
  pass(70); const r = pass(59);
  assert.equal(r.lines[0], "LOW DISK: 59 GB free (6%), under 60 GB. 2 half-deleted simulators (Deleting-) in the temporary folder ($(getconf DARWIN_USER_TEMP_DIR)). Said once, until 65 GB are free again.");
  assert.equal(r.note, "59 GB free (6%); 2 half-deleted simulators (Deleting-)");
  assert.deepEqual(watcherResultParse(watcherResultLine(r)).lines, r.lines, "whole, not cut");
});

test("relay: off, no count, a new day and under the threshold are no row; at or past it one row; Durable Objects count when higher", () => {
  const day = new Date(T).toISOString().slice(0, 10);
  const pass = (env, cfg = {threshold: 80}) => relayPass({cfg, env}, T);
  assert.match(pass({RELAY_ON: "0"}).note, /relay is off/);
  assert.match(pass({RELAY_ON: "1", RELAY_USAGE: ""}).note, /no count yet/);
  const u = o => JSON.stringify({today: 50000, limit: 100000, day, source: "relay", ...o});
  assert.deepEqual(pass({RELAY_ON: "1", RELAY_USAGE: u({today: 99000, day: "2026-12-14"})}).rows, [], "yesterday's count: the day reset");
  const under = pass({RELAY_ON: "1", RELAY_USAGE: u({})});
  assert.deepEqual(under.rows, []); assert.match(under.note, /50% of today's free requests \(50,000 of 100,000, the relay's own count\)/);
  const over = pass({RELAY_ON: "1", RELAY_USAGE: u({today: 81000, source: "cloudflare"})});
  assert.deepEqual(over.rows.map(r => [r.key, r.title]), [["relay", "Relay usage at 81% of today's free limit"]]);
  assert.match(over.rows[0].detail, /Cloudflare's own count/);
  const dobj = pass({RELAY_ON: "1", RELAY_USAGE: u({today: 10000, durableObjects: 96000})});
  assert.match(dobj.rows[0].detail, /96% of today's free Durable Object requests/);
  assert.equal(pass({RELAY_ON: "1", RELAY_USAGE: u({today: 85000})}, {threshold: 90}).rows.length, 0, "his own threshold");
});

// A fake gh: answers by path; logs the calls.
function fakeGh(routes) {
  const calls = [];
  const gh = args => {
    calls.push(args.join(" "));
    const p = args[1] || "";
    for (const [rx, r] of routes) if (rx.test(p)) return typeof r === "function" ? r(args) : r;
    return {ok: false, err: "gh: Not Found (HTTP 404)", status: 404};
  };
  return {gh, calls};
}
const ok = j => ({ok: true, j, err: "", status: 0});
const USER = [/^user$/, ok({login: "me", plan: {name: "pro"}})];

test("minutes: the older billing API at or past the threshold → one row per owner; under → none", t => {
  const dir = tmp(t);
  const {gh} = fakeGh([USER, [/^users\/me\/settings\/billing\/actions$/, ok({total_minutes_used: 1700, included_minutes: 2000, total_paid_minutes_used: 0})], [/^orgs\/org\/settings\/billing\/actions$/, ok({total_minutes_used: 100, included_minutes: 3000})]]);
  const r = minutesPass({cfg: {threshold: 80, owners: ["me", "org"]}, dir}, {gh, now: T});
  assert.deepEqual(r.rows.map(x => [x.key, x.title]), [["minutes:me", "GitHub Actions minutes at 85% (me)"]]);
  assert.match(r.rows[0].detail, /1,700 of 2,000/); assert.match(r.rows[0].detail, /github\.com\/settings\/billing/); assert.match(r.rows[0].detail, /2027-01-01/);
  assert.equal(r.note, undefined);
});

test("minutes: not available (403/404, a missing scope) is said once in the note and not asked again for a day; never a failed pass", t => {
  const dir = tmp(t);
  const scope = {ok: false, err: "gh: This API operation needs the \"user\" scope. To request it, run:  gh auth refresh -h github.com -s user", status: 404};
  const f = fakeGh([USER, [/billing/, scope]]);
  let r = minutesPass({cfg: {threshold: 80, owners: ["me"]}, dir}, {gh: f.gh, now: T});
  assert.deepEqual(r.rows, []);
  assert.equal(r.note, "not available for me: gh needs the user scope (gh auth refresh -s user)");
  const asked = f.calls.filter(c => /billing/.test(c)).length;
  r = minutesPass({cfg: {threshold: 80, owners: ["me"]}, dir}, {gh: f.gh, now: T + 3600e3});
  assert.equal(f.calls.filter(c => /billing/.test(c)).length, asked, "not asked again within a day");
  assert.match(r.note, /not available for me/);
  minutesPass({cfg: {threshold: 80, owners: ["me"]}, dir}, {gh: f.gh, now: T + NA_RETRY_MS + 1});
  assert.ok(f.calls.filter(c => /billing/.test(c)).length > asked, "asked again a day on");
  const rate = fakeGh([USER, [/billing/, {ok: false, err: "gh: API rate limit exceeded (HTTP 403)", status: 403}]]);
  assert.throws(() => minutesPass({cfg: {owners: ["x"]}, dir}, {gh: rate.gh, now: T}), /rate limit/);
  assert.throws(() => minutesPass({cfg: {owners: ["x"]}, dir}, {gh: () => ({ok: false, err: "gh: Bad credentials (HTTP 401)", status: 401}), now: T}), /not signed in/);
});

test("minutes: the newer usage report: macOS minutes weigh 10x against the plan; any net charge is used up", t => {
  assert.deepEqual(fromUsageReport({usageItems: [{product: "actions", sku: "Actions Linux", unitType: "Minutes", quantity: 100, netAmount: 0}, {product: "actions", sku: "Actions macOS 3-core", unitType: "minutes", quantity: 200, netAmount: 0}, {product: "packages", unitType: "GigabyteHours", quantity: 5, netAmount: 1}]}), {used: 2100, net: 0});
  const dir = tmp(t);
  const {gh} = fakeGh([USER, [/^users\/me\/settings\/billing\/actions$/, {ok: false, err: "gh: Not Found (HTTP 410)", status: 410}],
    [/^users\/me\/settings\/billing\/usage/, ok({usageItems: [{product: "actions", sku: "linux", unitType: "minutes", quantity: 2500, netAmount: 0}]})],
    [/^organizations\/org\/settings\/billing\/usage/, ok({usageItems: [{product: "actions", sku: "linux", unitType: "minutes", quantity: 10, netAmount: 0.08}]})], [/^orgs\/org$/, ok({plan: {name: "free"}})]]);
  const r = minutesPass({cfg: {threshold: 80, owners: ["me", "org"]}, dir}, {gh, now: T});
  assert.deepEqual(r.rows.map(x => x.title), ["GitHub Actions minutes at 83% (me)", "GitHub Actions minutes are used up (org)"]);
  assert.match(r.rows[1].detail, /github\.com\/organizations\/org\/settings\/billing/);
});

test("minutes: the CI watcher's billing blocks make the row, readable or not, and the CI watcher stops filing its own", t => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, "ci-watch-state.json"), JSON.stringify({v: 2, billing: {"me/app": T, "other/lib": T}}));
  const {gh} = fakeGh([USER, [/billing/, {ok: false, err: "gh: Forbidden (HTTP 403)", status: 403}]]);
  const r = minutesPass({cfg: {threshold: 80, owners: ["me"]}, dir}, {gh, now: T});
  assert.deepEqual(r.rows.map(x => [x.key, x.title]), [["minutes:me", "GitHub Actions minutes are used up (me)"], ["minutes:other", "GitHub Actions minutes are used up (other)"]]);
  assert.match(r.rows[0].detail, /refused to start workflow runs/);
  assert.match(r.note, /only an owner or billing manager/);
  // tools/ci-watch.mjs: with billingRow false the blocked repo stays in its state, but no ci:github:billing row is sent
  const root = tmp(t), log = path.join(root, "cli.log"), cli = path.join(root, "bridge.mjs");
  writeFileSync(cli, `import fs from "node:fs"; const a = process.argv.slice(2); if (a[0] === "--todo-sync-file") fs.appendFileSync(${JSON.stringify(log)}, fs.readFileSync(a[1], "utf8") + "\\n"); process.exit(0);`);
  const w = makeWatcher({gh: ["false"], bridge: [process.execPath, cli], log: () => {}, warn: () => {}, liveFile: path.join(root, "none.json")});
  const st = {v: 2, repos: {"me/app": {checkedAt: T, since: T - 1}}, seen: {}, red: {}, billing: {"me/app": T}, lists: {}, rateUntil: 0};
  w.pass({owners: [], repos: [], exclude: [], branches: "all", errorLines: true}, st, {now: T, only: ["me/app"], billingRow: false});
  const sent = readFileSync(log, "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.ok(sent.length && sent.every(p => p.rows.every(x => x.ext !== "ci:github:billing")), "no billing row from the CI watcher");
});

// to-do #705. A fake GitHub with Actions variables: vars {"org/app": "true"}; refuse: repos that take no variable.
function pauseGh(repos, {refuse = []} = {}) {
  const vars = {}, calls = [];
  const gh = args => {
    calls.push(args.join(" "));
    const p = args.find(a => /^(user|users|orgs|organizations|repos)(\/|$|\?)/.test(a)) || "";
    const val = (args.find(a => /^value=/.test(a)) || "").slice(6);
    let m;
    if (p === "user") return ok({login: "me"});
    if (/settings\/billing/.test(p)) return {ok: false, err: "gh: Forbidden (HTTP 403)", status: 403};
    if (/^orgs\/org\/repos\?/.test(p)) return ok(/page=1$/.test(p) ? repos : []);
    if ((m = /^repos\/(org\/[^/]+)\/actions\/variables(\/CI_PAUSED)?$/.exec(p))) {
      if (refuse.includes(m[1])) return {ok: false, err: "gh: Resource not accessible (HTTP 403)", status: 403};
      if (m[2] && !(m[1] in vars)) return {ok: false, err: "gh: Not Found (HTTP 404)", status: 404};
      vars[m[1]] = val;
      return ok(null);
    }
    return {ok: false, err: "gh: Not Found (HTTP 404)", status: 404};
  };
  return {gh, vars, calls, writes: () => calls.filter(c => /actions\/variables/.test(c)).length};
}
const REPOS = [{name: "app", private: true}, {name: "site", private: false}, {name: "old", private: true, archived: true}, {name: "lib", private: true}];
const blockAt = (dir, at) => writeFileSync(path.join(dir, "ci-watch-state.json"), JSON.stringify({v: 2, billing: {"org/app": at}}));

test("minutes, pause (to-do #705): used up → CI_PAUSED=true on the owner's private repos, once; the 1st of the month → false", t => {
  const dir = tmp(t), DEC = Date.parse("2026-12-15T12:00:00Z"), JAN = Date.parse("2027-01-01T00:30:00Z");
  blockAt(dir, DEC - 3600e3);
  const f = pauseGh(REPOS);
  let r = minutesPass({cfg: {threshold: 80, owners: ["org"], pause: true}, dir}, {gh: f.gh, now: DEC});
  assert.deepEqual(f.vars, {"org/app": "true", "org/lib": "true"}, "the private repos only: not the public one, not the archived one");
  assert.match(r.note, /org: CI paused in 2 repos \(CI_PAUSED=true\)/);
  assert.deepEqual(r.rows.map(x => x.key), ["minutes:org"]);
  assert.match(r.rows[0].detail, /CI is paused there meanwhile \(CI_PAUSED=true\)/);
  const n = f.writes();
  r = minutesPass({cfg: {threshold: 80, owners: ["org"], pause: true}, dir}, {gh: f.gh, now: DEC + 3600e3});
  assert.equal(f.writes(), n, "nothing written again while it stays used up");
  assert.doesNotMatch(r.note || "", /paused in/);
  // a repo new since gets it on the next pass
  REPOS.push({name: "new", private: true});
  minutesPass({cfg: {threshold: 80, owners: ["org"], pause: true}, dir}, {gh: f.gh, now: DEC + 2 * 3600e3});
  assert.equal(f.vars["org/new"], "true");
  REPOS.pop();
  // the 1st: December's block no longer counts (while paused no run is refused or executed, so nothing else clears it)
  r = minutesPass({cfg: {threshold: 80, owners: ["org"], pause: true}, dir}, {gh: f.gh, now: JAN});
  assert.deepEqual(f.vars, {"org/app": "false", "org/lib": "false", "org/new": "false"});
  assert.deepEqual(r.rows, [], "and the row ticks");
  assert.match(r.note, /org: CI un-paused \(CI_PAUSED=false\)/);
  const m = f.writes();
  minutesPass({cfg: {threshold: 80, owners: ["org"], pause: true}, dir}, {gh: f.gh, now: JAN + 3600e3});
  assert.equal(f.writes(), m, "un-paused once");
  // still refused in January (a payment, not the minutes): paused again
  blockAt(dir, JAN + 2 * 3600e3);
  minutesPass({cfg: {threshold: 80, owners: ["org"], pause: true}, dir}, {gh: f.gh, now: JAN + 3 * 3600e3});
  assert.equal(f.vars["org/app"], "true");
});

test("minutes, pause: off unless set (nothing is written); a repo that refuses is tried again; turning it off un-pauses", t => {
  const dir = tmp(t), DEC = Date.parse("2026-12-15T12:00:00Z");
  blockAt(dir, DEC);
  const off = pauseGh(REPOS);
  minutesPass({cfg: {threshold: 80, owners: ["org"]}, dir}, {gh: off.gh, now: DEC});
  assert.equal(off.writes(), 0, "pause is off by default: the watcher only reads");
  const f = pauseGh(REPOS, {refuse: ["org/lib"]});
  let r = minutesPass({cfg: {threshold: 80, owners: ["org"], pause: true}, dir}, {gh: f.gh, now: DEC});
  assert.deepEqual(f.vars, {"org/app": "true"});
  assert.match(r.note, /org: could not set CI_PAUSED on 1 repo/);
  const g = pauseGh(REPOS); g.vars["org/app"] = "true";
  minutesPass({cfg: {threshold: 80, owners: ["org"], pause: true}, dir}, {gh: g.gh, now: DEC + 3600e3});
  assert.deepEqual(g.vars, {"org/app": "true", "org/lib": "true"}, "only the one that failed is written");
  assert.equal(g.writes(), 2, "PATCH (404: no such variable yet), then POST");
  r = minutesPass({cfg: {threshold: 80, owners: ["org"], pause: false}, dir}, {gh: g.gh, now: DEC + 2 * 3600e3});
  assert.deepEqual(g.vars, {"org/app": "false", "org/lib": "false"});
});

test("minutes: a billing block of an earlier month is not this month's (the minutes reset on the 1st)", t => {
  const dir = tmp(t);
  blockAt(dir, Date.parse("2026-12-31T23:00:00Z"));
  assert.deepEqual([...billedOwners(dir, Date.parse("2026-12-31T23:30:00Z")).keys()], ["org"]);
  assert.deepEqual([...billedOwners(dir, Date.parse("2027-01-01T00:00:01Z")).keys()], []);
});

test("minutes: pause is a setting the bridge checks (true or false)", t => {
  assert.equal(watcherConfigCheck("minutes", {}).pause, false);
  assert.equal(watcherConfigCheck("minutes", {pause: true}).pause, true);
  assert.throws(() => watcherConfigCheck("minutes", {pause: "yes"}), /pause is true or false/);
});

test("each pass by hand prints its result line (the bridge's contract), and fails with one stderr line", t => {
  const dir = tmp(t);
  const env = {PATH: process.env.PATH, HOME: dir, NR_HOOK_STATE: dir};
  const run = (script, extra) => spawnSync(process.execPath, [path.join(TOOLS, script), "--once"], {env: {...env, ...extra}, encoding: "utf8"});
  let r = run("watch-disk.mjs", {WATCHER_CONFIG: JSON.stringify({minFreePct: 1, minFreeGB: 1})});
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(watcherResultParse(r.stdout).rows, []);
  r = run("watch-relay.mjs", {WATCHER_CONFIG: "{}", RELAY_ON: "0"});
  assert.equal(r.status, 0, r.stderr); assert.match(watcherResultParse(r.stdout).note, /relay is off/);
  r = run("watch-minutes.mjs", {WATCHER_CONFIG: JSON.stringify({owners: ["me"]}), WATCH_MINUTES_GH: path.join(dir, "no-such-gh")});
  assert.equal(r.status, 1); assert.equal(r.stderr.trim(), "minutes: gh is not installed");
  r = spawnSync(process.execPath, [path.join(TOOLS, "watch-disk.mjs"), "--help"], {encoding: "utf8"});
  assert.match(r.stdout, /the disk space watcher/); assert.doesNotMatch(r.stdout, /^import/m);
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

const FAKE_DISK = `import fs from "node:fs";
const f = process.env.NR_HOOK_STATE + "/disk-rows.json";
const rows = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
console.log("WATCHER-RESULT " + JSON.stringify({rows, note: rows.length ? "low" : "fine"}));
`;

test("bridge: the disk watcher (on by default) files a For You row, updates it, ticks it when space is back, and turning it off ticks what it filed", async t => {
  const tools = tmp(t);
  writeFileSync(path.join(tools, "watch-disk.mjs"), FAKE_DISK);
  const dir = tmp(t), port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools, BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh")}, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  stopFirst(t, child);
  await bridgeUp(child, () => out);
  const st = path.join(dir, "jobs", "state");
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const until = async (f, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out:\n" + out); await new Promise(r => setTimeout(r, 100)); } };
  const todos = async () => (await raw(port, "GET", "/v1/todos?all=1")).json.todos || [];
  const runNow = async () => { const before = watchersLoad(path.join(st, "watchers-state.json")).watchers.disk; const at = before && before.at || 0; const r = await raw(port, "POST", "/v1/watchers/disk/run", board, {}); assert.equal(r.status, 200, r.text); await until(() => { const e = watchersLoad(path.join(st, "watchers-state.json")).watchers.disk; return e && e.at > at && !e.pid; }); };

  const s = await raw(port, "GET", "/v1/watchers?settings=1", board);
  assert.equal(s.json.settings.disk.on, true, "on by default"); assert.equal(s.json.settings.minutes.on, false); assert.equal(s.json.settings.relay.on, false);
  writeFileSync(path.join(st, "disk-rows.json"), JSON.stringify([{key: "disk", title: "Disk space low: 9 GB free (4%)", detail: "the biggest folders"}]));
  await runNow();
  let row = (await todos()).find(x => x.title === "Disk space low: 9 GB free (4%)");
  assert.ok(row, "filed:\n" + out); assert.equal(row.kind, "for-you"); assert.equal(row.done, false);
  writeFileSync(path.join(st, "disk-rows.json"), JSON.stringify([{key: "disk", title: "Disk space low: 7 GB free (3%)", detail: "the biggest folders"}]));
  await runNow();
  let list = await todos();
  assert.equal(list.filter(x => /^Disk space low/.test(x.title)).length, 1, "updated in place, not a second row");
  assert.equal(list.find(x => x.id === row.id).title, "Disk space low: 7 GB free (3%)");
  writeFileSync(path.join(st, "disk-rows.json"), "[]");
  await runNow();
  row = (await todos()).find(x => x.id === row.id);
  assert.equal(row.done, true, "space is back: ticked"); assert.equal(row.doneBy, "auto");
  writeFileSync(path.join(st, "disk-rows.json"), JSON.stringify([{key: "disk", title: "Disk space low again", detail: "x"}]));
  await runNow();
  const again = (await todos()).find(x => x.title === "Disk space low again");
  assert.ok(again && !again.done);
  const off = await raw(port, "POST", "/v1/watchers/disk", board, {on: false});
  assert.equal(off.status, 200, off.text); assert.equal(off.json.watcher.state, "off");
  assert.equal((await todos()).find(x => x.id === again.id).done, true, "turned off: its row ticks");
  assert.match(out, /watcher disk filed disk/);
  assert.equal(existsSync(path.join(st, "watchers.json")), true);
});

// to-do #692: "GitHub Actions minutes are used up (Some-Org)" was filed twice (#505 and #595): a bridge restart
// into a build that dropped the watcher's row map, and the next pass filed the row again. One row per key and month,
// found again from the to-do list itself, and the one he ticked stays ticked that month.
test("bridge: the disk watcher's line reaches the main session once, as the bridge's own row, and shows in its pass", async t => {
  const tools = tmp(t), line = "LOW DISK: 59 GB free (6%), under 60 GB.";
  writeFileSync(path.join(tools, "watch-disk.mjs"), `console.log("WATCHER-RESULT " + JSON.stringify({rows: [], note: "59 GB free", lines: [${JSON.stringify(line)}]}));\n`);
  const dir = tmp(t), port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools, BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh")}, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  stopFirst(t, child);
  await bridgeUp(child, () => out);
  const st = path.join(dir, "jobs", "state"), key = (/name="board-key" content="([^"]*)"/.exec((await raw(port, "GET", "/board/")).text) || [])[1];
  assert.equal((await raw(port, "POST", "/v1/watchers/disk/run", {"x-board-key": key, "sec-fetch-site": "same-origin"}, {})).status, 200);
  const rows = () => { try { return JSON.parse(readFileSync(path.join(st, "terminal.json"), "utf8")).msgs.filter(m => m.kind === "disk"); } catch { return []; } };
  for (const end = Date.now() + 15000; !rows().length && Date.now() < end;) await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(rows().map(m => m.text), [line], out);
  assert.equal(formatRows(rows())[0], `BRIDGE ROW #${rows()[0].id} [chat] (kind disk, not from the user): ${line}`);
  assert.ok(wakes(rows()[0]));
  const card = JSON.parse((await raw(port, "GET", "/v1/watchers/disk")).text);
  assert.deepEqual(card.passes[0].actions, [{did: "sent", text: line}]);
});

test("bridge: a row watcher's row with a period is filed once per period, even when its row map is lost; his tick stays", async t => {
  const tools = tmp(t);
  writeFileSync(path.join(tools, "watch-disk.mjs"), FAKE_DISK);
  const dir = tmp(t), port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools, BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh")}, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  stopFirst(t, child); // killed and waited for before tmp() removes jobs/ (a bare kill left it writing jobs/state: ENOTEMPTY, #1193)
  await bridgeUp(child, () => out);
  const st = path.join(dir, "jobs", "state"), sf = path.join(st, "watchers-state.json");
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const until = async (f, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out:\n" + out); await new Promise(r => setTimeout(r, 100)); } };
  const todos = async () => (await raw(port, "GET", "/v1/todos?all=1")).json.todos || [];
  const runNow = async () => { const before = watchersLoad(sf).watchers.disk; const at = before && before.at || 0; const r = await raw(port, "POST", "/v1/watchers/disk/run", board, {}); assert.equal(r.status, 200, r.text); await until(() => { const e = watchersLoad(sf).watchers.disk; return e && e.at > at && !e.pid; }); };
  const lose = () => { const j = JSON.parse(readFileSync(sf, "utf8")); delete j.watchers.disk.rows; writeFileSync(sf, JSON.stringify(j)); }; // what the restart did
  const TITLE = "GitHub Actions minutes are used up (Some-Org)";
  const rowsOf = async () => (await todos()).filter(x => x.title === TITLE);
  const say = period => writeFileSync(path.join(st, "disk-rows.json"), JSON.stringify([{key: "minutes:some-org", period, title: TITLE, detail: "6,720 of 2,000"}]));

  say("2026-12");
  await runNow();
  assert.equal((await rowsOf()).length, 1, "filed:\n" + out);
  lose();
  await runNow();
  let rows = await rowsOf();
  assert.equal(rows.length, 1, "the same month after the row map was lost: still the one row");
  const first = rows[0];
  const tick = await raw(port, "POST", `/v1/todos/${first.id}/action`, board, {action: "done"});
  assert.equal(tick.status, 200, tick.text);
  await runNow(); lose(); await runNow();
  rows = await rowsOf();
  assert.deepEqual(rows.map(x => [x.id, x.done]), [[first.id, true]], "his tick stays for the month, restart or not");
  say("2027-01");
  await runNow();
  rows = await rowsOf();
  assert.equal(rows.length, 2, "a new month: a new row");
  assert.equal(rows.find(x => x.id !== first.id).done, false);
});

test("watcherRowsApply: one row per key and period; auto-ticked comes back reopened; a new period after a lost map ticks the old; no period → open rows only", () => {
  const box = {last: 0, next: 0, todos: []};
  const R = (period, title = "used up (O)") => [{key: "minutes:o", title, ...(period ? {period} : {})}];
  let r = watcherRowsApply(box, "minutes", "Actions minutes", R("2026-12"), {}, "n", T);
  const id = r.out["minutes:o"];
  assert.deepEqual(r.filed, [[id, "minutes:o"]]);
  r = watcherRowsApply(box, "minutes", "Actions minutes", [], {}, "n", T); // back under, row map already lost
  assert.deepEqual(r.ticked, [[id, "minutes:o"]]); assert.equal(box.todos[0].doneBy, "auto");
  r = watcherRowsApply(box, "minutes", "Actions minutes", R("2026-12", "used up again (O)"), {}, "n", T);
  assert.deepEqual([r.out["minutes:o"], r.filed.length, box.todos[0].done, box.todos[0].title], [id, 0, false, "used up again (O)"], "the same month: reopened, not refiled");
  r = watcherRowsApply(box, "minutes", "Actions minutes", R("2027-01"), {}, "n", T);
  assert.notEqual(r.out["minutes:o"], id); assert.equal(box.todos.find(x => x.id === id).done, true, "the old month's row ticks");
  assert.equal(box.todos.filter(x => !x.done).length, 1);
  // a row without a period (disk): found again while open; once ticked, a later pass files a new one
  const d = [{key: "disk", title: "Disk low"}];
  const a = watcherRowsApply(box, "disk", "Disk space", d, {}, "n", T).out.disk;
  assert.equal(watcherRowsApply(box, "disk", "Disk space", d, {}, "n", T).out.disk, a);
  watcherRowsApply(box, "disk", "Disk space", [], {disk: a}, "n", T);
  assert.notEqual(watcherRowsApply(box, "disk", "Disk space", d, {}, "n", T).out.disk, a);
  // a legacy row (filed before the tag) found through the map is kept and tagged, not filed again (#595)
  const legacy = todosAdd(box, {title: "used up (L)", kind: "for-you"}, T);
  r = watcherRowsApply(box, "minutes", "Actions minutes", [{key: "minutes:l", title: "used up (L)", period: "2027-01"}, ...R("2027-01")], {"minutes:l": legacy.id, "minutes:o": r.out["minutes:o"]}, "n", T);
  assert.equal(r.out["minutes:l"], legacy.id); assert.deepEqual(legacy.watch, {id: "minutes", key: "minutes:l", period: "2027-01"}); assert.equal(r.filed.length, 0);
});
