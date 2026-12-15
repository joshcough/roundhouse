// The Work tab's counts, held to one table with the swift StubBridge (the app's demo mode counts from the served rows
// alone: swift/Sources/BridgeChat/StubBridge.swift agentCounts; swift DemoBridgeTests reads the same file).
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {agentsCounts, agentsView} from "../bridge/agents.mjs";

const f = JSON.parse(readFileSync(new URL("./fixtures/parity/agent-counts.json", import.meta.url), "utf8"));
const box = () => ({agents: structuredClone(f.stored), last: 1, archived: f.archived});

test("counts parity: agentsCounts of the stored rows is the table's counts", () => {
  const {finishedToday, ...counts} = agentsCounts(box(), f.now);
  assert.equal(typeof finishedToday, "number");
  assert.deepEqual(counts, f.counts);
  assert.ok(Object.values(f.counts.now).every(n => n > 0), "every count is exercised");
});

test("counts parity: the bridge serves the table's rows (the fields a client can count from)", () => {
  const served = agentsView(box(), 0, f.now).agents;
  assert.deepEqual(served.map(a => a.id).sort(), f.rows.map(r => r.id).sort());
  for (const r of f.rows) {
    const a = served.find(x => x.id === r.id), {show, ...rest} = r;
    assert.equal(a.show.group, show.group, r.id);
    for (const k of ["id", "label", "state", "startedAt", "finishedAt", "parent", "aka", "worker", "system"]) assert.deepEqual(a[k], rest[k], r.id + " " + k);
    assert.equal(a.task, undefined, "a client never sees the task");
  }
});
