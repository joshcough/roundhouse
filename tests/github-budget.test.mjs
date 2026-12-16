// tests/github-budget.test.mjs: fewer and cheaper GitHub calls (docs/github-budget.md). The Stories lists of every repo
// and the order issue are read in ONE GraphQL query, without the blockers' own labels (23 points a repo before, 21 for
// all seven now); a blocker is known as a story from the stories read.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {FAKE, issue} from "./helpers/fake-gh-stories.mjs";
import {hub, makeGh, world, storyDeps, batchQuery} from "../tools/stories.mjs";
import {tempDir} from "./helpers/temp.mjs";

function forge(t, state) {
  const dir = tempDir(t, "gh-budget-"), file = path.join(dir, "state.json");
  fs.writeFileSync(file, JSON.stringify(state));
  const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
  return {H: hub(makeGh(`${process.execPath} ${FAKE} ${file}`)), read};
}
const cfgOf = (repos, order) => ({repos, order, doneDays: 14});

test("world: every repo's stories and the order issue in ONE query; a repo that cannot be read fails alone", t => {
  const state = {repos: {"o/a": {labels: ["story"]}, "o/b": {labels: ["story", "story-order"]}, "o/c": {labels: ["story"]}, "o/gone": {labels: ["story"]}}, failRepos: ["o/gone"],
    issues: [issue("o/a", 1, {blockedBy: ["o/b#2"]}), issue("o/b", 2), issue("o/c", 3), issue("o/b", 9, {labels: ["story-order"], title: "Story order", body: "1. o/b#2\n1. o/a#1\n"})]};
  const f = forge(t, state);
  const w = world(f.H, cfgOf(["o/a", "o/b", "o/c", "o/gone"], "o/b"), () => {});
  assert.equal(f.read().batches, 1, "one query for four repos and the order");
  assert.deepEqual([...w.stories.keys()].sort(), ["o/a#1", "o/b#2", "o/c#3"]);
  assert.equal(w.order.issue.ref, "o/b#9");
  assert.deepEqual(w.errors.map(e => e.split(":")[0]), ["o/gone"]);
});

test("world: a list longer than one page reads its other pages one at a time", t => {
  const state = {pageSize: 2, repos: {"o/a": {labels: ["story"]}, "o/b": {labels: ["story"]}}, issues: [1, 2, 3, 4, 5].map(n => issue("o/a", n)).concat([issue("o/b", 1)])};
  const f = forge(t, state);
  const w = world(f.H, cfgOf(["o/a", "o/b"], ""), () => {});
  assert.equal(w.stories.size, 6);
  assert.equal(f.read().batches, 1);
});

test("a blocker read without its labels is a story when the stories read hold it; its title only then", () => {
  const s = {ref: "o/a#1", api: [{ref: "o/a#2", story: null, trusted: true, title: ""}, {ref: "x/y#5", story: null, trusted: true, title: ""}], blocking: []};
  const stories = new Map([["o/a#1", s], ["o/a#2", {ref: "o/a#2", isStory: true, title: "Second", api: [], blocking: []}]]);
  storyDeps(stories);
  assert.deepEqual(s.api.map(d => [d.ref, d.story, d.title]), [["o/a#2", true, "Second"], ["x/y#5", false, ""]]);
});

test("the batched list asks no blocker's labels (each would be one more connection a blocker)", () => {
  const q = batchQuery(3, true);
  assert.match(q, /^query StoriesFeedBatch\(\$o0:String!,\$n0:String!,\$l0:String!,/);
  assert.match(q, /r2:repository\(owner:\$o2,name:\$n2\)/);
  const dep = /blockedBy\(first:20\)\{nodes\{([^}]*)\}/.exec(q)[1];
  assert.ok(!/labels/.test(dep), "a blocker's labels are not asked");
});
