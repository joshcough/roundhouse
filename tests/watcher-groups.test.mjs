// tests/watcher-groups.test.mjs (story #298): every watcher the bridge runs names its group in WATCHER_TABLE, the
// served list carries each watcher's group, the board (views/watchers.mjs, thin bridge M8) draws them in WATCHER_GROUPS
// order with their headings, and the jobs outside the bridge that beat sit under "Outside jobs".
import test from "node:test";
import assert from "node:assert/strict";
import {WATCHER_TABLE, WATCHER_GROUPS, WATCHER_OUTSIDE_GROUP, watcherBeat, watchersConfigCheck, watchersViewAll} from "../bridge/watchers.mjs";
import {sortWatchers, watcherGroupLabel, watcherGroupRank} from "../views/watchers.mjs";

const NOW = 1800000000000;

test("every watcher in the table names a group the bridge knows (never the outside jobs' own)", () => {
  const ids = WATCHER_GROUPS.map(g => g.id);
  assert.equal(new Set(ids).size, ids.length, "group ids are unique");
  for (const g of WATCHER_GROUPS) assert.ok(g.label && typeof g.label === "string", g.id + " has a heading");
  for (const t of WATCHER_TABLE) {
    assert.ok(ids.includes(t.group), t.id + " names a known group");
    assert.notEqual(t.group, WATCHER_OUTSIDE_GROUP, t.id + " is the bridge's own, not an outside job");
  }
  const groupOf = id => WATCHER_TABLE.find(t => t.id === id).group;
  for (const id of ["ci", "changes", "issues", "stories", "minutes"]) assert.equal(groupOf(id), "source", id); // AC1: source control
  assert.equal(groupOf("relay"), "roundhouse"); // AC1: relay usage under Roundhouse
});

test("the list: each watcher served with its group (table order, no heading); the board's sort draws each group once in WATCHER_GROUPS order, table order within one; beats are outside jobs", () => {
  const box = {watchers: {}};
  watcherBeat(box, {id: "nightly", label: "Nightly tests", everySec: 3600}, NOW - 60000);
  const cfg = watchersConfigCheck({ci: {on: true, owners: ["example-org"]}, relay: {on: true}});
  const served = watchersViewAll(box, cfg, NOW).watchers;
  for (const w of served) assert.equal(w.groupLabel, undefined, w.id + ": the heading is the board's");
  assert.deepEqual(served.filter(w => w.group !== WATCHER_OUTSIDE_GROUP).map(w => w.id), WATCHER_TABLE.filter(t => served.some(w => w.id === t.id)).map(t => t.id), "served in table order");
  const list = sortWatchers(served);
  const rank = id => WATCHER_GROUPS.findIndex(g => g.id === id);
  for (const w of list) assert.equal(watcherGroupLabel(w.group), WATCHER_GROUPS[rank(w.group)].label, w.id);
  const ranks = list.map(w => rank(w.group));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), "each group once, in order");
  const source = list.filter(w => w.group === "source").map(w => w.id);
  assert.deepEqual(source, WATCHER_TABLE.filter(t => t.group === "source" && source.includes(t.id)).map(t => t.id), "table order within a group");
  const beat = list.find(w => w.id === "nightly");
  assert.equal(beat.group, WATCHER_OUTSIDE_GROUP);
  assert.equal(watcherGroupLabel(beat.group), "Outside jobs");
  assert.equal(list[list.length - 1].id, "nightly", "outside jobs come last");
});

test("the board's group words and order (views/watchers.mjs): an unknown group is named by its id and drawn with the outside jobs; an older bridge's none keeps the served order", () => {
  assert.equal(watcherGroupLabel("later"), "later");
  assert.equal(watcherGroupRank("later"), watcherGroupRank(WATCHER_OUTSIDE_GROUP));
  assert.deepEqual(sortWatchers([{id: "a", group: "outside"}, {id: "b", group: "later"}, {id: "c", group: "computer"}, {id: "d", group: "source"}]).map(w => w.id), ["d", "c", "a", "b"]);
  assert.deepEqual(sortWatchers([{id: "x", group: ""}, {id: "y", group: ""}]).map(w => w.id), ["x", "y"]);
});
