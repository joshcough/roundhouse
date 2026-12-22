// tests/agent-self-chain.test.mjs — to-do #819: a worker's `--agent-step --self <n>` counts wherever it stands in its
// Bash command. Workers reported that it only counted as the first call of a command. What the hook really missed:
//   - every tick but the first of a command (`tick 1 && ... && tick 2`): one note, so the second request was refused
//   - any tick after a heredoc (`git commit -m "$(cat <<'EOF' ...)" && tick 3`) or a `<<<`: the command was not read
//     past the first `<<`
//   - a tick at the end of a command that ran longer than 2 minutes (a whole test run, then the tick): the note was gone
// After `cd x &&`, `;`, a pipe, or through `B() {...}; B --agent-step --self 2` the hook did see it; those stay covered.
// A call the hook cannot read (the number from a variable) is refused by the CLI with exit 1, never dropped quietly.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import path from "node:path";
import {agentsApply, agentsAuto, agentsSelf, AGENT_HOOK_TICK_MS} from "../bridge/agents.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, stopProc, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const CLI = "/a/roundhouse/tools/bridge.mjs"; // only named in the commands the hook reads
const T = n => `node ${CLI} --agent-step --self ${n}`;
const S = "sess-1", T0 = 1_700_000_000_000;

// [what, the Bash command, the ticks the hook must find: "2" a tick of step 2, "2u" its undo, "1p" a tick by path]
const SHAPES = [
  ["alone", T(2), ["2"]],
  ["after cd &&", `cd /x/y && ${T(2)}`, ["2"]],
  ["after ;", `echo hi; ${T(2)}`, ["2"]],
  ["after a pipe", `echo hi | ${T(2)}`, ["2"]],
  ["after another bridge call and a pipe", `node ${CLI} --todo-list | grep x; ${T(2)} 2>&1 | tail -3`, ["2"]],
  ["through a shell function", `B() { node ${CLI} "$@"; }; B --agent-step --self 2`, ["2"]],
  ["in a subshell", `(cd /x && ${T(2)})`, ["2"]],
  ["on a later line", `npm test 2>&1 | tail -5\n${T(2)}`, ["2"]],
  ["two ticks", `${T(1)}; ${T(2)}`, ["1", "2"]],
  ["three ticks", `${T(1)} && make && ${T(2)} && ${T(3)}`, ["1", "2", "3"]],
  ["a tick, its undo, the flag last", `${T(2)} --undo; node ${CLI} --agent-step 3 --self`, ["2u", "3"]],
  ["a tick by path, then --self", `node ${CLI} --agent-step /w/one 1; ${T(2)}`, ["1p", "2"]],
  ["after a heredoc in a commit", `git commit -m "$(cat <<'EOF'\nFix it\n\nmore\nEOF\n)" && ${T(2)}`, ["2"]],
  ["after a heredoc that writes a file", `cat > /tmp/f <<EOF\nhello\nEOF\n${T(2)}`, ["2"]],
  ["after two heredocs", `cat > /tmp/f <<-'A'\n\tone\n\tA\ncat > /tmp/g <<"B"\ntwo\nB\n${T(1)}; ${T(2)}`, ["1", "2"]],
  ["after a here-string", `grep x <<< "y"; ${T(2)}`, ["2"]],
  // never a tick: a heredoc's text is data (to-do #439), and a number the hook cannot read is left to the CLI's refusal
  ["inside a heredoc", `cat > /tmp/t.mjs <<'EOF'\n${T(2)}\nEOF\necho done`, []],
  ["inside a heredoc that never ends", `cat <<EOF\n${T(2)}`, []],
  ["inside a heredoc, with a real one after", `cat > /tmp/t.mjs <<'EOF'\n${T(1)}\nEOF\n${T(3)}`, ["3"]],
  ["the number from a variable no loop names", `N=2; node ${CLI} --agent-step --self $N`, []],
  ["a loop over words that are not numbers", `for n in $STEPS; do node ${CLI} --agent-step --self $n; done`, []],
  // roundhouse#463: a worker that ticks its steps at the end writes a loop. Every one was refused ("the hook noted no
  // such call"), on the work bridge for every such worker; the loop's numbers are written out, so the hook reads them.
  ["a loop over the step numbers", `for n in 1 2 3 4; do node ${CLI} --agent-step --self $n; done`, ["1", "2", "3", "4"]],
  ["a loop with the CLI in a variable and a pipe", `B=${CLI}; for n in 1 2 3; do node $B --agent-step --self $n 2>&1 | tail -1; done; rm /tmp/x`, ["1", "2", "3"]],
  ["a loop after a command, on its own lines", `make test &&\nfor i in 4 5\ndo\n  node ${CLI} --agent-step --self "$i"\ndone`, ["4", "5"]],
  ["a loop over a brace range, ${i}", `for i in {2..4}; do node ${CLI} --agent-step --self \${i}; done`, ["2", "3", "4"]],
  ["a loop over seq", `for s in $(seq 1 3); do node ${CLI} --agent-step --self $s; done`, ["1", "2", "3"]],
  ["a loop, then a tick written out", `for n in 1 2; do node ${CLI} --agent-step --self $n; done && ${T(3)}`, ["1", "2", "3"]],
  ["a loop of other work, a tick inside it", `for f in a b c; do echo $f; done && ${T(2)}`, ["2"]],
];

test("hook: every --agent-step in a worker's Bash is found, wherever it stands in the command (to-do #819)", async t => {
  const sb = sandbox();
  const srv = await startServer(async (req, res, rec) => sendJson(res, 200, rec.path === "/v1/grants" ? {granted: false} : {ok: true}));
  t.after(() => srv.close());
  const env = hookEnv(sb, {BRIDGE_URL: srv.url});
  const show = s => s.n + (s.undo ? "u" : "") + (s.self ? "" : "p");
  const failed = [];
  for (const [what, command, want] of SHAPES) {
    const before = srv.requests.length;
    await run({session_id: S, transcript_path: path.join(sb.root, "t", S + ".jsonl"), cwd: sb.root + "/guitar-app", permission_mode: "auto", agent_id: "w1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command, description: "x"}}, env);
    const e = srv.requests.slice(before).filter(r => r.path === "/v1/agents/auto").map(r => r.json).find(x => x.event === "activity") || {};
    const got = [e.step, ...(e.moreSteps || [])].filter(Boolean).map(show);
    if (JSON.stringify(got) !== JSON.stringify(want)) failed.push(`${what}: found [${got}] not [${want}]`);
    else if (want.length) assert.equal(e.session, S, what + ": the session rides along, for the CLI's request to be matched");
  }
  assert.deepEqual(failed, []);
});

// One worker with three steps; the hook's event for one Bash command, then the CLI's requests that command makes.
function one() {
  const b = {last: 0, agents: []};
  agentsAuto(b, {event: "spawn", session: S, toolUseId: "tu1", description: "Worker", agentType: "general-purpose", prompt: "x", steps: ["one", "two", "three"]}, T0);
  agentsAuto(b, {event: "start", session: S, agentId: "w1", agentType: "general-purpose"}, T0 + 1);
  return b;
}
const self = n => ({n, path: "/Users/x/dev", self: true});
const cliTick = (b, n, at) => { const me = agentsSelf(b, {self: true, session: S, event: "step", n}, at); return agentsApply(b, {id: me.id, event: "step", n}, at); };
const ticks = b => b.agents.concat(b.young || []).find(a => a.id === "w1").steps.map(s => !!s.at);

test("bridge: each tick of one command has its own note, so each of the CLI's requests finds the caller's row", () => {
  const b = one();
  agentsAuto(b, {event: "activity", agentId: "w1", what: "Run", session: S, step: self(1), moreSteps: [self(2), self(3)]}, T0 + 10);
  assert.deepEqual(ticks(b), [true, true, true], "the hook ticks them all");
  for (const n of [1, 2, 3]) assert.equal(cliTick(b, n, T0 + 20 + n).id, "w1", "request " + n);
  assert.throws(() => cliTick(b, 2, T0 + 30), e => e.code === 409 && /cannot tell which agent is calling/.test(e.message) && /nothing was changed/.test(e.message), "each note is used once");
  // junk in moreSteps changes nothing and is never a note
  const c = one();
  agentsAuto(c, {event: "activity", agentId: "w1", what: "Run", session: S, moreSteps: [null, "2", {n: 0}, {n: 2.5}, {n: 9999}]}, T0 + 10);
  assert.deepEqual(ticks(c), [false, false, false]);
  assert.throws(() => cliTick(c, 2, T0 + 11), e => e.code === 409);
});

test("bridge: a tick at the end of a ten-minute command still finds its row; a refusal says how to write the call", () => {
  const b = one();
  agentsAuto(b, {event: "activity", agentId: "w1", what: "Run the suite", session: S, step: self(3)}, T0 + 10);
  assert.equal(cliTick(b, 3, T0 + 10 + 10 * 60 * 1000).id, "w1", "the longest foreground command, then the tick");
  assert.ok(AGENT_HOOK_TICK_MS > 10 * 60 * 1000 && AGENT_HOOK_TICK_MS <= 15 * 60 * 1000);
  assert.throws(() => cliTick(b, 2, T0 + 20), e => e.code === 409 && /written out in the command/.test(e.message) && /not from a variable/.test(e.message));
});

// The whole path: the real hook on a worker's chained command, then the real CLI for each call in it, on a real bridge.
test("end to end: two ticks chained after a heredoc both count; a tick the hook could not read exits 1 and says why", async t => {
  const sb = sandbox(), port = await testPort(), base = `http://127.0.0.1:${port}`;
  const dir = tempDir(t, "self-chain-"), state = path.join(dir, "state"), jobs = path.join(dir, "jobs");
  const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs, "--state-dir", state], {stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, () => stopProc(child));
  await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve(); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
  const env = hookEnv(sb, {BRIDGE_URL: base}), cwd = sb.root + "/demo-app";
  const hook = ev => run({session_id: S, transcript_path: path.join(sb.root, "t", S + ".jsonl"), cwd, permission_mode: "auto", ...ev}, env);
  await hook({hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "toolu_w", tool_input: {description: "Fix the thing", subagent_type: "general-purpose", prompt: "Do it.\n1. Reproduce\n2. Fix\n3. Ship\n4. Tell\nTick each step the moment you finish it: `" + T("<n>") + "`\n"}});
  await hook({hook_event_name: "SubagentStart", agent_id: "w1", agent_type: "general-purpose"});
  const cli = args => new Promise(done => {
    const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: sb.root, stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_CLI_RETRY_MS: "3000", CLAUDE_CODE_SESSION_ID: S, CLAUDE_CODE_AGENT_ID: "", CLAUDE_AGENT_ID: ""}});
    let out = ""; c.stdout.on("data", d => out += d); c.stderr.on("data", d => out += d); c.on("exit", code => done({code, out}));
  });
  const bash = command => hook({hook_event_name: "PreToolUse", tool_name: "Bash", agent_id: "w1", tool_input: {command, description: "Commit and tick"}});

  await bash(`cd ${cwd} && git commit -q -m "$(cat <<'EOF'\nFix it\nEOF\n)" && ${T(1)} && ${T(2)} 2>&1 | tail -3`);
  const r1 = await cli(["--agent-step", "--self", "1"]), r2 = await cli(["--agent-step", "--self", "2"]);
  assert.equal(r1.code, 0, r1.out);
  assert.equal(r2.code, 0, r2.out);
  assert.match(r2.out, /your row \(Fix the thing\): running, 2 of 4 steps done/);
  // a number the hook cannot read (a variable no loop names): nothing is noted and the call is refused out loud
  await bash(`N=3; node ${CLI} --agent-step --self $N`);
  const r3 = await cli(["--agent-step", "--self", "3"]);
  assert.equal(r3.code, 1, r3.out);
  assert.match(r3.out, /could not report agent \(--self\): --self cannot tell which agent is calling/);
  assert.match(r3.out, /nothing was changed/);
  let j = await (await fetch(base + "/v1/agents")).json();
  assert.deepEqual(j.agents.find(x => x.id === "w1").steps.map(s => s.done), [true, true, false, false]);
  // roundhouse#463: a loop over the step numbers (how a worker ticks steps it finished together): each call counts
  await bash(`for n in 3 4; do node ${CLI} --agent-step --self $n; done`);
  const r4 = await cli(["--agent-step", "--self", "3"]), r5 = await cli(["--agent-step", "--self", "4"]);
  assert.equal(r4.code, 0, r4.out);
  assert.equal(r5.code, 0, r5.out);
  assert.match(r5.out, /your row \(Fix the thing\): running, 4 of 4 steps done/);
  j = await (await fetch(base + "/v1/agents")).json();
  assert.deepEqual(j.agents.find(x => x.id === "w1").steps.map(s => s.done), [true, true, true, true]);
});
