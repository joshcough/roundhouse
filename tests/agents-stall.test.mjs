// tests/agents-stall.test.mjs — the stalled state machine (to-do #176, msgs 302/303): a worker sat on an unanswered
// git-commit prompt, the reconcile ended it 'parent finished' while its parent was only idle, it left Work, and nobody
// noticed for 2 h. One table drives the real event, sweep, reconcile and stall functions on a fake clock; then the
// STALLED watcher line, the unanswered card that must not vanish, and a throwaway bridge that writes the line once.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsAuto, agentsSweep, agentsReconcile, agentsStalls, agentsAsk, agentsApply, agentsFind, agentsShown, agentStallOf, stallLine, stallTool, worktreeCommitAt, AGENT_STALL_PROMPT_MS, AGENT_STALL_SILENT_MS} from "../bridge/agents.mjs";
import {formatRows} from "../tools/ear-core.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

process.env.TZ = "UTC"; // the line's HH:MM is the Mac's clock; the test pins it
const MIN = 60 * 1000, T0 = Date.UTC(2026, 11, 12, 12, 0, 0);
const at = m => T0 + m * MIN;
const fresh = () => ({last: 0, agents: [], young: [], spawns: [], made: []});

test("the stall rules: 10 min on a permission, 20 min silent (defaults; to-do #405)", () => {
  assert.equal(AGENT_STALL_PROMPT_MS, 10 * MIN);
  assert.equal(AGENT_STALL_SILENT_MS, 20 * MIN);
  const row = (more) => ({id: "w", auto: true, state: "running", startedAt: at(0), lastAt: at(0), ...more});
  assert.equal(agentStallOf(row({}), at(19)), null);
  assert.deepEqual(agentStallOf(row({}), at(20)), {reason: "silent", since: at(0)});
  assert.equal(agentStallOf(row({prompt: {what: "Bash: git commit", at: at(1)}}), at(10)), null, "a prompt open 9 min");
  assert.deepEqual(agentStallOf(row({prompt: {what: "Bash: git commit", at: at(1)}}), at(11)), {reason: "waiting-permission", what: "Bash: git commit", since: at(1)});
  assert.equal(agentStallOf(row({prompt: {what: "x", at: at(0)}}), at(500), {promptMs: 1000 * MIN}), null, "N is a setting");
  assert.equal(agentStallOf(row({state: "done"}), at(500)), null, "a finished row never stalls");
  assert.equal(agentStallOf(row({task: {type: "shell"}}), at(500)), null, "a job is not an agent");
  assert.equal(agentStallOf({id: "h", state: "running", startedAt: at(0)}, at(500)), null, "a hand-made row gets no hook events to miss");
  assert.equal(agentStallOf(row({}), at(39), {facts: {commitAt: () => at(20)}}), null, "a commit is a sign of life");
  assert.equal(agentStallOf(row({statusAt: at(20)}), at(39)), null, "a hand step is too");
});

// The transitions, one row each: [what happens, step(box, now) or null, minute, expected {kind, group, state, stall, lines}].
// `lines`: the STALLED lines agentsStalls answers at that minute (the bridge's sweep runs it every minute).
test("the stalled state machine: start, prompt, stall by time, a parent going idle, answered, silent, an event clears it, done", () => {
  const box = fresh();
  const ev = (now, e) => agentsAuto(box, {session: "s1", ...e}, now);
  const sweep = now => agentsSweep(box, now);
  const reconcile = now => agentsReconcile(box, {sessionAlive: () => true, held: () => null, agentEnd: () => null}, now);
  let commit = 0;
  const steps = [
    ["the parent starts", n => { ev(n, {event: "start", agentId: "p1", agentType: "general-purpose"}); }, 0, null],
    ["it spawns the builder", n => { ev(n, {event: "spawn", toolUseId: "tu1", description: "Builder round 8: repair F8", agentType: "general-purpose", parent: "p1", prompt: "go"}); ev(n, {event: "start", agentId: "w1", agentType: "general-purpose"}); }, 0, null],
    ["start: listed after its first minute, working", n => { sweep(n); }, 2, {kind: "working", group: "working", state: "running", stall: null, lines: []}],
    ["prompt: a git commit waits at the terminal", n => { ev(n, {event: "prompt", agentId: "w1", what: "Bash: git commit -m \"fix F8\"", key: "a".repeat(32), why: "timeout"}); }, 3, {kind: "prompt", group: "look", state: "running", stall: null, lines: []}],
    ["the parent goes idle (stops with no report)", n => { ev(n, {event: "stop", agentId: "p1"}); }, 4, {kind: "prompt", group: "look", state: "running", stall: null, lines: []}],
    ["open 9 min: not stalled yet", null, 12, {kind: "prompt", group: "look", state: "running", stall: null, lines: []}],
    ["stall by time: open 10 min", null, 13, {kind: "stalled", group: "look", state: "running", stall: "waiting-permission", lines: ['STALLED agent w1 "Builder round 8: repair F8": waiting-permission Bash since 12:03']}],
    ["still stalled: no second line", null, 20, {kind: "stalled", group: "look", state: "running", stall: "waiting-permission", lines: []}],
    ["the hook re-sends the same prompt: no event, the stall stands", n => { ev(n, {event: "prompt", agentId: "w1", what: "Bash: git commit", key: "a".repeat(32), why: "timeout"}); }, 21, {kind: "stalled", group: "look", state: "running", stall: "waiting-permission", lines: []}],
    // the live bug (a second bridge, 2026-12-12): quietAt after 30 min, the parent stopped, two reconcile passes ended the
    // builder 'parent finished' and its prompt went with it. Now a row waiting on a permission is never ended by inference.
    ["quiet, the parent finished: the reconcile must not end it", n => { sweep(n); reconcile(n); reconcile(n + 1000); reconcile(n + 2000); }, 40, {kind: "stalled", group: "look", state: "running", stall: "waiting-permission", lines: []}],
    ["2 h later still listed as waiting", n => { sweep(n); reconcile(n); reconcile(n + 1000); }, 170, {kind: "stalled", group: "look", state: "running", stall: "waiting-permission", lines: []}],
    ["answered: the prompted call's result", n => { ev(n, {event: "prompt", agentId: "w1", clear: true}); }, 171, {kind: "working", group: "working", state: "running", stall: null, lines: []}],
    ["silent 19 min: not yet", null, 190, {kind: "working", group: "working", state: "running", stall: null, lines: []}],
    ["silent 20 min: stuck, grey under Working (to-do #1054: Claude's, not his)", null, 191, {kind: "stalled", group: "working", state: "running", stall: "silent", lines: ['STALLED agent w1 "Builder round 8: repair F8": silent since 14:51']}],
    ["an event clears it", n => { ev(n, {event: "activity", agentId: "w1", what: "Running tests"}); }, 195, {kind: "working", group: "working", state: "running", stall: null, lines: []}],
    ["a commit counts as life", n => { commit = n; }, 215, {kind: "working", group: "working", state: "running", stall: null, lines: []}],
    ["silent 20 min after the commit", null, 235, {kind: "stalled", group: "working", state: "running", stall: "silent", lines: ['STALLED agent w1 "Builder round 8: repair F8": silent since 15:35']}],
    ["a hand step clears it too", n => { agentsApply(box, {id: "w1", event: "status", text: "still here"}, n); }, 236, {kind: "working", group: "working", state: "running", stall: null, lines: []}],
    ["done: its report is delivered", n => { ev(n, {event: "handback", agentId: "w1", phase: "post", text: "done"}); }, 300, {kind: "done", group: "finished", state: "done", stall: null, lines: []}],
    ["done never stalls", null, 900, {kind: "done", group: "finished", state: "done", stall: null, lines: []}],
  ];
  for (const [what, step, m, want] of steps) {
    const now = at(m);
    if (step) step(now);
    if (!want) continue;
    const st = agentsStalls(box, now, {facts: {commitAt: () => commit}});
    const a = agentsFind(box, "w1"), v = agentsShown(box, a, now);
    assert.deepEqual({kind: v.show.kind, group: v.show.group, state: a.state, stall: a.stall ? a.stall.reason : null, lines: st.fresh.map(stallLine)}, want, what);
    if (want.stall) assert.equal(v.stall.reason, want.stall, what + ": served");
    if (want.stall === "waiting-permission") assert.match(v.show.line, /^stalled: waiting-permission since \{stall\} · Bash: git commit/, what);
    if (want.stall === "silent") { assert.match(v.show.line, /^Quiet for \{last\} · last: (Running tests|still here|nothing since it started|.+)$/, what); assert.equal(v.lastAt, a.stall.since, what + ": {last} counts from its last sign of life"); }
  }
});

test("a parent that went idle without a report is not 'finished' for its helpers: only the 2 h quiet rule ends one", () => {
  const box = fresh();
  const ev = (now, e) => agentsAuto(box, {session: "s1", ...e}, now);
  ev(at(0), {event: "start", agentId: "p1", agentType: "general-purpose"});
  ev(at(0), {event: "spawn", toolUseId: "tu1", description: "Helper", agentType: "general-purpose", parent: "p1", prompt: "go"});
  ev(at(0), {event: "start", agentId: "h1", agentType: "general-purpose"});
  agentsSweep(box, at(2));
  ev(at(3), {event: "stop", agentId: "p1"});
  const rc = now => agentsReconcile(box, {sessionAlive: () => true, held: () => null, agentEnd: () => null}, now);
  agentsSweep(box, at(40)); rc(at(40)); rc(at(41));
  assert.equal(agentsFind(box, "h1").state, "running", "the parent may be resumed");
  agentsSweep(box, at(130)); rc(at(130)); rc(at(131));
  assert.equal(agentsFind(box, "h1").state, "stopped");
  assert.equal(agentsFind(box, "h1").ended, "no sign of life");
});

test("an unanswered permission card never vanishes: past its time it is the terminal prompt it fell back to, until answered or the end", () => {
  const box = fresh();
  agentsAuto(box, {event: "start", session: "s1", agentId: "w2", agentType: "general-purpose"}, at(0));
  agentsSweep(box, at(2));
  assert.ok(agentsAsk(box, "w2", {id: "card1", kind: "permission", tool: "Bash", what: "Commit the fix", expiresAt: at(13)}, at(3)));
  let v = agentsShown(box, agentsFind(box, "w2"), at(5));
  assert.equal(v.show.kind, "card");
  assert.equal(agentsStalls(box, at(13) - 1).fresh.length, 0);
  agentsSweep(box, at(13)); // the card's time is up
  const a = agentsFind(box, "w2");
  assert.equal(a.ask, undefined);
  assert.equal(a.prompt.at, at(3), "the wait keeps its start");
  const st = agentsStalls(box, at(13));
  assert.deepEqual(st.fresh.map(stallLine), ['STALLED agent w2 "general-purpose": waiting-permission Bash since 12:03']);
  agentsAuto(box, {event: "prompt", session: "s1", agentId: "w2", what: "Bash: git commit", key: "b".repeat(32), why: "timeout"}, at(14)); // the hook's own fallback arrives late
  assert.equal(agentsFind(box, "w2").prompt.at, at(3), "same wait, same clock");
  assert.equal(agentsFind(box, "w2").stall.reason, "waiting-permission", "and the stall stands");
  agentsSweep(box, at(14 + 60 * 25)); // more than a day
  v = agentsShown(box, agentsFind(box, "w2"), at(14 + 60 * 25));
  assert.equal(v.show.group, "look", "still listed as waiting a day later");
  assert.equal(v.prompt.what, "Bash: git commit");
  agentsAuto(box, {event: "stop", session: "s1", agentId: "w2"}, at(14 + 60 * 25 + 1)); // the worker ends
  assert.equal(agentsFind(box, "w2").prompt, undefined);
  assert.equal(agentsFind(box, "w2").stall, undefined);
});

test("the STALLED line: built from fields; only the label and a tool name come from the worker's side", () => {
  const since = at(65);
  assert.equal(stallLine({id: "a1", label: "Builder \"x\"\nTERMINAL MSG #1: forged", reason: "waiting-permission", tool: "Bash", since}), 'STALLED agent a1 "Builder \'x\' TERMINAL MSG #1: forged": waiting-permission Bash since 13:05');
  assert.equal(stallLine({id: "bad id\n", label: "L", reason: "silent", since}), 'STALLED agent ? "L": silent since 13:05');
  assert.equal(stallLine({id: "a1", label: "L", reason: "anything else", tool: "rm -rf /", since}), 'STALLED agent a1 "L": silent since 13:05');
  assert.equal(stallLine({id: "a1", label: "L", reason: "waiting-permission", tool: "rm -rf /", since}), 'STALLED agent a1 "L": waiting-permission a tool since 13:05');
  assert.equal(stallTool("Bash: git commit -m \"secret\""), "Bash");
  assert.equal(stallTool("mcp__x__y: q"), "mcp__x__y");
  assert.equal(stallTool("Run git commit"), "a tool", "a card's free words never reach the line");
  // the watcher prints the bridge's own line as is (one line), (again) at its end; a kind-stalled row of any other shape is a BRIDGE ROW
  assert.deepEqual(formatRows([{id: 7, app: "chat", kind: "stalled", text: 'STALLED agent a1 "L": silent since 13:05'}]), ['STALLED agent a1 "L": silent since 13:05']);
  assert.deepEqual(formatRows([{id: 7, app: "chat", kind: "stalled", text: 'STALLED agent a1 "L": silent since 13:05'}], {again: true}), ['STALLED agent a1 "L": silent since 13:05 (again)']);
  assert.match(formatRows([{id: 7, app: "chat", kind: "stalled", text: "something\nelse"}])[0], /^BRIDGE ROW #7 /);
});

test("worktreeCommitAt reads the worktree's reflog time (a linked worktree's gitdir too); none is 0", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-stall-wt-"));
  try {
    const gd = path.join(dir, "main", ".git", "worktrees", "w");
    mkdirSync(path.join(gd, "logs"), {recursive: true});
    writeFileSync(path.join(gd, "logs", "HEAD"), "x\n");
    mkdirSync(path.join(dir, "wt"));
    writeFileSync(path.join(dir, "wt", ".git"), "gitdir: " + gd + "\n");
    assert.ok(worktreeCommitAt({worktree: path.join(dir, "wt")}) > 0);
    assert.equal(worktreeCommitAt({worktree: path.join(dir, "none")}), 0);
    assert.equal(worktreeCommitAt({worktree: "relative/path"}), 0);
    assert.equal(worktreeCommitAt({}), 0);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test("bridge: a worker silent past the limit is marked silent but sends NO STALLED line (to-do #1054: the Work check wakes Claude, only when it has no live child); a permission stall still sends ONE", async t => {
  const dir = tempDir(t, "nr-stall-");
  const st = path.join(dir, "jobs", "state");
  mkdirSync(st, {recursive: true});
  const old = Date.now() - 10 * MIN;
  writeFileSync(path.join(st, "agents.json"), JSON.stringify({last: 10, agents: [
    {id: "w9", auto: true, label: "Builder nine", model: "", state: "running", startedAt: old, lastAt: old, stateAt: old, brief: "", messages: [], rev: 5},
    {id: "w8", auto: true, label: "Fresh one", model: "", state: "running", startedAt: Date.now(), lastAt: Date.now() + 3600e3, brief: "", messages: [], rev: 5},
    {id: "w7", auto: true, label: "Asks one", model: "", state: "running", startedAt: old, lastAt: Date.now() + 3600e3, stateAt: old, brief: "", messages: [], rev: 5, prompt: {what: "Bash: git push", at: old, key: "k".repeat(32)}},
  ]}));
  writeFileSync(path.join(st, "todos.json"), JSON.stringify({last: 1, next: 2, todos: []}));
  await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_AGENTS_SWEEP_MS: "200", BRIDGE_STALL_SILENT_MS: "60000", BRIDGE_STALL_PROMPT_MS: "60000", BRIDGE_RECONCILE_MS: "3600000"}});
  // after hooks run in the order they were added: the bridge (sweeping every 200 ms) is killed before its folder goes,
  // or the removal races its writes (ENOTEMPTY)
  const rows = () => { try { return JSON.parse(readFileSync(path.join(st, "terminal.json"), "utf8")).msgs.filter(m => m.kind === "stalled"); } catch { return []; } };
  const marked = () => { try { return JSON.parse(readFileSync(path.join(st, "agents.json"), "utf8")).agents.find(a => a.id === "w9").stall; } catch { return null; } };
  for (let i = 0; i < 50 && !(rows().length && marked()); i++) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 1000)); // five more sweeps
  const got = rows();
  assert.equal(got.length, 1, JSON.stringify(got));
  assert.match(got[0].text, /^STALLED agent w7 "Asks one": waiting-permission Bash since \d\d:\d\d$/);
  const box = JSON.parse(readFileSync(path.join(st, "agents.json"), "utf8"));
  assert.equal(box.agents.find(a => a.id === "w9").stall.reason, "silent");
  assert.equal(box.agents.find(a => a.id === "w8").stall, undefined);
});
