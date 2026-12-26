// To-do #3324: a page's own listener ("live updates for artifact <link>") was on Work as a job nobody knew. The hook says
// what it is, the bridge passes the plain fact on, and nothing counts it; an ordinary monitor and a wait are untouched.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {agentsAuto, agentsCounts, agentsLoad, agentsSave, agentsShown} from "../bridge/agents.mjs";

const LIVE = "live updates for artifact https://example.com/a/1";

test("#3324 hook: a page's listener is named as one; an ordinary monitor and a wait are not", async t => {
  const sb = sandbox(), srv = await startServer(async (req, res) => sendJson(res, 200, {ok: true}));
  t.after(() => srv.close());
  await run({session_id: "s1", transcript_path: "/tmp/t.jsonl", cwd: sb.root + "/app", permission_mode: "auto", hook_event_name: "Stop", stop_hook_active: false, background_tasks: [
    {id: "s1a", type: "monitor_ws", status: "running", description: LIVE},
    {id: "m1a", type: "monitor", status: "running", description: "Wait for the build", command: "until test -f done; do sleep 5; done"},
    {id: "b1a", type: "shell", status: "running", description: "Build", command: "npm run build"}]}, hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_TASKS_BASE: path.join(sb.state, "none")}));
  const sent = srv.requests.filter(r => r.path === "/v1/agents/auto").map(r => r.json).find(b => b.event === "tasks");
  assert.deepEqual(sent.tasks.map(x => [x.id, x.type, x.listener === true]), [["s1a", "monitor", true], ["m1a", "monitor", false], ["b1a", "shell", false]]);
});

test("#3324 bridge: the fact is served and it is never counted, for a row from before the hook said so too", () => {
  const box = {last: 0, agents: [], young: [], spawns: [], made: []}, now = Date.now();
  agentsAuto(box, {event: "tasks", session: "s1", tasks: [
    {id: "s1a", type: "monitor", status: "running", label: LIVE, listener: true},
    {id: "s1b", type: "monitor", status: "running", label: LIVE},
    {id: "b1a", type: "shell", status: "running", label: "Build"}]}, now);
  const rows = [...box.agents, ...box.young].map(a => agentsShown(box, a, now + 1000));
  assert.deepEqual(rows.map(r => [r.id, r.listener === true]).sort(), [["b1a", false], ["s1a", true], ["s1b", true]]);
  box.agents.push(...box.young.splice(0)); // their first seconds over: listed
  assert.equal(agentsCounts(box, now + 1000).now.jobsOwn, 1);
});

test("#3324 bridge: whose job it is survives a restart of the bridge", t => {
  const file = path.join(tempDir(t, "rh-main-"), "agents.json"), now = Date.now();
  const row = session => ({id: "j-" + session, label: "Installing on the iPad", state: "running", startedAt: now, lastAt: now, rev: 1, messages: [], actions: [], session, task: {type: "shell"}});
  agentsSave(file, {last: 1, agents: [row("s1"), row("s2")], young: [], spawns: [], made: [], mainSession: "s1"});
  const box = agentsLoad(file);
  assert.deepEqual(box.agents.map(a => agentsShown(box, a, now).by), ["main", "session"]);
});
