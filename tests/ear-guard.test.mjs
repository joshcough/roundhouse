// tests/ear-guard.test.mjs — story #362: the ear guard (tools/ear-guard.mjs rules, `bridge-hook.mjs --ear-guard` loop).
// The registered session's watcher dies (a VPN drop ended its turn on an API error, a kill, a turn that ended without
// it): after 2 minutes (shortened here) the guard, a background asyncRewake hook, exits 2 with the restart, which wakes
// the idle session; the bridge records the wake and the board says so, then says the watcher was restarted
// automatically once it polls again. A real bridge on a free high port; the hook run as Claude Code runs the entry.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {writeFileSync, readFileSync, unlinkSync} from "node:fs";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {sandbox, hookEnv, liveFree, HOOK} from "./helpers/hook-runner.mjs";
import {EAR_GUARD, freshState, stateFor, settle, look, idleOf, backoffOf, decide, woke, wakeText, EAR_GUARD_MARK} from "../tools/ear-guard.mjs";
import {hookBlock, EAR_GUARD_TIMEOUT} from "../tools/hook-entries.mjs";
import {lastTurn} from "../tools/reply-guard.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const MIN = 60000, T0 = Date.UTC(2026, 11, 20, 12);

test("ear guard rules: dead 2 min and idle wakes; busy, freshly dead or backing off waits; 3 woken turns that ran give up; API failures only back off", () => {
  const st = freshState("s1");
  assert.equal(decide({st, now: T0, deadSince: T0 - 1.5 * MIN, idle: true}), "wait", "dead 90 s: not yet");
  assert.equal(decide({st, now: T0, deadSince: T0 - 2 * MIN, idle: false}), "wait", "mid-turn: never (the tool-call reminder covers it)");
  assert.equal(decide({st, now: T0, deadSince: T0 - 2 * MIN, idle: true}), "wake", "AC1: dead 2 min, idle");
  let s = woke(st, T0);
  assert.equal(s.pending, true); assert.equal(s.wakes, 1);
  // the woken turn failed on the API (StopFailure started the next guard): a fail, backs off, never gives up
  s = settle(s, "StopFailure");
  assert.deepEqual([s.pending, s.tries, s.fails], [false, 0, 1]);
  assert.equal(backoffOf(s), 2 * MIN);
  assert.equal(decide({st: s, now: T0 + MIN, deadSince: T0 - 10 * MIN, idle: true}), "wait", "backing off");
  assert.equal(decide({st: s, now: T0 + 2 * MIN, deadSince: T0 - 10 * MIN, idle: true}), "wake");
  for (let i = 0; i < 10; i++) s = settle(woke(s, T0), "StopFailure");
  assert.equal(backoffOf(s), EAR_GUARD.backoffCapMs, "a long VPN outage: every 30 min at most");
  assert.notEqual(decide({st: {...s, at: 0}, now: T0, deadSince: T0 - 10 * MIN, idle: true}), "giveup", "fails never give up");
  // woken turns that ran (Stop) and still did not restart it: 3, then give up
  let r = freshState("s1");
  const ran = settle(woke(r, T0), "Stop");
  assert.deepEqual([ran.pending, ran.check, ran.tries], [false, true, 0], "a Stop after a wake: the next look decides");
  assert.deepEqual([look(ran, true).check, look(ran, true).tries], [false, 0], "the woken turn restarted it: no try");
  for (let i = 0; i < 3; i++) r = look(settle(woke(r, T0), "Stop"), false);
  assert.equal(r.tries, 3);
  assert.equal(decide({st: r, now: T0 + 99 * MIN, deadSince: T0 - 10 * MIN, idle: true}), "giveup");
  assert.equal(decide({st: {...r, gaveUp: true}, now: T0 + 99 * MIN, deadSince: T0 - 10 * MIN, idle: true}), "wait", "gave up: silent");
  // a day's cap: wait for the next day, never give up on it
  const capped = {...freshState("s1"), day: woke(freshState("s1"), T0).day, dayWakes: EAR_GUARD.dayMax};
  assert.equal(decide({st: capped, now: T0, deadSince: T0 - 10 * MIN, idle: true}), "wait");
  assert.equal(decide({st: capped, now: T0 + 24 * 60 * MIN, deadSince: T0 - 10 * MIN, idle: true}), "wake");
  // idle: the main thread's last hook ended a turn, or nothing for 10 min
  assert.equal(idleOf({event: "Stop", at: T0}, T0), true);
  assert.equal(idleOf({event: "StopFailure", at: T0}, T0), true);
  assert.equal(idleOf({event: "PostToolUse", at: T0 - MIN}, T0), false);
  assert.equal(idleOf({event: "PostToolUse", at: T0 - 11 * MIN}, T0), true);
  assert.equal(idleOf(null, T0), true);
  assert.equal(idleOf({event: "Stop", at: T0 - 2 * MIN}, T0, EAR_GUARD, T0 - MIN), false, "the ear just handed rows over: a turn has begun");
  assert.equal(idleOf({event: "Stop", at: T0 - 2 * MIN}, T0, EAR_GUARD, T0 - 3 * MIN), true);
  // another session's state is not ours
  assert.deepEqual(stateFor({session: "other", tries: 3}, "s1"), freshState("s1"));
  const w = wakeText({deadFor: 3 * MIN, attempt: 1, max: 3, restart: "Restart it now."});
  assert.ok(w.startsWith(EAR_GUARD_MARK + " (try 1 of 3): your watcher has not run for 3 min"), w);
});

test("ear guard entries: Stop and StopFailure each get a background asyncRewake entry (24 h), beside the hook's own; StopFailure also beats", () => {
  for (const profile of ["home", "generic"]) {
    const b = hookBlock(profile, "/x/bridge-hook.mjs").hooks;
    for (const ev of ["Stop", "StopFailure"]) {
      const g = b[ev].flatMap(x => x.hooks).find(h => /--ear-guard$/.test(h.command));
      assert.deepEqual(g, {type: "command", command: 'node "/x/bridge-hook.mjs" --ear-guard', async: true, asyncRewake: true, timeout: EAR_GUARD_TIMEOUT}, profile + " " + ev);
      assert.ok(b[ev].flatMap(x => x.hooks).some(h => h.command === 'node "/x/bridge-hook.mjs"' && !h.async && h.timeout === 5), "the ordinary entry too");
    }
  }
});

test("reply guard: a turn the ear guard woke that only restarts the watcher stays silent, like WATCH RENEW", () => {
  const wake = "<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command \"Stop\": " + wakeText({deadFor: 3 * MIN, attempt: 1, max: 3, restart: "Restart it now."}) + "\n</system-reminder>";
  const entries = [
    {type: "user", uuid: "u1", message: {role: "user", content: wake}},
    {type: "assistant", message: {role: "assistant", content: [{type: "tool_use", id: "t1", name: "Bash", input: {command: "zsh ~/roundhouse/tools/term-watch.sh", run_in_background: true}}]}},
    {type: "user", message: {role: "user", content: [{type: "tool_result", tool_use_id: "t1", content: "Command running in background"}]}},
    {type: "assistant", message: {role: "assistant", content: [{type: "text", text: "Watcher restarted."}]}},
  ];
  const t = lastTurn(entries);
  assert.equal(t.key, "u1"); assert.equal(t.renewOnly, true);
});

// ---- the loop, against a real bridge
async function bridge(t) {
  const dir = tempDir(t, "nr-ear-guard-");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_WATCH_ALIVE_MS: "3000", BRIDGE_NOT_LISTENING_MS: "700"}});
  const B = "http://127.0.0.1:" + port;
  return {B, get: p => fetch(B + p).then(r => r.json()), post: (p, o) => fetch(B + p, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(o)}).then(r => r.json())};
}
// the hook as Claude Code runs the guard entry: `node bridge-hook.mjs --ear-guard`, the Stop (or StopFailure) input on stdin
function guard(sb, B, ev, env = {}) {
  const c = spawn(process.execPath, [HOOK, "--ear-guard"], {env: {...liveFree(), ...hookEnv(sb, {BRIDGE_URL: B, NR_EAR_GUARD_DEAD_MS: "3000", NR_EAR_GUARD_POLL_MS: "150", ...env})}, stdio: ["pipe", "pipe", "pipe"]});
  let out = "", err = "";
  c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
  const done = new Promise(r => c.on("close", code => r({code, out, err})));
  c.stdin.end(JSON.stringify({hook_event_name: "Stop", session_id: "sess-eg-1", cwd: path.join(sb.root, "guitar-app"), background_tasks: [], ...ev}));
  return {c, done};
}
const killed = g => { try { g.c.kill("SIGKILL"); } catch {} };

test("ear guard (AC1, AC3): quiet while the watcher polls; dead 2 min (shortened) with the session idle, it wakes the session (exit 2, the restart named); the board says so, then says it was restarted automatically", async t => {
  const b = await bridge(t), sb = sandbox();
  await b.post("/v1/ai-session", {session: "sess-eg-1", terminal: "tab-1", pid: process.pid});
  const g = guard(sb, b.B, {});
  t.after(() => killed(g));
  // a live ear: the guard stays quiet well past the dead window
  const until = Date.now() + 5000;
  while (Date.now() < until) { await b.get("/v1/terminal?since=0&app=chat&ear=1"); await sleep(300); }
  assert.equal(g.c.exitCode, null, "still waiting while the watcher runs");
  // the watcher stops (no more polls): after the window the guard wakes the session
  const r = await g.done;
  assert.equal(r.code, 2, r.err);
  assert.equal(r.out, "", "nothing on stdout");
  assert.match(r.err, /^EAR GUARD WAKE \(try 1 of 3\): your watcher has not run for \d+ min/);
  assert.match(r.err, /term-watch\.sh/, "names the exact restart");
  assert.match(r.err, /end the turn with no text/);
  const st = JSON.parse(readFileSync(path.join(sb.state, "ear-guard.json"), "utf8"));
  assert.equal(st.pending, true); assert.equal(st.wakes, 1);
  // AC3: the board's watcher notice carries the wake
  let s = await b.get("/v1/status");
  const nl = s.notices.find(n => n.id === "not-listening");
  assert.ok(nl, JSON.stringify(s.notices));
  assert.match(nl.text, /Roundhouse woke Claude at \d{1,2}:\d{2} [AP]M to restart it \(try 1 of 3\)\.$/);
  assert.equal(s.watcher.rewake.attempt, 1);
  // the woken session restarts its watcher: the board says it restarted by itself
  await b.get("/v1/terminal?since=0&app=chat&ear=1");
  s = await b.get("/v1/status");
  assert.equal(s.notices.some(n => n.id === "not-listening"), false);
  const back = s.notices.find(n => n.id === "watcher-restarted");
  assert.ok(back, JSON.stringify(s.notices));
  assert.equal(back.level, "info");
  assert.match(back.text, /^Claude's watcher stopped at \d{1,2}:\d{2} [AP]M and was restarted automatically at \d{1,2}:\d{2} [AP]M\.$/);
  assert.equal(s.watcher.restarted.attempt, 1);
});

test("ear guard: another session's turn end, a worker's, or ear.off never wakes; a newer guard replaces the older one", async t => {
  const b = await bridge(t), sb = sandbox();
  await b.post("/v1/ai-session", {session: "sess-eg-1", terminal: "tab-1", pid: process.pid});
  const other = guard(sb, b.B, {session_id: "sess-other"});
  assert.equal((await other.done).code, 0, "not the registered AI: exits at once");
  const worker = guard(sb, b.B, {agent_id: "agent-1"});
  assert.equal((await worker.done).code, 0, "a worker's stop: exits at once");
  // ear.off: he is at the terminal on purpose; the guard waits and never wakes
  writeFileSync(path.join(sb.state, "ear.off"), "");
  const first = guard(sb, b.B, {});
  t.after(() => killed(first));
  await sleep(4500);
  assert.equal(first.c.exitCode, null, "ear.off: no wake");
  // a newer guard (the next turn's end) takes over: the older one goes quietly
  const second = guard(sb, b.B, {});
  t.after(() => killed(second));
  const r1 = await first.done;
  assert.notEqual(r1.code, 2, "the old one never wakes: " + r1.err);
  assert.equal(r1.err, "");
  assert.equal(readFileSync(path.join(sb.state, "ear-guard.lock"), "utf8").split(" ")[0], String(second.c.pid));
  // ear.off goes: the newer guard wakes
  unlinkSync(path.join(sb.state, "ear.off"));
  const r2 = await second.done;
  assert.equal(r2.code, 2, r2.err);
});

test("ear guard: a woken turn that failed on the API (StopFailure) is no try; 3 woken turns that ran give up, and the board says to restart it at the Mac", async t => {
  const b = await bridge(t), sb = sandbox();
  await b.post("/v1/ai-session", {session: "sess-eg-1", terminal: "tab-1", pid: process.pid});
  writeFileSync(path.join(sb.state, "ear-guard.json"), JSON.stringify({...freshState("sess-eg-1"), pending: true, at: Date.now() - 10 * MIN, wakes: 1}));
  const g1 = guard(sb, b.B, {hook_event_name: "StopFailure"}, {NR_EAR_GUARD_BACKOFF_MS: "300"});
  t.after(() => killed(g1));
  const r1 = await g1.done;
  assert.equal(r1.code, 2, r1.err);
  assert.match(r1.err, /^EAR GUARD WAKE \(try 1 of 3\)/, "the failed wake was not a try");
  const st = JSON.parse(readFileSync(path.join(sb.state, "ear-guard.json"), "utf8"));
  assert.equal(st.fails, 1); assert.equal(st.tries, 0);
  // three woken turns ran and none restarted it: the next guard gives up, once, and says so on the board
  writeFileSync(path.join(sb.state, "ear-guard.json"), JSON.stringify({...freshState("sess-eg-1"), tries: 2, pending: true, at: Date.now() - 10 * MIN, wakes: 2}));
  const g2 = guard(sb, b.B, {hook_event_name: "Stop"});
  t.after(() => killed(g2));
  const r2 = await g2.done;
  assert.equal(r2.code, 0, r2.err); assert.equal(r2.err, "");
  assert.equal(JSON.parse(readFileSync(path.join(sb.state, "ear-guard.json"), "utf8")).gaveUp, true);
  const nl = (await b.get("/v1/status")).notices.find(n => n.id === "not-listening");
  assert.match(nl.text, /Roundhouse woke Claude 3 times and it did not restart: start it again at the Mac\.$/);
});
