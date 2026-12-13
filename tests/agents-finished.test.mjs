// tests/agents-finished.test.mjs — the Agents panel's Finished tab (#1644): every row that finishes records
// finishedAt (by hand or automatically), rows from before it are backfilled, finished rows are never dropped (old ones move
// to agents-finished.jsonl), the newest finish comes first, and GET /v1/agents?finished=1&before= pages through them all.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsApply, agentsAuto, agentsSweep, agentsView, agentsLoad, agentsSave, agentsArchiveRead, agentsArchivePath, agentsFinishedPage, agentsOrder,
  AGENTS_FINISHED_HOT, AGENT_YOUNG_MS} from "../bridge/agents.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const T = 10_000_000, MIN = 60 * 1000;
const startEv = (id, over = {}) => ({event: "start", session: "s1", agentId: id, agentType: "general-purpose", app: "chat", ...over});
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id);

test("finished 1: finishedAt is set when a row enters done, failed or stopped — by hand or automatically — kept across finished states, cleared when it runs again", () => {
  const b = box();
  agentsApply(b, {id: "h1", event: "start"}, T);
  assert.equal(find(b, "h1").finishedAt, undefined);
  agentsApply(b, {id: "h1", event: "done", report: "ok"}, T + 5);
  assert.equal(find(b, "h1").finishedAt, T + 5, "--agent-done");
  agentsApply(b, {id: "h1", event: "upsert", state: "stopped"}, T + 9);
  assert.equal(find(b, "h1").finishedAt, T + 5, "done → stopped keeps the first finish");
  agentsApply(b, {id: "h2", event: "start"}, T);
  agentsApply(b, {id: "h2", event: "upsert", state: "paused"}, T + 3);
  assert.equal(find(b, "h2").finishedAt, undefined, "paused is not finished");

  agentsAuto(b, startEv("a1"), T);
  agentsAuto(b, {event: "handback", agentId: "a1", phase: "post", text: "Report"}, T + 20);
  assert.deepEqual([find(b, "a1").state, find(b, "a1").finishedAt], ["done", T + 20], "automatic hand-back");
  agentsAuto(b, startEv("a2"), T);
  agentsAuto(b, {event: "stop", agentId: "a2", inFlight: []}, T + 30);
  assert.deepEqual([find(b, "a2").state, find(b, "a2").finishedAt], ["stopped", T + 30], "automatic stop");
  agentsAuto(b, {event: "activity", agentId: "a2", what: "Read x"}, T + 40);
  assert.deepEqual([find(b, "a2").state, find(b, "a2").finishedAt], ["running", undefined], "revived: no longer finished");
  agentsAuto(b, {event: "stop", agentId: "a2", inFlight: []}, T + 50);
  assert.equal(find(b, "a2").finishedAt, T + 50, "finished again: the new time");
  agentsAuto(b, startEv("a3"), T);
  agentsAuto(b, {event: "bg", agentId: "a3", taskId: "bg1"}, T + 1);
  agentsAuto(b, {event: "stop", agentId: "a3", inFlight: ["bg1"]}, T + 2);
  assert.deepEqual([find(b, "a3").state, find(b, "a3").finishedAt], ["waiting", undefined], "waiting is not finished");
  assert.equal(agentsView(b).agents.find(a => a.id === "h1").finishedAt, T + 5, "served");
});

test("finished 2: a row saved before finishedAt existed is backfilled from its last update time", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-fin-"));
  try {
    const file = path.join(dir, "agents.json");
    writeFileSync(file, JSON.stringify({last: 3, agents: [
      {id: "old-hand", state: "done", startedAt: 100, endedAt: 900, messages: [], rev: 1},
      {id: "old-auto", auto: true, state: "stopped", startedAt: 100, stateAt: 700, lastAt: 700, messages: [], rev: 2},
      {id: "bare", state: "failed", startedAt: 500, messages: [], rev: 3},
      {id: "live", state: "running", startedAt: 50, messages: [], rev: 3}]}));
    const b = agentsLoad(file);
    assert.deepEqual(b.agents.map(a => a.finishedAt), [900, 700, 500, undefined]);
    assert.deepEqual(agentsOrder(b.agents).map(a => a.id), ["live", "old-hand", "old-auto", "bare"], "live first, then the newest finish");
  } finally { rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("finished 3: no finished row is ever dropped — past 100 they move to the archive file; pages list them all, newest finish first", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-fin-"));
  try {
    const file = path.join(dir, "agents.json");
    let b = box();
    agentsApply(b, {id: "keep-running", event: "start"}, T);
    // finish order differs from start order: f{i} starts at T+i, finishes at T + 10000 - i*10 (the first started finishes last)
    for (let i = 0; i < 250; i++) { agentsApply(b, {id: "f" + i, event: "start", label: "F" + i}, T + i); agentsApply(b, {id: "f" + i, event: "done", report: "r" + i}, T + 10000 - i * 10); }
    // automatic rows that finished too (listed after their first minute)
    for (let i = 0; i < 5; i++) { agentsAuto(b, startEv("auto" + i), T + i * MIN); agentsSweep(b, T + i * MIN + AGENT_YOUNG_MS + 1); agentsAuto(b, {event: "stop", agentId: "auto" + i, inFlight: []}, T + 20000 + i); }
    agentsSweep(b, T + 30000);
    agentsSave(file, b);
    b = agentsLoad(file);
    const hot = b.agents.filter(a => a.state !== "running");
    assert.equal(hot.length, AGENTS_FINISHED_HOT, "agents.json keeps the newest 100 finished rows");
    assert.ok(b.agents.some(a => a.id === "keep-running"));
    const archived = agentsArchiveRead(file);
    assert.equal(archived.length + hot.length, 255, "every finished row is somewhere");
    assert.ok(existsSync(agentsArchivePath(file)));
    assert.equal(agentsView(b).finished, 255);

    const ids = [];
    let before = 0, more = true, pages = 0;
    while (more) {
      const p = agentsFinishedPage(b, archived, before, 60);
      ids.push(...p.agents.map(a => a.id));
      for (const a of p.agents) assert.ok(["done", "failed", "stopped"].includes(a.state) && a.finishedAt > 0);
      more = p.more; before = p.agents.at(-1).finishedAt; pages++;
      assert.equal(p.finished, 255);
    }
    assert.equal(pages, 5);
    assert.equal(new Set(ids).size, 255, "each once");
    assert.deepEqual(ids.slice(0, 6), ["auto4", "auto3", "auto2", "auto1", "auto0", "f0"], "newest finish first");
    assert.equal(ids.at(-1), "f249", "the earliest finish last");
    const all = agentsFinishedPage(b, archived, 0, 1000);
    assert.equal(all.agents.length, 200, "a page is at most 200");
    const f200 = agentsFinishedPage(b, archived, T + 8010, 10).agents.find(a => a.id === "f200");
    assert.equal(f200.report, "r200", "archived rows keep their report");

    // a crash between the two writes leaves a row in both files: served once
    b.toArchive = [b.agents.find(a => a.id === "f0")]; agentsSave(file, b);
    assert.equal(agentsFinishedPage(agentsLoad(file), agentsArchiveRead(file), 0, 200).agents.filter(a => a.id === "f0").length, 1);
    // an archived id that runs again is live, not also finished
    const c = agentsLoad(file);
    agentsApply(c, {id: "f249", event: "start"}, T + 50000);
    const every = [];
    for (let p = {more: true, agents: [{finishedAt: 0}]}, bf = 0; p.more; bf = p.agents.at(-1).finishedAt) { p = agentsFinishedPage(c, agentsArchiveRead(file), bf, 100); every.push(...p.agents); }
    assert.equal(every.length, 254);
    assert.equal(every.filter(a => a.id === "f249").length, 0);
  } finally { rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

function startBridge(t) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-fin-b-")), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort()}});
    let out = "";
    t.after(() => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true, maxRetries: 10}); });
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({base: "http://127.0.0.1:" + port, jobs}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}

test("finished 4: GET /v1/agents serves `finished` (the total) and the newest 100; ?finished=1&before= pages the rest from a real bridge", async t => {
  const B = await startBridge(t);
  const state = path.join(B.jobs, "state");
  mkdirSync(state, {recursive: true});
  const rows = [{id: "live", label: "Live", state: "running", startedAt: 1, messages: [], rev: 1}];
  for (let i = 0; i < 130; i++) rows.push({id: "d" + i, label: "D" + i, state: "done", startedAt: 1, endedAt: 1000 + i, report: "R" + i, messages: [], rev: 2 + i}); // no finishedAt: backfilled
  writeFileSync(path.join(state, "agents.json"), JSON.stringify({last: 200, agents: rows}));
  const get = async q => (await fetch(B.base + "/v1/agents" + q)).json();
  const v = await get("?since=0");
  assert.equal(v.finished, 130);
  assert.equal(v.agents[0].id, "live");
  assert.deepEqual(v.agents.slice(1, 3).map(a => [a.id, a.finishedAt]), [["d129", 1129], ["d128", 1128]]);
  assert.equal(v.agents.length, 1 + AGENTS_FINISHED_HOT);
  const saved = JSON.parse(readFileSync(path.join(state, "agents.json"), "utf8"));
  assert.equal(saved.archived, 30);
  assert.equal(readFileSync(path.join(state, "agents-finished.jsonl"), "utf8").trim().split("\n").length, 30, "the oldest 30 moved, none dropped");
  const p1 = await get("?finished=1&limit=100");
  assert.deepEqual([p1.agents.length, p1.more, p1.finished, p1.agents[0].id], [100, true, 130, "d129"]);
  const p2 = await get("?finished=1&before=" + p1.agents.at(-1).finishedAt);
  assert.deepEqual([p2.agents.length, p2.more, p2.agents[0].id, p2.agents.at(-1).id, p2.agents.at(-1).report], [30, false, "d29", "d0", "R0"]);
});
