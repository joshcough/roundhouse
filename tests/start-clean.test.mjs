// To-do #3603: a bridge's start says nothing about a name used before its line ran ("card push: Cannot access 'JIRA_FILE'
// before initialization"). That one also left the finished-card watch unseeded, so it is asked here too: a card that
// finishes right after a start is noticed.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

test("a start prints no error, and the first card to finish after it is noticed", async t => {
  const jobs = tempDir(t, "nr-start-clean-"), state = path.join(jobs, "state"), at = Date.now() - 120000;
  mkdirSync(state, {recursive: true});
  writeFileSync(path.join(state, "agents.json"), JSON.stringify({last: 1, agents: [{id: "w1", label: "Fix the tick", state: "running", startedAt: at, messages: [], rev: 1}]}));
  const b = await startBridgeProc(t, {args: ["--no-claude", "--web", "none", "--jobs-dir", jobs], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}});
  const r = await fetch(`http://127.0.0.1:${b.port}/v1/agents`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({id: "w1", event: "done", state: "done", report: "Fixed."})});
  assert.equal(r.status, 200, await r.text());
  for (let i = 0; i < 100 && !/^card /m.test(b.out()); i++) await sleep(50);
  assert.match(b.out(), /^card \S+ done:/m);
  assert.doesNotMatch(b.out(), /before initialization|card push:/);
});
