// tests/agents-ticket.test.mjs — story #282 (plan docs/plans/2026-12-18-work-by-ticket.md, section 2): the facts the
// board groups the Work column by. A brief's "Story:" line becomes the row's story (never over a hand-set one), the
// brief's to-dos are served as `todos`, and a hand row that links or starts over an automatic one keeps them.
import test from "node:test";
import assert from "node:assert/strict";
import {agentsAuto, agentsApply, agentsSweep, agentsView, AGENT_YOUNG_MS} from "../bridge/agents.mjs";
import {briefStory} from "../tools/brief-steps.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";

const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const T = 10_000_000;
const listed = (b, now) => { agentsSweep(b, now); return agentsView(b).agents; };
const spawnEv = (tu, over = {}) => ({event: "spawn", session: "s1", toolUseId: tu, description: "Build it", model: "opus", agentType: "general-purpose", prompt: "brief", ...over});
const startEv = (id, over = {}) => ({event: "start", session: "s1", agentId: id, agentType: "general-purpose", toolUseId: "tu1", ...over});

test("ticket 1: briefStory reads 'Story: owner/repo#n' and 'Goal: story owner/repo#n', nothing else", () => {
  assert.equal(briefStory("Goal: x\nStory: joshcough/roundhouse#282 (all its criteria; read them)\n"), "joshcough/roundhouse#282");
  assert.equal(briefStory("Goal: story o/r#12. Build it."), "o/r#12");
  assert.equal(briefStory("- story: o/r#007\n"), "o/r#7");
  assert.equal(briefStory("Story #12 needs work: o/r#12"), null, "prose is not a story line");
  assert.equal(briefStory("Notes: Story: o/r#12"), null, "only at the start of a line");
  assert.equal(briefStory("Story: o/r#12/x"), null);
  assert.equal(briefStory("Story: o/../r#12"), null);
  assert.equal(briefStory("Story: see below"), null);
  assert.equal(briefStory(null), null);
});

test("ticket 2: a spawn's story and to-dos land on its row; served as story and todos; todoIds and storyAuto never", () => {
  const b = box();
  agentsAuto(b, spawnEv("tu1", {todos: [41, 42], story: "o/r#282"}), T);
  agentsAuto(b, startEv("a1"), T + 100);
  const v = listed(b, T + AGENT_YOUNG_MS + 200).find(x => x.id === "a1");
  assert.deepEqual([v.story, v.todos], ["o/r#282", [41, 42]]);
  assert.equal("todoIds" in v, false);
  assert.equal("storyAuto" in v, false);
  const bad = box();
  agentsAuto(bad, spawnEv("tu1", {story: "not a ref"}), T);
  agentsAuto(bad, startEv("a1"), T + 100);
  assert.equal(listed(bad, T + AGENT_YOUNG_MS + 200)[0].story, undefined, "a bad reference is dropped");
});

test("ticket 3: a hand-set story is kept over the brief's; a moved spawn drops only the brief's story", () => {
  const b = box();
  agentsApply(b, {id: "h1", event: "start", label: "Hand"}, T);
  agentsApply(b, {id: "h1", event: "link", aka: "a1"}, T + 1);
  agentsApply(b, {id: "h1", event: "update", story: "o/r#1"}, T + 2);
  agentsAuto(b, spawnEv("tu1", {story: "o/r#282"}), T + 3);
  agentsAuto(b, startEv("a1"), T + 4);
  assert.equal(b.agents.find(x => x.id === "h1").story, "o/r#1", "the hand story wins");

  const c = box();
  agentsAuto(c, spawnEv("tu1", {story: "o/r#282", todos: [5]}), T);
  agentsAuto(c, spawnEv("tu2", {description: "Other"}), T + 1);
  agentsAuto(c, startEv("a1", {toolUseId: "tu1"}), T + 2);
  const a = c.young.find(x => x.id === "a1") || c.agents.find(x => x.id === "a1");
  assert.deepEqual([a.story, a.todoIds], ["o/r#282", [5]]);
  agentsAuto(c, {event: "launched", toolUseId: "tu2", agentId: "a1", status: "async_launched"}, T + 3);
  assert.deepEqual([a.story, a.todoIds], [undefined, undefined], "the other spawn's note: its ticket goes with it");
});

test("ticket 4: --agent-link after the automatic row started keeps its to-dos", () => {
  const b = box();
  agentsAuto(b, spawnEv("tu1", {todos: [41]}), T);
  agentsAuto(b, startEv("a1"), T + 100);
  agentsApply(b, {id: "h1", event: "start", label: "Hand"}, T + 200);
  agentsApply(b, {id: "h1", event: "link", aka: "a1"}, T + 300);
  const v = listed(b, T + AGENT_YOUNG_MS + 400);
  assert.deepEqual(v.map(x => [x.id, x.todos]), [["h1", [41]]]);
});

test("ticket 5: a queued hand row started for real keeps the to-dos it held", () => {
  const b = box();
  agentsApply(b, {id: "q1", event: "upsert", state: "queued", label: "Waits"}, T);
  b.agents.find(x => x.id === "q1").todoIds = [7];
  agentsApply(b, {id: "q1", event: "start", label: "q1"}, T + 2);
  const a = b.agents.find(x => x.id === "q1");
  assert.deepEqual([a.state, a.todoIds, a.label], ["running", [7], "Waits"]);
});

test("ticket 6: the hook's spawn event carries the brief's story (a helper's too)", async t => {
  const sb = sandbox(), srv = await startServer(async (req, res) => sendJson(res, 200, {ok: true}));
  t.after(() => srv.close());
  const env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const base = over => ({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/guitar-app", permission_mode: "auto", hook_event_name: "PreToolUse", tool_name: "Agent", ...over});
  await run(base({tool_use_id: "toolu_02", tool_input: {description: "Build the cards", prompt: "Goal: to-do #41. Build it\nStory: o/r#282 (all its criteria)", subagent_type: "general-purpose"}}), env);
  await run(base({agent_id: "agent-w0", tool_use_id: "toolu_03", tool_input: {description: "Review the cards", prompt: "Review it.\nStory: o/r#282", subagent_type: "general-purpose"}}), env);
  const spawns = srv.requests.filter(q => q.path === "/v1/agents/auto" && q.json && q.json.event === "spawn").map(q => q.json);
  assert.deepEqual(spawns.map(x => [x.story || null, x.todos || null]), [["o/r#282", [41]], ["o/r#282", null]]);
});

test("ticket 7 (review): a story cleared by hand stays cleared; a touched row that moves notes drops the brief's story", () => {
  const b = box();
  agentsAuto(b, spawnEv("tu1", {story: "o/r#282"}), T);
  agentsAuto(b, startEv("a1"), T + 1);
  const a = b.young.find(x => x.id === "a1") || b.agents.find(x => x.id === "a1");
  agentsApply(b, {id: "a1", event: "update", story: "none"}, T + 2);
  assert.equal(a.story, undefined);
  agentsAuto(b, {event: "launched", toolUseId: "tu1", agentId: "a1", status: "async_launched"}, T + 3);
  assert.equal(a.story, undefined, "the spawn does not bring it back");

  const c = box();
  agentsAuto(c, spawnEv("tu1", {story: "o/r#1"}), T);
  agentsAuto(c, spawnEv("tu2", {description: "Other", story: "o/r#2"}), T + 1);
  agentsAuto(c, startEv("a1", {toolUseId: "tu1"}), T + 2);
  const r = c.young.find(x => x.id === "a1") || c.agents.find(x => x.id === "a1");
  r.touched = true;
  agentsAuto(c, {event: "launched", toolUseId: "tu2", agentId: "a1", status: "async_launched"}, T + 3);
  assert.equal(r.story, "o/r#2");
});
