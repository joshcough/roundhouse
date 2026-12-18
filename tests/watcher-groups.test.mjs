// tests/watcher-groups.test.mjs (story #298): every watcher the bridge runs names its group in WATCHER_TABLE, the
// served list carries each watcher's group and heading in WATCHER_GROUPS order, and the jobs outside the bridge that
// beat sit under "Outside jobs".
import test from "node:test";
import assert from "node:assert/strict";
import {WATCHER_TABLE, WATCHER_GROUPS, WATCHER_OUTSIDE_GROUP, watcherBeat, watchersConfigCheck, watchersViewAll} from "../bridge/watchers.mjs";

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

test("the served list: each watcher with its group and heading, grouped in WATCHER_GROUPS order, table order within one; beats are outside jobs", () => {
  const box = {watchers: {}};
  watcherBeat(box, {id: "nightly", label: "Nightly tests", everySec: 3600}, NOW - 60000);
  const cfg = watchersConfigCheck({ci: {on: true, owners: ["example-org"]}, relay: {on: true}});
  const list = watchersViewAll(box, cfg, NOW).watchers;
  const rank = id => WATCHER_GROUPS.findIndex(g => g.id === id);
  for (const w of list) assert.equal(w.groupLabel, WATCHER_GROUPS[rank(w.group)].label, w.id);
  const ranks = list.map(w => rank(w.group));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), "each group once, in order");
  const source = list.filter(w => w.group === "source").map(w => w.id);
  assert.deepEqual(source, WATCHER_TABLE.filter(t => t.group === "source" && source.includes(t.id)).map(t => t.id), "table order within a group");
  const beat = list.find(w => w.id === "nightly");
  assert.equal(beat.group, WATCHER_OUTSIDE_GROUP);
  assert.equal(beat.groupLabel, "Outside jobs");
  assert.equal(list[list.length - 1].id, "nightly", "outside jobs come last");
});
