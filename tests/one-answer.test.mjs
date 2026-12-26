// tests/one-answer.test.mjs — one answer, once (to-do #3267): the same reply reached the chat three times. The first went
// out with `--todo-add --reply-text`, but its output was cut before the receipt, so the reply guard refused the turn and
// the reply was sent again; the "refused" mark was then never taken off, so the next turn's stop posted the old text a
// third time. The hook runs as Claude Code runs it, against a real throwaway bridge (its own port and state folder).
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {writeFileSync, appendFileSync, readFileSync} from "node:fs";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {sandbox, fixture, run, hookEnv, liveFree} from "./helpers/hook-runner.mjs";
import {readState} from "./helpers/read-state.mjs";
import {sameNote, repeatOfNote, sentSince, finishedRepeat, AGAIN_WINDOW_MS} from "../bridge/note-repeat.mjs";
import {lastTurn, turnOf, wasSent} from "../tools/reply-guard.mjs";
import {tempDir} from "./helpers/temp.mjs";

const CLI = new URL("../tools/bridge.mjs", import.meta.url).pathname;
let n = 0;
const id = () => "e" + (++n);
const now = () => new Date().toISOString();
const input = text => ({type: "user", uuid: id(), timestamp: now(), isSidechain: false, message: {role: "user", content: text}});
const say = text => ({type: "assistant", uuid: id(), timestamp: now(), message: {role: "assistant", content: [{type: "text", text}]}});
const bash = (command, tid) => ({type: "assistant", uuid: id(), timestamp: now(), message: {role: "assistant", content: [{type: "tool_use", id: tid, name: "Bash", input: {command}}]}});
const result = (text, tid) => ({type: "user", uuid: id(), timestamp: now(), message: {role: "user", content: [{type: "tool_result", tool_use_id: tid, content: text}]}});
const feedback = text => ({type: "user", uuid: id(), timestamp: now(), isMeta: true, message: {role: "user", content: "Stop hook feedback:\n" + text}});
const NOTICE = "<task-notification>\n<task-id>z</task-id>\n<status>completed</status>\n<summary>Background command \"Wait for the oven\" completed (exit code 0)</summary>\n</task-notification>";

const ANSWER = "Good idea, that is how the shelf should work. I'm going with the first plan:\n- **Books already on it:** the new one goes beside them, and nothing falls off.\n- **An empty shelf:** the small label shows, as it does today.\nThis is next, before the kitchen.";
const REWORDED = ANSWER.replace("work. I'm going", "work, and I'm going").replace("This is next", "It is next"); // the turn's own last text: the same words, joined differently

async function world(t) {
  const dir = tempDir(t, "rh-one-"), sb = sandbox(), file = path.join(dir, "session.jsonl");
  const B = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_AGENT_SHOW_AFTER_S: "0"}});
  const base = "http://127.0.0.1:" + B.port;
  const http = async (method, p, body) => { const r = await fetch(base + p, {method, headers: {"content-type": "application/json"}, ...(body ? {body: JSON.stringify(body)} : {})}); return {status: r.status, json: await r.json().catch(() => null)}; };
  const reg = await http("POST", "/v1/ai-session", {session: "sess-ai-1", terminal: "test"}); assert.equal(reg.status, 200, JSON.stringify(reg));
  const cli = (...a) => { const r = spawnSync(process.execPath, [CLI, "--port", String(B.port), ...a], {encoding: "utf8", env: {...liveFree(), NR_HOOK_STATE: sb.state}}); return {code: r.status, out: r.stdout, err: r.stderr}; };
  const notes = (app = "guitar") => ((readState(path.join(dir, "jobs", "state", "inbox.json")) || {}).notes || []).filter(x => x.app === app && !x.auto);
  const row = async text => (await http("POST", "/v1/terminal", {text, app: "guitar"})).json.id;
  const add = (...es) => appendFileSync(file, es.map(e => JSON.stringify(e)).join("\n") + "\n");
  const stop = (over = {}, env = {}) => run(fixture("post-tool-use", sb, {hook_event_name: "Stop", stop_hook_active: false, background_tasks: [{command: "zsh tools/term-watch.sh", status: "running"}], transcript_path: file, ...over}), hookEnv(sb, {BRIDGE_URL: base, ...env}));
  return {B, dir, sb, file, base, http, cli, notes, row, add, stop, fresh: () => writeFileSync(file, "")};
}

test("the three notes: a reply whose receipt was cut is not sent again, and the next turn does not post it a third time", async t => {
  const w = await world(t);
  const m = await w.row("The new book should go beside the others");
  w.add(input(`TERMINAL MSG #${m} [guitar · Web]: The new book should go beside the others`));
  // 1: the answer goes out with the to-do; `| head -1` leaves only the to-do's own line
  const first = w.cli("--todo-add", "Shelf: a new book goes beside the others", "--kind", "for-claude", "--detail", "made up", "--reply", String(m), "--reply-text", ANSWER.replace("This is next", "This is {row} and next"));
  assert.equal(first.code, 0, first.err);
  const sent = w.notes().map(x => x.text); assert.equal(sent.length, 1);
  w.add(bash(`node ${CLI} --todo-add "Shelf" --detail "Two lines:\nmade up" --reply ${m} --reply-text "..." | head -1`, "t1"), result(first.out.split("\n")[0], "t1"), say(REWORDED));
  const r1 = await w.stop();
  assert.doesNotMatch(r1.out, /REPLY NOT SENT/, "cause 1: the bridge has the note, so the turn is not refused: " + r1.out);
  // 2: the next turn, a task's end that owes nothing
  w.add(input(NOTICE), say("That was only the oven timer."));
  const r2 = await w.stop();
  assert.doesNotMatch(r2.out, /REPLY NOT SENT/);
  assert.deepEqual(w.notes().map(x => x.text), sent, "one note");
});

test("cause 2: a refused turn that then sent its reply is not posted again by the next turn, whatever its output showed", async t => {
  const w = await world(t);
  const m = await w.row("And the small shelf?");
  w.add(input(`TERMINAL MSG #${m} [guitar · Web]: And the small shelf?`), say(REWORDED));
  const r1 = await w.stop();
  assert.equal(r1.json && r1.json.decision, "block", "nothing sent yet: refused once");
  const d = w.cli("--done", String(m), ANSWER); assert.equal(d.code, 0, d.err);
  w.add(feedback(r1.json.reason), bash(`node ${CLI} --done ${m} "..." | head -3`, "t2"), result(d.out.split("\n").slice(0, 3).join("\n"), "t2"), say("The answer is in the chat now."));
  assert.equal((await w.stop({stop_hook_active: true})).out, "");
  w.add(input(NOTICE), say("Only the oven timer."));
  assert.equal((await w.stop()).out, "");
  assert.deepEqual(w.notes().map(x => x.text), [ANSWER], "the hook posted nothing");
  assert.notEqual(JSON.parse(readFileSync(path.join(w.sb.state, "reply-guard.json"), "utf8")).step, "refused", "the mark is off");
});

test("A: a reply that never reached the chat still gets there: refused once, then posted once, though a cut command looked like a send", async t => {
  const w = await world(t);
  const m = await w.row("Is the oven off?");
  w.add(input(`TERMINAL MSG #${m} [guitar · Web]: Is the oven off?`), bash(`node ${CLI} --say "..." --app guitar --image /nowhere.png | head -1`, "t3"), result("", "t3"), say(ANSWER));
  const r1 = await w.stop();
  assert.match(r1.json.reason, /REPLY NOT SENT/, "the bridge has no such note");
  w.add(feedback(r1.json.reason), say("Sent."));
  await w.stop({stop_hook_active: true});
  assert.deepEqual(w.notes().map(x => x.text), [ANSWER]);
  w.add(input(NOTICE), say("Only the oven timer."));
  await w.stop();
  assert.equal(w.notes().length, 1, "and never twice");
});

test("A: a refused turn the session left at once: its reply is posted by the next stop, unless it reached the chat by then", async t => {
  for (const late of [false, true]) {
    const w = await world(t), m = await w.row("Which paint?");
    w.add(input(`TERMINAL MSG #${m} [guitar · Web]: Which paint?`), say(REWORDED));
    assert.equal((await w.stop()).json.decision, "block");
    if (late) assert.equal(w.cli("--say", "The green one, two coats.", "--app", "guitar").code, 0); // nothing of it in the transcript
    w.add(feedback("REPLY NOT SENT"), input(NOTICE), say("Only the oven timer."));
    await w.stop();
    assert.deepEqual(w.notes().map(x => x.text), [late ? "The green one, two coats." : REWORDED]);
  }
});

test("A: with no answer from the bridge the transcript decides; a note to another app counts only when the turn called the CLI", () => {
  const cut = [input("TERMINAL MSG #5 [guitar]: x"), bash("node tools/bridge.mjs --todo-add x --reply 5 | head -1", "a"), result("to-do #9 added", "a"), say("words")];
  const tn = lastTurn(cut);
  assert.ok(tn.since > 0);
  assert.equal(wasSent(tn, null), false); assert.equal(wasSent(tn, {sent: 1, elsewhere: 0}), true); assert.equal(wasSent(tn, {sent: 0, elsewhere: 1}), true);
  const none = lastTurn([input("hello"), say("words")]);
  assert.equal(wasSent(none, {sent: 0, elsewhere: 1}), false, "someone else's note");
  const noReply = lastTurn([input("TERMINAL MSG #5 [guitar]: thanks"), bash("node tools/bridge.mjs --read 5 --no-reply", "b"), result("#5 read", "b"), say("ok")]);
  assert.equal(wasSent(noReply, {sent: 0, elsewhere: 0}), true, "no words were meant");
  const two = [...cut, input(NOTICE), say("timer")];
  assert.equal(turnOf(two, cut[0].uuid).text, "words"); assert.equal(turnOf(two, "nobody"), null);
});

test("B: which pairs are the same note", () => {
  const same = [
    [ANSWER, REWORDED],
    [ANSWER, ANSWER.replace(/\*\*/g, "").replace(/\n- /g, "\n\n* ")],
    [ANSWER, ANSWER + "\nThis is #41."],
    ["The shelf is up and painted.", "The shelf is up, and **painted**"],
  ];
  for (const [a, b] of same) { assert.ok(sameNote(a, b), b); assert.ok(sameNote(b, a), a); }
  const LONG = "The new shelf is installed in the kitchen, so you can put the tall books on it whenever you like.";
  const differ = [
    [LONG, LONG.replace("is installed", "is being installed")],
    [LONG, LONG.replace("is installed", "is not installed")],
    [LONG, LONG.replace("is installed", "was installed")],
    [LONG, LONG.replace("kitchen", "hall")],
    [LONG, LONG + " Bring the small ladder."],
    [LONG + " It is 41 cm deep.", LONG + " It is 42 cm deep."],
    [LONG + " That closes #41.", LONG + " That closes #42."],
    ["Red goes on before the blue, and the green one has to wait until both are dry.", "Blue goes on before the red, and the green one has to wait until both are dry."],
    ["Shelf 41 is on the wall now.", "Shelf 42 is on the wall now."],
    ["Job #41 is finished and checked.", "Job #42 is finished and checked."],
    ["Kitchen shelf test ✅ all of it", "Kitchen shelf test ❌ all of it"],
    ["Is the shelf up now?", "The shelf is up now."],
    ["Got it.", "Got it."], ["Got it (#41).", "Got it (#42)."], ["On it now.", "On it now."],
  ];
  for (const [a, b] of differ) assert.ok(!sameNote(a, b), a + " | " + b);
});

test("B: only Claude's own note, to the same app, in the last 10 minutes; a new picture or another message's short answer goes out", () => {
  const at = 1_800_000_000_000, old = (o = {}) => ({id: 7, t: at - 60_000, from: "terminal", app: "guitar", text: ANSWER, ...o});
  const hit = (n, o = {}) => repeatOfNote({text: REWORDED, app: "guitar", ...o}, [n], {now: at});
  assert.equal(hit(old()).id, 7);
  assert.equal(hit(old({t: at - AGAIN_WINDOW_MS - 1})), null); assert.equal(hit(old({app: "chat"})), null);
  assert.equal(hit(old({auto: true})), null); assert.equal(hit(old({from: "bridge"})), null); assert.equal(hit(old(), {from: "bridge"}), null);
  assert.equal(hit(old(), {images: ["img_new"]}), null);
  assert.equal(hit(old({images: [{id: "img_a"}]}), {images: ["img_a"]}).id, 7);
  const short = "Yes, that one is on the list.", q = id => ({kind: "msg", id});
  assert.equal(repeatOfNote({text: short, app: "guitar", replyTo: q(2)}, [old({text: short, replyTo: q(1)})], {now: at}), null);
  assert.equal(repeatOfNote({text: short, app: "guitar", replyTo: q(1)}, [old({text: short, replyTo: q(1)})], {now: at}).id, 7);
  assert.deepEqual(sentSince([old({t: at - 99}), old({t: at - 99, saidAt: at}), old({t: at, app: "chat"}), old({t: at, auto: true})], at, "guitar"), {sent: 1, elsewhere: 1});
});

test("B: the bridge keeps one note, the CLI says so and exits 0, the message counts as answered, --again sends it, and the hook's own post is checked too", async t => {
  const w = await world(t);
  const one = await w.row("How does the shelf work?"), two = await w.row("The shelf, please?");
  assert.match(w.cli("--done", String(one), ANSWER).out, /note #\d+ delivered/);
  const noteId = w.notes()[0].id;
  const d = w.cli("--done", String(two), REWORDED);
  assert.equal(d.code, 0, d.err);
  assert.match(d.out, new RegExp(`^#${two} done; not sent twice: note #${noteId} already says this\\. Nothing to retry\\.`));
  const row = readState(path.join(w.dir, "jobs", "state", "terminal.json")).msgs.find(x => x.id === two);
  assert.ok(row.done); assert.equal(row.answered, noteId);
  const s = w.cli("--say", REWORDED, "--app", "guitar"); assert.equal(s.code, 0); assert.match(s.out, /^not sent twice: note #/);
  assert.equal(w.notes().length, 1);
  const since = Date.now(); assert.deepEqual((await w.http("GET", `/v1/inbox?sent=${since}&app=guitar`)).json, {sent: 0, elsewhere: 0});
  const p = await w.http("POST", "/v1/inbox", {text: REWORDED, from: "terminal", app: "guitar"}); // as the hook posts
  assert.equal(p.status, 200); assert.equal(p.json.repeat, true); assert.equal(p.json.id, noteId); assert.equal(w.notes().length, 1);
  assert.equal((await w.http("GET", `/v1/inbox?sent=${since}&app=guitar`)).json.sent, 1, "a refused repeat counts as said");
  assert.equal((await w.http("GET", "/v1/inbox?sent=soon")).status, 400);
  assert.match(w.cli("--say", REWORDED, "--app", "guitar", "--again").out, /note #\d+ delivered/);
  assert.equal(w.notes().length, 2);
});

const finish = async (w, wid, over = {}) => {
  const ev = async body => { const r = await w.http("POST", "/v1/agents/auto", body); assert.equal(r.status, 200, JSON.stringify(r)); };
  const res = {status: "done", summary: "The shelf holds forty books. It was thirty.", proof: "loaded it with forty books", ...over};
  await ev({event: "spawn", session: "sess-ai-1", toolUseId: "tu_" + wid, description: "Build the shelf", agentType: "general-purpose", prompt: "Steps:\n1. build"});
  await ev({event: "launched", agentId: wid, toolUseId: "tu_" + wid, status: "async_launched"});
  await ev({event: "start", session: "sess-ai-1", agentId: wid, agentType: "general-purpose"});
  await ev({event: "handback", agentId: wid, phase: "post", text: "What I did, at length.\n" + JSON.stringify(res), result: res});
  const state = f => readState(path.join(w.dir, "jobs", "state", f)) || {};
  for (let i = 0; i < 100; i++) { const h = (state("reports.json").agents || {})[wid]; if (h && h.state !== "checking") return {h, note: (state("inbox.json").notes || []).find(x => x.id === h.note), wakes: (state("terminal.json").msgs || []).filter(m => m.kind === "report")}; await new Promise(r => setTimeout(r, 50)); }
  throw new Error("not handled: " + w.B.out().slice(-500));
};
test("C: a finished job's note is marked, folded and silent; its row holds the whole result; a failed one still wakes Claude; the setting shows it in Chat", async t => {
  const w = await world(t);
  const f = await finish(w, "w1");
  assert.equal(f.h.state, "done");
  assert.deepEqual([f.note.from, f.note.about, f.note.routine, f.note.auto], ["bridge", "finished", true, true]);
  const a = (await w.http("GET", "/v1/agents?finished=1")).json.agents.find(x => x.id === "w1");
  assert.equal(a.result.summary, "The shelf holds forty books. It was thirty."); assert.equal(a.result.proof, "loaded it with forty books");
  assert.match(a.report, /^What I did, at length\./);
  assert.equal(finishedRepeat({text: "x", agent: "w1", notes: [f.note], agents: [a]}), null, "Claude writes its own note: no warning");
  const bad = await finish(w, "w2", {status: "failed"});
  assert.equal(bad.h.state, "woken"); assert.equal(bad.wakes.length, 1);
  writeFileSync(path.join(w.dir, "jobs", "state", "settings.json"), JSON.stringify({finishedInChat: true}), {mode: 0o600});
  const shown = await finish(w, "w3");
  assert.equal(shown.note.about, "finished"); assert.equal(shown.note.routine, undefined); assert.equal(shown.note.auto, undefined);
});
