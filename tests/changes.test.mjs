// tests/changes.test.mjs — the Changes panel (#1977, docs/plans/2026-12-09-changes-panel.md): bridge/changes.mjs's store,
// merge rules, refusals, bounds, the served tree, the CLI's --change-* parsing and --change-list text, and the privacy lint
// (the store makes no outgoing call and imports only node:fs and node:path).
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {changesLoad, changesSave, changesUpsert, changesUpsertMany, changesRemove, changesNames, changesPrune, changesView, changesText, changeRef, CHANGES_OPEN_MAX, CHANGES_ENDED_MAX, CHANGES_ENDED_KEEP_MS,
  changeFilterMatch, changesFilters, changesFiltersPatch, changePins, changesSweep, changesHiddenSet, CHANGE_FILTER_DEFAULTS, changesRestore, changesSweptExpire, CHANGE_SWEPT_KEEP_MS} from "../bridge/changes.mjs";
import {changeArgs, filtersForPoll, filtersText} from "../bridge/server.mjs";

const box = () => ({last: 0, changes: []});
const up = (b, body, now = 1000, find) => changesUpsert(b, body, now, find);
const ids = v => v.changes.map(c => c.id);
const one = (v, id) => v.changes.find(c => c.id === id);
const DAY = 24 * 3600 * 1000;

test("changes: upsert makes a row and moves last; the same upsert again leaves last alone; a merge keeps fields left out", () => {
  const b = box();
  const r = up(b, {id: "shop-api!41", title: "Add rate limiter", state: "open", repo: "shop-api", source: "feature/rate-limit", target: "feature/quota-core", pipeline: "running"});
  assert.equal(r.changed, true); assert.equal(b.last, 1); assert.equal(r.row.rev, 1); assert.equal(r.row.created, 1000);
  assert.equal(up(b, {id: "shop-api!41", title: "Add rate limiter", state: "open"}, 2000).changed, false);
  assert.equal(b.last, 1, "nothing changed: last stays");
  assert.equal(up(b, {id: "shop-api!41", pipeline: "failed"}, 3000).changed, true);
  const row = b.changes[0];
  assert.deepEqual([row.title, row.repo, row.source, row.pipeline, row.rev, row.created], ["Add rate limiter", "shop-api", "feature/rate-limit", "failed", 2, 1000]);
  assert.equal(b.last, 2);
});

test("changes: parent none and agent none clear; agent resolves through the finder (own id or aka), else is kept as given", () => {
  const b = box(), agents = [{id: "a1", aka: "build-x", label: "Rate limiter build"}];
  const find = id => agents.find(a => a.id === id || a.aka === id) || null;
  up(b, {id: "r!1", title: "P", state: "open"});
  up(b, {id: "r!2", title: "C", state: "open", parent: "r!1", agent: "build-x"}, 1000, find);
  assert.deepEqual([b.changes[1].parent, b.changes[1].agent, b.changes[1].agentLabel], ["r!1", "a1", "Rate limiter build"]);
  up(b, {id: "r!2", parent: null, agent: null});
  assert.deepEqual([b.changes[1].parent, b.changes[1].agent, b.changes[1].agentLabel], [undefined, undefined, undefined]);
  up(b, {id: "r!2", agent: "gone-agent"}, 1000, find);
  assert.deepEqual([b.changes[1].agent, b.changes[1].agentLabel], ["gone-agent", undefined], "never refused; no label");
  up(b, {id: "r!2", parent: "none"});
  assert.equal(b.changes[1].parent, undefined);
});

test("changes: every refusal; comments cut to 10 and 500 characters; 101st open row is 409", () => {
  const b = box();
  const no = (body, re, code = 400) => assert.throws(() => up(b, body), e => e.code === code && re.test(e.message));
  no({id: "", title: "t", state: "open"}, /change id/);
  no({id: "a,b", title: "t", state: "open"}, /change id/);
  no({id: "x".repeat(81), title: "t", state: "open"}, /change id/);
  no({id: "a!1", title: "t", state: "shipped"}, /state is/);
  no({id: "a!1", title: "t", state: "open", pipeline: "green"}, /pipeline is/);
  no({id: "a!1", title: "t", state: "open", url: "javascript:alert(1)"}, /https: or http:/);
  no({id: "a!1", title: "t", state: "open", url: "file:///etc/passwd"}, /https: or http:/);
  no({id: "a!1", state: "open"}, /title and a state/);
  no({id: "a!1", title: "t"}, /title and a state/);
  no({id: "a!1", title: "t", state: "open", parent: "a!1"}, /itself/);
  assert.equal(b.changes.length, 0, "nothing stored by a refusal");
  up(b, {id: "a!1", title: "A", state: "open"}); up(b, {id: "a!2", title: "B", state: "open", parent: "a!1"});
  no({id: "a!1", parent: "a!2"}, /loop/);
  up(b, {id: "a!3", title: "C", state: "open", parent: "a!2"});
  no({id: "a!1", parent: "a!3"}, /loop/);
  assert.equal(b.changes[0].parent, undefined);
  const latest = Array.from({length: 11}, (_, k) => ({author: "dana", text: k === 0 ? "y".repeat(600) : "c" + k, at: "2026-12-01T10:00:00Z", where: "src/limit.ts:88"}));
  up(b, {id: "a!1", comments: {open: 3, total: 11, latest}});
  const c = b.changes[0].comments;
  assert.equal(c.latest.length, 10, "an 11th comment is cut");
  assert.equal([...c.latest[0].text].length, 500); assert.ok(c.latest[0].text.endsWith("…"));
  assert.equal(c.latest[0].at, Date.parse("2026-12-01T10:00:00Z"));
  const full = box();
  for (let k = 0; k < CHANGES_OPEN_MAX; k++) up(full, {id: "r!" + k, title: "t", state: k % 2 ? "open" : "draft"});
  assert.throws(() => up(full, {id: "r!x", title: "t", state: "open"}), e => e.code === 409);
  up(full, {id: "r!x", title: "t", state: "merged"});
  assert.throws(() => up(full, {id: "r!x", state: "open"}), e => e.code === 409, "reopening counts too");
});

test("changes: endedAt on merge or close, cleared on reopen; batch upsert is all or none; remove; names", () => {
  const b = box();
  up(b, {id: "r!1", title: "A", state: "open"}, 10);
  up(b, {id: "r!1", state: "merged"}, 20); assert.equal(b.changes[0].endedAt, 20);
  up(b, {id: "r!1", state: "closed"}, 30); assert.equal(b.changes[0].endedAt, 20, "merged then closed keeps the first end");
  up(b, {id: "r!1", state: "open"}, 40); assert.equal(b.changes[0].endedAt, undefined);
  const last = b.last;
  assert.throws(() => changesUpsertMany(b, [{id: "r!2", title: "B", state: "open"}, {id: "r!3", title: "C", state: "nope"}]), /change 2 \(r!3\): state/);
  assert.deepEqual([b.changes.length, b.last], [1, last], "a refused batch stores nothing");
  const out = changesUpsertMany(b, [{id: "r!2", title: "B", state: "open"}, {id: "r!1", title: "A", state: "open"}]);
  assert.deepEqual(out.map(o => o.changed), [true, false]);
  assert.throws(() => changesRemove(b, "r!9"), e => e.code === 404);
  changesRemove(b, "r!2"); assert.deepEqual(b.changes.map(c => c.id), ["r!1"]);
  const l2 = b.last;
  assert.equal(changesNames(b, {one: "MR", many: "MRs"}), true); assert.equal(b.last, l2 + 1);
  assert.equal(changesNames(b, {one: "MR", many: "MRs"}), false);
  assert.throws(() => changesNames(b, {one: "x".repeat(13), many: "y"}), /12 characters/);
  assert.equal(changesView(b).names.many, "MRs");
  assert.equal(changesNames(b, null), true); assert.equal(changesView(b).names, undefined);
});

test("changes: load and save; a file that does not parse loads as null; no file is an empty box", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-changes-")), f = path.join(dir, "changes.json");
  assert.deepEqual(changesLoad(f), {last: 0, changes: []});
  const b = box(); up(b, {id: "r!1", title: "A", state: "open"}); b.checkedAt = 5;
  changesSave(f, b);
  assert.deepEqual(changesLoad(f), b);
  writeFileSync(f, "{");
  assert.equal(changesLoad(f), null);
  writeFileSync(f, JSON.stringify({nope: 1}));
  assert.equal(changesLoad(f), null);
});

// The stack in the plan: !40 → !41 → !42, plus an unrelated web-app root #18.
function stack(state40 = "open") {
  const b = box();
  up(b, {id: "shop-api!40", title: "Quota core", state: state40, repo: "shop-api", source: "feature/quota-core", target: "main", pipeline: "passed", comments: {open: 0, total: 4}, updated: 100}, 1);
  up(b, {id: "shop-api!41", title: "Add rate limiter", state: "open", repo: "shop-api", source: "feature/rate-limit", target: "feature/quota-core", parent: "shop-api!40", pipeline: "failed", comments: {open: 3, total: 7}, updated: 300}, 2);
  up(b, {id: "shop-api!42", title: "Rate limit dashboard", state: "draft", repo: "shop-api", source: "feature/rl-dash", target: "feature/rate-limit", parent: "shop-api!41", updated: 200}, 3);
  up(b, {id: "web-app#18", title: "Fix flaky login test", state: "open", repo: "web-app", source: "fix/login", target: "main", pipeline: "passed", approvals: {have: 1, need: 2}, updated: 400}, 4);
  return b;
}

test("changes view: tree order, depth, kids, then, look; look-first roots; ref default", () => {
  const v = changesView(stack());
  assert.deepEqual(ids(v), ["shop-api!40", "shop-api!41", "shop-api!42", "web-app#18"], "the root with a look in its subtree first, though #18 is newer");
  assert.deepEqual(v.changes.map(c => c.depth), [0, 1, 2, 0]);
  assert.deepEqual(one(v, "shop-api!40").kids, ["shop-api!41"]);
  assert.equal(one(v, "shop-api!42").kids, undefined);
  assert.deepEqual([one(v, "shop-api!41").then, one(v, "shop-api!42").then, one(v, "shop-api!40").then], ["main", "main", undefined]);
  assert.deepEqual(one(v, "shop-api!41").look, ["comments", "pipeline"]);
  assert.equal(one(v, "web-app#18").look, undefined);
  assert.equal(one(v, "shop-api!41").ref, "!41"); assert.equal(one(v, "web-app#18").ref, "#18");
  assert.equal(changeRef({id: "plain"}), "plain"); assert.equal(changeRef({id: "x!3", ref: "MR 3"}), "MR 3");
  assert.deepEqual(changesView(stack(), 4), {last: 4, unchanged: true});
});

test("changes view: retarget from the parent's landing and from base; parent-closed; conflicts; look absent on merged rows", () => {
  let b = stack("merged");
  let v = changesView(b);
  assert.deepEqual(one(v, "shop-api!41").retarget, {to: "main"});
  assert.ok(one(v, "shop-api!41").look.includes("retarget"));
  assert.deepEqual(ids(v).slice(0, 3), ["shop-api!40", "shop-api!41", "shop-api!42"], "a merged parent with an open child stays above it");
  up(b, {id: "shop-api!41", base: "release"});
  assert.deepEqual(one(changesView(b), "shop-api!41").retarget, {to: "release"});
  b = stack("closed");
  v = changesView(b);
  assert.ok(one(v, "shop-api!41").look.includes("parent-closed")); assert.equal(one(v, "shop-api!41").retarget, undefined);
  up(b, {id: "web-app#18", conflicts: true});
  assert.deepEqual(one(changesView(b), "web-app#18").look, ["conflicts"]);
  up(b, {id: "web-app#18", conflicts: "no", state: "merged", pipeline: "failed", comments: {open: 2, total: 2}});
  const m = one(changesView(b), "web-app#18");
  assert.deepEqual([m.look, m.conflicts], [undefined, undefined], "merged rows get no look");
});

test("changes view: orphan for an untracked parent; merged roots with nothing open under them go last, newest endedAt first", () => {
  const b = stack();
  up(b, {id: "shop-api!39", title: "Old", state: "merged"}, 50);
  up(b, {id: "shop-api!38", title: "Older", state: "closed"}, 60);
  up(b, {id: "web-app#20", title: "Tiny", state: "open", parent: "web-app#19", updated: 1});
  const v = changesView(b);
  assert.equal(one(v, "web-app#20").orphan, "web-app#19"); assert.equal(one(v, "web-app#20").depth, 0);
  assert.deepEqual(ids(v).slice(-2), ["shop-api!38", "shop-api!39"]);
});

test("changes view: the parent worked out from branches (same repo only; a stored parent wins; parent none still draws it)", () => {
  const b = box();
  up(b, {id: "s!40", title: "core", state: "open", repo: "s", source: "feat/core", target: "main"});
  up(b, {id: "s!41", title: "lim", state: "open", repo: "s", source: "feat/lim", target: "feat/core"});
  up(b, {id: "o!7", title: "other repo", state: "open", repo: "o", source: "x", target: "feat/core"});
  up(b, {id: "s!50", title: "elsewhere", state: "open", repo: "s", source: "feat/core-2", target: "main"});
  up(b, {id: "s!51", title: "stored wins", state: "open", repo: "s", source: "feat/y", target: "feat/core", parent: "s!50"});
  let v = changesView(b);
  assert.deepEqual([one(v, "s!41").depth, one(v, "o!7").depth, one(v, "s!51").depth], [1, 0, 1]);
  assert.deepEqual(one(v, "s!40").kids, ["s!41"]); assert.deepEqual(one(v, "s!50").kids, ["s!51"]);
  up(b, {id: "s!41", parent: "none"});
  assert.equal(one(changesView(b), "s!41").depth, 1, "the branches still say so");
  up(b, {id: "s!41", target: "main"});
  assert.equal(one(changesView(b), "s!41").depth, 0, "a real retarget is --target <base>");
  // an open one first, else the newest merged one
  up(b, {id: "s!60", title: "m1", state: "merged", repo: "s", source: "feat/z", target: "main"}, 10);
  up(b, {id: "s!61", title: "m2", state: "merged", repo: "s", source: "feat/z", target: "main"}, 20);
  up(b, {id: "s!62", title: "kid", state: "open", repo: "s", source: "feat/k", target: "feat/z"});
  v = changesView(b);
  assert.deepEqual(one(v, "s!61").kids, ["s!62"]);
  up(b, {id: "s!63", title: "open one", state: "open", repo: "s", source: "feat/z", target: "main"});
  assert.deepEqual(one(changesView(b), "s!63").kids, ["s!62"]);
});

test("changes view: a hand-edited parent loop and two rows whose branches name each other do not hang the view", () => {
  const b = {last: 3, changes: [
    {id: "x!1", title: "a", state: "open", parent: "x!2", created: 1, rev: 1},
    {id: "x!2", title: "b", state: "open", parent: "x!1", created: 2, rev: 2},
    {id: "y!1", title: "c", state: "open", repo: "y", source: "p", target: "q", created: 3, rev: 3},
    {id: "y!2", title: "d", state: "open", repo: "y", source: "q", target: "p", created: 4, rev: 4},
  ]};
  const v = changesView(b);
  assert.equal(v.changes.length, 4, "every row drawn once");
  assert.equal(new Set(ids(v)).size, 4);
  assert.ok(v.changes.some(c => c.id.startsWith("x") && c.depth === 0)); assert.ok(v.changes.some(c => c.id.startsWith("y") && c.depth === 0));
});

test("changes prune: merged rows past 30 days and past 100 go; open rows never", () => {
  const b = box(), now = 100 * DAY;
  up(b, {id: "o!1", title: "open", state: "open"}, 0);
  up(b, {id: "m!old", title: "old", state: "merged"}, now - CHANGES_ENDED_KEEP_MS - 1);
  for (let k = 0; k < CHANGES_ENDED_MAX + 2; k++) up(b, {id: "m!" + k, title: "m", state: k % 2 ? "merged" : "closed"}, now - DAY + k);
  const last = b.last;
  assert.equal(changesPrune(b, now), 3);
  assert.equal(b.last, last + 1);
  assert.ok(b.changes.some(c => c.id === "o!1"));
  assert.ok(!b.changes.some(c => c.id === "m!old" || c.id === "m!0" || c.id === "m!1"));
  assert.equal(b.changes.filter(c => c.state !== "open").length, CHANGES_ENDED_MAX);
  assert.equal(changesPrune(b, now), 0); assert.equal(b.last, last + 1);
});

test("changes: --change-list text for the stack", () => {
  const b = stack();
  up(b, {id: "shop-api!40", agent: "q"}, 1, () => ({id: "q", label: "Quota core build"}));
  up(b, {id: "shop-api!41", agent: "r"}, 1, () => ({id: "r", label: "Rate limiter build"}));
  up(b, {id: "shop-api!30", title: "Done long ago", state: "merged"});
  const rows = changesView(b, null, {now: 10 * DAY}).changes; // the rows' times are near 0: a real now would make them old (#1998)
  assert.equal(changesText(rows), [
    'shop-api!40 [open] Quota core · feature/quota-core → main · pipeline passed · comments 0/4 · agent "Quota core build"',
    '  shop-api!41 [open] Add rate limiter · → !40, then main · pipeline failed · comments 3/7 · agent "Rate limiter build"',
    "    shop-api!42 [draft] Rate limit dashboard · → !41, then main",
    "web-app#18 [open] Fix flaky login test · fix/login → main · pipeline passed · approvals 1/2",
  ].join("\n"));
  assert.match(changesText(rows, {all: true}), /\nshop-api!30 \[merged\] Done long ago$/);
  assert.equal(changesText([]), "no open changes");
});

test("changes: --change-* arguments", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-changes-")), cf = path.join(dir, "c.json"), sf = path.join(dir, "s.json");
  writeFileSync(cf, JSON.stringify([{author: "dana", text: "hm"}]));
  writeFileSync(sf, JSON.stringify([{id: "a!1", title: "A", state: "open"}]));
  assert.deepEqual(changeArgs(["--change-upsert", "shop-api!41", "--title", "Add", "--state", "open", "--url", "https://x.test/41", "--repo", "shop-api", "--ref", "!41",
    "--source", "f/a", "--target", "f/b", "--parent", "shop-api!40", "--base", "main", "--pipeline", "failed", "--conflicts", "yes", "--approvals", "1/2",
    "--comments", "3/7", "--comments-file", cf, "--agent", "a1", "--author", "sam", "--updated", "2026-12-01T00:00:00Z"], "--change-upsert"),
  {method: "POST", path: "/v1/changes", body: {id: "shop-api!41", title: "Add", state: "open", url: "https://x.test/41", repo: "shop-api", ref: "!41", source: "f/a", target: "f/b",
    parent: "shop-api!40", base: "main", pipeline: "failed", conflicts: true, approvals: {have: 1, need: 2}, comments: {open: 3, total: 7, latest: [{author: "dana", text: "hm"}]},
    agent: "a1", author: "sam", updated: "2026-12-01T00:00:00Z"}});
  assert.deepEqual(changeArgs(["--change-upsert", "a!1", "--parent", "none", "--agent", "none", "--conflicts", "no", "--approvals", "2"], "--change-upsert").body,
    {id: "a!1", parent: null, agent: null, conflicts: false, approvals: {have: 2}});
  assert.deepEqual(changeArgs(["--change-sync-file", sf], "--change-sync-file"), {method: "POST", path: "/v1/changes", body: {changes: [{id: "a!1", title: "A", state: "open"}]}});
  assert.deepEqual(changeArgs(["--change-remove", "a!1"], "--change-remove"), {method: "POST", path: "/v1/changes/" + encodeURIComponent("a!1") + "/action", body: {action: "remove"}});
  assert.deepEqual(changeArgs(["--change-list", "--all", "--json"], "--change-list"), {method: "GET", path: "/v1/changes"});
  assert.deepEqual(changeArgs(["--changes-names", "--one", "MR", "--many", "MRs"], "--changes-names"), {method: "POST", path: "/v1/changes", body: {names: {one: "MR", many: "MRs"}}});
  assert.throws(() => changeArgs(["--change-upsert"], "--change-upsert"), /needs the change's id/);
  assert.throws(() => changeArgs(["--change-upsert", "--title", "x"], "--change-upsert"), /needs the change's id/);
  assert.throws(() => changeArgs(["--change-upsert", "a!1", "--comments", "x"], "--change-upsert"), /--comments/);
  assert.throws(() => changeArgs(["--change-upsert", "a!1", "--approvals", "a/b"], "--change-upsert"), /--approvals/);
  assert.throws(() => changeArgs(["--change-upsert", "a!1", "--conflicts", "maybe"], "--change-upsert"), /--conflicts/);
  assert.throws(() => changeArgs(["--change-sync-file", path.join(dir, "none.json")], "--change-sync-file"), /cannot read/);
  writeFileSync(sf, "{\"not\": \"a list\"}");
  assert.throws(() => changeArgs(["--change-sync-file", sf], "--change-sync-file"), /JSON array/);
  assert.throws(() => changeArgs(["--changes-names", "--one", "MR"], "--changes-names"), /--many/);
});

test("changes role (#1997): absent = mine (an old poll's rows), review and watch kept, a bad role refused without its value; live roots grouped mine, review, watch", () => {
  const b = box();
  up(b, {id: "a#1", title: "Mine", state: "open"}, 1000);
  up(b, {id: "a#2", title: "Watched", state: "open", role: "watch"}, 5000);
  up(b, {id: "a#3", title: "Asked", state: "open", role: "review"}, 4000);
  up(b, {id: "a#4", title: "Mine too", state: "open", role: "mine", pipeline: "failed"}, 2000);
  assert.equal(b.changes.find(c => c.id === "a#4").role, undefined, "mine is stored as no role");
  assert.equal(b.changes.find(c => c.id === "a#3").role, "review");
  const v = changesView(b);
  assert.deepEqual(v.changes.map(c => [c.id, c.role]), [["a#4", "mine"], ["a#1", "mine"], ["a#3", "review"], ["a#2", "watch"]], "mine first (look first inside), then review, then watch");
  assert.equal(up(b, {id: "a#3", title: "Asked again"}).row.role, "review", "a write with no role keeps it (upsert is a merge)");
  assert.equal(up(b, {id: "a#3", role: null}).row.role, undefined, "null goes back to mine");
  up(b, {id: "a#3", role: "review"});
  assert.throws(() => up(b, {id: "a#5", title: "x", state: "open", role: "ZZSENTINEL"}), err => err.code === 400 && /role is mine, review, watch/.test(err.message) && !err.message.includes("ZZSENTINEL"));
  assert.throws(() => up(b, {id: "a#5", title: "x", state: "open", role: ["review"]}), /role is/);
  assert.equal(b.changes.find(c => c.id === "a#5"), undefined);
  // a review row that targets one of his branches stays in his tree (a row's group is its root's)
  up(b, {id: "a#6", title: "Kid", state: "open", role: "review", parent: "a#1"});
  const w = changesView(b);
  assert.deepEqual(w.changes.slice(0, 3).map(c => [c.id, c.depth, c.role]), [["a#4", 0, "mine"], ["a#1", 0, "mine"], ["a#6", 1, "review"]]);
  assert.match(changesText(w.changes), /a#3 \[open, review\] Asked again/);
  assert.match(changesText(w.changes), /^a#4 \[open\] Mine too/);
  // merged and closed roots stay at the bottom whatever their role
  up(b, {id: "a#2", state: "merged"});
  assert.equal(changesView(b).changes.at(-1).id, "a#2");
  // names: an optional review header, 24 characters at most
  assert.equal(changesNames(b, {one: "PR", many: "PRs", review: "Asked of me"}), true);
  assert.deepEqual(changesView(b).names, {one: "PR", many: "PRs", review: "Asked of me"});
  assert.equal(changesNames(b, {one: "PR", many: "PRs", review: "Asked of me"}), false);
  assert.throws(() => changesNames(b, {one: "PR", many: "PRs", review: "x".repeat(25)}), /review/);
  assert.equal(changesNames(b, {one: "PR", many: "PRs"}), true, "leaving review out drops it");
  assert.deepEqual(changesView(b).names, {one: "PR", many: "PRs"});
  assert.deepEqual(changeArgs(["--change-upsert", "a#3", "--role", "watch"], "--change-upsert").body, {id: "a#3", role: "watch"});
  assert.deepEqual(changeArgs(["--changes-names", "--one", "PR", "--many", "PRs", "--review", "To review"], "--changes-names").body, {names: {one: "PR", many: "PRs", review: "To review"}});
});

test("changes role (#1997 code review): a fork's change (source = target, main into main) in a watched repo never becomes the parent of the changes into main", () => {
  const b = box();
  up(b, {id: "web#12", title: "My fix", state: "open", repo: "web", source: "fix/x", target: "main"}, 1000);
  up(b, {id: "web#9", title: "Fork change", state: "open", repo: "web", source: "main", target: "main", role: "watch"}, 2000);
  up(b, {id: "web#10", title: "Another fork", state: "open", repo: "web", source: "main", target: "main", role: "watch"}, 3000);
  assert.deepEqual(changesView(b).changes.map(c => [c.id, c.depth, c.role]), [["web#12", 0, "mine"], ["web#10", 0, "watch"], ["web#9", 0, "watch"]], "his row stays a root under his own group");
  up(b, {id: "web#9", state: "merged"}, 4000);
  const mine = changesView(b).changes.find(c => c.id === "web#12");
  assert.equal(mine.retarget, undefined, "the fork change merging asks nothing of his row"); assert.equal(mine.look, undefined);
  // a real stack on someone else's branch still nests
  up(b, {id: "web#20", title: "Their base", state: "open", repo: "web", source: "feat/base", target: "main", role: "watch"}, 5000);
  up(b, {id: "web#21", title: "Mine on theirs", state: "open", repo: "web", source: "feat/top", target: "feat/base"}, 6000);
  assert.deepEqual(changesView(b).changes.filter(c => c.id === "web#21").map(c => [c.depth, c.then]), [[1, "main"]]);
});

// Privacy rule 1: the store is pure. A new import or a way out fails here, so it cannot be added without this test changing.
test("changes privacy lint: no network, no child processes, no forge names; imports exactly node:fs, node:path and views/changes.mjs, which imports nothing", () => {
  const importsOf = src => src.split("\n").filter(l => /^\s*import\b|\bimport\s*\(|\brequire\s*\(/.test(l)).map(l => l.trim());
  const src = readFileSync(new URL("../bridge/changes.mjs", import.meta.url), "utf8"), view = readFileSync(new URL("../views/changes.mjs", import.meta.url), "utf8");
  for (const [name, s] of [["changes.mjs", src], ["views/changes.mjs", view]]) for (const bad of ["fetch(", "node:http", "node:https", "node:net", "child_process", "gitlab", "github", "glab"]) assert.ok(!s.toLowerCase().includes(bad), name + " holds " + bad);
  assert.deepEqual(importsOf(src).map(l => l.replace(/\s*\/\/.*$/, "")), ['import fs from "node:fs";', 'import path from "node:path";', 'import {LIVE, changeRef, changesParents, changesTree} from "../views/changes.mjs";']);
  assert.deepEqual(importsOf(view), [], "views/changes.mjs (thin bridge M4) imports nothing");
});

// ---- Filters (#1998, the plan's "Filters" and "Review (Filters)")
const TABLE = JSON.parse(readFileSync(new URL("./fixtures/change-filters.json", import.meta.url), "utf8"));
const NOW = TABLE.now, OLD = NOW - 400 * DAY, NEW = NOW - 2 * DAY;

test("change filters: the shared match table (the poll's copy runs the same file)", () => {
  for (const c of TABLE.cases) assert.equal(changeFilterMatch(c.row, c.filters, TABLE.now), c.want, c.name);
  assert.deepEqual(changesFilters(box()), {ignoreRepos: [], maxAgeDays: 365}, "absent filters are the defaults");
  assert.deepEqual(CHANGE_FILTER_DEFAULTS, {ignoreRepos: [], maxAgeDays: 365});
});

test("change filters patch: add twice is one entry (spelling first given), remove without case, a 51st is 400, a bad name is 400 without its value, reset CLI only and alone", () => {
  const b = box();
  assert.equal(changesFiltersPatch(b, {ignoreAdd: ["Old-Tool"]}), true); assert.equal(b.last, 1);
  assert.equal(changesFiltersPatch(b, {ignoreAdd: ["old-tool"]}), false, "the same entry without case: nothing changes");
  assert.equal(b.last, 1);
  assert.deepEqual(b.filters, {ignoreRepos: ["Old-Tool"], maxAgeDays: 365});
  changesFiltersPatch(b, {ignoreAdd: ["a", "group/sub/b"], ignoreRemove: ["OLD-TOOL"], maxAgeDays: 730});
  assert.deepEqual(b.filters, {ignoreRepos: ["a", "group/sub/b"], maxAgeDays: 730}, "remove, then add, then age");
  const full = box(); changesFiltersPatch(full, {ignoreAdd: Array.from({length: 50}, (_, k) => "r" + k)});
  assert.throws(() => changesFiltersPatch(full, {ignoreAdd: ["r50"]}), e => e.code === 400 && /at most 50/.test(e.message));
  assert.equal(full.filters.ignoreRepos.length, 50, "a refusal leaves the box as it was");
  for (const bad of ["ZZBAD value", "x".repeat(101), "", "a//b", "../x"].map(v => v === "../x" ? "a b" : v)) {
    assert.throws(() => changesFiltersPatch(b, {ignoreAdd: [bad]}), e => e.code === 400 && !e.message.includes("ZZBAD"), JSON.stringify(bad));
  }
  for (const bad of [-1, 3651, 1.5, "x", null]) assert.throws(() => changesFiltersPatch(b, {maxAgeDays: bad}), e => e.code === 400, String(bad));
  assert.throws(() => changesFiltersPatch(b, {nope: 1}), e => e.code === 400);
  assert.throws(() => changesFiltersPatch(b, {}), e => e.code === 400);
  assert.throws(() => changesFiltersPatch(b, {reset: true}), e => e.code === 403, "the apps cannot reset");
  assert.throws(() => changesFiltersPatch(b, {reset: true, maxAgeDays: 1}, {allowReset: true}), e => e.code === 400, "reset goes alone");
  assert.equal(changesFiltersPatch(b, {reset: true}, {allowReset: true}), true);
  assert.ok(!("filters" in b), "reset removes the key");
  assert.equal(changesFiltersPatch(b, {ignoreRemove: ["nothing"]}), false, "removing from the defaults stores nothing");
  assert.ok(!("filters" in b));
  assert.equal(changesFiltersPatch(b, {maxAgeDays: 0}), true); assert.deepEqual(b.filters, {ignoreRepos: [], maxAgeDays: 0});
});

const fbox = () => { // shop-api is fine; old-tool rows to ignore; one old row
  const b = box();
  up(b, {id: "shop-api!1", title: "fine", state: "open", repo: "shop-api", updated: NEW}, NOW);
  up(b, {id: "old-tool!1", title: "waited", state: "open", repo: "old-tool", updated: NEW}, NOW);
  up(b, {id: "old-tool!2", title: "unwaited", state: "open", repo: "old-tool", updated: NEW}, NOW);
  up(b, {id: "old-tool!3", title: "agent", state: "open", repo: "old-tool", agent: "w1", updated: NEW}, NOW);
  up(b, {id: "old-tool!4", title: "kept", state: "draft", repo: "old-tool", keep: true, updated: NEW}, NOW);
  up(b, {id: "old-tool!5", title: "stacked by hand", state: "open", repo: "old-tool", base: "main", updated: NEW}, NOW);
  up(b, {id: "old-tool!6", title: "merged with an agent", state: "merged", repo: "old-tool", agent: "w2", updated: NEW}, NOW);
  up(b, {id: "web-app!9", title: "stale", state: "open", repo: "web-app", updated: OLD}, NOW);
  return b;
};

test("change filters pins and sweep: unpinned matches go, each pin holds, last moves once, hidden counts by reason, no swept live row carries agent/parent/base/keep", () => {
  const b = fbox();
  changesFiltersPatch(b, {ignoreAdd: ["old-tool"]});
  const waited = new Set(["old-tool!1"]);
  const pins = changePins(b, waited, NOW);
  assert.deepEqual(Object.fromEntries([...pins].map(([id, p]) => [id, p.pin ? p.pin + "/" + p.filtered : "none/" + p.filtered])), {
    "old-tool!1": "wait/repo", "old-tool!2": "none/repo", "old-tool!3": "agent/repo", "old-tool!4": "keep/repo", "old-tool!5": "stack/repo", "old-tool!6": "none/repo", "web-app!9": "none/age"});
  const before = structuredClone(b.changes), last = b.last;
  const gone = changesSweep(b, waited, NOW);
  assert.deepEqual(gone, {repo: 2, age: 1});
  assert.equal(b.last, last + 1, "last moves once");
  assert.deepEqual(b.hidden, {repo: 2, age: 1});
  assert.deepEqual(ids({changes: b.changes}), ["shop-api!1", "old-tool!1", "old-tool!3", "old-tool!4", "old-tool!5"]);
  // review R5: no swept DRAFT OR OPEN row carries a field the forge cannot give back; an ended row may (it goes after 30 days anyway)
  const swept = before.filter(c => !b.changes.some(x => x.id === c.id));
  for (const c of swept.filter(c => c.state === "draft" || c.state === "open")) for (const k of ["agent", "parent", "base", "keep"]) assert.ok(!(k in c), c.id + " swept with " + k);
  assert.ok(swept.some(c => c.state === "merged" && c.agent), "the merged row with an agent went: pins hold only while live");
  assert.deepEqual(changesSweep(b, waited, NOW), {repo: 0, age: 0}); assert.equal(b.last, last + 1, "a sweep that removes nothing leaves last alone");
  assert.deepEqual(changesSweep(b, null, NOW), {repo: 0, age: 0}, "waited null (to-dos not read) sweeps nothing");
  // the wait ends: the next sweep takes the row
  changesSweep(b, new Set(), NOW);
  assert.ok(!b.changes.some(c => c.id === "old-tool!1")); assert.deepEqual(b.hidden, {repo: 3, age: 1});
  // the agent pin ends when the agent is cleared (the skill's line), keep when kept no
  up(b, {id: "old-tool!3", agent: null}, NOW); up(b, {id: "old-tool!4", keep: false}, NOW);
  changesSweep(b, new Set(), NOW);
  assert.deepEqual(ids({changes: b.changes}), ["shop-api!1", "old-tool!5"], "stack holds while live");
  up(b, {id: "old-tool!5", state: "closed"}, NOW); changesSweep(b, new Set(), NOW);
  assert.deepEqual(ids({changes: b.changes}), ["shop-api!1"]);
});

test("change filters: a waited closed change stays (the chip keeps saying closed); a live kept child pins its parent (kids)", () => {
  const b = box();
  up(b, {id: "old-tool!1", title: "closed, waited", state: "closed", repo: "old-tool", updated: NEW}, NOW);
  up(b, {id: "web-app!1", title: "old base", state: "open", repo: "web-app", source: "base-br", target: "main", updated: OLD}, NOW);
  up(b, {id: "web-app!2", title: "fresh child", state: "open", repo: "web-app", source: "kid-br", target: "base-br", updated: NEW}, NOW);
  up(b, {id: "web-app!3", title: "old base, old child", state: "open", repo: "web-app", source: "b3", target: "main", updated: OLD}, NOW);
  up(b, {id: "web-app!4", title: "old child", state: "open", repo: "web-app", source: "k4", target: "b3", updated: OLD}, NOW);
  changesFiltersPatch(b, {ignoreAdd: ["old-tool"]});
  changesSweep(b, new Set(["old-tool!1"]), NOW);
  assert.deepEqual(ids({changes: b.changes}), ["old-tool!1", "web-app!1", "web-app!2"]);
  const v = changesView(b, null, {waited: new Set(["old-tool!1"]), now: NOW});
  assert.deepEqual([one(v, "old-tool!1").pin, one(v, "old-tool!1").filtered], ["wait", "repo"]);
  assert.deepEqual([one(v, "web-app!1").pin, one(v, "web-app!1").filtered], ["kids", "age"]);
  assert.ok(!("pin" in one(v, "web-app!2")) && !("filtered" in one(v, "web-app!2")), "a row no filter matches carries neither");
  assert.match(changesText(v.changes, {all: true}), /web-app!1 \[open\] old base .* · kept \(kids, old\)/);
});

test("change filters write side: a new matching row is skipped before validation and counted; its own pin fields store it; a stored row is always updated", () => {
  const b = box();
  changesFiltersPatch(b, {ignoreAdd: ["old-tool"]});
  up(b, {id: "old-tool!9", title: "stored before", state: "open", repo: "old-tool", keep: true, updated: NEW}, NOW);
  const out = changesUpsertMany(b, [
    {id: "old-tool!1", title: "ZZSKIP", state: "nonsense-ZZSKIP", repo: "old-tool"}, // invalid, but never validated
    {id: "web-app!1", title: "stale", state: "open", repo: "web-app", updated: new Date(OLD).toISOString()},
    {id: "old-tool!2", title: "an agent's", state: "open", repo: "old-tool", agent: "w1"},
    {id: "old-tool!3", title: "kept", state: "open", repo: "old-tool", keep: true},
    {id: "old-tool!4", title: "pinned off", state: "open", repo: "old-tool", keep: false},
    {id: "old-tool!9", title: "stored: updated", state: "open", repo: "old-tool"},
    {id: "shop-api!1", title: "fine", state: "open", repo: "shop-api", updated: NEW},
  ], NOW);
  assert.deepEqual(out.skipped, {repo: 2, age: 1});
  assert.deepEqual(out.map(o => o.row.id), ["old-tool!2", "old-tool!3", "old-tool!9", "shop-api!1"]);
  assert.equal(b.changes.find(c => c.id === "old-tool!9").title, "stored: updated");
  assert.ok(!JSON.stringify(b).includes("ZZSKIP"));
  assert.throws(() => changesUpsertMany(b, [{id: "shop-api!2", title: "x", state: "bad"}], NOW), e => e.code === 400, "an unfiltered row is still validated");
});

test("change filters survive every writer (review R6): upsert, remove, names, prune keep filters and hidden through a save and a load", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-change-filters-")), f = path.join(dir, "changes.json");
  let b = box();
  up(b, {id: "a!1", title: "a", state: "open", updated: NEW}, NOW); up(b, {id: "a!2", title: "b", state: "open", updated: NEW}, NOW);
  changesFiltersPatch(b, {ignoreAdd: ["old-tool", "group/x"], maxAgeDays: 730}); changesHiddenSet(b, {repo: 2, age: 1});
  changesSave(f, b);
  for (const write of [x => up(x, {id: "a!1", title: "a2"}, NOW), x => changesRemove(x, "a!2"), x => changesNames(x, {one: "PR", many: "PRs"}), x => changesPrune(x, NOW)]) {
    b = changesLoad(f); write(b); changesSave(f, b);
    const back = changesLoad(f);
    assert.deepEqual([back.filters, back.hidden], [{ignoreRepos: ["old-tool", "group/x"], maxAgeDays: 730}, {repo: 2, age: 1}]);
  }
  writeFileSync(f, JSON.stringify({last: 3, changes: [], filters: {ignoreRepos: ["ok", "not ok", 7, "OK", "fine/x"], maxAgeDays: 99999}, hidden: {repo: "x", age: 2}}));
  assert.deepEqual([changesLoad(f).filters, changesLoad(f).hidden], [{ignoreRepos: ["ok", "7", "fine/x"], maxAgeDays: 365}, {age: 2}], "bad entries dropped, a bad age falls back to the default");
});

test("change filters view: filters and hidden served only while the store holds a row, stored filters or a hidden count; hidden moves last only on a change", () => {
  assert.deepEqual(changesView(box(), null, {now: NOW}), {last: 0, changes: []}, "a bridge that never had a change: today's bytes");
  const b = box(); up(b, {id: "a!1", title: "a", state: "open", updated: NEW}, NOW);
  assert.deepEqual(changesView(b, null, {now: NOW}).filters, {ignoreRepos: [], maxAgeDays: 365});
  assert.ok(!("hidden" in changesView(b, null, {now: NOW})));
  changesRemove(b, "a!1");
  assert.ok(!("filters" in changesView(b, null, {now: NOW})), "no row, no stored filters, nothing hidden: no key");
  assert.equal(changesHiddenSet(b, {age: 3}), true); const l = b.last;
  assert.equal(changesHiddenSet(b, {age: 3, repo: 0}), false); assert.equal(b.last, l);
  assert.deepEqual([changesView(b, null, {now: NOW}).hidden, changesView(b, null, {now: NOW}).filters], [{age: 3}, {ignoreRepos: [], maxAgeDays: 365}]);
  assert.equal(changesHiddenSet(b, {}), true); assert.ok(!("hidden" in b));
});

test("change filters CLI: --change-filters reads GET /v1/changes, patches go to the filters route, --keep, the sync file's two shapes; the poll's --json and the text", () => {
  assert.deepEqual(changeArgs(["--change-filters"], "--change-filters"), {method: "GET", path: "/v1/changes"});
  assert.deepEqual(changeArgs(["--change-filters", "--json"], "--change-filters"), {method: "GET", path: "/v1/changes"});
  assert.deepEqual(changeArgs(["--change-filters", "--ignore-add", "a", "--ignore-add", "b", "--ignore-remove", "c", "--max-age-days", "730"], "--change-filters").body, {ignoreAdd: ["a", "b"], ignoreRemove: ["c"], maxAgeDays: 730});
  assert.deepEqual(changeArgs(["--change-filters", "--reset"], "--change-filters"), {method: "POST", path: "/v1/changes/filters", body: {reset: true}});
  assert.throws(() => changeArgs(["--change-filters", "--reset", "--max-age-days", "1"], "--change-filters"), /alone/);
  assert.throws(() => changeArgs(["--change-filters", "--max-age-days", "a year"], "--change-filters"), /whole number/);
  assert.throws(() => changeArgs(["--change-filters", "--ignore-add"], "--change-filters"), /needs a value/);
  assert.equal(changeArgs(["--change-upsert", "x!1", "--keep", "yes"], "--change-upsert").body.keep, true);
  assert.equal(changeArgs(["--change-upsert", "x!1", "--keep", "no"], "--change-upsert").body.keep, false);
  assert.throws(() => changeArgs(["--change-upsert", "x!1", "--keep", "maybe"], "--change-upsert"), /yes or no/);
  const dir = mkdtempSync(path.join(tmpdir(), "nr-change-sync-"));
  writeFileSync(path.join(dir, "a.json"), JSON.stringify([{id: "x!1"}]));
  writeFileSync(path.join(dir, "o.json"), JSON.stringify({changes: [{id: "x!1"}], skipped: {repo: 1, age: 2}}));
  assert.deepEqual(changeArgs(["--change-sync-file", path.join(dir, "a.json")], "--change-sync-file").body, {changes: [{id: "x!1"}]});
  assert.deepEqual(changeArgs(["--change-sync-file", path.join(dir, "o.json")], "--change-sync-file").body, {changes: [{id: "x!1"}], skipped: {repo: 1, age: 2}});
  assert.deepEqual(filtersForPoll({last: 0, changes: []}), {ignoreRepos: [], maxAgeDays: 365, held: []}, "an empty bridge: the defaults");
  const served = {last: 4, changes: [{id: "a!1", state: "open"}, {id: "old-tool!1", state: "open", pin: "wait", filtered: "repo"}], filters: {ignoreRepos: ["old-tool"], maxAgeDays: 0}, hidden: {repo: 2, age: 1}};
  assert.deepEqual(filtersForPoll(served), {ignoreRepos: ["old-tool"], maxAgeDays: 0, held: ["a!1", "old-tool!1"]});
  assert.equal(filtersText(served), "ignored repos: old-tool\nhide if not updated in: off (no age limit)\nhidden now: 2 ignored, 1 old\nkept: old-tool!1 (wait, ignored repo)");
});

// ---- should-fixes (code reviews of #1998, #2001, #1999)
test("should-fix 1: loosening a filter drops its stale hidden count; tightening keeps it", () => {
  const b = box();
  changesFiltersPatch(b, {ignoreAdd: ["api", "web"], maxAgeDays: 30});
  changesHiddenSet(b, {repo: 4, age: 3});
  changesFiltersPatch(b, {maxAgeDays: 10}); // tighter: the count stays (the next round adds to it)
  assert.deepEqual(b.hidden, {repo: 4, age: 3});
  changesFiltersPatch(b, {maxAgeDays: 60}); // raised
  assert.deepEqual(b.hidden, {repo: 4});
  changesHiddenSet(b, {repo: 4, age: 2});
  changesFiltersPatch(b, {maxAgeDays: 0}); // off
  assert.deepEqual(b.hidden, {repo: 4});
  changesFiltersPatch(b, {ignoreAdd: ["shop"]}); // one more ignored: kept
  assert.deepEqual(b.hidden, {repo: 4});
  changesFiltersPatch(b, {ignoreRemove: ["web"]}); // one un-ignored: recounted by the next round, 0 till then
  assert.equal(b.hidden, undefined);
  changesHiddenSet(b, {repo: 2});
  const last = b.last;
  changesFiltersPatch(b, {ignoreRemove: ["api", "shop"]}); // the list empties
  assert.equal(b.hidden, undefined);
  assert.equal(b.last, last + 1, "last moves once");
});

test("should-fix 2: a swept row leaves a 24 h tombstone; a to-do waiting on it again brings it back and takes it off hidden", () => {
  const b = box(), now = 1000 * DAY;
  up(b, {id: "old#1", title: "Old", state: "open", repo: "api", updated: now - 400 * DAY}, now);
  up(b, {id: "old#2", title: "Old2", state: "open", repo: "api", updated: now - 400 * DAY}, now);
  changesSweep(b, new Set(), now);
  assert.deepEqual(ids(changesView(b)), []);
  assert.deepEqual(b.hidden, {age: 2});
  assert.deepEqual(b.swept.map(t => [t.row.id, t.why]), [["old#1", "age"], ["old#2", "age"]]);
  assert.equal(changesView(b).swept, undefined, "never served");
  const last = b.last;
  assert.equal(changesRestore(b, ["old#1", "nope#9"], now + 3600e3), 1);
  assert.deepEqual(ids(changesView(b, null, {waited: new Set(["old#1"]), now: now + 3600e3})), ["old#1"]);
  assert.equal(one(changesView(b, null, {waited: new Set(["old#1"]), now: now + 3600e3}), "old#1").pin, "wait", "the wait pins it now");
  assert.deepEqual(b.hidden, {age: 1});
  assert.ok(b.last > last);
  assert.equal(changesRestore(b, ["old#1"], now + 3600e3), 0, "already stored");
  // a tombstone older than 24 h does not come back, and goes
  assert.equal(changesRestore(b, ["old#2"], now + CHANGE_SWEPT_KEEP_MS + 1), 0);
  assert.equal(b.swept, undefined);
  // the file keeps tombstones through a save and a load; a written row drops its tombstone
  const c = box();
  up(c, {id: "x#1", title: "X", state: "open", repo: "api"}, now);
  changesFiltersPatch(c, {ignoreAdd: ["api"]});
  changesSweep(c, new Set(), now);
  const f = path.join(mkdtempSync(path.join(tmpdir(), "chg-swept-")), "changes.json");
  changesSave(f, c);
  const l = changesLoad(f);
  assert.deepEqual(l.swept.map(t => t.row.id), ["x#1"]);
  changesUpsertMany(l, [{id: "x#1", title: "X", state: "open", repo: "api", keep: true}], now);
  assert.equal(l.swept, undefined);
});

test("code review of the should-fixes: a tombstone past 24 h goes by itself (changesSweptExpire), a younger one stays, last does not move", () => {
  const b = box(), now = 1000 * DAY;
  up(b, {id: "x#1", title: "X", state: "open", repo: "api"}, now);
  changesFiltersPatch(b, {ignoreAdd: ["api"]});
  changesSweep(b, new Set(), now);
  up(b, {id: "y#2", title: "Y", state: "open", repo: "api"}, now + 2 * 3600e3);
  changesSweep(b, new Set(), now + 2 * 3600e3);
  assert.deepEqual(b.swept.map(t => t.row.id), ["x#1", "y#2"]);
  const last = b.last;
  assert.equal(changesSweptExpire(b, now + CHANGE_SWEPT_KEEP_MS - 1), 0);
  assert.equal(changesSweptExpire(b, now + CHANGE_SWEPT_KEEP_MS), 1);
  assert.deepEqual(b.swept.map(t => t.row.id), ["y#2"]);
  assert.equal(changesSweptExpire(b, now + 2 * 3600e3 + CHANGE_SWEPT_KEEP_MS), 1);
  assert.equal(b.swept, undefined, "the key goes with the last one");
  assert.equal(changesSweptExpire(b, now), 0);
  assert.equal(b.last, last);
});

test("should-fix 4: an agent pin holds while agentHolds says so; the agent field is never erased", () => {
  const b = box(), now = 100 * DAY;
  up(b, {id: "a#1", title: "A", state: "open", repo: "api", agent: "w1"}, now);
  changesFiltersPatch(b, {ignoreAdd: ["api"]});
  assert.equal(changePins(b, new Set(), now).get("a#1").pin, "agent");
  assert.equal(changePins(b, new Set(), now, id => id === "w1").get("a#1").pin, "agent");
  assert.equal(changePins(b, new Set(), now, () => false).get("a#1").pin, null);
  assert.deepEqual(changesSweep(b, new Set(), now, () => true), {repo: 0, age: 0});
  assert.deepEqual(changesSweep(b, new Set(), now, () => false), {repo: 1, age: 0});
  assert.equal(b.swept[0].row.agent, "w1", "the field is kept on the row (its tombstone)");
});

test("should-fix 8: changesLoad reads an unknown role (and a stored mine) as mine, so the order never sees one", () => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), "chg-role-")), "changes.json");
  writeFileSync(f, JSON.stringify({last: 3, changes: [{id: "a#1", title: "A", state: "open", role: "boss", rev: 1, created: 3}, {id: "b#2", title: "B", state: "open", role: "review", rev: 2, created: 2}, {id: "c#3", title: "C", state: "open", role: "mine", rev: 3, created: 1}]}));
  const b = changesLoad(f);
  assert.deepEqual(b.changes.map(c => c.role), [undefined, "review", undefined]);
  assert.deepEqual(changesView(b).changes.map(c => [c.id, c.role]), [["a#1", "mine"], ["c#3", "mine"], ["b#2", "review"]]);
});

test("should-fix 3: --change-filters wins over --change-list on one line (the poll names both)", () => {
  assert.deepEqual(changeArgs(["--change-filters", "--json", "--change-list"], "--change-filters"), {method: "GET", path: "/v1/changes"});
});
