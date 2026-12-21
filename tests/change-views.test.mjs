// Thin bridge M4 (docs/plans/2026-12-22-thin-m4-changes-tree.md): the Changes tree is views/changes.mjs. The bridge
// serves it (changesView) and the board makes it again from the served rows (changesDrawn, by FFI in
// board/src/Bridge/Types/Change.js). Both must give the same order and fields for any rows, in any order.
import test from "node:test";
import assert from "node:assert/strict";
import {changesView} from "../bridge/changes.mjs";
import {changesDrawn, TREE_FIELDS} from "../views/changes.mjs";

// A seeded box of rows: stacks by branch and by stored parent, bases, merged and closed parents, orphans, loops, roles,
// forks (source = target), filters with pins.
function box(seed) {
  let s = seed;
  const rnd = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % n; };
  const pick = a => a[rnd(a.length)];
  const n = 1 + rnd(14), ids = Array.from({length: n}, (_, i) => pick(["o/r", "o/s"]) + "!" + (i + 1));
  const br = ["main", "dev", "b1", "b2", "b3", "b4", "release"];
  const rows = ids.map((id, i) => {
    const r = {id, title: "T" + i, state: pick(["draft", "open", "open", "merged", "closed"]), repo: id.split("!")[0], source: pick(br), target: pick(br), created: 1000 + rnd(50), rev: i + 1};
    if (rnd(3) === 0) r.updated = 2000 + rnd(50);
    if (r.state === "merged" || r.state === "closed") r.endedAt = 3000 + rnd(50);
    if (rnd(4) === 0) r.parent = pick([...ids, "o/r!99"]);
    if (rnd(5) === 0) r.base = pick(br);
    if (rnd(3) === 0) r.role = pick(["review", "watch"]);
    if (rnd(4) === 0) r.comments = {open: rnd(3), total: 3};
    if (rnd(4) === 0) r.pipeline = pick(["failed", "passed", "running"]);
    if (rnd(5) === 0) r.conflicts = true;
    if (rnd(6) === 0) r.ref = "!" + (i + 1);
    if (rnd(5) === 0) r.keep = true;
    return r;
  });
  return {last: n, changes: rows, ...(rnd(3) === 0 ? {filters: {ignoreRepos: ["o/s"], maxAgeDays: 365}} : {})};
}
const tree = rows => rows.map(r => [r.id, r.ref, ...TREE_FIELDS.map(k => JSON.stringify(r[k] === undefined ? null : r[k]))].join(" "));

test("the board's tree (changesDrawn over the served rows, in any order, with wrong tree fields) is the bridge's served tree", () => {
  let nested = 0;
  for (let k = 1; k <= 300; k++) {
    const served = changesView(box(k), null, {now: 5000}).changes;
    nested += served.filter(r => r.depth > 1).length;
    const want = tree(served);
    const lie = r => ({...r, depth: 7, kids: ["x"], look: ["conflicts"], orphan: "x", then: "x", retarget: {to: "x"}});
    for (const order of [a => a, a => a.slice().reverse(), a => [...a.slice(3), ...a.slice(0, 3)]]) {
      const got = changesDrawn(order(served.map(lie)));
      assert.deepEqual(tree(got), want, "box " + k);
      assert.deepEqual(got.map(r => r.role), served.map(r => r.role), "the served role is kept");
    }
  }
  assert.ok(nested > 20, "the boxes nest more than one deep");
});

test("a served row with no role keeps none (the board's rule: unknown); the order ranks it as his", () => {
  const got = changesDrawn([{id: "a#1", title: "A", state: "open", role: "watch"}, {id: "a#2", title: "B", state: "open"}]);
  assert.deepEqual(got.map(r => [r.id, r.role]), [["a#2", undefined], ["a#1", "watch"]]);
});
