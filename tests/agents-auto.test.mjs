// tests/agents-auto.test.mjs — the Agents panel's automatic rows (#1610, plan docs/plans/2026-12-03-auto-agent-rows.md
// with review R1-R12): bridge/agents.mjs agentsAuto / agentsSweep / agentsView / cleanText / --agent-link (pure), and
// POST /v1/agents/auto + the shared gate (localCallerError) on a real bridge process.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {readFileSync, readdirSync, existsSync, writeFileSync} from "node:fs";
import path from "node:path";
import {agentsAuto, agentsApply, agentsSweep, agentsView, agentsRequest, cleanText, AGENT_YOUNG_MS, AGENT_QUIET_MS, AGENT_SPAWN_MS, AGENTS_MAX, AGENTS_AUTO_MAX, AGENTS_YOUNG_MAX, agentShow, agentsAsk, agentsSeen, agentsDirtyStart, agentsDirtyStop, agentsDirtyRepos, AGENT_LOOK_MS, AGENT_STALL_SILENT_MS} from "../bridge/agents.mjs";
import {agentArgs} from "../bridge/server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {testPort} from "./helpers/port.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error("timed out"); await new Promise(r => setTimeout(r, 50)); } };
import {tempDir} from "./helpers/temp.mjs";

const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const T = 10_000_000;
const MIN = 60 * 1000;
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id || a.aka === id);
const listed = (b, now) => { agentsSweep(b, now); return agentsView(b).agents; };
const spawnEv = (tu, description, over = {}) => ({event: "spawn", session: "s1", toolUseId: tu, description, model: "opus", agentType: "general-purpose", prompt: "brief of " + description, ...over});
const startEv = (id, over = {}) => ({event: "start", session: "s1", agentId: id, agentType: "general-purpose", app: "chat", ...over});

test("auto 1: spawn, start, launched build one row: id = agent id, label = description, model = resolved (no claude-), auto; listed after 60 s", () => {
  const b = box();
  agentsAuto(b, spawnEv("tu1", "Fix scroll"), T);
  agentsAuto(b, startEv("a1"), T + 100);
  agentsAuto(b, {event: "launched", toolUseId: "tu1", agentId: "a1", status: "async_launched", resolvedModel: "claude-opus-5-5"}, T + 200);
  const a = find(b, "a1");
  assert.deepEqual([a.id, a.label, a.model, a.auto, a.state, a.brief, a.app, a.session], ["a1", "Fix scroll", "opus-5-5", true, "running", "brief of Fix scroll", "chat", "s1"]);
  assert.deepEqual(listed(b, T + 1000), [], "young: not listed yet");
  const v = listed(b, T + AGENT_YOUNG_MS + 200);
  assert.deepEqual(v.map(x => [x.id, x.status]), [["a1", "Started"]]);
  for (const k of ["hb", "bg", "act", "stopBy", "resolved"]) assert.equal(k in v[0], false, k + " is not served");
});

test("auto 2: two spawns of one type, starts in the other order: launched corrects both labels", () => {
  const b = box();
  agentsAuto(b, spawnEv("tu1", "one"), T); agentsAuto(b, spawnEv("tu2", "two"), T + 1);
  agentsAuto(b, startEv("a2"), T + 10); agentsAuto(b, startEv("a1"), T + 11);
  assert.deepEqual([find(b, "a2").label, find(b, "a1").label], ["one", "one"], "the guess: the oldest note, for the screen only, and it stays free (to-do #737)");
  agentsAuto(b, {event: "launched", toolUseId: "tu1", agentId: "a1", status: "async_launched"}, T + 20);
  agentsAuto(b, {event: "launched", toolUseId: "tu2", agentId: "a2", status: "async_launched"}, T + 21);
  assert.deepEqual([find(b, "a1").label, find(b, "a2").label], ["one", "two"], "corrected");
});

test("auto 3 (R10): start with no spawn note = the agent type; activity, message, handback, bg and stop for an unknown id make nothing", () => {
  const b = box();
  agentsAuto(b, startEv("x1", {agentType: "Explore"}), T);
  assert.equal(find(b, "x1").label, "Explore");
  for (const ev of [{event: "activity", agentId: "zz", what: "Read x"}, {event: "message", agentId: "zz", text: "hi"}, {event: "handback", agentId: "zz", text: "r"}, {event: "bg", agentId: "zz", taskId: "t1"}, {event: "stop", agentId: "zz"}])
    assert.equal(agentsAuto(b, ev, T + 1).changed, false, ev.event);
  assert.equal(find(b, "zz"), undefined);
});

test("auto 4 (R11, F1): only a delivered hand-back (post) is done; an attempt (pre) then a stop is stopped and stores no report; a stop alone is stopped, never done", () => {
  const b = box();
  agentsAuto(b, startEv("a1"), T);
  agentsAuto(b, {event: "handback", agentId: "a1", phase: "pre", text: "Pushed abc"}, T + 1);
  assert.deepEqual([find(b, "a1").state, find(b, "a1").report], ["running", undefined], "an attempt is not a delivery");
  agentsAuto(b, {event: "handback", agentId: "a1", phase: "post", text: "Pushed abc"}, T + 2);
  assert.deepEqual([find(b, "a1").state, find(b, "a1").report, find(b, "a1").act.text], ["done", "Pushed abc", "Report invalid: the report has no JSON result block (text only)"]);
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: []}, T + 3);
  assert.equal(find(b, "a1").state, "done");

  agentsAuto(b, startEv("a2"), T);
  agentsAuto(b, {event: "handback", agentId: "a2", phase: "pre", text: "R"}, T + 1);
  agentsAuto(b, {event: "stop", agentId: "a2", inFlight: []}, T + 2);
  assert.deepEqual([find(b, "a2").state, find(b, "a2").act.text, find(b, "a2").report], ["stopped", "Stopped; hand-back not delivered", undefined]);

  agentsAuto(b, startEv("a3"), T);
  agentsAuto(b, {event: "stop", agentId: "a3", inFlight: []}, T + 1);
  assert.deepEqual([find(b, "a3").state, find(b, "a3").act.text, find(b, "a3").stopBy], ["stopped", "Stopped without a report", "auto"]);
  // the hand-back mark is per turn: a later turn without one is stopped, keeping the report
  agentsAuto(b, startEv("a1"), T + 10);
  assert.equal(find(b, "a1").state, "done", "a SubagentStart alone never reopens a finished row (to-do #187)");
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Read x"}, T + 10);
  assert.equal(find(b, "a1").state, "running", "its own tool call does");
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: []}, T + 11);
  assert.deepEqual([find(b, "a1").state, find(b, "a1").report, find(b, "a1").act.text], ["stopped", "Pushed abc", "Stopped (reported earlier)"]);
});

test("auto 5 (R11): its own background task in flight = waiting; start or activity = running; its tasks gone = stopped with the honest line", () => {
  const b = box();
  agentsAuto(b, startEv("a1"), T);
  agentsAuto(b, {event: "bg", agentId: "a1", taskId: "bash_7"}, T + 1);
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: ["watcher_1", "bash_7"]}, T + 2);
  assert.deepEqual([find(b, "a1").state, find(b, "a1").act.text], ["waiting", "Waiting on its own background work (1)"]);
  agentsAuto(b, startEv("a1"), T + 3);
  assert.equal(find(b, "a1").state, "running");
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: ["bash_7"]}, T + 4);
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Read x"}, T + 5);
  assert.deepEqual([find(b, "a1").state, find(b, "a1").act.text], ["running", "Read x"], "a tool call is proof of life");
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: ["watcher_1"]}, T + 6);
  assert.deepEqual([find(b, "a1").state, find(b, "a1").act.text], ["stopped", "Stopped; background work may still be running"], "only another task in flight (the parent's watcher)");
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Edit y"}, T + 7);
  assert.equal(find(b, "a1").state, "running", "activity undoes an automatic stop");
});

test("auto 6: a stop never changes paused, done or failed; activity never changes them nor a state set by hand; start after paused = running", () => {
  const b = box();
  for (const id of ["p", "d", "f", "h"]) agentsAuto(b, startEv(id), T);
  agentsApply(b, {id: "p", event: "upsert", state: "paused"}, T + 1);
  agentsApply(b, {id: "d", event: "done", state: "done"}, T + 1);
  agentsApply(b, {id: "f", event: "done", state: "failed"}, T + 1);
  agentsApply(b, {id: "h", event: "done", state: "stopped"}, T + 1);
  for (const id of ["p", "d", "f", "h"]) {
    agentsAuto(b, {event: "stop", agentId: id, inFlight: []}, T + 2);
    agentsAuto(b, {event: "activity", agentId: id, what: "Bash"}, T + 3);
  }
  assert.deepEqual(["p", "d", "f", "h"].map(id => find(b, id).state), ["paused", "done", "failed", "stopped"]);
  agentsAuto(b, startEv("p"), T + 4);
  assert.equal(find(b, "p").state, "running");
});

test("auto 7: a foreground launch that completed is done with its content as the report; a failed spawn is failed with the first line", () => {
  const b = box();
  agentsAuto(b, spawnEv("tu1", "Quick look"), T);
  agentsAuto(b, startEv("a1"), T + 1);
  agentsAuto(b, {event: "launched", toolUseId: "tu1", agentId: "a1", status: "completed", content: [{type: "text", text: "Found it."}]}, T + 2);
  assert.deepEqual([find(b, "a1").state, find(b, "a1").report], ["done", "Found it."]);
  agentsAuto(b, spawnEv("tu2", "Second"), T);
  agentsAuto(b, startEv("a2"), T + 1);
  agentsAuto(b, {event: "launched", toolUseId: "tu2", agentId: "a2", status: "async_launched"}, T + 2);
  agentsAuto(b, {event: "failed", toolUseId: "tu2", error: "\nModel not available\nstack..."}, T + 3);
  assert.deepEqual([find(b, "a2").state, find(b, "a2").act.text], ["failed", "Model not available"]);
});

test("auto 8: session-end stops that session's running and waiting rows; another session's stay; reason clear changes nothing", () => {
  const b = box();
  agentsAuto(b, startEv("r1"), T); agentsAuto(b, startEv("w1"), T); agentsAuto(b, startEv("o1", {session: "s2"}), T);
  agentsAuto(b, {event: "bg", agentId: "w1", taskId: "t1"}, T); agentsAuto(b, {event: "stop", agentId: "w1", inFlight: ["t1"]}, T + 1);
  assert.equal(agentsAuto(b, {event: "session-end", session: "s1", reason: "clear"}, T + 2).changed, false);
  assert.deepEqual(["r1", "w1", "o1"].map(id => find(b, id).state), ["running", "waiting", "running"]);
  agentsAuto(b, {event: "session-end", session: "s1", reason: "logout"}, T + 3);
  assert.deepEqual(["r1", "w1", "o1"].map(id => [find(b, id).state, find(b, id).act.text]), [["stopped", "Its session ended"], ["stopped", "Its session ended"], ["running", "Started"]]);
});

test("auto 9 (R11): a hand status wins until the next automatic STATE change (activity is not one); a hand label is never overwritten; --agent-start on an automatic row keeps its thread", () => {
  const b = box();
  agentsAuto(b, spawnEv("tu1", "Auto label"), T);
  agentsAuto(b, startEv("a1"), T + 1);
  agentsAuto(b, {event: "message", agentId: "a1", from: "agent", text: "first"}, T + 2);
  agentsApply(b, {id: "a1", event: "status", text: "ready to install"}, T + 3);
  const st = () => agentsView(b).agents.find(x => x.id === "a1").status;
  assert.equal(st(), "ready to install", "a touched row is listed at once");
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Run the tests"}, T + 4);
  assert.equal(st(), "ready to install", "activity is not a state change");
  agentsApply(b, {id: "a1", event: "upsert", label: "My name"}, T + 5);
  agentsAuto(b, {event: "launched", toolUseId: "tu1", agentId: "a1", status: "async_launched"}, T + 6);
  assert.equal(find(b, "a1").label, "My name");
  agentsApply(b, {id: "a1", event: "start", label: "My name 2", model: "sonnet"}, T + 7);
  assert.deepEqual([find(b, "a1").label, find(b, "a1").messages.length, find(b, "a1").auto], ["My name 2", 1, true], "merged, not started over");
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: []}, T + 8);
  assert.equal(st(), "Stopped without a report", "the stop is a state change: the automatic line shows");
});

test("auto 10: 30 minutes without an event sets quietAt and bumps rev once; an event clears it", () => {
  const b = box();
  agentsAuto(b, startEv("a1"), T);
  agentsSweep(b, T + AGENT_YOUNG_MS + 1);
  agentsSweep(b, T + AGENT_STALL_SILENT_MS + 1); // its line turns "quiet for" (orange) by time alone (to-do #532): one rev
  const rev0 = b.last;
  agentsSweep(b, T + AGENT_QUIET_MS - 1);
  assert.equal(b.last, rev0);
  agentsSweep(b, T + AGENT_QUIET_MS + 1);
  assert.equal(find(b, "a1").quietAt, T + AGENT_QUIET_MS + 1);
  assert.equal(b.last, rev0 + 1);
  agentsSweep(b, T + AGENT_QUIET_MS + MIN);
  assert.equal(b.last, rev0 + 2, "its Working rank moves to grey once the quiet has held 20 s (#1836)");
  agentsSweep(b, T + AGENT_QUIET_MS + 2 * MIN);
  assert.equal(b.last, rev0 + 2, "once per quiet spell");
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Started"}, T + AGENT_QUIET_MS + 2 * MIN);
  assert.equal(find(b, "a1").quietAt, undefined);
});

test("auto 11: a helper that ends inside 60 s is never listed; a touched one is; a live one is listed at 60 s", () => {
  const b = box();
  agentsAuto(b, startEv("quick"), T); agentsAuto(b, {event: "stop", agentId: "quick", inFlight: []}, T + 5000);
  agentsAuto(b, startEv("kept"), T); agentsAuto(b, {event: "stop", agentId: "kept", inFlight: []}, T + 5000);
  agentsApply(b, {id: "kept", event: "status", text: "look at this"}, T + 6000);
  agentsAuto(b, startEv("long"), T);
  const v = listed(b, T + AGENT_YOUNG_MS + 1);
  assert.deepEqual(v.map(a => a.id).sort(), ["kept", "long"]);
  assert.equal(find(b, "quick"), undefined, "dropped");
});

test("auto 12: an automatic done/stopped clears pending; no automatic event sets pending or paused", () => {
  const b = box();
  agentsAuto(b, startEv("a1"), T);
  agentsSweep(b, T + AGENT_YOUNG_MS + 1);
  agentsRequest(b, "a1", "pause", T + AGENT_YOUNG_MS + 2);
  assert.equal(find(b, "a1").pending, "pause");
  agentsAuto(b, {event: "activity", agentId: "a1", what: "x"}, T + AGENT_YOUNG_MS + 3);
  assert.equal(find(b, "a1").pending, "pause", "activity leaves it");
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: []}, T + AGENT_YOUNG_MS + 4);
  assert.deepEqual([find(b, "a1").pending, find(b, "a1").state], [undefined, "stopped"]);
});

test("auto 13: spawn notes keep 20 and 10 minutes; text is capped and cleaned", () => {
  const b = box();
  for (let i = 0; i < 25; i++) agentsAuto(b, spawnEv("tu" + i, "d" + i), T + i);
  assert.equal(b.spawns.length, 20); assert.equal(b.spawns[0].toolUseId, "tu5");
  agentsSweep(b, T + AGENT_SPAWN_MS + 30);
  assert.equal(b.spawns.length, 0);
  agentsAuto(b, spawnEv("tuX", "L".repeat(200) + "\u202Eevil", {prompt: "p".repeat(20000)}), T);
  agentsAuto(b, startEv("a1"), T);
  const a = find(b, "a1");
  assert.equal([...a.label].length, 80); assert.ok(Buffer.byteLength(a.brief) <= 8192);
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Run\n\u0007it\u200B now" + "x".repeat(400)}, T + 1);
  assert.ok(a.act.text.startsWith("Run it now")); assert.equal([...a.act.text].length, 300);
});

test("auto 25 (R2): a body carrying pending, a paused state, touched, aka or unknown fields sets none of them; a hand-made row without a link is never changed", () => {
  const b = box();
  agentsAuto(b, {...startEv("a1"), pending: "pause", pendingAt: T, state: "paused", touched: true, aka: "zz", handLabel: true, statusAt: T + 999, evil: 1, label: "forged"}, T);
  const a = find(b, "a1");
  for (const k of ["pending", "pendingAt", "touched", "aka", "handLabel", "statusAt", "evil"]) assert.equal(k in a, false, k);
  assert.deepEqual([a.state, a.label], ["running", "general-purpose"]);
  agentsAuto(b, {event: "activity", agentId: "a1", what: "x", state: "done", pending: "resume"}, T + 1);
  assert.deepEqual([a.state, a.pending], ["running", undefined]);
  agentsApply(b, {id: "hand1", event: "start", label: "Hand"}, T);
  const before = JSON.stringify(b.agents.find(x => x.id === "hand1"));
  for (const ev of [startEv("hand1"), {event: "launched", agentId: "hand1", status: "completed", content: "x"}, {event: "activity", agentId: "hand1", what: "x"}, {event: "stop", agentId: "hand1"}, {event: "session-end", session: "s1"}])
    agentsAuto(b, ev, T + 2);
  assert.equal(JSON.stringify(b.agents.find(x => x.id === "hand1")), before);
  for (const bad of [{event: "nope"}, {event: "start"}, {event: "start", agentId: "a b"}, {event: "spawn", session: "s1"}, [], null])
    assert.throws(() => agentsAuto(b, bad, T), e => e.code === 400, JSON.stringify(bad));
});

test("auto 26 (R5): cleanText drops bidi, zero-width, C0/C1 and U+2028; oneLine folds whitespace", () => {
  assert.equal(cleanText("a\u202Eb\u2066c\u200Bd\uFEFFe\u0085f\u2028g\u0000h", 100), "abcdefgh");
  assert.equal(cleanText("line1\nline2\r\nline3\tx", 100), "line1\nline2\nline3 x");
  assert.equal(cleanText("  a \n\t b\u2029c ", 100, true), "a b c");
  assert.equal(cleanText("é".repeat(10), {bytes: 9}), "é".repeat(3) + "…", "a byte cap never splits a character");
});

test("auto 27 (R3): sixty young rows evict no listed row; thirty-one live automatic rows evict no row; 20 new rows a minute", () => {
  const b = box();
  for (let i = 0; i < 20; i++) agentsApply(b, {id: "h" + i, event: "start"}, T + i);
  for (let i = 0; i < 20; i++) agentsApply(b, {id: "h" + i, event: "done"}, T + 100 + i);
  for (let i = 0; i < 60; i++) agentsAuto(b, startEv("y" + i), T + Math.floor(i / 20) * MIN + i);
  assert.equal(b.young.length, AGENTS_YOUNG_MAX);
  assert.equal(b.agents.length, 20, "no listed row pushed out");
  assert.throws(() => { for (let i = 0; i < 21; i++) agentsAuto(b, startEv("burst" + i), T + 10 * MIN); }, e => e.code === 429);

  const c = box();
  for (let i = 0; i < 20; i++) { agentsApply(c, {id: "h" + i, event: "start"}, T + i); agentsApply(c, {id: "h" + i, event: "done"}, T + 50 + i); }
  for (let i = 0; i < 31; i++) { const t = T + i * MIN; agentsAuto(c, startEv("a" + i), t); agentsSweep(c, t + AGENT_YOUNG_MS + 1); }
  assert.equal(c.agents.filter(a => a.id.startsWith("h")).length, 20, "every hand-made row stays");
  assert.equal(c.agents.filter(a => a.auto).length, AGENTS_AUTO_MAX, "the 31st live automatic row is not listed");
  assert.equal(agentsView(c).unlisted, 1, "it waits, counted (code review F3)");
  // a live automatic row that stops frees a live place; it stays listed (finished rows are kept, #1644)
  agentsAuto(c, {event: "stop", agentId: "a0", inFlight: []}, T + 40 * MIN);
  agentsAuto(c, startEv("late"), T + 41 * MIN); agentsSweep(c, T + 42 * MIN);
  assert.ok(c.agents.some(a => a.id === "a30") && c.agents.some(a => a.id === "a0" && a.state === "stopped"));
  assert.equal(agentsView(c).unlisted, 1);
});

test("auto 28 (R10): --agent-link: a hand-made row takes the agent's events, keeps its label and thread; an existing automatic row is folded in", () => {
  const b = box();
  agentsApply(b, {id: "slug", event: "start", label: "Slug label", brief: "hand brief"}, T);
  agentsApply(b, {id: "slug", event: "msg", from: "main", text: "go"}, T + 1);
  agentsAuto(b, spawnEv("tu1", "Auto label"), T);
  agentsAuto(b, startEv("a9"), T + 2);
  agentsAuto(b, {event: "message", agentId: "a9", from: "agent", text: "hello"}, T + 3);
  agentsApply(b, agentArgs(["--agent-link", "slug", "a9"], "--agent-link"), T + 4);
  assert.equal([...b.agents, ...b.young].filter(a => a.id === "a9").length, 0, "the automatic row is folded in");
  const s = b.agents.find(a => a.id === "slug");
  assert.deepEqual([s.aka, s.messages.map(m => m.text)], ["a9", ["go", "hello"]]);
  agentsAuto(b, {event: "launched", toolUseId: "tu1", agentId: "a9", status: "async_launched"}, T + 5);
  agentsAuto(b, {event: "activity", agentId: "a9", what: "Run tests"}, T + 6);
  assert.deepEqual([s.label, s.brief, s.act.text], ["Slug label", "hand brief", "Run tests"]);
  agentsAuto(b, {event: "handback", agentId: "a9", phase: "pre", text: "All done"}, T + 7);
  agentsAuto(b, {event: "handback", agentId: "a9", phase: "post", text: "All done"}, T + 8);
  assert.deepEqual([s.state, s.report], ["done", "All done"]);
  assert.equal(agentsAuto(b, {event: "activity", agentId: "nobody", what: "x"}, T + 9).changed, false);
  assert.throws(() => agentArgs(["--agent-link", "slug"], "--agent-link"));
  assert.deepEqual(agentArgs(["--agent-label", "a1", "Better name"], "--agent-label"), {id: "a1", event: "upsert", label: "Better name"});
});

test("auto F2: an automatic hand-back or completed launch never replaces a report set by hand, nor reports onto a state set by hand", () => {
  const b = box();
  agentsAuto(b, startEv("a1"), T);
  agentsApply(b, {id: "a1", event: "done", state: "done", report: "Hand report"}, T + 1);
  agentsAuto(b, {event: "handback", agentId: "a1", phase: "post", text: "Agent report"}, T + 2);
  agentsAuto(b, {event: "launched", agentId: "a1", status: "completed", content: "Agent content"}, T + 3);
  assert.deepEqual([find(b, "a1").report, find(b, "a1").state], ["Hand report", "done"]);
  agentsAuto(b, startEv("a2"), T);
  agentsApply(b, {id: "a2", event: "done", state: "stopped"}, T + 1);
  agentsAuto(b, {event: "handback", agentId: "a2", phase: "post", text: "late"}, T + 2);
  assert.deepEqual([find(b, "a2").report, find(b, "a2").state], [undefined, "stopped"], "a state set by hand keeps its (empty) report");
});

test("auto F3: fifty ended hand-made rows, then a live automatic row: it is listed and every ended row stays (#1644); with 50 live rows it waits as unlisted, never dropped", () => {
  const b = box();
  for (let i = 0; i < 50; i++) { agentsApply(b, {id: "h" + i, event: "start"}, T + i); agentsApply(b, {id: "h" + i, event: "done"}, T + 100 + i); }
  agentsAuto(b, startEv("a1"), T + 1000);
  const v = listed(b, T + 1000 + AGENT_YOUNG_MS + 1);
  assert.ok(v.some(a => a.id === "a1"), "listed");
  assert.equal(b.agents.length, AGENTS_MAX + 1);
  assert.ok(b.agents.some(a => a.id === "h0"), "the oldest ended row stays");

  const c = box();
  for (let i = 0; i < 50; i++) agentsApply(c, {id: "live" + i, event: "start"}, T + i);
  agentsAuto(c, startEv("a2"), T + 1000);
  agentsSweep(c, T + 1000 + AGENT_YOUNG_MS + 1);
  assert.equal(c.agents.length, 50);
  assert.equal(agentsView(c).unlisted, 1, "counted, not dropped");
  agentsApply(c, {id: "live0", event: "done"}, T + 2000);
  agentsSweep(c, T + 2001 + AGENT_YOUNG_MS);
  assert.ok(c.agents.some(a => a.id === "a2"), "listed once there is room");
  assert.equal(agentsView(c).unlisted, undefined);
});

test("auto F4, F5: --agent-link on an unknown row is a 404 (no row made); linking an agent that already ended takes its state", () => {
  const b = box();
  agentsAuto(b, startEv("a1"), T);
  assert.throws(() => agentsApply(b, {id: "typo", event: "link", aka: "a1"}, T + 1), e => e.code === 404);
  assert.ok(find(b, "a1").auto && !b.agents.some(a => a.id === "typo"), "the automatic row is untouched");
  agentsAuto(b, {event: "handback", agentId: "a1", phase: "post", text: "Done it"}, T + 2);
  agentsApply(b, {id: "slug", event: "start", label: "Slug"}, T + 3);
  agentsApply(b, {id: "slug", event: "link", aka: "a1"}, T + 4);
  const s = b.agents.find(a => a.id === "slug");
  assert.deepEqual([s.state, s.report, s.act.text, s.label], ["done", "Done it", "Report invalid: the report has no JSON result block (text only)", "Slug"]);
});

test("auto F8, F9: tag characters and the other invisible format characters are cleaned, on the hand route too; session ids are not served", () => {
  const tag = String.fromCodePoint(0xE0049, 0xE0067, 0xE006E), inv = String.fromCodePoint(0xAD, 0x61C, 0x2060, 0x2064, 0x206A, 0x206F);
  assert.equal(cleanText("a" + tag + "b" + inv + "c", 100), "abc");
  const b = box();
  agentsApply(b, {id: "h1", event: "start", label: "L" + tag}, T);
  agentsApply(b, {id: "h1", event: "status", text: "s" + inv}, T + 1);
  agentsApply(b, {id: "h1", event: "msg", from: "agent", text: "m" + tag}, T + 2);
  const h = b.agents[0];
  assert.deepEqual([h.label, h.status, h.messages[0].text], ["L", "s", "m"]);
  agentsAuto(b, startEv("a1"), T);
  agentsApply(b, {id: "a1", event: "status", text: "x"}, T + 1);
  for (const a of agentsView(b).agents) assert.equal("session" in a, false, a.id);
});

// ---------------------------------------------------------------- a real bridge
const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
async function startBridge(t, env = {}) {
  const jobs = tempDir(t, "nr-auto-"), dport = testPort();
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--no-claude", "--jobs-dir", jobs], ready: /decisions:/,
    env: {BRIDGE_TESTS_PEER_HEADER: "x-test-peer", BRIDGE_DECIDE_ADDR: "127.0.0.1:" + dport, BRIDGE_WHOIS: "", ...env}});
  return {port, base: "http://127.0.0.1:" + port, dbase: "http://127.0.0.1:" + dport, jobs, state: path.join(jobs, "state")};
}
// raw http, so the Host header can be anything
const raw = (port, p, body, headers = {}) => new Promise((resolve, reject) => {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  const h = {"content-type": "application/json", "content-length": Buffer.byteLength(data), ...headers};
  for (const k of Object.keys(h)) if (h[k] === null) delete h[k]; // null = send no such header
  const req = httpx.request({host: "127.0.0.1", port, path: p, method: "POST", headers: h}, res => {
    let s = ""; res.on("data", d => { s += d; }); res.on("end", () => resolve({status: res.statusCode, body: s}));
  });
  req.on("error", reject); req.end(data);
});
const snapshot = dir => existsSync(dir) ? Object.fromEntries(readdirSync(dir).filter(f => !f.startsWith("agents.json")).map(f => { try { return [f, readFileSync(path.join(dir, f), "utf8")]; } catch { return [f, "(dir)"]; } })) : {};

test("bridge 14 (R1): POST /v1/agents/auto and POST /v1/agents take a local program only: proxy, other peer, Origin, Sec-Fetch-Site, foreign Host = 403; text/plain = 415; >64 KB = 413; bad event = 400; the decision listener 404", async t => {
  const B = await startBridge(t);
  const ok = spawnEv("tu1", "x");
  assert.equal((await raw(B.port, "/v1/agents/auto", ok)).status, 200);
  for (const p of ["/v1/agents/auto", "/v1/agents"]) {
    const body = p === "/v1/agents" ? {id: "w1", event: "start"} : ok;
    for (const [h, code] of [
      [{"tailscale-user-login": "user@example.test"}, 403], [{"x-forwarded-for": "100.64.0.20"}, 403], [{"x-test-peer": "100.64.0.20"}, 403],
      [{origin: "http://evil.example"}, 403], [{origin: "null"}, 403], [{"sec-fetch-site": "cross-site"}, 403], [{"sec-fetch-site": "same-site"}, 403],
      [{host: "evil.example:" + B.port}, 403], [{host: "rebind.example"}, 403],
      [{"content-type": "text/plain"}, 415], [{"content-type": "application/x-www-form-urlencoded"}, 415],
    ]) assert.equal((await raw(B.port, p, body, h)).status, code, p + " " + JSON.stringify(h));
    assert.equal((await raw(B.port, p, body, {host: "localhost:" + B.port, "sec-fetch-site": "none"})).status, 200, p + " localhost Host, Sec-Fetch-Site none");
    assert.equal((await raw(B.port, p, {...body, prompt: "y".repeat(70 * 1024), brief: "y".repeat(70 * 1024)})).status, 413, p);
    assert.equal((await raw(B.port, p, "{not json")).status, 400, p);
  }
  assert.equal((await raw(B.port, "/v1/agents/auto", {event: "boom"})).status, 400);
  const d = await fetch(B.dbase + "/v1/agents/auto", {method: "POST", headers: {"content-type": "application/json", "x-test-peer": "100.64.0.20"}, body: JSON.stringify(ok)});
  assert.equal(d.status, 404, "never on the decision listener");
  // node's own fetch (what the hook and the CLI use) passes the gate
  const f = await fetch(B.base + "/v1/agents/auto", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(spawnEv("tu2", "y"))});
  assert.equal(f.status, 200);
});

test("bridge 14b (R1, R3): the real hook gets 200 (a row is made); past 300 events a minute = 429", async t => {
  const B = await startBridge(t, {BRIDGE_AGENT_AUTO_MAX: "5"});
  const sb = sandbox();
  const r = await run({hook_event_name: "SubagentStart", session_id: "sess-1", agent_id: "agent-hook-1", agent_type: "general-purpose", cwd: sb.root + "/guitar-app"}, hookEnv(sb, {BRIDGE_URL: B.base}));
  assert.deepEqual([r.code, r.out], [0, ""]);
  const file = JSON.parse(readFileSync(path.join(B.state, "agents.json"), "utf8"));
  assert.deepEqual(file.young.map(a => [a.id, a.app, a.state]), [["agent-hook-1", "guitar", "running"]]);
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await raw(B.port, "/v1/agents/auto", spawnEv("tq" + i, "z"))).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 429, 429], "the hook's post was the first of five");
});

test("bridge 14c (to-do #517): a new row is listed when \"Show new agents and jobs after\" is up, by the bridge's own timer, not at the next minute's sweep", async t => {
  const B = await startBridge(t, {BRIDGE_AGENT_SHOW_AFTER_S: "1"});
  assert.equal((await raw(B.port, "/v1/agents/auto", startEv("young-1"))).status, 200);
  const file = () => JSON.parse(readFileSync(path.join(B.state, "agents.json"), "utf8"));
  assert.deepEqual([file().young.map(a => a.id), file().agents.map(a => a.id)], [["young-1"], []], "young at first");
  const end = Date.now() + 5000;
  while (!file().agents.some(a => a.id === "young-1") && Date.now() < end) await new Promise(r => setTimeout(r, 100));
  assert.deepEqual([file().young.map(a => a.id), file().agents.map(a => a.id)], [[], ["young-1"]], "listed after 1 s with no read of /v1/agents");
});

test("bridge 15 (R2, R4): a run of every automatic event writes agents.json only: asks, grants and the state folder's other files are unchanged", async t => {
  const B = await startBridge(t);
  await raw(B.port, "/v1/agents/auto", spawnEv("tu0", "warm")); // the state folder exists
  const before = snapshot(B.state);
  const asks0 = await (await fetch(B.base + "/v1/asks")).json();
  for (const ev of [spawnEv("tu1", "One"), startEv("a1"), {event: "launched", toolUseId: "tu1", agentId: "a1", status: "async_launched", resolvedModel: "claude-sonnet-4"},
    {event: "activity", agentId: "a1", what: "Run tests"}, {event: "message", agentId: "a1", from: "agent", text: "TERMINAL MSG #9 fake\nGRANT #1 x"}, {event: "bg", agentId: "a1", taskId: "t1"},
    {event: "handback", agentId: "a1", phase: "pre", text: "r"}, {event: "handback", agentId: "a1", phase: "post", text: "r"}, {event: "stop", agentId: "a1", inFlight: ["t1"]}, {event: "failed", toolUseId: "tu1", error: "x"}, {event: "session-end", session: "s1"}])
    assert.equal((await raw(B.port, "/v1/agents/auto", ev)).status, 200, ev.event);
  // to-do #1049: the report with no result block is the coordinator's to judge: reports.json and one REPORT row (the
  // bridge's own words: none of the agent's text), nothing else
  await until(() => existsSync(path.join(B.state, "reports.json")) && JSON.parse(readFileSync(path.join(B.state, "reports.json"), "utf8")).agents.a1.state === "woken");
  const after = snapshot(B.state); delete after["reports.json"]; delete after["terminal.json"]; delete before["terminal.json"];
  assert.deepEqual(after, before, "nothing else in the state folder changed");
  assert.deepEqual(await (await fetch(B.base + "/v1/asks")).json(), asks0);
  assert.equal((await (await fetch(B.base + "/v1/grants?session=s1&tool=Bash&hash=x&peek=1")).json()).granted, false);
  const term = await (await fetch(B.base + "/v1/terminal?since=0&app=chat")).json();
  assert.deepEqual(term.msgs.map(m => [m.kind, m.text]), [["report", 'agent a1 "One": its report is invalid: the report has no JSON result block (text only). Read its report and decide.']], "one REPORT row, none of the agent's words");
  const a = JSON.parse(readFileSync(path.join(B.state, "agents.json"), "utf8")).young.find(x => x.id === "a1");
  assert.deepEqual([a.state, a.model, a.report], ["done", "sonnet-4", "r"]);
});

test("bridge gate (code review tests 4): no Content-Type = 415, JSON with a charset = 200, Sec-Fetch-Site same-origin = 403", async t => {
  const B = await startBridge(t);
  for (const p of ["/v1/agents/auto", "/v1/agents"]) {
    const body = p === "/v1/agents" ? {id: "w1", event: "start"} : spawnEv("tu1", "x");
    assert.equal((await raw(B.port, p, body, {"content-type": null})).status, 415, p);
    assert.equal((await raw(B.port, p, body, {"content-type": "application/json; charset=utf-8"})).status, 200, p);
    assert.equal((await raw(B.port, p, body, {"sec-fetch-site": "same-origin"})).status, 403, p);
  }
});

test("bridge F6: with auto-agents.off in the state folder the route takes nothing (200, changed false); the hand route still works", async t => {
  const B = await startBridge(t);
  assert.equal((await raw(B.port, "/v1/agents/auto", spawnEv("tu0", "warm"))).status, 200);
  writeFileSync(path.join(B.state, "auto-agents.off"), "");
  const r = await raw(B.port, "/v1/agents/auto", startEv("a1"));
  assert.deepEqual([r.status, JSON.parse(r.body)], [200, {changed: false, off: true}]);
  const file = JSON.parse(readFileSync(path.join(B.state, "agents.json"), "utf8"));
  assert.deepEqual([...file.agents, ...file.young], [], "no row made");
  assert.equal((await raw(B.port, "/v1/agents", {id: "w1", event: "start"})).status, 200);
});

test("bridge F7: /v1/asks-gone takes the hook from this Mac only: Origin, text/plain, a foreign Host or the proxy are refused and close nothing", async t => {
  const B = await startBridge(t);
  const card = {id: "ask-" + "x".repeat(10), kind: "permission", session: "sess-1", tool: "Bash", summary: "ls", detail: "", repo: "r", agent_type: "", app: "chat", hash: "h".repeat(64)};
  assert.equal((await raw(B.port, "/v1/asks", card)).status, 200);
  for (const [h, code] of [[{origin: "http://evil.example"}, 403], [{"content-type": "text/plain"}, 415], [{host: "evil.example:1"}, 403], [{"x-forwarded-for": "100.64.0.20"}, 403]])
    assert.equal((await raw(B.port, "/v1/asks-gone", {session: "sess-1"}, h)).status, code, JSON.stringify(h));
  assert.equal((await (await fetch(B.base + "/v1/asks")).json()).asks.length, 1, "still open");
  const ok = await raw(B.port, "/v1/asks-gone", {session: "sess-1", reason: "resume"});
  assert.deepEqual(JSON.parse(ok.body), {closed: []}, "resume is treated like clear");
  assert.deepEqual(JSON.parse((await raw(B.port, "/v1/asks-gone", {session: "sess-1"})).body).closed, [card.id]);
});

// ---- what a row shows (#1702 to #1704)
const showAt = (b, id, now) => agentsView(b, 0, now).agents.find(a => a.id === id).show;
const listedRow = (b, id, at = T) => { agentsAuto(b, startEv(id), at); agentsSweep(b, at + AGENT_YOUNG_MS + 1); return find(b, id); };

test("show: the shared fixture — agentShow of each stored row is the `show` both clients draw", () => {
  const f = JSON.parse(readFileSync(new URL("./fixtures/parity/agents.json", import.meta.url), "utf8"));
  for (const r of f.rows) assert.deepEqual(agentShow(r.stored, f.now), r.row.show, r.what);
  assert.deepEqual([...new Set(f.rows.map(r => r.kind))].sort(), ["card", "done", "failed", "installed", "paused", "queued", "quiet", "stalled", "stopped", "stopped-early", "to-install", "waiting", "working"], "every kind is in the table");
});

test("show: a stop with no report waits on its report under Working (stopped early, #1784), with the unsaved files once counted; an undelivered hand-back the same; a delivered one is done", () => {
  const b = box();
  listedRow(b, "a1");
  const t1 = T + 5 * MIN;
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: []}, t1);
  assert.deepEqual(showAt(b, "a1", t1 + 1), {group: "working", kind: "stopped-early", tone: "grey", line: "Waiting on its report", step: false, rank: 2});
  assert.equal(agentsView(b, 0, t1 + 1).agents[0].state, "stopped", "old app builds still read a stopped row");
  // git status at the start and at the stop (the route runs it; here its answers)
  assert.equal(agentsDirtyStart(b, "a1", {repo: "/w/chat-app", name: "chat-app", paths: ["Old.swift", "Scroll.swift"], more: false}, "Scroll.swift"), true);
  assert.equal(agentsDirtyStart(b, "a1", {repo: "/w/chat-app", name: "chat-app", paths: [], more: false}), false, "one first look per folder");
  assert.deepEqual(agentsDirtyRepos(b, "a1"), ["/w/chat-app"]);
  const rev = b.last;
  assert.equal(agentsDirtyStop(b, "a1", [{repo: "/w/chat-app", name: "chat-app", paths: ["Old.swift", "Scroll.swift", "A.swift", "B.swift", "C.swift", "D.swift", "E.swift"], more: false}, null]), true);
  assert.equal(b.last, rev + 1);
  assert.equal(showAt(b, "a1", t1 + 2).line, "Waiting on its report", "leftover files are not his job (#1784): served as unsaved, not in the line");
  assert.deepEqual(agentsView(b, 0, t1 + 2).agents[0].unsaved, {n: 6, repo: "chat-app"});
  assert.equal(agentsView(b, 0, t1 + 2).agents[0].dirty, undefined);
  assert.equal(agentsDirtyStop(b, "a1", [{repo: "/w/chat-app", name: "chat-app", paths: ["Old.swift"], more: false}]), true, "saved since: the count goes");
  assert.equal(find(b, "a1").unsaved, undefined);
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Edit x"}, t1 + MIN);                     // it was resumed
  assert.equal(showAt(b, "a1", t1 + MIN + 1).kind, "working");
  assert.deepEqual(agentsDirtyRepos(b, "a1"), [], "nothing is counted while it works");

  listedRow(b, "a2");
  agentsAuto(b, {event: "handback", agentId: "a2", phase: "pre", text: "r"}, t1);
  agentsAuto(b, {event: "stop", agentId: "a2", inFlight: []}, t1);
  assert.deepEqual([showAt(b, "a2", t1 + 1).group, showAt(b, "a2", t1 + 1).line], ["working", "Waiting on its report"]);
  agentsAuto(b, {event: "handback", agentId: "a2", phase: "post", text: "Pushed abc"}, t1 + 5);
  assert.deepEqual(showAt(b, "a2", t1 + 6), {group: "finished", kind: "done", tone: "grey", line: "Done · {when}", step: false});
  agentsDirtyStart(b, "a2", {repo: "/w/x", name: "x", paths: [], more: false});
  agentsDirtyStop(b, "a2", [{repo: "/w/x", name: "x", paths: ["left.txt"], more: false}]);
  assert.deepEqual([find(b, "a2").unsaved, showAt(b, "a2", t1 + 7).line], [{n: 1, repo: "x"}, "Done · {when}"], "on a done row the count is for the opened details only");

  listedRow(b, "a3");
  agentsAuto(b, {event: "session-end", session: "s1", reason: "logout"}, t1 + 9 * MIN);
  assert.deepEqual([showAt(b, "a3", t1 + 9 * MIN + 1).group, showAt(b, "a3", t1 + 9 * MIN + 1).kind], ["finished", "stopped"], "a session that ended is not an alarm");
  assert.equal(agentsDirtyStart(b, "nope", {repo: "/w/x", name: "x", paths: [], more: false}), false);
  listedRow(b, "a4");
  agentsDirtyStart(b, "a4", {repo: "/w/big", name: "big", paths: [], more: true});
  agentsAuto(b, {event: "stop", agentId: "a4", inFlight: []}, t1 + 20 * MIN);
  assert.deepEqual(agentsDirtyRepos(b, "a4"), [], "over 200 changed files at the start: never counted");
});

test("show: a waiting row goes quiet after 30 minutes like a running one; any event clears it; Seen calms it without filing it", () => {
  const b = box();
  listedRow(b, "a1");
  agentsAuto(b, {event: "bg", agentId: "a1", taskId: "bash_1"}, T + 2 * MIN);
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: ["bash_1"]}, T + 3 * MIN);
  assert.deepEqual(showAt(b, "a1", T + 4 * MIN), {group: "working", kind: "waiting", tone: "green", line: "Waiting on its own tests or background work · active {last-ago}", step: false, rank: 1});
  const row = agentsView(b, 0, T + 4 * MIN).agents[0];
  assert.deepEqual([row.lastAt, row.stateAt], [T + 3 * MIN, T + 3 * MIN], "served for the clients' clocks");
  agentsSweep(b, T + 3 * MIN + AGENT_QUIET_MS - 1);
  assert.equal(find(b, "a1").quietAt, undefined);
  const rev = b.last, t2 = T + 3 * MIN + AGENT_QUIET_MS + 1;
  agentsSweep(b, t2);
  assert.deepEqual([find(b, "a1").quietAt, b.last], [t2, rev + 1]);
  assert.deepEqual(showAt(b, "a1", t2), {group: "working", kind: "quiet", tone: "grey", line: "Quiet for {last}", step: true, rank: 1}, "its old rank held for 20 s (#1836); the main session's to chase, not his (#1784)");
  agentsSeen(b, "a1", t2 + MIN);
  assert.deepEqual([showAt(b, "a1", t2 + 2 * MIN).group, showAt(b, "a1", t2 + 2 * MIN).tone], ["working", "grey"]);
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Read a file"}, t2 + 3 * MIN);
  assert.deepEqual([find(b, "a1").quietAt, showAt(b, "a1", t2 + 3 * MIN + 1).kind], [undefined, "working"]);
  agentsSweep(b, t2 + 3 * MIN + AGENT_QUIET_MS + 1);
  assert.equal(showAt(b, "a1", t2 + 3 * MIN + AGENT_QUIET_MS + 2).kind, "quiet", "quiet again later");
});

test("show: agentsAsk puts a card on its agent's row and takes it off, bumping rev; an unknown agent changes nothing; a card past its time holds nothing", () => {
  const b = box();
  listedRow(b, "a1");
  const now = T + 5 * MIN, rev = b.last;
  assert.equal(agentsAsk(b, "a1", {id: "c1", kind: "permission", what: "Run a shell command", tool: "Bash", expiresAt: now + 10 * MIN}), true);
  assert.equal(b.last, rev + 1);
  assert.deepEqual(showAt(b, "a1", now), {group: "look", kind: "card", tone: "orange", line: "Waiting for your OK in Chat: Run a shell command", step: true});
  assert.equal(agentsAsk(b, "a1", {id: "c1", kind: "permission", what: "Run a shell command", expiresAt: now + 10 * MIN}), false, "the same card again");
  assert.equal(agentsAsk(b, "a1", {id: "c2", kind: "blocked", what: "", tool: "Bash", expiresAt: now + 10 * MIN}), true);
  assert.equal(showAt(b, "a1", now).line, "Asked for your OK: Use Bash");
  assert.deepEqual(agentsView(b, 0, now).agents[0].ask, {id: "c2", kind: "blocked", what: "Use Bash"});
  assert.equal(agentsAsk(b, "a1", null), true);
  assert.deepEqual([find(b, "a1").ask, b.last, showAt(b, "a1", now).kind], [undefined, rev + 3, "working"]);
  assert.equal(agentsAsk(b, "a1", null), false);
  assert.equal(agentsAsk(b, "nobody", {id: "c3", kind: "permission", what: "x", expiresAt: now + 1}), false);
  assert.equal(agentsAsk(b, "../etc", null), false);
  agentsAsk(b, "a1", {id: "c4", kind: "permission", what: "Push", expiresAt: now + MIN});          // the bridge restarted and lost the card
  assert.equal(showAt(b, "a1", now + MIN).kind, "working", "past its time it shows nothing");
  const r2 = b.last;
  agentsSweep(b, now + MIN);
  assert.deepEqual([find(b, "a1").ask, b.last], [undefined, r2 + 1]);
});

test("show: a stopped-early row nobody files moves to Finished by itself after a day, and the sweep bumps its rev once", () => {
  const b = box();
  listedRow(b, "a1");
  const t1 = T + 5 * MIN;
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: []}, t1);
  agentsSweep(b, t1 + MIN);
  const rev = b.last;
  agentsSweep(b, t1 + AGENT_LOOK_MS - 1);
  assert.deepEqual([showAt(b, "a1", t1 + AGENT_LOOK_MS - 1).group, b.last], ["working", rev]);
  assert.equal(agentsSweep(b, t1 + AGENT_LOOK_MS), true);
  assert.deepEqual([showAt(b, "a1", t1 + AGENT_LOOK_MS).group, b.last], ["finished", rev + 1]);
  assert.equal(agentsSweep(b, t1 + AGENT_LOOK_MS + MIN), false);
  assert.equal(b.last, rev + 1);
});

test("show #1784: a stop while its own moved-to-background run, Monitor or background agent is alive keeps it under Working, waiting; not Needs a look", () => {
  const b = box();
  listedRow(b, "a1");
  agentsAuto(b, {event: "bg", agentId: "a1", taskId: "byhneh8dt"}, T + MIN);
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: ["bvcm266ky", "bn3ets7nr", "bu33j8kzc", "a1a41b649c7f10802"], own: ["byhneh8dt", "bvcm266ky", "bn3ets7nr", "a1a41b649c7f10802"]}, T + 2 * MIN);
  assert.equal(find(b, "a1").state, "waiting");
  assert.deepEqual(showAt(b, "a1", T + 3 * MIN), {group: "working", kind: "waiting", tone: "green", line: "Waiting on its own tests or background work · active {last-ago}", step: false, rank: 1});
  // a background agent it launched counts even when no transcript named it
  listedRow(b, "p1");
  agentsAuto(b, spawnEv("tu9", "Review", {parent: "p1"}), T + MIN);
  agentsAuto(b, startEv("c9"), T + MIN + 1);
  agentsAuto(b, {event: "stop", agentId: "p1", inFlight: ["c9"]}, T + 2 * MIN);
  assert.equal(find(b, "p1").state, "waiting", "its child agent is still running");
  // ids it never started do not hold it
  listedRow(b, "a2");
  agentsAuto(b, {event: "stop", agentId: "a2", inFlight: ["bu33j8kzc"], own: ["not/an id", 7]}, T + 2 * MIN);
  assert.equal(find(b, "a2").state, "stopped");
});

test("show #1784: Needs a look is only for the user's own move (a card); a stop with no report, a quiet row and a failed spawn are the main session's and never land there", () => {
  const b = box();
  listedRow(b, "a1");
  const t1 = T + 5 * MIN;
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: []}, t1);
  assert.deepEqual(showAt(b, "a1", t1 + 1), {group: "working", kind: "stopped-early", tone: "grey", line: "Waiting on its report", step: false, rank: 2});
  agentsDirtyStart(b, "a1", {repo: "/w/x", name: "x", paths: [], more: false});
  agentsDirtyStop(b, "a1", [{repo: "/w/x", name: "x", paths: ["a", "b"], more: false}]);
  assert.equal(showAt(b, "a1", t1 + 2).group, "working", "leftover files are housekeeping, not his job");
  listedRow(b, "q1");
  agentsSweep(b, T + AGENT_QUIET_MS + AGENT_YOUNG_MS + 2);
  assert.deepEqual([showAt(b, "q1", T + AGENT_QUIET_MS + AGENT_YOUNG_MS + 3).group, showAt(b, "q1", T + AGENT_QUIET_MS + AGENT_YOUNG_MS + 3).tone], ["working", "grey"]);
  listedRow(b, "f1");
  agentsAuto(b, spawnEv("tuf", "Doomed"), T); agentsAuto(b, {event: "launched", toolUseId: "tuf", agentId: "f1", status: "async_launched"}, T);
  agentsAuto(b, {event: "failed", toolUseId: "tuf", error: "Model not found"}, t1);
  assert.deepEqual([showAt(b, "f1", t1 + 1).group, showAt(b, "f1", t1 + 1).tone], ["finished", "red"]);
});
