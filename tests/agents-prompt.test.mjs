// tests/agents-prompt.test.mjs — a background worker waiting on the terminal's permission prompt (no card could be
// posted): its row is flagged under Needs a look, one chat note per prompt (once it has waited), cleared by the worker's
// own next event, the command masked. bridge/agents.mjs (pure), tools/bridge-hook.mjs against a fake bridge, and both
// against a real bridge.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync, utimesSync, writeFileSync, readFileSync} from "node:fs";
import path from "node:path";
import {agentsAuto, agentsSweep, agentsView, agentShow, agentsPromptNotes, AGENT_LOOK_MS, AGENT_PROMPT_NOTE_MS} from "../bridge/agents.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv, fixture} from "./helpers/hook-runner.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const T = 10_000_000, DOT = "·";
const box = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const find = (b, id) => [...b.agents, ...b.young].find(a => a.id === id);
const started = () => { const b = box(); agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tu1", description: "Fix scroll", agentType: "general-purpose", prompt: "p"}, T); agentsAuto(b, {event: "start", session: "s1", agentId: "a1", agentType: "general-purpose", app: "chat"}, T + 1); return b; };
const K1 = "1".repeat(32), K2 = "2".repeat(32), K3 = "3".repeat(32);
const prompt = (over = {}) => ({event: "prompt", agentId: "a1", what: "Bash: touch probe-made.txt", key: K1, ...over});

test("prompt 1: flags the row under Needs a look (kind prompt, orange), listed at once though young; served without its key", () => {
  const b = started();
  assert.equal(agentsAuto(b, prompt(), T + 5000).changed, true);
  const v = agentsView(b, 0, T + 5000).agents;
  assert.deepEqual(v.map(x => x.id), ["a1"], "listed inside its first 60 s");
  assert.deepEqual(v[0].show, {group: "look", kind: "prompt", tone: "orange", line: `Waiting on a permission prompt at the terminal: Bash: touch probe-made.txt ${DOT} asked {last-ago}`, step: false});
  assert.deepEqual(v[0].prompt, {what: "Bash: touch probe-made.txt", at: T + 5000});
});

test("prompt 2: one note per prompt, once it has waited 30 s: the same key again gives none; a new key gives one; one answered at once gives none", () => {
  const b = started(), W = AGENT_PROMPT_NOTE_MS;
  agentsAuto(b, prompt(), T + 10);
  assert.deepEqual(agentsPromptNotes(b, T + 10 + W - 1), [], "not yet");
  assert.equal(agentsAuto(b, prompt(), T + 20).changed, false, "the same prompt re-sent");
  assert.equal(find(b, "a1").prompt.at, T + 10, "its time is the first one");
  assert.deepEqual(agentsPromptNotes(b, T + 10 + W), [{id: "a1", label: "Fix scroll", app: "chat", what: "Bash: touch probe-made.txt"}]);
  assert.deepEqual(agentsPromptNotes(b, T + 10 + 5 * W), [], "one note");
  agentsAuto(b, prompt(), T + 3 * W);
  assert.deepEqual(agentsPromptNotes(b, T + 5 * W), [], "the same prompt re-sent later: still one note");
  agentsAuto(b, prompt({key: K2, what: "Bash: rm x"}), T + 6 * W);
  assert.deepEqual(agentsPromptNotes(b, T + 7 * W).map(n => n.what), ["Bash: rm x"], "another prompt");
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Run a shell command", promptOff: "a1"}, T + 8 * W);
  agentsAuto(b, prompt({key: K2, what: "Bash: rm x"}), T + 9 * W);
  assert.equal(agentsPromptNotes(b, T + 11 * W).length, 1, "asked again after it went on");
  agentsAuto(b, prompt({key: K3}), T + 12 * W);
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Read a", promptOff: "a1"}, T + 12 * W + 1000);
  assert.deepEqual(agentsPromptNotes(b, T + 20 * W), [], "answered at the terminal at once: no note");
});

test("prompt 3: cleared by the hook's promptOff on any event, its start, stop or hand-back, clear: true; not by the main session's message, its launch, or a sibling call's step alone", () => {
  const cases = [
    {event: "activity", agentId: "a1", what: "Read a.txt", promptOff: "a1"},
    {event: "handback", agentId: "a1", phase: "post", text: "done"},
    {event: "stop", agentId: "a1", inFlight: []},
    {event: "spawn", session: "s1", toolUseId: "tu9", description: "helper", agentType: "general-purpose", prompt: "p", parent: "a1", promptOff: "a1"},
    {event: "prompt", agentId: "a1", clear: true},
    {event: "task", session: "s1", taskId: "bash_1", type: "shell", label: "x", agentId: "a1", promptOff: "a1"},
  ];
  for (const ev of cases) {
    const b = started();
    agentsAuto(b, prompt(), T + 10);
    const rev = find(b, "a1").rev;
    assert.equal(agentsAuto(b, ev, T + 20).changed, true, ev.event);
    const a = find(b, "a1");
    assert.equal(a.prompt, undefined, ev.event);
    assert.ok(a.rev > rev, ev.event + ": the panel sees it");
    assert.notEqual(agentShow(a, T + 20).kind, "prompt", ev.event);
  }
  const b = started(); agentsAuto(b, prompt(), T + 10);
  agentsAuto(b, {event: "activity", agentId: "a1", what: "Started", promptOff: "a1"}, T + 20); // the same step as the row's last: activity itself changes nothing
  assert.equal(find(b, "a1").prompt, undefined, "cleared even when the event is otherwise a no-op");
  const c = started(); agentsAuto(c, prompt(), T + 10);
  agentsAuto(c, {event: "message", agentId: "a1", from: "main", text: "how is it going"}, T + 20);
  agentsAuto(c, {event: "launched", agentId: "a1", toolUseId: "tu1", status: "async_launched"}, T + 30);
  agentsAuto(c, {event: "activity", agentId: "a1", what: "Read b"}, T + 40);
  agentsAuto(c, {event: "message", agentId: "a1", from: "agent", text: "hi"}, T + 50);
  assert.ok(find(c, "a1").prompt, "the main session's message and its launch name it, and a sibling call's step or message without the hook's promptOff is not its next step");
});

test("prompt 4: the command is masked again on the bridge and cut to 200 characters; an unknown agent or a finished row is not flagged; an unanswered one stays until answered or the end (to-do #176)", () => {
  const b = started();
  agentsAuto(b, prompt({what: "Bash: curl -H 'Authorization: Bearer abcdef123456' https://x.test/?token=sekrit " + "y".repeat(400)}), T + 10);
  const w = find(b, "a1").prompt.what;
  assert.ok(!/abcdef123456|sekrit/.test(w), w);
  assert.ok(w.includes("•••"), w);
  assert.ok([...w].length <= 200, String([...w].length));
  assert.deepEqual(agentsAuto(b, prompt({agentId: "nobody"}), T + 20), {changed: false});
  agentsAuto(b, {event: "stop", agentId: "a1", inFlight: []}, T + 30);
  assert.equal(agentsAuto(b, prompt({key: K3}), T + 40).changed, false, "a stopped row is not flagged");
  assert.equal(agentsView(b, 0, T + 40).agents.find(x => x.id === "a1").prompt, undefined);
  const c = started(); agentsAuto(c, prompt(), T + 10); agentsSweep(c, T + 70_000);
  assert.ok(find(c, "a1").prompt, "kept while it waits");
  agentsSweep(c, T + 10 + AGENT_LOOK_MS);
  assert.ok(find(c, "a1").prompt, "a day later it still waits: never just vanishes");
  agentsAuto(c, {event: "stop", agentId: "a1", inFlight: []}, T + 20 + AGENT_LOOK_MS);
  assert.equal(find(c, "a1").prompt, undefined, "the worker's end clears it");
});

test("prompt 5: a live card still wins over the prompt line", () => {
  const b = started(); agentsAuto(b, prompt(), T + 10);
  const a = find(b, "a1"); a.ask = {id: "c1", kind: "permission", what: "Run a shell command", expiresAt: T + 600_000};
  assert.equal(agentShow(a, T + 20).kind, "card");
});

// ---- the hook
async function fakeBridge(t, ai = "sess-ai-1", decidable = false) {
  const srv = await startServer(async (req, res, rec) => {
    if (rec.path === "/v1/grants") return sendJson(res, 200, {granted: false});
    if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: ai});
    if (rec.path === "/v1/asks" && req.method === "POST") return sendJson(res, 200, {id: rec.json.id, decidable});
    sendJson(res, 200, {ok: true});
  });
  t.after(() => srv.close());
  return srv;
}
const autos = srv => srv.requests.filter(r => r.path === "/v1/agents/auto").map(r => { const {pid, pidSession, ...b} = r.json; return b; });
const offs = srv => autos(srv).filter(b => b.promptOff || b.clear);

test("hook prompt 1 (real capture): a background worker's PermissionRequest in a session that is not the AI posts the prompt event; the prompted call's result or a later call ends it, a sibling's does not", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const ev = fixture("agent-permission-request", sb), me = ev.agent_id, stamp = path.join(sb.state, "agent-prompt", me);
  const r = await run(ev, env);
  assert.deepEqual([r.code, r.out], [0, ""]);
  const got = autos(srv);
  assert.equal(got.length, 1);
  assert.deepEqual({...got[0], key: typeof got[0].key}, {event: "prompt", agentId: me, what: "Bash: touch probe-made.txt", key: "string", why: "not-ai"});
  assert.match(got[0].key, /^[0-9a-f]{32}$/);
  assert.equal(readFileSync(stamp, "utf8"), got[0].key, "the stamp holds the prompted call's key");
  srv.requests.length = 0;
  const post = {session_id: ev.session_id, cwd: ev.cwd, agent_id: me, agent_type: "general-purpose", hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: ev.tool_input, tool_response: {stdout: ""}};
  await run({...post, tool_name: "Read", tool_input: {file_path: "/x"}}, env);
  // "started with the prompt" is a PreToolUse inside 2 s of the stamp. The hook reads the clock itself, after a node
  // start that takes over 2 s at a load of 250 (to-do #702: a stamp made fresh here was still too old by then), so the
  // stamp is dated a minute ahead: inside the window however late the hook looks (the old-stamp case is checked below).
  const ahead = new Date(Date.now() + 60000);
  utimesSync(stamp, ahead, ahead);
  await run({...post, hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {file_path: "/y"}}, env);
  assert.deepEqual(offs(srv), [], "a sibling call's result, or a call started with the prompt, does not end it");
  await run(post, env);
  assert.deepEqual(offs(srv), [{event: "prompt", agentId: me, clear: true}], "the prompted call's own result does");
  assert.equal(existsSync(stamp), false);
  srv.requests.length = 0;
  await run(post, env);
  assert.deepEqual(autos(srv), [], "only once");
  await run(ev, env); utimesSync(stamp, new Date(Date.now() - 5000), new Date(Date.now() - 5000)); srv.requests.length = 0;
  await run({...post, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls", description: "List"}}, env);
  assert.deepEqual(autos(srv), [{event: "activity", agentId: me, what: "List", promptOff: me}], "a later call's start ends it, riding on its own event");
});

test("hook prompt 2: the AI's worker with no decision path (decidable false) is flagged; a decidable card, the main session's prompt, a question and auto-agents.off are not", async t => {
  const sb = sandbox();
  const ev = fixture("agent-permission-request", sb, {session_id: "sess-ai-1", tool_input: {command: "GH_TOKEN=ghp_abcdefghijklmnop1234 gh api /x", description: "Call the API"}});
  const srv = await fakeBridge(t);
  await run(ev, hookEnv(sb, {BRIDGE_URL: srv.url}));
  const got = autos(srv);
  assert.equal(got.length, 1);
  assert.equal(got[0].what, "Bash: GH_TOKEN=••• gh api /x", "masked in the hook too");
  assert.ok(srv.requests.some(r => r.path === "/v1/asks"), "the card was tried first");

  const dec = await fakeBridge(t, "sess-ai-1", true), sb2 = sandbox();
  await run({...fixture("agent-permission-request", sb2), session_id: "sess-ai-1"}, hookEnv(sb2, {BRIDGE_URL: dec.url, NR_ASK_DEADLINE_MS: "600", NR_ASK_WAIT: "0", NR_ASK_RETRY_MS: "50"}));
  assert.deepEqual(autos(dec), [], "a card is up: its own row line says so");

  const srv3 = await fakeBridge(t), sb3 = sandbox(), env3 = hookEnv(sb3, {BRIDGE_URL: srv3.url});
  const main = fixture("agent-permission-request", sb3); delete main.agent_id; delete main.agent_type;
  await run(main, env3);
  await run(fixture("agent-permission-request", sb3, {tool_name: "AskUserQuestion", tool_input: {questions: []}}), env3);
  writeFileSync(path.join(sb3.state, "auto-agents.off"), "");
  await run(fixture("agent-permission-request", sb3), env3);
  assert.deepEqual(autos(srv3), []);
});

test("hook prompt 3: the row line names the tool and, for a shell call, its masked command; never another tool's raw input", async t => {
  const sb = sandbox(), srv = await fakeBridge(t), env = hookEnv(sb, {BRIDGE_URL: srv.url});
  for (const [tool, input] of [["Write", {file_path: "/a/b.txt", content: "secret body"}], ["WebFetch", {url: "https://example.test/p?token=abc", prompt: "x"}], ["mcp__slack__send", {channel: "c", text: "a private message"}]]) await run(fixture("agent-permission-request", sb, {tool_name: tool, tool_input: input}), env);
  assert.deepEqual(autos(srv).map(b => b.what), ["Write: /a/b.txt", "WebFetch: example.test", "mcp__slack__send"]);
});

// ---- end to end on a real bridge (no decision path: the card is undecidable, so the prompt goes to the terminal)
const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
function startBridge(t) {
  const jobs = tempDir(t, "nr-prompt-"), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_WHOIS: "", BRIDGE_PROMPT_NOTE_MS: "300", BRIDGE_AGENTS_SWEEP_MS: "200"}});
    let out = "";
    stopFirst(t, child);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({base: "http://127.0.0.1:" + port}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
const getJ = async (base, p) => (await fetch(base + p)).json();
const sleep = ms => new Promise(r => setTimeout(r, ms));

test("bridge prompt (real bridge + real hook): flagged under Needs a look, exactly one chat note (auto, never a terminal row) for a re-sent prompt, cleared by the prompted call's result", async t => {
  const B = await startBridge(t), sb = sandbox(), env = hookEnv(sb, {BRIDGE_URL: B.base});
  const ev = fixture("agent-permission-request", sb, {tool_input: {command: "curl -H 'Authorization: Bearer s3cr3tvalue99' https://api.test/x", description: "Fetch"}});
  const base = {session_id: ev.session_id, cwd: ev.cwd, transcript_path: "/tmp/t.jsonl"};
  await run({...base, hook_event_name: "SubagentStart", agent_id: ev.agent_id, agent_type: "general-purpose"}, env);
  await run(ev, env);
  const row = (await getJ(B.base, "/v1/agents")).agents.find(a => a.id === ev.agent_id);
  assert.ok(row, "listed at once");
  assert.deepEqual([row.show.group, row.show.kind, row.show.tone], ["look", "prompt", "orange"]);
  assert.ok(row.show.line.startsWith("Waiting on a permission prompt at the terminal: Bash: curl -H "), row.show.line);
  assert.ok(!row.show.line.includes("s3cr3tvalue99"), row.show.line);
  const promptNotes = async () => ((await getJ(B.base, "/v1/inbox?app=guitar&since=0")).notes || []).filter(n => /permission prompt/.test(n.text));
  for (let i = 0; i < 100 && !(await promptNotes()).length; i++) await sleep(100); // the sweep posts the note once the prompt has waited (300 ms here)
  await run(ev, env); // the same prompt re-sent after its note: still one
  await sleep(800); // a few sweeps
  const mine = await promptNotes(), notes = mine;
  assert.equal(mine.length, 1, JSON.stringify(notes));
  assert.ok(mine[0].text.startsWith('Worker "general-purpose" is waiting on a permission prompt at the terminal: Bash: curl'), mine[0].text);
  assert.ok(!mine[0].text.includes("s3cr3tvalue99"));
  assert.equal(mine[0].from, "bridge");
  assert.equal(mine[0].auto, true, "auto: kept out of the AI's input and pushes");
  const term = await getJ(B.base, "/v1/terminal?since=0&app=guitar,chat");
  assert.deepEqual((term.msgs || []).filter(m => /permission prompt/.test(m.text || "")), [], "never a terminal row");
  await run({...base, hook_event_name: "PostToolUse", agent_id: ev.agent_id, tool_name: "Bash", tool_input: ev.tool_input, tool_response: {stdout: "ok"}}, env);
  const after = (await getJ(B.base, "/v1/agents")).agents.find(a => a.id === ev.agent_id);
  assert.notEqual(after.show.kind, "prompt");
  assert.equal(after.prompt, undefined);
});
