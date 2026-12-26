// tests/github-limit.test.mjs: GitHub's rate limit is a wait, not a failure (docs/github-budget.md).
// tools/github-limit.mjs learns when the limit ends and writes it down; the bridge's scheduler starts no GitHub watcher
// before then and shows "GitHub is limiting us until HH:MM" once; the Stories CLI makes no call while it holds.
import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import fs from "node:fs";
import path from "node:path";
import {untilFrom, noteLimit, readLimit, limitText, waitLine, isRateLimited, LIMIT_FILE, SECONDARY_WAIT_MS, UNKNOWN_WAIT_MS} from "../tools/github-limit.mjs";
import {watcherScheduler, watchersLoad, watchersViewAll, watchersConfigLoad, watcherWaitParse, watcherHistoryLoad, WATCHER_FAILS_ROW} from "../bridge/watchers.mjs";
import {makeGh, GhError} from "../tools/stories.mjs";
import {tempDir} from "./helpers/temp.mjs";

const T = 1_800_000_000_000, MIN = 60000;

test("the limit's end: a used-up resource waits for its reset; a secondary limit 5, 10, 20 ... minutes; no answer 15", () => {
  const limits = {graphql: {remaining: 0, reset: T + 20 * MIN}, core: {remaining: 4000, reset: T + 50 * MIN}, search: {remaining: 30, reset: T + MIN}};
  assert.deepEqual(untilFrom("GraphQL: API rate limit already exceeded for user ID 1.", limits, T), {until: T + 20 * MIN, resource: "graphql", strikes: 0});
  const ok = {graphql: {remaining: 4900, reset: T + 20 * MIN}, core: {remaining: 4000, reset: T + 50 * MIN}};
  assert.deepEqual(untilFrom("You have exceeded a secondary rate limit", ok, T), {until: T + SECONDARY_WAIT_MS, resource: "secondary", strikes: 1});
  assert.equal(untilFrom("secondary rate limit", ok, T, 1).until, T + 2 * SECONDARY_WAIT_MS);
  assert.equal(untilFrom("rate limit", null, T).until, T + UNKNOWN_WAIT_MS);
  assert.ok(isRateLimited("gh: API rate limit exceeded (HTTP 403)") && isRateLimited("HTTP 429") && !isRateLimited("HTTP 502"));
});

test("noteLimit writes the end for every caller; a later end on file wins; readLimit holds until then", t => {
  const dir = tempDir(t, "gh-limit-");
  const a = noteLimit(dir, "GraphQL: API rate limit already exceeded", {now: T, limits: {graphql: {remaining: 0, reset: T + 30 * MIN}}});
  assert.equal(a.until, T + 30 * MIN);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, LIMIT_FILE), "utf8")).until, T + 30 * MIN);
  const b = noteLimit(dir, "rate limit", {now: T + MIN, limits: null}); // 15 minutes from now is sooner: the file's end stays
  assert.equal(b.until, T + 30 * MIN);
  assert.equal(readLimit(dir, T + 29 * MIN).until, T + 30 * MIN);
  assert.equal(readLimit(dir, T + 30 * MIN), null, "over at its end");
  assert.match(limitText(T), /^GitHub is limiting us until \d\d:\d\d$/);
  assert.deepEqual(watcherWaitParse("WATCHER-SUMMARY {}\n" + waitLine(T + 5 * MIN) + "\n"), {until: T + 5 * MIN, note: limitText(T + 5 * MIN)});
});

// The scheduler's fake world (as tests/watchers.test.mjs): children that exit when told, a clock moved by hand.
function world(t, cfg = {ci: {on: true, owners: ["me"]}, minutes: {on: false}, disk: {on: true}, worktrees: {on: false}, processes: {on: false}}) {
  const dir = tempDir(t, "gh-limit-sched-");
  fs.writeFileSync(path.join(dir, "watchers.json"), JSON.stringify(cfg));
  let clock = T; const kids = [], failing = [];
  const spawn = () => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 2000 + kids.length;
    c.finish = (code, {out = "", err = ""} = {}) => { if (out) c.stdout.emit("data", out); if (err) c.stderr.emit("data", err); c.emit("exit", code, null); c.emit("close", code, null); };
    kids.push(c); return c;
  };
  const s = watcherScheduler({stateFile: path.join(dir, "watchers-state.json"), historyFile: path.join(dir, "watchers-history.json"), configDir: dir, toolsDir: "/tools", node: "/node", spawn, kill: () => {}, now: () => clock,
    onFailing: (id, label, error) => { failing.push([id, error]); return 7; }, setTimer: () => ({}), clearTimer: () => {}});
  return {dir, s, kids, failing, at: ms => { clock = ms; }, state: () => watchersLoad(path.join(dir, "watchers-state.json")).watchers, view: () => watchersViewAll(watchersLoad(path.join(dir, "watchers-state.json")), watchersConfigLoad(dir), clock).watchers};
}

test("scheduler: a pass that says WATCHER-WAIT waits until then: no failure, no failing row, the line says so; the next pass is after the limit", t => {
  const w = world(t);
  const until = T + 40 * MIN;
  for (let i = 0; i < WATCHER_FAILS_ROW + 1; i++) {
    w.s.runNow("ci");
    if (w.kids.length > i) w.kids[i].finish(0, {out: waitLine(until) + "\n"});
  }
  const e = w.state().ci;
  assert.equal(e.error, undefined); assert.equal(e.fails, undefined); assert.deepEqual(w.failing, []);
  assert.equal(e.waitUntil, until); assert.ok(e.nextAt >= until, "nothing before the limit ends");
  const v = w.view().find(x => x.id === "ci");
  assert.equal(v.state, "limited"); assert.equal(v.wait, limitText(until));
  assert.equal(watcherHistoryLoad(path.join(w.dir, "watchers-history.json")).ci.length, 1, "said once, not every pass");
});

test("scheduler: while github-limit.json holds, no GitHub watcher starts (the disk one still does); a rate-limit error with no WAIT line is a wait too", t => {
  const w = world(t);
  noteLimit(w.dir, "rate limit", {now: T, limits: {graphql: {remaining: 0, reset: T + 20 * MIN}}});
  assert.deepEqual(w.s.runNow("ci"), {started: false});
  assert.equal(w.kids.length, 0, "ci never ran: GitHub limits us");
  assert.equal(w.state().ci.waitUntil, T + 20 * MIN);
  assert.equal(w.s.runNow("disk").started, true, "a watcher that does not talk to GitHub runs");
  w.kids[0].finish(0, {out: 'WATCHER-RESULT {"rows":[]}\n'});
  // the limit ends; the next pass hits it again, but only says so in its error (an older script, a forge CLI's words)
  w.at(T + 21 * MIN);
  fs.rmSync(path.join(w.dir, LIMIT_FILE));
  w.s.runNow("ci"); w.kids.at(-1).finish(1, {err: "ci-watch: GraphQL: API rate limit already exceeded for user ID 1.\n"});
  const e = w.state().ci;
  assert.equal(e.error, undefined); assert.equal(e.fails, undefined);
  assert.equal(e.waitUntil, T + 21 * MIN + UNKNOWN_WAIT_MS, "no time on file: 15 minutes");
  assert.equal(readLimit(w.dir, T + 22 * MIN).until, e.waitUntil, "and the other GitHub watchers wait too");
  // a good pass later clears the wait
  w.at(e.nextAt); fs.rmSync(path.join(w.dir, LIMIT_FILE));
  w.s.runNow("ci"); w.kids.at(-1).finish(0);
  assert.equal(w.state().ci.waitUntil, undefined); assert.equal(w.view().find(x => x.id === "ci").state, "ok");
});

test("stories CLI: a rate-limit answer writes the limit down; no further call is made while it holds", t => {
  const dir = tempDir(t, "gh-limit-stories-"), log = path.join(dir, "calls.log"), fake = path.join(dir, "gh.mjs");
  fs.writeFileSync(fake, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");
if (process.argv[2] === "api" && process.argv[3] === "rate_limit") { console.log(JSON.stringify({resources: {graphql: {remaining: 0, reset: ${Math.floor((Date.now() + 30 * MIN) / 1000)}}, core: {remaining: 5000, reset: 0}}})); process.exit(0); }
console.error("GraphQL: API rate limit already exceeded for user ID 1."); process.exit(1);`);
  const gh = makeGh(`${process.execPath} ${fake}`, {limitDir: dir});
  assert.throws(() => gh(["api", "graphql", "-f", "query=x"]), e => e instanceof GhError && /^GitHub is limiting us until \d\d:\d\d$/.test(e.message));
  const calls = () => fs.readFileSync(log, "utf8").trim().split("\n").length;
  assert.equal(calls(), 2, "the call, then rate_limit (which costs nothing)");
  assert.ok(readLimit(dir).until > Date.now() + 25 * MIN, "the reset GitHub named");
  assert.throws(() => gh(["api", "graphql", "-f", "query=y"]), /GitHub is limiting us/);
  assert.equal(calls(), 2, "no call while the limit holds");
});
