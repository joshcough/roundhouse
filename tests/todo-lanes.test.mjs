// To-do lanes (docs/plans/2026-12-15-lanes-and-counts.md, part 1): a row sits in the lane of whoever has the next move.
// A step may be the user's or Claude's; the first unticked step decides the turn, the tab, the badge and the queue. A
// for-claude row whose first step asked the user used to idle in Claude's tab for days: now that step is his, the row is
// in his lane, and his tick, value or pick sends it back. The `pass` action hands a row over later; "Back to Claude"
// returns one that is not his.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import path from "node:path";
import {todosAdd, todosAct, todosView, todoParts, todoTurn, todoTab, todoOpenStep, todoTurnAt, todosForYouCount, stepAsksUser, todosLanesPass, todosSettle, TODO_MOVES_MAX, TODO_KINDS, TODO_TABS} from "../bridge/todos.mjs";
import {queueReadyRows} from "../bridge/queue.mjs";
import {todoArgs, stepWords, todoReminder} from "../bridge/server.mjs";
import {boardTodoAction} from "../bridge/board.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {pairedApp} from "./helpers/app-key.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const box = () => ({last: 0, next: 0, todos: []});
const NOTE = {title: "Install the note model", kind: "for-claude", why: "about 3 GB", steps: [{text: "Do you use the note model on this Mac?", who: "user", options: ["Yes", "No"]}, "Run the installer", "Prove one take"]};
const add = (b, body = NOTE, now = 1000) => todosAdd(b, body, now, undefined, undefined, {posted: true});
const served = (b, id) => todosView(b).todos.find(x => x.id === id);
const act = (b, id, action, body, mine, now = 5000) => todosAct(b, id, action, now, body, () => null, () => null, mine);

test("turn: the first unticked step's owner, else the row's kind; Later keeps its tab; every old row reads as before", () => {
  const b = box();
  const kinds = {};
  for (const kind of ["for-you", "for-claude", "open"]) kinds[kind] = todosAdd(b, {title: kind, kind, detail: "d"}, 1);
  assert.deepEqual(Object.values(kinds).map(t => [todoTurn(t), todoTab(t)]), [["you", "forYou"], ["claude", "forClaude"], ["later", "open"]]);
  const plain = todosAdd(b, {title: "old steps", kind: "for-claude", steps: ["a", "!b"]}, 2);
  assert.equal(todoTurn(plain), "claude", "steps with no owner: the kind decides");
  const t = add(b);
  assert.deepEqual([todoTurn(t), todoTab(t)], ["you", "forYou"], "a for-claude row whose open step is his sits in his lane");
  const mine = todosAdd(b, {title: "Ship the store build", kind: "for-you", steps: [{text: "Upload the build", who: "claude"}, "Submit it"]}, 3);
  assert.deepEqual([todoTurn(mine), todoTab(mine)], ["claude", "forClaude"], "a for-you row can start with Claude's step");
  const later = todosAdd(b, {title: "someday", kind: "open", steps: [{text: "Decide", who: "user"}]}, 4);
  assert.equal(todoTab(later), "open");
  const done = todosAdd(b, {title: "x", kind: "for-claude", detail: "d"}, 5); act(b, done.id, "done", {}, false);
  assert.equal(todoTurn(done), null);
});

test("parts: who and options are checked; a user step is always a tell step", () => {
  assert.deepEqual(todoParts({steps: [{text: "Pick", who: "user", options: [" Yes ", "No"]}, {text: "Do it", who: "claude"}, "plain"]}), {steps: ["Pick", "Do it", "plain"], stepMeta: [{who: "user", tell: true, options: ["Yes", "No"]}, {who: "claude"}, {}]});
  assert.deepEqual(todoParts({steps: [{text: "Pick", who: "you"}]}).stepMeta, [{who: "user", tell: true}]);
  const no = (steps, re) => assert.throws(() => todoParts({steps}), e => e.code === 400 && re.test(e.message), String(re));
  no([{text: "x", who: "sam"}], /user or claude/);
  no([{text: "x", who: "user", options: ["only"]}], /2 to 4/);
  no([{text: "x", who: "user", options: ["a", "b", "c", "d", "e"]}], /2 to 4/);
  no([{text: "x", who: "user", options: ["Yes", "yes"]}], /same/);
  no([{text: "x", who: "claude", options: ["a", "b"]}], /user answers/);
  no([{text: "x", options: ["a", "b"]}], /user answers/);
  no([{text: "x", who: "user", options: ["a", "b"], input: "Name"}], /not both/);
});

test("served: turn, turnAt and yourStep on his move; the counts, the badge and the queue follow the turn", () => {
  const b = box();
  const t = add(b), other = todosAdd(b, {title: "Refresh the README", kind: "for-claude", detail: "d"}, 1100);
  const v = served(b, t.id);
  assert.deepEqual([v.turn, v.tab, v.turnAt], ["you", "forYou", 1000]);
  assert.deepEqual(v.yourStep, {n: 1, of: 3, text: "Do you use the note model on this Mac?", options: ["Yes", "No"], then: ["Run the installer", "Prove one take"], back: true});
  assert.deepEqual(v.stepState[0], {done: false, tell: true, who: "user", options: ["Yes", "No"]});
  assert.deepEqual((({idle, ...c}) => c)(todosView(b).counts), {forYou: 1, forClaude: 1, open: 0, catchUp: 0, reviews: 0, reviewsBy: {}});
  assert.equal(todosForYouCount(b), 1, "the badge counts it");
  assert.deepEqual(queueReadyRows(b).map(x => x.id), [other.id], "QUEUE READY never names a row waiting on him");
  assert.ok(!todoReminder(b.todos).includes("#" + t.id + " "), "nor the tick reminder");
  assert.equal(served(b, other.id).yourStep, undefined);
  assert.equal(served(b, other.id).turn, "claude");
});

test("his pick sends the row back: the step is ticked with the choice, the turn is Claude's, the move is kept", () => {
  const b = box();
  const t = add(b);
  assert.throws(() => act(b, t.id, "step", {step: 1, done: true}, true), e => e.code === 400 && /one of: Yes, No/.test(e.message));
  assert.throws(() => act(b, t.id, "step", {step: 1, done: true, value: "Maybe"}, true), e => e.code === 400);
  t.pushedAt = 4000;
  const r = act(b, t.id, "step", {step: 1, done: true, value: "yes"}, true);
  assert.deepEqual([r.changed, r.turned, r.step.value, r.step.tell], [true, "claude", "Yes", true]);
  const v = served(b, t.id);
  assert.deepEqual([v.turn, v.tab, v.turnAt, v.yourStep], ["claude", "forClaude", 5000, undefined]);
  assert.deepEqual(v.moves, [{to: "claude", at: 5000, by: "user", step: 1}]);
  assert.equal(t.pushedAt, undefined, "the next hand-over pushes again");
  assert.deepEqual(queueReadyRows(b).map(x => x.id), [t.id]);
  assert.equal(todosForYouCount(b), 0);
  const back = act(b, t.id, "step", {step: 1, done: false}, false, 6000); // un-ticked: it is his move again
  assert.equal(back.turned, "you");
  assert.equal(served(b, t.id).moves.length, 2);
});

test("Claude's tick of its own step hands the row to him when his step is next", () => {
  const b = box();
  const t = add(b, {title: "Ship it", kind: "for-you", steps: [{text: "Upload the build", who: "claude"}, {text: "Submit it for review", who: "user"}]});
  assert.equal(todoTurn(t), "claude");
  const r = act(b, t.id, "step", {step: 1, done: true}, false);
  assert.equal(r.turned, "you");
  assert.deepEqual(served(b, t.id).yourStep, {n: 2, of: 2, text: "Submit it for review"});
});

test("pass to the user: Claude puts his step before the first unticked one; never his own tap; a retry adds nothing", () => {
  const b = box();
  const t = todosAdd(b, {title: "Install the note model", kind: "for-claude", steps: ["Download it", "Run the installer"]}, 1000);
  act(b, t.id, "step", {step: 1, done: true}, false, 2000);
  assert.throws(() => act(b, t.id, "pass", {to: "user", step: "Which disk?"}, true), e => e.code === 403);
  assert.throws(() => act(b, t.id, "pass", {to: "user"}, false), e => e.code === 400 && /needs the step/.test(e.message));
  assert.throws(() => act(b, t.id, "pass", {to: "nobody", step: "x"}, false), e => e.code === 400);
  const r = act(b, t.id, "pass", {to: "user", step: "Which disk should it go on?", input: "Disk name"}, false, 3000);
  assert.deepEqual([r.changed, r.turned, r.passed], [true, "you", {n: 2, of: 3, text: "Which disk should it go on?", to: "user"}]);
  assert.deepEqual(t.steps, ["Download it", "Which disk should it go on?", "Run the installer"]);
  assert.match(t.detail, /2\. Which disk should it go on\?/, "the detail text follows the steps");
  assert.deepEqual(served(b, t.id).yourStep, {n: 2, of: 3, text: "Which disk should it go on?", input: "Disk name", then: ["Run the installer"], back: true});
  assert.equal(act(b, t.id, "pass", {to: "user", step: "Which disk should it go on?"}, false).changed, false);
  const tick = act(b, t.id, "step", {step: 2, done: true, value: "Fast SSD"}, true, 4000);
  assert.deepEqual([tick.turned, tick.step.value], ["claude", "Fast SSD"]);
  // a row with a plain detail keeps its words as the why
  const p = todosAdd(b, {title: "Plain", kind: "for-claude", detail: "Because the cache is stale."}, 1);
  act(b, p.id, "pass", {to: "user", step: "OK to clear the cache?", options: ["Yes", "No"]}, false);
  assert.deepEqual([p.why, p.steps, todoTurn(p)], ["Because the cache is stale.", ["OK to clear the cache?"], "you"]);
  // not on a done row, a question, a result or a source's row
  const d = todosAdd(b, {title: "done", kind: "for-claude", detail: "d"}, 1); act(b, d.id, "done", {}, false);
  assert.throws(() => act(b, d.id, "pass", {to: "user", step: "x"}, false), e => e.code === 400 && /done/.test(e.message));
});

test("Back to Claude: his tap returns a step that is not his, with a reason; only on a for-claude row waiting on him", () => {
  const b = box();
  const t = add(b);
  assert.throws(() => act(b, t.id, "pass", {to: "claude"}, false), e => e.code === 403, "never the CLI");
  const r = act(b, t.id, "pass", {to: "claude", text: "  You can check that yourself:  ls ~/models "}, true);
  assert.deepEqual([r.changed, r.turned], [true, "claude"]);
  assert.deepEqual(r.passed, {n: 1, of: 3, text: "Do you use the note model on this Mac?", to: "claude", note: "You can check that yourself: ls ~/models"});
  const v = served(b, t.id);
  assert.deepEqual([v.turn, v.tab], ["claude", "forClaude"]);
  assert.deepEqual(v.stepState[0], {done: false, tell: false, who: "claude", back: true});
  assert.deepEqual(v.moves, [{to: "claude", at: 5000, by: "user", step: 1}]);
  assert.throws(() => act(b, t.id, "pass", {to: "claude"}, true), e => e.code === 400 && /not waiting on you/.test(e.message));
  const mine = todosAdd(b, {title: "Sign in", kind: "for-you", steps: [{text: "Sign in to the store", who: "user"}]}, 1);
  assert.throws(() => act(b, mine.id, "pass", {to: "claude"}, true), e => e.code === 400 && /not Claude's row/.test(e.message));
});

test("the moves kept are the last 20; turnAt falls back to readyAt, then the row's birth", () => {
  const b = box();
  const t = add(b);
  for (let i = 0; i < 15; i++) { act(b, t.id, "step", {step: 1, done: true, value: "Yes"}, true, 10000 + i * 2); act(b, t.id, "step", {step: 1, done: false}, true, 10001 + i * 2); }
  assert.equal(t.moves.length, TODO_MOVES_MAX);
  assert.equal(todoTurnAt({created: 7}), 7);
  assert.equal(todoTurnAt({created: 7, readyAt: 9}), 9);
  assert.equal(todoTurnAt({created: 7, readyAt: 9, turnAt: 12}), 12);
});

test("a step that asks the user is recognised: ask, check with, confirm with, wait for, get ... from, only when he says", () => {
  for (const s of ["Ask the user if he uses the note model here", "ask him which icon", "Check with the user before deleting", "Confirm with you that the name is right", "Wait for the user to plug in the iPad", "Get the App Store login from the user", "Only when the user says: hand the cutover plan to the work side", "Only after the user approves the plan", "!Ask them for the code"]) assert.equal(stepAsksUser(s), true, s);
  for (const s of ["Run the installer", "Ask the reviewer agent for a second look", "Wait for CI", "Check with your eyes that the picture loads", "Get the token from the keychain", "Tell the user it is done", "Ask yourself whether it is needed", "Only when the tests pass", "The user: tap Allow"]) assert.equal(stepAsksUser(s), false, s);
});

test("the pass over stored rows: a Claude row's step that asks him becomes his (Yes / No on a yes-or-no question); a second pass changes nothing", () => {
  const b = box();
  const a = todosAdd(b, {title: "Install the note model", kind: "for-claude", steps: ["Ask the user if he uses the note model here", "Run the installer"]}, 1000);
  const c = todosAdd(b, {title: "Cutover", kind: "for-claude", steps: ["Write the plan", "Only when the user says: hand the cutover plan to the work side"]}, 2000);
  const fine = todosAdd(b, {title: "README", kind: "for-claude", steps: ["Read it", "Rewrite it"]}, 3000);
  const his = todosAdd(b, {title: "Mine", kind: "for-you", steps: ["Ask the user nothing"]}, 4000);
  const dry = todosLanesPass(b, 9000, {dry: true});
  assert.deepEqual(dry.map(x => [x.id, x.step, x.options || null]), [[a.id, 1, ["Yes", "No"]], [c.id, 2, null]]);
  assert.equal(todoTurn(a), "claude", "a dry run changes nothing");
  assert.deepEqual(todosLanesPass(b, 9000).map(x => x.id), [a.id, c.id]);
  assert.deepEqual([todoTurn(a), todoTurn(c), todoTurn(fine), todoTurn(his)], ["you", "claude", "claude", "you"], "#c's first step is still Claude's");
  assert.deepEqual(served(b, a.id).yourStep, {n: 1, of: 2, text: "Ask the user if he uses the note model here", options: ["Yes", "No"], then: ["Run the installer"], back: true});
  assert.equal(served(b, a.id).turnAt, 1000, "its age is honest: it was his move all along");
  assert.deepEqual(todosLanesPass(b, 9999), []);
  act(b, c.id, "step", {step: 1, done: true}, false);
  assert.equal(todoTurn(c), "you");
});

test("a row blocked by a wait is not counted on the badge even when the turn is his", () => {
  const b = box();
  const first = todosAdd(b, {title: "first", kind: "for-claude", detail: "d"}, 1);
  const t = todosAdd(b, {...NOTE, blockedBy: [String(first.id)]}, 2);
  todosSettle(b, [], 3);
  assert.equal(todoTurn(t), "you");
  assert.equal(todosForYouCount(b), 0);
});

test("CLI: --step-you / --step-claude / --step-options at add; --todo-pass later", () => {
  assert.deepEqual(stepWords(["--todo-add", "T", "--step-you", "Do you use it?", "--step-options", "Yes|No", "--step-claude", "Install it", "--step", "plain", "--step-you", "Name it", "--step-input", "Name"]),
    [{text: "Do you use it?", who: "user", options: ["Yes", "No"]}, {text: "Install it", who: "claude"}, {text: "plain"}, {text: "Name it", who: "user", input: "Name"}]);
  assert.throws(() => stepWords(["--step", "a", "--step-options", "Yes|No"]), /--step-you before it/);
  assert.throws(() => stepWords(["--step-options", "Yes|No"]), /--step-you before it/);
  const ta = argv => todoArgs(argv, argv[0], () => null, "/");
  assert.deepEqual(ta(["--todo-add", "T", "--kind", "for-claude", "--step-you", "Do you use it?", "--step-options", "Yes|No", "--step", "Install it"]).body, {title: "T", steps: [{text: "Do you use it?", who: "user", options: ["Yes", "No"]}, "Install it"], kind: "for-claude"});
  assert.deepEqual(ta(["--todo-pass", "#7", "Which disk?", "--step-input", "Disk name"]), {method: "POST", path: "/v1/todos/7/action", body: {action: "pass", to: "user", step: "Which disk?", input: "Disk name"}});
  assert.throws(() => ta(["--todo-pass", "7"]), /what he must do or answer|needs the step/);
});

test("issue #352: a for-you row added with plain --step lines is in his lane (Needs you) and counted", () => {
  const b = box();
  const {body} = todoArgs(["--todo-add", "Make a UAT ticket for DevOps", "--why", "DevOps needs it", "--step", "Read the thread", "--step", "Create the ticket", "--from-msg", "486"], "--todo-add", () => null, "/");
  const t = add(b, body);
  const r = served(b, t.id);
  assert.deepEqual([t.kind, r.turn, r.tab], ["for-you", "you", "forYou"]);
  assert.equal(todosView(b).counts.forYou, 1);
  assert.equal(todosForYouCount(b), 1);
});

test("issue #352: no row shape falls in no tab: every row the bridge serves is on exactly one of the five", () => {
  const b = box();
  const stepSets = [undefined, ["a", "b"], [{text: "a", who: "user"}, "b"], [{text: "a", who: "claude"}, "b"], [{text: "a", who: "claude"}, {text: "b", who: "user"}]];
  let n = 0;
  for (const kind of [...TODO_KINDS, "for-me", "for-ai", "undecided"]) for (const steps of stepSets) for (const end of ["open", "later", "ticked", "done", "seen"]) {
    if (kind === "result" && end !== "open") continue; // a result is born done
    const t = todosAdd(b, {title: kind + " " + n++, kind, why: "w", ...(steps ? {steps} : {})}, 1000 + n);
    if (end === "later" && ["for-you", "for-claude"].includes(t.kind)) act(b, t.id, "later", {}, true);
    if (end === "ticked" && t.steps) act(b, t.id, "step", {step: 1, done: true}, false);
    if (end === "done" || end === "seen") act(b, t.id, "done", {}, true);
    if (end === "seen") act(b, t.id, "seen", {}, true);
  }
  const rows = todosView(b).todos;
  assert.ok(rows.length > 50);
  const lost = rows.filter(r => !TODO_TABS.includes(r.tab));
  assert.deepEqual(lost.map(r => [r.id, r.kind, r.tab]), []);
  for (const t of b.todos) assert.equal(rows.find(r => r.id === t.id).tab, todoTab(t));
  // an open row in his lane is on For you; one in Claude's on For Claude: the lane and the tab never disagree
  for (const r of rows.filter(x => !x.done)) assert.equal(r.tab, r.turn === "you" ? "forYou" : r.turn === "claude" ? "forClaude" : "open", "#" + r.id + " " + r.title);
});

test("board: only Back to Claude passes from a page", () => {
  const j = "application/json";
  assert.deepEqual(boardTodoAction(j, JSON.stringify({action: "pass", to: "claude", text: " not mine "})), {action: "pass", to: "claude", text: " not mine "});
  assert.deepEqual(boardTodoAction(j, JSON.stringify({action: "pass", to: "claude"})), {action: "pass", to: "claude"});
  assert.equal(boardTodoAction(j, JSON.stringify({action: "pass", to: "user", step: "x"})).error[0], 403);
});

// ---------------------------------------------------------------- a real bridge
function startBridge(t) {
  const jobs = tempDir(t, "nr-todolanes-"), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: ""}});
    let out = "";
    stopFirst(t, child);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({base: "http://127.0.0.1:" + port, jobs}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
}
const call = async (B, method, p, body, headers = {}) => {
  const r = await fetch(B.base + p, {method, headers: {"content-type": "application/json", ...headers}, ...(body !== undefined ? {body: JSON.stringify(body)} : {})});
  let j = null; try { j = await r.json(); } catch (err) { /* none */ }
  return {status: r.status, body: j};
};

test("bridge: a Claude row with his step is in his tab; his pick tells Claude and moves it back; Back to Claude carries his reason", async t => {
  const B = await startBridge(t);
  const APP = pairedApp(path.join(B.jobs, "state"));
  const msgs = async () => (await call(B, "GET", "/v1/terminal?since=0")).body.msgs || [];
  const id = (await call(B, "POST", "/v1/todos", NOTE)).body.todo.id;
  let page = (await call(B, "GET", "/v1/todos")).body;
  assert.deepEqual([page.todos[0].tab, page.todos[0].turn, page.counts.forYou, page.counts.forClaude], ["forYou", "you", 1, 0]);
  assert.equal((await call(B, "POST", "/v1/todos/" + id + "/action", {action: "pass", to: "claude"})).status, 403, "the CLI never sends a row back for him");
  const pick = await call(B, "POST", "/v1/todos/" + id + "/action", {action: "step", step: 1, done: true, value: "Yes"}, APP);
  assert.deepEqual([pick.status, pick.body.todo.tab, pick.body.todo.turn], [200, "forClaude", "claude"]);
  let m = await msgs();
  assert.equal(m.length, 1);
  assert.match(m[0].text, /^ticked: "Yes"/);
  assert.deepEqual([m[0].replyTo.id, m[0].replyTo.step.n], [id, 1]);
  // Claude hands it over again; he sends it back with a reason
  const pass = await call(B, "POST", "/v1/todos/" + id + "/action", {action: "pass", to: "user", step: "Plug in the fast disk"});
  assert.deepEqual([pass.status, pass.body.todo.tab, pass.body.todo.yourStep.n], [200, "forYou", 2]);
  assert.equal((await call(B, "POST", "/v1/todos/" + id + "/action", {action: "pass", to: "user", step: "x"}, APP)).status, 403, "never his tap");
  const back = await call(B, "POST", "/v1/todos/" + id + "/action", {action: "pass", to: "claude", text: "It is plugged in already"}, APP);
  assert.deepEqual([back.status, back.body.todo.tab], [200, "forClaude"]);
  m = await msgs();
  assert.equal(m.length, 2);
  assert.equal(m[1].text, 'sent back to Claude: "It is plugged in already"');
  assert.deepEqual([m[1].replyTo.kind, m[1].replyTo.id, m[1].replyTo.step.n], ["todo", id, 2]);
});
