// tests/autofix.test.mjs — auto-fix (story #327, docs/plans/2026-12-18-autofix.md): bridge/autofix.mjs's switch, trigger,
// dedupe, cap, roles and served state, on real to-do boxes (bridge/todos.mjs), and its import allow-list (nothing in it can
// call a forge or merge).
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, mkdtempSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {autofixEmpty, autofixLoad, autofixSave, autofixSet, autofixCovers, autofixPass, autofixServed, autofixOverlay, autofixRedRows, autofixArmed, AUTOFIX_MAX} from "../bridge/autofix.mjs";
import {changeRepoKey, changesText} from "../bridge/changes.mjs";
import {todosAct, todosView, todosStart, todosSync} from "../bridge/todos.mjs";
import {extOf} from "../tools/ci-watch.mjs";
import {autofixText, changeArgs} from "../bridge/server.mjs";

const URL1 = "https://github.com/Acme/Shop-API/pull/41";
const ch = (o = {}) => ({id: "Acme/Shop-API#41", title: "Rate limiter", state: "open", url: URL1, repo: "Shop-API", source: "rate-limit", target: "main", pipeline: "passed", ...o});
const tb = () => ({last: 0, next: 0, todos: []});
const on = (st, now = 1) => { autofixSet(st, "acme/shop-api", true, now); return st; };
const pass = (st, changes, tbox, opts = {}) => autofixPass(st, {changes, tbox, now: opts.now || 1000, covers: opts.covers || (() => false)});
const open = tbox => tbox.todos.filter(t => !t.done);
// A review row as tools/review-comments.mjs files it (through the real sync).
const review = (tbox, rows) => todosSync(tbox, {source: "review", repos: ["Acme/Shop-API"], rows: rows.map(id => ({ext: "review:github:Acme/Shop-API#41:" + id, title: "bob on Acme/Shop-API#41: please fix " + id, repo: "Acme/Shop-API", url: URL1 + "#discussion_" + id, change: "Acme/Shop-API#41", detail: "please fix"}))}, 500);
const ciRow = (tbox, branch = "rate-limit") => todosSync(tbox, {source: "ci", repos: ["Acme/Shop-API"], rows: [{ext: extOf("Acme/Shop-API", 77, branch), title: "CI failed: Acme/Shop-API tests on " + branch + " (PR #41)", repo: "Acme/Shop-API", url: "https://github.com/Acme/Shop-API/actions/runs/1", event: "1/1"}]}, 500);
// A switched-on repo whose first pass already ran (so a change first seen now is new, not a baseline).
function armed(changes = [ch()], tbox = tb()) { const st = on(autofixEmpty()); pass(st, changes, tbox); return st; }

test("changeRepoKey: owner/name from the link, lowercased; GitLab groups; the bare repo without a link", () => {
  assert.equal(changeRepoKey({url: URL1}), "acme/shop-api");
  assert.equal(changeRepoKey({url: "https://gitlab.example.com/Group/Sub/App/-/merge_requests/3"}), "group/sub/app");
  assert.equal(changeRepoKey({repo: "Shop-API"}), "shop-api");
  assert.equal(changeRepoKey({url: "https://example.com/nothing"}), "");
});

test("AC1: a repo is off until switched on; the switch is stored, served to every caller, and refused with fixed words", () => {
  const st = autofixEmpty();
  assert.equal(autofixArmed(ch(), st), false);
  assert.equal(autofixSet(st, "Acme/Shop-API", true, 5), true);
  assert.equal(autofixSet(st, "acme/shop-api", true, 6), false, "the same switch again changes nothing");
  assert.equal(autofixArmed(ch(), st), true);
  assert.throws(() => autofixSet(st, "../etc", true), e => e.code === 400 && !/etc/.test(e.message));
  assert.throws(() => autofixSet(st, "a/b", "yes"), e => e.code === 400);
  const dir = mkdtempSync(path.join(tmpdir(), "autofix-")), f = path.join(dir, "autofix.json");
  autofixSave(f, st);
  assert.deepEqual(autofixLoad(f).repos, {"acme/shop-api": {on: true, at: 5}});
  writeFileSync(f, "{nope");
  assert.equal(autofixLoad(f), null, "a file that does not parse: auto-fix does nothing");
  assert.deepEqual(autofixLoad(path.join(dir, "none.json")), autofixEmpty());
  const s = autofixServed(st, [ch({role: "mine"})], []);
  assert.deepEqual(s.top, {max: AUTOFIX_MAX, repos: ["acme/shop-api"]});
  assert.equal(s.rows.get("Acme/Shop-API#41").autofixRepo, "acme/shop-api");
  assert.equal(autofixSet(st, "acme/shop-api", false), true);
  assert.deepEqual(st.repos, {});
});

test("AC2: a pipeline that turns failed makes one for-claude row naming the change and the reason; the same round twice makes nothing new", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  assert.equal(open(tbox).length, 0, "green: nothing");
  const r = pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(r.filed.length, 1);
  const t = open(tbox)[0];
  assert.equal(t.kind, "for-claude");
  assert.equal(t.title, "Fix change Acme/Shop-API#41: pipeline failed (auto-fix 1 of 3)");
  assert.match(t.detail, /Open the change: https:\/\/github.com\/Acme\/Shop-API\/pull\/41/);
  assert.match(t.detail, /branch rate-limit/);
  assert.deepEqual(t.closesOn.map(c => [c.change, c.when]), [["Acme/Shop-API#41", "ended"]]);
  assert.equal(pass(st, [ch({pipeline: "failed"})], tbox).filed.length, 0, "the same round again: no second row");
  assert.equal(open(tbox).length, 1);
});

test("AC2: a new review row makes one row; a folded comment's link is in the row's detail; an event while a row is queued is folded in", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  review(tbox, ["IC_1"]);
  pass(st, [ch()], tbox);
  const mine = () => open(tbox).filter(t => t.kind === "for-claude");
  assert.equal(mine().length, 1);
  assert.equal(mine()[0].title, "Fix change Acme/Shop-API#41: 1 new comment (auto-fix 1 of 3)");
  review(tbox, ["IC_1", "IC_2"]);
  pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(mine().length, 1, "folded: still one row");
  assert.equal(mine()[0].title, "Fix change Acme/Shop-API#41: pipeline failed, 2 new comments (auto-fix 1 of 3)");
  assert.match(mine()[0].detail, /discussion_IC_2/);
  assert.equal(st.changes["Acme/Shop-API#41"].tries.length, 1, "a fold is not a try");
});

test("AC2: an open CI row is adopted: no second row; the merge queue's red row too; repo case does not matter", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  ciRow(tbox);
  const r = pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(r.filed.length, 0);
  assert.equal(r.adopted, 1);
  assert.equal(open(tbox).length, 1, "only the CI watcher's row");
  assert.equal(autofixServed(st, [ch({role: "mine"})], tbox.todos).rows.get("Acme/Shop-API#41").autofix.state, "queued");
  const t2 = tb(), s2 = armed([ch()], t2);
  t2.todos.push({id: 9, title: "CI red: Acme/Shop-API#41 tests", kind: "for-claude", done: false, created: 1, rev: 1, watch: {id: "merge", key: "pr:Acme/Shop-API:41:red"}}); t2.next = 9;
  assert.deepEqual(autofixRedRows(ch(), t2.todos).map(t => t.id), [9]);
  assert.equal(pass(s2, [ch({pipeline: "failed"})], t2).filed.length, 0);
  assert.equal(s2.changes["Acme/Shop-API#41"].tries[0].todo, 9);
});

test("AC2: a live merger row is not adopted (no repo on it); the CI watcher covers the repo: held, not filed", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  tbox.todos.push({id: 5, title: "PR #41 failed on GitHub: tests", kind: "for-claude", done: false, created: 1, rev: 1}); tbox.next = 5;
  assert.equal(autofixRedRows(ch(), tbox.todos).length, 0);
  const covers = autofixCovers({on: true, owners: ["ACME"], repos: [], exclude: [], branches: "all"}, "github");
  assert.equal(covers("acme/shop-api"), true);
  assert.equal(autofixCovers({on: true, owners: ["acme"], branches: "default"}, "github")("acme/shop-api"), false);
  assert.equal(autofixCovers({on: true, owners: ["acme"], exclude: ["Acme/Shop-API"]}, "github")("acme/shop-api"), false);
  assert.equal(autofixCovers({on: true, owners: ["acme"]}, "gitlab")("acme/shop-api"), false);
  const r = pass(st, [ch({pipeline: "failed"})], tbox, {covers});
  assert.equal(r.filed.length, 0); assert.equal(r.held, 1);
  ciRow(tbox);
  const r2 = pass(st, [ch({pipeline: "failed"})], tbox, {covers});
  assert.equal(r2.adopted, 1, "the CI watcher's row, when it comes, is the fix row");
  assert.equal(open(tbox).filter(t => t.autofix).length, 0);
});

test("AC2: a pipeline running again does not tick a queued row; the next failure is folded in; green ticks it", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  pass(st, [ch({pipeline: "failed"})], tbox);
  pass(st, [ch({pipeline: "running"})], tbox);
  assert.equal(open(tbox).length, 1, "running: still needed");
  pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(open(tbox).length, 1);
  assert.equal(st.changes["Acme/Shop-API#41"].tries.length, 1, "folded: no second try");
  const r = pass(st, [ch({pipeline: "passed"})], tbox);
  assert.equal(r.ticked.length, 1);
  assert.equal(open(tbox).length, 0);
});

test("AC2: a lost state file does not file twice", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  pass(st, [ch({pipeline: "failed"})], tbox);
  const lost = on(autofixEmpty(), 1); lost.repos["acme/shop-api"].seen = true;
  assert.equal(pass(lost, [ch({pipeline: "failed"})], tbox).filed.length, 0);
  assert.equal(lost.changes["Acme/Shop-API#41"].tries.length, 1, "the open row is found again as its try");
});

test("AC2: switched on, what is already red or commented is the baseline and is not fixed; a new PR that fails is", () => {
  const tbox = tb();
  review(tbox, ["IC_1"]);
  const st = on(autofixEmpty());
  const r = pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(r.filed.length, 0);
  const pr2 = ch({id: "Acme/Shop-API#42", url: "https://github.com/Acme/Shop-API/pull/42", source: "b2", pipeline: "failed"});
  assert.equal(pass(st, [ch({pipeline: "failed"}), pr2], tbox).filed.length, 1, "a PR first seen after the switch: fixed");
});

test("AC3: the fourth try files one For you give-up row and nothing after; adopted tries count; off and on again keeps the count", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  const fail = n => { pass(st, [ch({pipeline: "failed"})], tbox, {now: 1000 + n}); const t = open(tbox).find(x => x.autofix && !x.autofix.gaveUp); if (t) todosAct(tbox, t.id, "done", 2000 + n); pass(st, [ch({pipeline: "running"})], tbox, {now: 3000 + n}); };
  fail(1);
  ciRow(tbox); pass(st, [ch({pipeline: "passed"})], tbox); // an adopted try:
  pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(st.changes["Acme/Shop-API#41"].tries.length, 2);
  assert.equal(st.changes["Acme/Shop-API#41"].tries[1].adopted, true);
  // off and on again: the count stays
  autofixSet(st, "acme/shop-api", false); pass(st, [ch({pipeline: "failed"})], tbox);
  autofixSet(st, "acme/shop-api", true, 50); pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(st.changes["Acme/Shop-API#41"].tries.length, 2);
  todosSync(tbox, {source: "ci", repos: ["Acme/Shop-API"], rows: []}, 600); // green: the CI row ticks
  pass(st, [ch({pipeline: "passed"})], tbox);
  fail(3);
  assert.equal(st.changes["Acme/Shop-API#41"].tries.length, 3);
  pass(st, [ch({pipeline: "failed"})], tbox);
  const g = open(tbox).filter(t => t.kind === "for-you" && t.autofix && t.autofix.gaveUp);
  assert.equal(g.length, 1);
  assert.match(g[0].title, /^Auto-fix gave up on Acme\/Shop-API#41 after 3 tries/);
  pass(st, [ch({pipeline: "running"})], tbox); pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(open(tbox).filter(t => t.kind === "for-you").length, 1, "nothing after");
  assert.equal(open(tbox).filter(t => t.kind === "for-claude" && t.autofix).length, 0);
  assert.equal(autofixServed(st, [ch({role: "mine"})], tbox.todos).rows.get("Acme/Shop-API#41").autofix.state, "gave-up");
});

test("AC3: after a give-up the adopted red row is parked in Later, once; a CI sync that reopens it leaves it parked", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  const e = () => st.changes["Acme/Shop-API#41"];
  pass(st, [ch({pipeline: "failed"})], tbox);
  for (const t of open(tbox)) todosAct(tbox, t.id, "done", 1100);
  e().tries.push({n: 2, todo: 999, at: 1, keys: ["x"]}, {n: 3, todo: 998, at: 1, keys: ["y"]}); // two more tries, over
  pass(st, [ch({pipeline: "running"})], tbox);
  ciRow(tbox);
  const r = pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(r.gaveUp.length, 1);
  assert.equal(r.parked.length, 1);
  const ci = tbox.todos.find(t => t.source === "ci");
  assert.equal(ci.later, true);
  assert.match(tbox.todos.find(t => t.id === r.gaveUp[0]).detail, new RegExp("#" + ci.id + " is in Later"));
  assert.equal(pass(st, [ch({pipeline: "failed"})], tbox).parked.length, 0, "once");
  ciRow(tbox);
  assert.equal(tbox.todos.find(t => t.source === "ci").later, true, "a sync leaves it parked");
});

test("AC4: review and watch rows are never armed, nor an unknown role; no row is filed for them", () => {
  const st = on(autofixEmpty());
  assert.equal(autofixArmed(ch({role: "review"}), st), false);
  assert.equal(autofixArmed(ch({role: "watch"}), st), false);
  assert.equal(autofixArmed(ch({role: "boss"}), st), false);
  assert.equal(autofixArmed(ch({state: "merged"}), st), false);
  const tbox = tb();
  pass(st, [ch({role: "review"}), ch({id: "Acme/Shop-API#43", role: "watch", url: "https://github.com/Acme/Shop-API/pull/43"})], tbox);
  pass(st, [ch({role: "review", pipeline: "failed"}), ch({id: "Acme/Shop-API#43", role: "watch", pipeline: "failed", url: "https://github.com/Acme/Shop-API/pull/43"})], tbox);
  assert.equal(tbox.todos.length, 0);
  assert.equal(autofixServed(st, [ch({role: "review"})], []).rows.size, 0, "no switch key or chip on another's change");
});

test("AC4: autofix.mjs imports only fs, path, changes and todos: no process, no fetch, nothing that can merge", () => {
  const src = readFileSync(new URL("../bridge/autofix.mjs", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^import .* from "([^"]+)";/gm)].map(m => m[1]);
  assert.deepEqual(imports.sort(), ["./changes.mjs", "./todos.mjs", "node:fs", "node:path"]);
  assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, "").replace(/\/\/ .*$/gm, ""), /\bfetch\(|child_process|\bspawn|(?<!\.)\bexec\(|\bimport\(/);
});

test("AC5: served state: queued, running, gave-up, none; the row's autofix field is never served on to-dos", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  const state = () => (autofixServed(st, [ch({role: "mine"})], tbox.todos).rows.get("Acme/Shop-API#41").autofix || {}).state;
  assert.equal(state(), undefined);
  pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(state(), "queued");
  const t = open(tbox)[0];
  todosStart(tbox, [t.id], {id: "agent-1", label: "Fix it", state: "running"}, 1200);
  assert.equal(state(), "running");
  t.work.st = "merge";
  assert.equal(state(), undefined, "its worker reported: the chip goes");
  assert.equal(todosView(tbox).todos.find(x => x.id === t.id).autofix, undefined);
  const v = autofixOverlay({last: 1, changes: [ch({role: "mine"})]}, st, tbox.todos);
  assert.equal(v.autofix.max, 3);
  assert.deepEqual(autofixOverlay({last: 1, unchanged: true}, st, tbox.todos), {last: 1, unchanged: true});
});

test("AC5: --change-list and --change-autofix name auto-fix; the CLI's requests", () => {
  const row = {...ch({role: "mine"}), depth: 0, autofix: {state: "queued", n: 1, max: 3, todo: 12}};
  assert.match(changesText([row]), /auto-fix queued \(#12\)/);
  assert.match(autofixText({autofix: {max: 3, repos: ["acme/shop-api"]}, changes: [row]}), /on for acme\/shop-api[\s\S]*queued, try 1 of 3 \(#12\)/);
  assert.equal(autofixText({}), "auto-fix is off for every repo");
  assert.deepEqual(changeArgs(["--change-autofix", "Acme/Shop-API", "on"], "--change-autofix"), {method: "POST", path: "/v1/changes/autofix", body: {repo: "Acme/Shop-API", on: true}});
  assert.deepEqual(changeArgs(["--change-autofix"], "--change-autofix"), {method: "GET", path: "/v1/changes"});
  assert.throws(() => changeArgs(["--change-autofix", "a/b", "maybe"], "--change-autofix"));
});

test("AC3 (code review 1): the CI watcher reopening ONE row: red, adopt, green, red, again and again ends in a give-up", () => {
  const tbox = tb(), st = armed([ch()], tbox), covers = () => true;
  for (let i = 0; i < 5; i++) {
    ciRow(tbox); // the same ext: the same row, reopened
    pass(st, [ch({pipeline: "failed"})], tbox, {covers, now: 2000 + i * 10});
    todosSync(tbox, {source: "ci", repos: ["Acme/Shop-API"], rows: []}, 600 + i); // green: the CI row ticks
    pass(st, [ch({pipeline: "passed"})], tbox, {covers, now: 2005 + i * 10});
  }
  assert.equal(new Set(tbox.todos.filter(t => t.source === "ci").map(t => t.id)).size, 1, "one CI row all along");
  assert.equal(st.changes["Acme/Shop-API#41"].tries.length, 3);
  assert.ok(st.changes["Acme/Shop-API#41"].gaveUp, "the fourth red run gave up");
  assert.equal(tbox.todos.filter(t => t.autofix && t.autofix.gaveUp).length, 1);
});

test("AC2 (code review 2): a state saved before the to-dos (a crash between) files no second row and no second give-up", () => {
  const tbox = tb(), st = armed([ch()], tbox);
  const stale = JSON.parse(JSON.stringify(st));
  pass(st, [ch({pipeline: "failed"})], tbox);
  assert.equal(open(tbox).length, 1);
  assert.equal(pass(stale, [ch({pipeline: "failed"})], tbox).filed.length, 0, "the open row is taken back as the try");
  assert.equal(open(tbox).length, 1);
  assert.equal(stale.changes["Acme/Shop-API#41"].tries.length, 1);
  // a give-up row lost from the state is found again
  const e = stale.changes["Acme/Shop-API#41"];
  tbox.todos.push({id: 77, title: "Auto-fix gave up on Acme/Shop-API#41 after 3 tries", kind: "for-you", done: false, created: 1, rev: 1, autofix: {change: "Acme/Shop-API#41", gaveUp: true}});
  e.tries.push({n: 2, todo: 990, at: 1, keys: []}, {n: 3, todo: 991, at: 1, keys: []});
  pass(stale, [ch({pipeline: "running"})], tbox); pass(stale, [ch({pipeline: "failed"})], tbox);
  assert.equal(e.gaveUp, 77);
  assert.equal(tbox.todos.filter(t => t.autofix && t.autofix.gaveUp).length, 1);
});
