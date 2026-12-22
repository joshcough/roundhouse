// tests/reply-guard.test.mjs — story #356: every reply meant for the user reaches the chat. The Stop hook
// (tools/bridge-hook.mjs replyGuard, tools/reply-guard.mjs) reads the turn from the transcript: a turn that sent nothing to
// the chat is refused once, then its final text is posted as it is; a turn that sent --say/--done posts nothing; a turn
// that only restarted the watcher after WATCH RENEW stays silent. Run as Claude Code runs the hook, against a fake bridge.
import test from "node:test";
import assert from "node:assert/strict";
import {writeFileSync, appendFileSync, readFileSync, existsSync} from "node:fs";
import path from "node:path";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, fixture, run, hookEnv, WATCH_CMD} from "./helpers/hook-runner.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {lastTurn, outputFileOf, sendsToChat} from "../tools/reply-guard.mjs";

const CLI_CMD = "node ~/code/roundhouse/tools/bridge.mjs";
let n = 0;
const id = () => "u" + (++n);
const input = text => ({type: "user", uuid: id(), isSidechain: false, message: {role: "user", content: text}});
const say = (text, tid = "t" + n) => ({type: "assistant", uuid: id(), message: {role: "assistant", content: [{type: "text", text}]}, _tid: tid});
const tool = (name, inputObj, tid = "tool" + (++n)) => ({type: "assistant", uuid: id(), message: {role: "assistant", content: [{type: "tool_use", id: tid, name, input: inputObj}]}});
const result = (text, tid = "x", isError = false) => ({type: "user", uuid: id(), message: {role: "user", content: [{type: "tool_result", tool_use_id: tid, content: text, ...(isError ? {is_error: true} : {})}]}});
const feedback = text => ({type: "user", uuid: id(), isMeta: true, message: {role: "user", content: "Stop hook feedback:\n" + text}});
const bash = command => tool("Bash", {command, description: "run it"});

// The reply that went missing (msg #519): a layout with a list and a blank line.
const REPLY = "Restarted the push worker.\n\n- it picked up GRANT #518\n- the push is running again\n\nNothing else needs you.";
const NOTICE = out => `<task-notification>\n<task-id>b1</task-id>\n<output-file>${out}</output-file>\n<status>completed</status>\n<summary>Background command "Start the home bridge watcher" completed (exit code 0)</summary>\n</task-notification>`;

async function fakeBridge(t, {ai = "sess-ai-1", inboxStatus = 200} = {}) {
  const srv = await startServer((req, res, rec) => {
    if (rec.path === "/v1/ai-session/heartbeat") return sendJson(res, 200, {ok: true, aiState: "busy", pending: 0, earParked: true});
    if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: ai, earAt: Date.now(), earParked: true, owed: 0});
    if (rec.path === "/v1/inbox" && req.method === "POST") return inboxStatus === 200 ? sendJson(res, 200, {id: 7, text: rec.json.text}) : sendJson(res, inboxStatus, {error: {message: "note refused: test"}});
    sendJson(res, 404, {});
  });
  t.after(() => srv.close());
  return {srv, posts: () => srv.requests.filter(x => x.path === "/v1/inbox" && x.method === "POST").map(x => x.json)};
}
function setup(t, entries) {
  const sb = sandbox(), dir = tempDir(t), file = path.join(dir, "session.jsonl");
  writeFileSync(file, entries.map(e => JSON.stringify(e)).join("\n") + "\n");
  return {sb, dir, file, add: (...es) => appendFileSync(file, es.map(e => JSON.stringify(e)).join("\n") + "\n")};
}
const stop = (x, b, over = {}, env = {}) => run(fixture("post-tool-use", x.sb, {hook_event_name: "Stop", stop_hook_active: false, background_tasks: [], transcript_path: x.file, ...over}), hookEnv(x.sb, {BRIDGE_URL: b.srv.url, ...env}));
const REFUSAL = /this turn sent nothing to chat; send your reply with `node \S+ --say "\.\.\." --app guitar`/;

test("AC2: a turn that sent --say or --done (or --ask, --agent-done) posts nothing extra and is not refused", async t => {
  const b = await fakeBridge(t);
  for (const cmd of [`${CLI_CMD} --say "on it" --app chat`, `${CLI_CMD} --done 1589 "$(cat /tmp/r.md)"`, `${CLI_CMD} --ask "Which?" --option a`, `${CLI_CMD} --agent-done w1 --report-file /tmp/r`]) {
    const x = setup(t, [input("TERMINAL MSG #1589 [chat · Web]: how is it going?"), bash(cmd), result("note #9 delivered to the bridge"), say(REPLY)]);
    const r = await stop(x, b);
    assert.equal(r.out, "", cmd + " → " + r.out);
  }
  assert.deepEqual(b.posts(), [], "nothing posted");
});

test("#387: every CLI form that delivered a note counts (its receipt in the call's output): --todo-add --reply-text, --question-close then --say through a $B variable, --ask", async t => {
  const b = await fakeBridge(t);
  const B = "B=/Users/x/roundhouse/tools/bridge.mjs; ";
  const cases = [
    [`${CLI_CMD} --todo-add "Jira graph v2" --kind for-claude --from-msg 1831 --reply 1831 --reply-text "Honestly, it's a hairball."`, "to-do #1907 added: Jira graph v2\n#1831 done, note #2939 delivered to chat"],
    [`${B}node $B --question-close 1877 --decided "Fixing the Mac build" 2>&1 | head -1; node $B --say "The build still fails." --app chat`, "to-do #1877: decided by Claude\nnote #2915 delivered to the bridge"],
    [`${B}node $B --ask "Which one?" --option a --option b`, "note #2950 delivered; to-do #1910 [question] Which one?"],
    [`${B}node $B --say "sent" && git -C /tmp/x push`, "note #2951 delivered to the bridge\nfatal: no remote", true], // delivered, then a later command failed
  ];
  for (const [cmd, out, isError] of cases) {
    const x = setup(t, [input("TERMINAL MSG #1831 [chat · Web]: how does the graph look?"), tool("Bash", {command: cmd}, "tD"), result(out, "tD", !!isError), say(REPLY)]);
    const r = await stop(x, b);
    assert.equal(r.out, "", cmd + " → " + r.out);
  }
  assert.deepEqual(b.posts(), [], "nothing posted twice");
});

test("#387: a receipt that only shows up in a log the turn read, or a call that delivered nothing, is not a send", async t => {
  const b = await fakeBridge(t);
  for (const [cmd, out] of [["cat /tmp/bridge.log", "note #2939 delivered to chat"], [`${CLI_CMD} --todo-add "x" --reply 1831 --reply-text "hi"`, "to-do #1907 added: x\nreply not sent: HTTP 400"]]) {
    const x = setup(t, [input("TERMINAL MSG #1832 [chat · Web]: and?"), tool("Bash", {command: cmd}, "tR"), result(out, "tR"), say(REPLY)]);
    const r = await stop(x, b);
    assert.equal(r.json && r.json.decision, "block", cmd + " → " + r.out);
  }
});

test("#384 + #457: a task notice that a worker is waiting on its own background work stays silent, even when the turn started work; a message beside it is caught", async t => {
  const b = await fakeBridge(t);
  const WAITING = "<task-notification>\n<task-id>a51</task-id>\n<output-file>/nonexistent/a51.output</output-file>\n<status>completed</status>\n<summary>Agent \"Build favorites\" is waiting on its own background work</summary>\n<note>This agent stopped with background work of its own still running.</note>\n<result>This agent has not reported yet: it is waiting on its own background work and will deliver its report through SubagentHandback when that finishes.\n</result>\n</task-notification>";
  const quiet = setup(t, [input(WAITING), say("The favorites worker hasn't reported yet. Nothing needs you now.")]);
  assert.equal((await stop(quiet, b)).out, "", "an interim notice: silent");
  const peek = setup(t, [input(WAITING), bash(`${CLI_CMD} --agents`), result("2 running"), say("Still waiting.")]);
  assert.equal((await stop(peek, b)).out, "", "a look at the agents is still housekeeping");
  const work = setup(t, [input(WAITING), tool("Agent", {prompt: "fix #12"}), result("started"), say(REPLY)]);
  assert.equal((await stop(work, b)).out, "", "#457: starting a worker owes the user no note");
  const msg = setup(t, [input(WAITING + "\nTERMINAL MSG #1833 [chat · Web]: status?"), say(REPLY)]);
  assert.equal((await stop(msg, b)).json.decision, "block", "a message beside it: caught");
  assert.deepEqual(b.posts(), []);
});

test("AC1 + AC4: a turn whose reply stayed in the terminal is refused once with the --say fix; if the next stop still sent nothing, the hook posts that text with its layout kept, once", async t => {
  const b = await fakeBridge(t);
  const x = setup(t, [input("TERMINAL MSG #1590 [chat · Web]: status?"), tool("Read", {file_path: "/tmp/out"}), result("TERMINAL MSG #1590"), say(REPLY)]);
  const r1 = await stop(x, b);
  assert.equal(r1.json.decision, "block", r1.out);
  assert.match(r1.json.reason, REFUSAL);
  assert.deepEqual(b.posts(), [], "the first stop only refuses");
  x.add(feedback(r1.json.reason), say("Understood."));
  const r2 = await stop(x, b, {stop_hook_active: true});
  assert.equal(r2.out, "", "the second stop goes through");
  assert.equal(b.posts().length, 1);
  assert.equal(b.posts()[0].text, REPLY, "the reply the user missed, its line breaks and list kept");
  assert.equal(b.posts()[0].from, "terminal");
  assert.equal(b.posts()[0].app, "guitar", "the session's app (appFor), as --say --app would name it");
  assert.equal((await stop(x, b, {stop_hook_active: true})).out, "", "a third stop of the same turn: nothing");
  assert.equal(b.posts().length, 1, "never twice for one turn");
});

test("AC4: after the refusal the session sends --say itself: nothing is posted by the hook", async t => {
  const b = await fakeBridge(t);
  const x = setup(t, [input("TERMINAL MSG #1591 [chat · Web]: and now?"), say(REPLY)]);
  assert.equal((await stop(x, b)).json.decision, "block");
  x.add(feedback("REPLY NOT SENT"), bash(`${CLI_CMD} --say "${REPLY}" --app chat`), result("note #10 delivered"), say("Sent."));
  assert.equal((await stop(x, b, {stop_hook_active: true})).out, "");
  assert.deepEqual(b.posts(), []);
});

test("AC3: turns started by GRANT or ANSWER are caught too (#457: a REPORT, a worker's hand-back or a task notice alone are not)", async t => {
  const b = await fakeBridge(t);
  const inputs = ["GRANT #518 [chat]: allow push", "ANSWER #9 [chat] (question Which?): a"];
  for (const text of inputs) {
    const x = setup(t, [input(text), bash("git -C /tmp/x status"), result("clean"), say(REPLY)]);
    const r = await stop(x, b);
    assert.equal(r.json && r.json.decision, "block", text.slice(0, 30) + " → " + r.out);
    assert.match(r.json.reason, REFUSAL);
  }
});

test("AC5: a turn whose only work was restarting the watcher after WATCH RENEW stays silent; one that did more is caught", async t => {
  const b = await fakeBridge(t);
  const a = setup(t, []);
  const out = path.join(a.dir, "b1.output"); writeFileSync(out, "WATCH RENEW (no messages; relaunch me)\n");
  a.add(input(NOTICE(out)), bash(WATCH_CMD), result("Command running in background with ID: b2"), say("Watcher restarted."));
  assert.equal((await stop(a, b)).out, "", "renew named in the output file the notice names");
  const r = setup(t, [input(NOTICE("/nonexistent/b1.output")), tool("Read", {file_path: "/nonexistent/b1.output"}), result("WATCH RENEW (no messages; relaunch me)"), bash(WATCH_CMD), result("running"), say("Watcher back on.")]);
  assert.equal((await stop(r, b)).out, "", "renew read from the output in the turn");
  const more = setup(t, [input(NOTICE(out)), bash(WATCH_CMD), result("running"), bash("git -C /tmp/x push"), result("pushed"), say(REPLY)]);
  assert.equal((await stop(more, b)).out, "", "#457: more work after a renew still owes no note");
  assert.deepEqual(b.posts(), []);
});

test("#367: housekeeping turns stay silent: QUEUE READY with nothing started, MERGE QUEUE, WATCH DUPLICATE, a watcher that died and was restarted", async t => {
  const b = await fakeBridge(t);
  const quiet = async (lines, rest, why) => {
    const x = setup(t, []);
    const out = path.join(x.dir, "b1.output"); writeFileSync(out, lines);
    x.add(input(NOTICE(out)), ...rest);
    const r = await stop(x, b);
    assert.equal(r.out, "", why + " → " + r.out);
  };
  await quiet("QUEUE READY: SLOTS FREE: 0 of 3; next ready: #12 Fix it (high)\n", [bash(`${CLI_CMD} --agents`), result("3 running"), bash(WATCH_CMD), result("running"), say("Cap is full; nothing started.")], "QUEUE READY at the worker cap");
  await quiet("MERGE QUEUE: merged joshcough/roundhouse#365 (no reply needed; clean up its worktree when you next pass)\n", [bash("git -C /tmp/r worktree remove /tmp/r-wt/x"), result(""), bash(WATCH_CMD), result("running"), say("Cleaned up the worktree.")], "MERGE QUEUE");
  await quiet("WATCH DUPLICATE: another watcher (pid 42) is already running — do not start a second one\n", [say("Another watcher is already listening.")], "WATCH DUPLICATE");
  await quiet("curl: (7) Failed to connect\n", [bash(WATCH_CMD), result("running"), say("Watcher restarted.")], "the watcher died (VPN) and was restarted");
  assert.deepEqual(b.posts(), []);
});

test("#367 + #457: turns with a GRANT, ANSWER or a typed prompt are still caught", async t => {
  const b = await fakeBridge(t);
  const caught = async (lines, rest, why, first) => {
    const x = setup(t, []);
    const out = path.join(x.dir, "b1.output"); writeFileSync(out, lines);
    x.add(input(first || NOTICE(out)), ...rest);
    const r = await stop(x, b);
    assert.equal(r.json && r.json.decision, "block", why + " → " + r.out);
  };
  await caught("GRANT #518 [chat] (ask push): allow\nMERGE QUEUE: merged x#1\n", [bash(WATCH_CMD), result("running"), say(REPLY)], "a GRANT beside MERGE QUEUE");
  await caught("ANSWER #9 [chat] (question Which?): a\nWATCH RENEW (no messages; relaunch me)\n", [bash(WATCH_CMD), result("running"), say(REPLY)], "an ANSWER beside WATCH RENEW");
  await caught("", [bash(WATCH_CMD), result("running"), say(REPLY)], "a typed prompt", "restart the watcher please");
});

test("#457: a turn that handled no message owed a reply ends quietly: a task's end, a worker's report, PEER MSG, TODO READY/IDLE, WATCH RENEW", async t => {
  const b = await fakeBridge(t);
  const quiet = async (first, lines, rest, why) => {
    const x = setup(t, []);
    const out = path.join(x.dir, "b1.output"); writeFileSync(out, lines);
    x.add(input(first || NOTICE(out)), ...rest);
    const r = await stop(x, b);
    assert.equal(r.out, "", why + " → " + r.out);
  };
  const work = [bash("git -C /tmp/x push"), result("pushed"), tool("Edit", {file_path: "/tmp/x/a"}), result("ok"), say(REPLY)];
  await quiet("<task-notification>\n<task-id>b9</task-id>\n<status>completed</status>\n<summary>Background command \"update the bridges\" completed (exit code 0)</summary>\n</task-notification>", "", work, "a background task ended");
  await quiet("<task-notification>\n<task-id>b9</task-id>\n<status>failed</status>\n<summary>Background command \"npm test\" failed with exit code 1</summary>\n</task-notification>", "", work, "a test run failed");
  await quiet("<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent \"reply-to-chat\" completed</summary>\n<result>{\"status\":\"done\"}</result>\n</task-notification>", "", [tool("Agent", {prompt: "next job"}), result("started"), say(REPLY)], "a worker's hand-back");
  await quiet("REPORT #77 [chat] (the bridge's, not from the user): the build is green", "", work, "a REPORT line");
  await quiet(null, "REPORT #77 [chat] (the bridge's, not from the user): the build is green\n", work, "a REPORT in the watcher's output");
  await quiet(null, "PEER MSG #12 from other Claude: the relay is back up\n", work, "a PEER MSG");
  await quiet("PEER MSG #13 from other Claude: thanks", "", work, "a PEER MSG input");
  await quiet(null, "TODO READY #2201 [for-claude] Stop hook: no forced notes\n", [tool("Agent", {prompt: "do #2201"}), result("started"), bash(WATCH_CMD), result("running"), say(REPLY)], "a TODO READY that started a worker");
  await quiet(null, "TODO IDLE: 2 of Claude's rows have no worker\n", work, "a TODO IDLE");
  await quiet(null, "WATCH RENEW (no messages; relaunch me)\n", [bash(WATCH_CMD), result("running"), bash("git -C /tmp/x status"), result("clean"), say(REPLY)], "a WATCH RENEW whose turn did more");
  await quiet(null, "QUEUE READY: SLOTS FREE: 1 of 3; next ready: #12 Fix it (high)\n", [tool("Agent", {prompt: "fix #12"}), result("started"), say(REPLY)], "a QUEUE READY that started a worker");
  assert.deepEqual(b.posts(), [], "nothing posted for invisible work");
});

test("#457: a TERMINAL MSG not answered is still refused; one answered with --done, --read --no-reply or --reply ends quietly", async t => {
  const b = await fakeBridge(t);
  const turn = async (lines, rest) => {
    const x = setup(t, []);
    const out = path.join(x.dir, "b1.output"); writeFileSync(out, lines);
    x.add(input(NOTICE(out)), ...rest);
    return stop(x, b);
  };
  const MSG = "TERMINAL MSG #2300 [chat · Web]: is the build green?\n";
  const r1 = await turn(MSG, [bash("git -C /tmp/x log -1"), result("abc"), say(REPLY)]);
  assert.equal(r1.json && r1.json.decision, "block", "unanswered → " + r1.out);
  assert.match(r1.json.reason, REFUSAL);
  const r2 = await turn(MSG + "PEER MSG #14 from other Claude: hi\n", [bash(WATCH_CMD), result("running"), say(REPLY)]);
  assert.equal(r2.json && r2.json.decision, "block", "unanswered beside a PEER MSG → " + r2.out);
  for (const [cmd, out] of [[`${CLI_CMD} --done 2300 "Yes, green."`, "#2300 done, note #9 delivered"], [`${CLI_CMD} --read 2300 --no-reply`, "#2300 read"], [`${CLI_CMD} --todo-add "x" --reply 2300 --reply-text "on it"`, "to-do #1 added\n#2300 done, note #10 delivered"]]) {
    const r = await turn(MSG, [tool("Bash", {command: cmd}, "tA"), result(out, "tA"), say(REPLY)]);
    assert.equal(r.out, "", cmd + " → " + r.out);
  }
  const r3 = await turn("REACTION ❤️ on note #50\n", [bash(`${CLI_CMD} --read 2301`), result("#2301 read"), say(REPLY)]);
  assert.equal(r3.out, "", "a REACTION acked with --read: quiet");
  const r4 = await turn(MSG, [tool("Bash", {command: `${CLI_CMD} --read 2300`}, "tB"), result("--read refused: #2300 is a message he typed", "tB", true), say(REPLY)]);
  assert.equal(r4.json && r4.json.decision, "block", "a --read the bridge refused did not answer it");
  const r5 = await turn("ANSWER #9 [chat] (question Which?): a\nQUESTION EXPIRED #31 [chat]: \"Which?\" went with \"a\"\n", [bash("git -C /tmp/x status"), result("clean"), say(REPLY)]);
  assert.equal(r5.json && r5.json.decision, "block", "ANSWER / QUESTION EXPIRED lines unanswered → " + r5.out);
  const r6 = await turn("QUESTION EXPIRED #31 [chat]: \"Which?\" went with \"a\"\n", [bash("git -C /tmp/x status"), result("clean"), say(REPLY)]);
  assert.equal(r6.json && r6.json.decision, "block", "a QUESTION EXPIRED line alone → " + r6.out);
  assert.deepEqual(b.posts(), []);
});

test("silent: ear.off, another session, a subagent, no final text, or guards.replyToChat off", async t => {
  const b = await fakeBridge(t);
  const turn = () => [input("TERMINAL MSG #1592 [chat · Web]: hi"), say(REPLY)];
  const off = setup(t, turn()); writeFileSync(path.join(off.sb.state, "ear.off"), "");
  assert.equal((await stop(off, b)).out, "", "ear.off: the person is at the terminal");
  assert.equal((await stop(setup(t, turn()), b, {session_id: "someone-else"})).out, "", "not the registered AI");
  assert.equal((await stop(setup(t, turn()), b, {agent_id: "a1"})).out, "", "a subagent");
  assert.equal((await stop(setup(t, [input("TERMINAL MSG #1593 [chat · Web]: hi"), bash("ls")]), b)).out, "", "ends on a tool call: no text");
  assert.equal((await stop({...setup(t, turn()), file: "/nonexistent/x.jsonl"}, b)).out, "", "no transcript");
  assert.deepEqual(b.posts(), []);
});

test("a post the bridge refuses refuses the stop once more, naming the --say fix; never a third time", async t => {
  const b = await fakeBridge(t, {inboxStatus: 400});
  const x = setup(t, [input("TERMINAL MSG #1594 [chat · Web]: hi"), say(REPLY)]);
  assert.equal((await stop(x, b)).json.decision, "block");
  const r = await stop(x, b, {stop_hook_active: true});
  assert.equal(r.json.decision, "block");
  assert.match(r.json.reason, /REPLY NOT POSTED: .*note refused: test.*--say/);
  assert.equal(b.posts().length, 1);
  assert.equal((await stop(x, b, {stop_hook_active: true})).out, "");
  assert.equal(b.posts().length, 1);
});

test("a --say that failed or was denied did not send: the turn is caught", async t => {
  const b = await fakeBridge(t);
  const x = setup(t, [input("TERMINAL MSG #1595 [chat · Web]: hi"), tool("Bash", {command: `${CLI_CMD} --say "hi"`}, "tS"), result("could not reach the bridge", "tS", true), say(REPLY)]);
  assert.equal((await stop(x, b)).json.decision, "block");
});

test("WATCH RENEW printed with a message in the same output is not a renew-only turn: caught", async t => {
  const b = await fakeBridge(t);
  const x = setup(t, []);
  const out = path.join(x.dir, "b1.output"); writeFileSync(out, "TERMINAL MSG #1596 [chat · Web]: you there?\nWATCH RENEW (no messages; relaunch me)\n");
  x.add(input(NOTICE(out)), tool("Read", {file_path: out}), result("TERMINAL MSG #1596 ...\nWATCH RENEW"), bash(WATCH_CMD), result("running"), say(REPLY));
  assert.equal((await stop(x, b)).json.decision, "block");
});

test("after a refusal: new work and a new final text post the new text; a task notice that overtakes the turn posts the old one", async t => {
  const b = await fakeBridge(t);
  const x = setup(t, [input("TERMINAL MSG #1597 [chat · Web]: hi"), say("draft")]);
  assert.equal((await stop(x, b)).json.decision, "block");
  x.add(feedback("REPLY NOT SENT"), bash("git -C /tmp/x log -1"), result("abc"), say(REPLY));
  assert.equal((await stop(x, b, {stop_hook_active: true})).out, "");
  assert.deepEqual(b.posts().map(p => p.text), [REPLY]);
  const y = setup(t, [input("TERMINAL MSG #1598 [chat · Web]: hey"), say(REPLY)]);
  assert.equal((await stop(y, b)).json.decision, "block");
  y.add(feedback("REPLY NOT SENT"), input("<task-notification>\n<task-id>z</task-id>\n<status>completed</status>\n</task-notification>"), say("noted"));
  const r = await stop(y, b);
  assert.equal(b.posts().length, 2, "the overtaken reply went: " + r.out);
  assert.equal(b.posts()[1].text, REPLY);
  assert.ok(!r.json || r.json.decision !== "block", "the new turn is judged on its own: a bare task notice owes nothing (#457)");
});

test("the stop guard's loop guard (a watcher start refused) still gives a refused reply its post", async t => {
  const b = await fakeBridge(t);
  const x = setup(t, [input("TERMINAL MSG #1599 [chat · Web]: hi"), say(REPLY)]);
  assert.equal((await stop(x, b)).json.decision, "block");
  writeFileSync(path.join(x.sb.state, "watch-refused"), Math.floor(Date.now() / 1000) + " duplicate\n");
  assert.equal((await stop(x, b, {stop_hook_active: true})).out, "");
  assert.deepEqual(b.posts().map(p => p.text), [REPLY]);
});

test("sendsToChat: the CLI run with a send flag counts; a command that only names it does not", () => {
  for (const c of [`${CLI_CMD} --say "x"`, 'node "$CLI" --done 12 "x"', '"$CLI" --say x', 'cd /tmp && node tools/bridge.mjs --agent-done w1 --report x', `${CLI_CMD} --read 12 --no-reply`,
    'node ~/x/tools/stories.mjs close owner/roundhouse#3 --note "done"', `nice -n 15 ${CLI_CMD} --say "x"`, `${CLI_CMD} --say "$(cat <<'EOF'\nline\nEOF\n)"`])
    assert.ok(sendsToChat(c), c);
  for (const c of ['git commit -m "bridge.mjs: fix --say"', 'grep -n -- "--say" tools/bridge.mjs', 'node tools/bridge-hook.mjs --done', `${CLI_CMD} --status "x"`, 'echo node tools/bridge.mjs --say'])
    assert.ok(!sendsToChat(c), c);
});

test("lastTurn: the input is the last user entry with words (hook feedback and tool results are not); the final text joins the words after the last tool", () => {
  const es = [input("TERMINAL MSG #1 [chat]: a"), bash("ls"), result("x"), say("first part"), say("second part"), feedback("REPLY NOT SENT")];
  const turn = lastTurn(es);
  assert.equal(turn.key, es[0].uuid);
  assert.equal(turn.text, "", "the hook's feedback ends the text run: nothing after it");
  const t2 = lastTurn(es.slice(0, 5));
  assert.equal(t2.text, "first part\n\nsecond part");
  assert.equal(t2.sent, false);
  assert.equal(lastTurn([{type: "user", message: {content: [{type: "tool_result", content: "x"}]}}]), null, "no input in reach");
  assert.equal(lastTurn([input("hi"), tool("AskUserQuestion", {questions: []}), say("asked")]).sent, true, "an AskUserQuestion card reaches the chat");
  assert.equal(lastTurn([input("hi"), {...say("in a subagent"), isSidechain: true}]).text, "");
  assert.equal(outputFileOf(NOTICE("/tmp/o.output")), "/tmp/o.output");
});
