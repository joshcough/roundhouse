// tests/todo-questions.test.mjs — open questions as To do rows (docs/plans/2026-12-11-todo-questions.md): todos.mjs
// todosQuestionCards / todosNoteQuestions / todosQuestionsAnswered, and on a real bridge: a question card makes a row and
// its answer ticks it, a closed card's row is ticked with how it ended, a --say note's QUESTION: lines make rows that his reply ticks, and
// neither the CLI's tick nor a send without an app's header touches them.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {todosAdd, todosAct, todosView, todosText, todosSync, todosQuestionCards, todosNoteQuestions, todosQuestionsAnswered, todosQuestionsExpire, noteQuestions, noteQuestion, noteQuestionsFull, questionContext, questionRefusal, questionNote, QUESTION_CONTEXT_MAX, questionOutcome, TODOS_OPEN_MAX, TODOS_DONE_MAX, TODO_QUESTION_NOTE_MAX, TODO_QUESTION_CARDS_MAX, TODO_QUESTION_DONE_MAX, questionReopenable} from "../bridge/todos.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {pairedApp} from "./helpers/app-key.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const box = () => ({last: 0, next: 0, todos: []});
const card = (id, over = {}) => ({id, app: "chat", questions: [{question: "Which branch?", options: [{label: "main", description: "the default"}, {label: "release"}]}], ...over});

test("noteQuestions: only lines that start with QUESTION:, the prefix cut", () => {
  assert.deepEqual(noteQuestions("built it\nQUESTION: ship it?\nmid QUESTION: no\nQUESTION:   which   icon?\nQUESTION:"), ["ship it?", "which icon?"]);
  assert.deepEqual(noteQuestions(""), []);
});

test("todosQuestionCards: a row per open card; answered, expired, withdrawn or lost ticks it with how; a re-posted card reopens its row", () => {
  const b = box();
  todosAdd(b, {title: "Mine"}, 1);
  const r = todosQuestionCards(b, [card("card-aaaaaa"), card("card-bbbbbb", {questions: [{question: "Q1", options: [{label: "a"}]}, {question: "Q2", options: [{label: "b"}]}]})], 10);
  assert.deepEqual(r.added, [2, 3]);
  const t = b.todos.find(x => x.id === 2);
  assert.deepEqual({source: t.source, kind: t.kind, ext: t.ext, ask: t.ask, app: t.app, options: t.options, title: t.title}, {source: "question", kind: "for-you", ext: "question:ask:card-aaaaaa", ask: "card-aaaaaa", app: "chat", options: ["main", "release"], title: "Which branch?"});
  assert.match(t.detail, /- main: the default/);
  assert.equal(b.todos.find(x => x.id === 3).title, "Q1 (+1 more)");
  const last = b.last;
  assert.deepEqual(todosQuestionCards(b, [card("card-aaaaaa"), card("card-bbbbbb")], 11), {added: [], done: [], removed: [], reopened: [], skipped: []});
  assert.equal(b.last, last, "nothing moved: nothing to save");
  const st = {"card-aaaaaa": {status: "answered", answers: {"Which branch?": "main"}}, "card-bbbbbb": "expired"};
  const r2 = todosQuestionCards(b, [], 20, id => st[id]);
  assert.deepEqual(r2.done, [2, 3]); assert.deepEqual(r2.removed, []);
  const pick = id => { const x = b.todos.find(y => y.id === id); return [x.done, x.doneBy, x.outcome, x.doneNote]; };
  assert.deepEqual(pick(2), [true, "source", "answered", "Answered: main"]);
  assert.deepEqual(pick(3), [true, "source", "timed out", "Timed out, unanswered: Claude went on with its own default"], "an unanswered card's row moves to done, saying so");
  assert.deepEqual(todosQuestionCards(b, [card("card-aaaaaa")], 30).reopened, [2], "the hook re-posted after a restart: open again, not a second row");
  assert.equal(b.todos.filter(x => x.ext === "question:ask:card-aaaaaa").length, 1);
  const re = b.todos.find(x => x.id === 2);
  assert.deepEqual([re.done, re.outcome, re.doneNote, re.doneAt], [false, undefined, undefined, undefined], "reopened: no stale status left on it");
  // withdrawn (gone) and lost to a restart (the bridge no longer knows the card)
  const c = box();
  todosQuestionCards(c, [card("card-cccccc"), card("card-dddddd")], 1);
  todosQuestionCards(c, [], 2, id => id === "card-cccccc" ? {status: "gone"} : "");
  assert.deepEqual(c.todos.map(x => [x.done, x.outcome]), [[true, "withdrawn"], [true, "closed"]]);
  assert.match(c.todos[1].doneNote, /restarted/);
  assert.deepEqual(todosQuestionCards(c, [card("card-dddddd")], 3).reopened, [2], "a card lost to a restart and re-posted opens its row again");
  assert.equal(c.todos.filter(x => !x.done).length, 1);
  assert.match(todosText(todosView(c).todos, {all: true}), /#1 \[done\] \[for you\] \[question\] Which branch\? \(chat\) · Withdrawn/);
  assert.equal(b.todos.find(x => x.id === 1).done, false, "his own row untouched");
});

test("card rows: hand actions are refused; --todo-list says [question]; not counted under the 200-open cap", () => {
  const b = box();
  todosQuestionCards(b, [card("card-aaaaaa")], 1);
  for (const a of ["done", "undo", "delete", "foryou"]) assert.throws(() => todosAct(b, 1, a, 2), e => e.code === 400 && /question card/.test(e.message));
  todosNoteQuestions(b, {id: 5, text: "QUESTION: ok?"}, 2);
  for (const id of [1, 2]) for (const [a, body] of [["block", {closesOn: "agent:x"}], ["closes", {closesOn: "agent:x"}], ["order", {order: 1}], ["unblock", {}]]) assert.throws(() => todosAct(b, id, a, 2, body), e => e.code === 400 && /question to him/.test(e.message), a + " on #" + id);
  assert.match(todosText(todosView(b).todos), /#1 \[for you\] \[question\] Which branch\?/);
  for (let i = 0; i < TODOS_OPEN_MAX; i++) todosAdd(b, {title: "t" + i}, 3);
  assert.throws(() => todosAdd(b, {title: "one too many"}, 4), e => e.code === 409);
  const c = box();
  todosQuestionCards(c, Array.from({length: TODO_QUESTION_CARDS_MAX + 2}, (_, i) => card("card-" + String(i).padStart(6, "0"))), 1);
  assert.equal(c.todos.length, TODO_QUESTION_CARDS_MAX);
  assert.doesNotThrow(() => todosSync(c, {source: "issue", repos: ["o/r"], rows: [{ext: "issue:github:o/r#1", title: "x", repo: "o/r"}]}, 2), "question rows never block a sync");
});

test("todosNoteQuestions: a row per line; the same words again point at the newer note; past 50 the oldest go; only an option pick ticks", () => {
  const b = box();
  const r = todosNoteQuestions(b, {id: 7, app: "chat", text: "done\nQUESTION: ship it? Options: yes (recommended) | no\nQUESTION: which icon? Options: red | blue (recommended)"}, 1);
  assert.deepEqual(r.added, [1, 2]);
  assert.deepEqual(b.todos.map(t => [t.ext, t.note, t.title, t.app, t.ask]), [["question:note:7:0", 7, "ship it? Options: yes (recommended) | no", "chat", undefined], ["question:note:7:1", 7, "which icon? Options: red | blue (recommended)", "chat", undefined]]);
  assert.deepEqual(todosNoteQuestions(b, {id: 7, app: "chat", text: "QUESTION: ship it? Options: yes (recommended) | no"}, 2), {added: [], updated: [], removed: []}, "the same note again: nothing");
  assert.deepEqual(todosNoteQuestions(b, {id: 9, app: "chat", text: "QUESTION: ship it? Options: yes (recommended) | no"}, 3).updated, [1], "asked again: the open row points at note 9");
  assert.equal(b.todos.find(t => t.id === 1).note, 9);
  assert.deepEqual(todosNoteQuestions(b, {id: 10, app: "other", text: "QUESTION: ship it? Options: yes (recommended) | no"}, 4).added, [3], "another app: its own row");
  assert.deepEqual(todosQuestionsAnswered(b, {note: 7}, 5), [], "to-do #683: a reply with no words picks nothing");
  assert.deepEqual(todosQuestionsAnswered(b, {note: 7}, 5, "hmm, not sure, tell me more about blue"), [], "to-do #683: a reply that is not an option only links to the row");
  assert.deepEqual(todosQuestionsAnswered(b, {note: 7}, 5, "  Blue (Recommended) "), [2], "a pick on note 7: its row with that option (row 1 now belongs to note 9)");
  assert.deepEqual([b.todos.find(t => t.id === 2).doneNote, b.todos.find(t => t.id === 2).outcome, b.todos.find(t => t.id === 2).picked], ["Answered: blue", "answered", "blue"]);
  assert.deepEqual(todosQuestionsAnswered(b, {todo: 1}, 6, "why do you ask?"), [], "to-do #683: a reply on the row is not its answer");
  assert.equal(b.todos.find(t => t.id === 1).done, false);
  assert.deepEqual(todosQuestionsAnswered(b, {todo: 1}, 6, "yes"), [1], "an option picked on the row");
  todosQuestionCards(b, [card("card-aaaaaa")], 7);
  assert.deepEqual(todosQuestionsAnswered(b, {todo: 4}, 8, "main"), [], "a card row is never ticked by a chat reply");
  assert.deepEqual(todosQuestionsAnswered(b, {todo: 3}, 8, "no"), [3]);
  assert.doesNotThrow(() => todosAct(b, 3, "undo", 9), "a note row may be un-ticked by hand");
  assert.equal(b.todos.find(t => t.id === 3).outcome, undefined, "un-ticked: its status goes");
  const c = box();
  for (let i = 1; i <= TODO_QUESTION_NOTE_MAX + 3; i++) todosNoteQuestions(c, {id: i, text: "QUESTION: q" + i}, i);
  const open = c.todos.filter(t => !t.done);
  assert.equal(open.length, TODO_QUESTION_NOTE_MAX);
  assert.equal(open[0].title, "q4", "the oldest left the open list");
  assert.deepEqual(c.todos.filter(t => t.done).map(t => [t.title, t.outcome]), [["q1", "superseded"], ["q2", "superseded"], ["q3", "superseded"]], "superseded rows are done, saying so");
});

test("questionOutcome: the status chip and the line under it", () => {
  assert.deepEqual(questionOutcome("answered", {"Which branch?": "main"}), {outcome: "answered", doneNote: "Answered: main"});
  assert.deepEqual(questionOutcome("answered", {"A?": "x", "B?": ["y", "z"]}), {outcome: "answered", doneNote: "Answered: A? \u2192 x; B? \u2192 y, z"});
  assert.deepEqual(questionOutcome("answered"), {outcome: "answered", doneNote: "Answered"});
  assert.equal(questionOutcome("expired").outcome, "timed out");
  assert.equal(questionOutcome("gone").outcome, "withdrawn");
  assert.equal(questionOutcome("").outcome, "closed");
  assert.ok(questionOutcome("answered", {q: "a".repeat(1000)}).doneNote.length <= 300);
});

test("done cap: done question rows have their own cap and never push his own done rows out", () => {
  const b = box();
  for (let i = 0; i < TODOS_DONE_MAX; i++) { const t = todosAdd(b, {title: "mine" + i}, i); todosAct(b, t.id, "done", 1000 + i); }
  const n = TODO_QUESTION_DONE_MAX + 5;
  for (let i = 0; i < n; i++) {
    const id = "card-" + String(i).padStart(6, "0");
    todosQuestionCards(b, [card(id)], 5000 + i);
    todosQuestionCards(b, [], 6000 + i, () => "expired");
  }
  assert.equal(b.todos.filter(t => t.done && t.source !== "question").length, TODOS_DONE_MAX, "all 200 of his done rows stay");
  const q = b.todos.filter(t => t.done && t.source === "question");
  assert.equal(q.length, TODO_QUESTION_DONE_MAX, "question rows capped on their own");
  assert.equal(q.some(t => t.ask === "card-000000"), false, "the oldest done question went first");
  assert.equal(q.some(t => t.ask === "card-" + String(n - 1).padStart(6, "0")), true);
  const m = todosAdd(b, {title: "one more of mine"}, 9000); todosAct(b, m.id, "done", 9001);
  assert.equal(b.todos.filter(t => t.done && t.source === "question").length, TODO_QUESTION_DONE_MAX, "his tick drops his own oldest, not a question");
  assert.equal(b.todos.some(t => t.title === "mine0"), false);
});

// ---------------------------------------------------------------- expiry, defaults, "decided by Claude" (docs/plans/2026-12-11-question-expiry.md)
test("noteQuestion: the bracket, Options:, defaults and expiry", () => {
  const H = 3600000;
  assert.deepEqual(noteQuestion(" Ship it?"), {title: "Ship it?", options: [], expiresIn: 2 * H}, "no bracket: 2 h, no default");
  assert.deepEqual(noteQuestion(" Merge now or wait? [default: wait; expires: 30m]"), {title: "Merge now or wait?", options: [], default: "wait", expiresIn: 30 * 60000});
  assert.deepEqual(noteQuestion(" Which? Options: red | blue (Recommended) | green"), {title: "Which? Options: red | blue (Recommended) | green", options: ["red", "blue", "green"], recommended: "blue", default: "blue", expiresIn: 2 * H}, "(Recommended) wins over the first; the marker leaves the option");
  assert.equal(noteQuestion(" Which? Options: red | blue").default, "red", "else the first option");
  assert.equal(noteQuestion(" Which? Options: red | blue [EXPIRES: 1d; Default: blue]").default, "blue", "the bracket's default wins; keys any case, either order");
  assert.equal(noteQuestion(" Which? Options: red | blue [EXPIRES: 1d; Default: blue]").expiresIn, 24 * H);
  assert.equal(noteQuestion(" Pay for it? [expires: never]").expiresIn, 0, "never");
  assert.equal(noteQuestion(" x [expires: soon]").expiresIn, 2 * H, "unreadable: 2 h");
  assert.equal(noteQuestion(" x [expires: 1s]").expiresIn, 5 * 60000, "clamped to 5 min");
  assert.equal(noteQuestion(" x [expires: 1s]", {minMs: 1000}).expiresIn, 1000);
  assert.equal(noteQuestion(" x [expires: 30d]").expiresIn, 7 * 24 * H, "clamped to 7 days");
  assert.equal(noteQuestion(" Look at [this thing]").title, "Look at [this thing]", "a bracket with no default:/expires: stays in the title");
  assert.deepEqual(noteQuestions("QUESTION: a? [default: x]\nQUESTION: b?"), ["a?", "b?"]);
});

test("note rows carry expiresAt/default; expiry ticks once with what Claude went with; a late pick answers it; undo clears expiry", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: "QUESTION: Merge now? [default: wait; expires: 30m]\nQUESTION: Icon? Options: red | blue\nQUESTION: Ship? [expires: never]"}, 1000);
  const [m, i, s] = b.todos;
  assert.deepEqual([m.expiresAt, m.default, i.expiresAt, i.default, i.options, s.expiresAt, s.default], [1000 + 30 * 60000, "wait", 1000 + 2 * 3600000, "red", ["red", "blue"], undefined, undefined]);
  assert.deepEqual(todosQuestionsExpire(b, 1000 + 30 * 60000 - 1), [], "not yet");
  assert.deepEqual(todosQuestionsExpire(b, 1000 + 30 * 60000), [{id: m.id, app: "chat", title: "Merge now?", default: "wait"}]);
  assert.deepEqual([m.done, m.outcome, m.doneNote, m.doneBy], [true, "timed out", "Claude went with: wait", "source"]);
  assert.deepEqual(todosQuestionsExpire(b, 1e12).map(x => x.id), [i.id], "once only; never-expiring rows stay");
  assert.equal(s.done, false);
  assert.deepEqual(todosQuestionsAnswered(b, {todo: i.id}, 5e12, "what does blue look like?"), [], "to-do #683: a late reply that picks nothing leaves it timed out");
  assert.equal(i.outcome, "timed out");
  assert.deepEqual(todosQuestionsAnswered(b, {todo: i.id}, 5e12, "blue"), [i.id], "his late pick turns it into his answer");
  assert.deepEqual([i.outcome, i.doneNote], ["answered", "Answered: blue (after: Claude went with: red)"]);
  todosAct(b, i.id, "undo", 6e12);
  assert.deepEqual([i.done, i.expiresAt, i.outcome], [false, undefined, undefined], "his un-tick: open, no expiry");
  assert.deepEqual(todosQuestionsExpire(b, 9e12), []);
  const legacy = {id: ++b.next, title: "old", kind: "for-you", created: 1, done: false, source: "question", ext: "question:note:1:0", note: 1};
  b.todos.push(legacy);
  assert.deepEqual(todosQuestionsExpire(b, 9e12), [], "rows made before expiry never expire");
});

test("decide: the asker closes its own note question; never 'answered'; card rows refused; records a no-default pick once", () => {
  const b = box();
  todosNoteQuestions(b, {id: 8, app: "chat", text: "QUESTION: A?\nQUESTION: B?\nQUESTION: C? Options: x | y"}, 1000);
  const [a, bb, c] = b.todos;
  assert.throws(() => todosAct(b, a.id, "decide", 2000, {}), /--decided/);
  todosAct(b, a.id, "decide", 2000, {decided: "went with blue"});
  assert.deepEqual([a.done, a.outcome, a.doneNote, a.doneBy], [true, "decided by Claude", "Claude decided: went with blue", "source"]);
  assert.throws(() => todosAct(b, a.id, "decide", 2001, {decided: "again"}), /closed already/);
  todosQuestionsExpire(b, 1e12); // B has no default; C defaults to x
  assert.equal(bb.doneNote, "Timed out: Claude picks its own default");
  todosAct(b, bb.id, "decide", 1e12 + 1, {decided: "kept it"});
  assert.deepEqual([bb.outcome, bb.doneNote], ["timed out", "Claude went with: kept it"], "its pick recorded; still timed out, not answered");
  assert.throws(() => todosAct(b, bb.id, "decide", 1e12 + 2, {decided: "other"}), /closed already/, "once only");
  assert.throws(() => todosAct(b, c.id, "decide", 1e12 + 2, {decided: "z"}), /closed already/, "a timed-out row with a default already says what Claude went with");
  todosQuestionCards(b, [card("card-decide-1")], 3000);
  const cr = b.todos.find(t => t.ask === "card-decide-1");
  assert.throws(() => todosAct(b, cr.id, "decide", 3001, {decided: "x"}), /card is live/);
  const mine = todosAdd(b, {title: "mine"}, 3002);
  assert.throws(() => todosAct(b, mine.id, "decide", 3003, {decided: "x"}), /not a question/);
});

test("card rows show the card's expiry and a (Recommended) default; --todo-list prints the expiry", () => {
  const b = box();
  todosQuestionCards(b, [card("card-exp-01", {expiresAt: 99999, questions: [{question: "Which?", options: [{label: "a"}, {label: "b (Recommended)"}]}]})], 1000);
  assert.deepEqual([b.todos[0].expiresAt, b.todos[0].default, b.todos[0].recommended], [99999, "b", "b (Recommended)"], "a card row's recommended is the card's own label (answering on the row sends it)");
  todosQuestionCards(b, [card("card-exp-02")], 1000);
  assert.equal(b.todos[1].default, undefined, "no (Recommended): the bridge does not know");
  const at = new Date(2026, 11, 11, 10, 20).getTime();
  todosNoteQuestions(b, {id: 9, text: "QUESTION: Go? [default: yes]"}, at - 2 * 3600000);
  assert.match(todosText(todosView(b).todos), /\[question\] Go\? · note #9 · expires 10:20, default: yes/);
});

// ---------------------------------------------------------------- to-do #242: Claude's recommendation on the row
test("noteQuestion: one option marked (recommended) is `recommended`; none or two: none; the marker always leaves the options", () => {
  assert.deepEqual(noteQuestion(" Merge? Options: now (recommended) | wait [default: wait]"), {title: "Merge? Options: now (recommended) | wait", options: ["now", "wait"], recommended: "now", default: "wait", expiresIn: 2 * 3600000}, "a safe default and still the pick shown");
  assert.equal(noteQuestion(" Which? Options: red | blue").recommended, undefined);
  const two = noteQuestion(" Which? Options: red (recommended) | blue (RECOMMENDED)");
  assert.deepEqual([two.options, two.recommended, two.default], [["red", "blue"], undefined, "red"], "two marked: refused, none recommended");
  assert.equal(noteQuestion(" Which? Options: a | b (recommended)  | c").recommended, "b", "spaces around it");
  for (const q of [noteQuestion(" x? Options: a | b (recommended)"), noteQuestion(" x? Options: a (recommended) | b")]) assert.ok(q.options.includes(q.recommended), "always one of the options");
});

test("questionContext: the note's words before the question, other QUESTION lines out, blank runs cut, a long one keeps its end", () => {
  const full = noteQuestionsFull("Built the icon set.\n\n\n\nBlue reads better on dark.  \nQUESTION: Icon? Options: red | blue (recommended)\nAlso:\nQUESTION: Ship?");
  assert.deepEqual(full.map(q => q.context), ["Built the icon set.\n\nBlue reads better on dark.", "Built the icon set.\n\nBlue reads better on dark.\nAlso:"]);
  assert.equal(noteQuestionsFull("QUESTION: Alone?")[0].context, undefined, "nothing before it: no context");
  const long = questionContext(["x".repeat(5000), "the reason is this"], 2);
  assert.ok(Buffer.byteLength(long) <= QUESTION_CONTEXT_MAX + 3 && long.startsWith("…") && long.endsWith("the reason is this"), "the end, nearest the question, is kept");
});

test("note rows carry recommended and the note's context as their detail; asked again updates both", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: "Two ways to fix the login.\nThe token refresh is the root cause.\nQUESTION: Which fix? Options: refresh token (recommended) | retry loop [default: retry loop; expires: 2h]"}, 1000);
  const [r] = b.todos;
  assert.deepEqual([r.options, r.recommended, r.default, r.detail], [["refresh token", "retry loop"], "refresh token", "retry loop", "Two ways to fix the login.\nThe token refresh is the root cause."]);
  todosNoteQuestions(b, {id: 8, app: "chat", text: "QUESTION: Which fix? Options: refresh token (recommended) | retry loop [default: retry loop; expires: 2h]"}, 2000);
  assert.equal(b.todos.length, 1);
  assert.deepEqual([r.note, r.recommended, r.detail], [8, "refresh token", undefined], "asked again with no words before it: the old context goes");
  todosNoteQuestions(b, {id: 9, app: "chat", text: "QUESTION: Which fix? Options: refresh token (recommended) | retry loop [default: retry loop; expires: 2h]\nQUESTION: Other? Options: a | b"}, 3000);
  assert.equal(b.todos.find(t => t.title.startsWith("Other")).recommended, undefined);
});

test("questionRefusal: 2+ options need exactly one (recommended) or a [no recommendation: <reason>]; one option or none needs nothing", () => {
  assert.match(questionRefusal("QUESTION: Ship? Options: now | wait"), /^note refused: QUESTION "Ship\? Options: now \| wait" lists 2 options and none ends " \(recommended\)"\. Mark your pick, e\.g\. "Options: now \(recommended\) \| wait"/);
  assert.match(questionRefusal("QUESTION: x? Options: a (recommended) | b (recommended)"), /marks 2 options \(recommended\); mark exactly one/);
  assert.match(questionRefusal("QUESTION: x? Options: a | b [no recommendation: ]"), /\[no recommendation:\] with no reason/, "an empty reason is refused");
  assert.match(questionRefusal("QUESTION: x? Options: a | b [no recommendation:    ; default: a]"), /with no reason/);
  for (const ok of ["done\nQUESTION: Ship it?", "QUESTION: x? Options: a (recommended) | b", "not a QUESTION: y? Options: a | b", "QUESTION: x? Options: a | b [no recommendation: both are fine]",
    "QUESTION: x? Options: a | b [no recommendation: taste] [default: a; expires: 2h]", "QUESTION: x? Options: a | b [default: a; No Recommendation: his taste; expires: 1d]", "QUESTION: x? Options: only"]) assert.equal(questionRefusal(ok), "", ok);
  assert.equal(questionRefusal(undefined), "");
});

test("noteQuestion: [no recommendation: <reason>] is stored as noRecommendation, in its own bracket or beside default/expires", () => {
  assert.deepEqual(noteQuestion(" A? Options: x | y [no recommendation: both fine] [default: y; expires: 1d]"), {title: "A? Options: x | y", options: ["x", "y"], noRecommendation: "both fine", default: "y", expiresIn: 24 * 3600000});
  assert.equal(noteQuestion(" A? Options: x | y [default: x; no recommendation: taste]").noRecommendation, "taste");
  assert.equal(noteQuestion(" A? Options: x (recommended) | y [no recommendation: taste]").noRecommendation, undefined, "a pick wins");
  const b = box();
  todosNoteQuestions(b, {id: 3, app: "chat", text: "QUESTION: A? Options: x | y [no recommendation: both are fine]"}, 1);
  assert.deepEqual([b.todos[0].recommended, b.todos[0].noRecommendation], [undefined, "both are fine"]);
});

// to-do #242 (msg #384): the structured question
const ASK = {text: "Which fix?", options: ["refresh token", "retry loop"], recommended: "refresh token"};
const BAD_ASKS = [ // [what is sent, the field the 400 names, its words]
  [null, "question", /JSON object/],
  [{...ASK, text: ""}, "text", /required/], [{...ASK, text: 3}, "text", /string/], [{...ASK, text: "a\nb"}, "text", /one line/], [{...ASK, text: "x".repeat(301)}, "text", /at most 300/],
  [{...ASK, text: "Pick? Options: a | b"}, "text", /Options:/],
  [{...ASK, options: undefined}, "options", /required/], [{...ASK, options: ["a"]}, "options", /2 to 4 answers, not 1/], [{...ASK, options: ["a", "b", "c", "d", "e"]}, "options", /not 5/],
  [{...ASK, options: ["refresh token", "Refresh token"]}, "options", /the same/], [{...ASK, options: ["refresh token", "a | b"]}, "options[1]", /must not contain/],
  [{...ASK, options: ["refresh token", ""]}, "options[1]", /required/], [{...ASK, options: ["refresh token", "b (recommended)"]}, "options[1]", /marker/],
  [{...ASK, recommended: undefined}, "recommended", /required/], [{...ASK, recommended: "nope"}, "recommended", /one of the options/],
  [{...ASK, noRecommendation: "taste"}, "recommended", /not both/],
  [{...ASK, recommended: undefined, noRecommendation: "  "}, "noRecommendation", /must not be empty/], [{...ASK, recommended: undefined, noRecommendation: "a; b", default: "retry loop"}, "noRecommendation", /must not contain/],
  [{...ASK, recommended: undefined, noRecommendation: "taste"}, "default", /required when there is no recommended/], [{...ASK, default: "other"}, "default", /one of the options/],
  [{...ASK, expires: "soon"}, "expires", /30m, 2h or 1d/],
  [{...ASK, context: 5}, "context", /string/], [{...ASK, context: "x\nQUESTION: another?"}, "context", /QUESTION:/], [{...ASK, context: "x".repeat(3000)}, "context", /at most/],
];

test("questionNote: every field is checked and a bad one names itself; a good one is a note the free-text reader reads back the same", () => {
  for (const [q, field, words] of BAD_ASKS) {
    let err = null; try { questionNote(q); } catch (e) { err = e; }
    assert.ok(err, JSON.stringify(q) + " was accepted");
    assert.equal(err.code, 400);
    assert.ok(err.message.startsWith(field + ": "), err.message + " (want " + field + ")");
    assert.match(err.message, words);
  }
  assert.equal(questionNote({...ASK, expires: "2h", context: "Two ways.\r\nThe refresh is the cause."}), "Two ways.\nThe refresh is the cause.\n\nQUESTION: Which fix? Options: refresh token (recommended) | retry loop [default: refresh token; expires: 2h]");
  assert.equal(questionNote({text: "Colour?", options: ["red", "blue"], noRecommendation: "his taste", default: "blue", expires: "never"}), "QUESTION: Colour? Options: red | blue [no recommendation: his taste; default: blue; expires: never]");
  const [q] = noteQuestionsFull(questionNote({...ASK, default: "retry loop", context: "Why."}));
  assert.deepEqual([q.options, q.recommended, q.default, q.context], [["refresh token", "retry loop"], "refresh token", "retry loop", "Why."]);
});

// ---------------------------------------------------------------- a real bridge
function startBridge(t, env = {}) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-todoq-")), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: "", ...env}});
    let out = "";
    t.after(() => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true, maxRetries: 10}); });
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port, jobs}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
const call = async (B, method, p, body, headers = {}) => {
  const r = await fetch(B.base + p, {method, headers: {"content-type": "application/json", ...headers}, ...(body !== undefined ? {body: JSON.stringify(body)} : {})});
  let j = null; try { j = await r.json(); } catch (err) { /* none */ }
  return {status: r.status, body: j};
};
const qrows = async B => (await call(B, "GET", "/v1/todos")).body.todos.filter(t => t.source === "question");

test("bridge: a question card's row, answered only through the card", async t => {
  const B = await startBridge(t);
  const q = {id: "qcard-" + Date.now(), kind: "question", session: "s1", app: "chat", questions: [{question: "Which branch?", options: [{label: "main"}, {label: "release"}]}]};
  assert.equal((await call(B, "POST", "/v1/asks", q)).status, 200);
  let rows = await qrows(B);
  assert.equal(rows.length, 1); assert.equal(rows[0].ask, q.id); assert.deepEqual(rows[0].options, ["main", "release"]); assert.equal(rows[0].kind, "for-you");
  assert.equal((await call(B, "POST", "/v1/todos/" + rows[0].id + "/action", {action: "done"}, pairedApp(path.join(B.jobs, "state")))).status, 400, "a tick never stands in for the answer");
  assert.equal((await call(B, "POST", "/v1/asks/" + q.id, {answers: {"Which branch?": "main"}})).status, 200);
  rows = await qrows(B);
  assert.deepEqual([rows[0].done, rows[0].outcome, rows[0].doneNote], [true, "answered", "Answered: main"]);
});

test("bridge: a withdrawn question card's row moves to Done, saying so", async t => {
  const B = await startBridge(t);
  const q = {id: "qgone-" + Date.now(), kind: "question", session: "s1", app: "chat", questions: [{question: "Which icon?", options: [{label: "blue"}, {label: "red"}]}]};
  assert.equal((await call(B, "POST", "/v1/asks", q)).status, 200);
  assert.equal((await qrows(B)).filter(r => !r.done).length, 1);
  const g = await call(B, "POST", "/v1/asks-gone", {session: "s1"}); // its session ended
  assert.deepEqual([g.status, g.body.closed], [200, [q.id]]);
  const rows = await qrows(B);
  assert.equal(rows.length, 1, "still one row, not removed");
  assert.deepEqual([rows[0].done, rows[0].outcome], [true, "withdrawn"]);
  assert.match(rows[0].doneNote, /^Withdrawn/);
});

test("bridge: a --say note's QUESTION: lines are rows; his option pick from an app ticks them; a plain reply or the CLI cannot", async t => {
  const B = await startBridge(t);
  const n = (await call(B, "POST", "/v1/inbox", {text: "built it\nQUESTION: ship it? Options: yes ship (recommended) | wait\nQUESTION: which icon? Options: the blue one (recommended) | red", app: "chat"})).body;
  let rows = await qrows(B);
  assert.deepEqual(rows.map(r => [r.title.replace(/ Options:.*/, ""), r.note]).sort(), [["ship it?", n.id], ["which icon?", n.id]]);
  const one = rows.find(r => r.title.startsWith("which icon?"));
  assert.equal((await call(B, "POST", "/v1/todos/" + one.id + "/action", {action: "done"})).status, 403, "the CLI's --todo-done is not his tap");
  await call(B, "POST", "/v1/terminal", {text: "the blue one", app: "chat", replyTo: {kind: "note", id: n.id}}); // no x-nr-app: a local process, not his app
  assert.equal((await qrows(B)).filter(r => !r.done).length, 2, "a send without an app's header ticks nothing");
  await call(B, "POST", "/v1/terminal", {text: "the blue one", app: "chat", replyTo: {kind: "todo", id: one.id}}, {"x-nr-app": "chat", "x-nr-device": "ipad-1"});
  assert.equal((await qrows(B)).filter(r => !r.done).length, 2, "an app's headers without its key tick nothing");
  const APP = pairedApp(path.join(B.jobs, "state"));
  await call(B, "POST", "/v1/terminal", {text: "is blue the one on the left?", app: "chat", replyTo: {kind: "todo", id: one.id}}, APP);
  assert.equal((await qrows(B)).filter(r => !r.done).length, 2, "to-do #683: his reply on the row that picks no option only links to it");
  await call(B, "POST", "/v1/terminal", {text: "the blue one", app: "chat", replyTo: {kind: "todo", id: one.id}}, APP);
  rows = await qrows(B);
  assert.deepEqual([rows.find(r => r.id === one.id).done, rows.find(r => r.id === one.id).doneNote], [true, "Answered: the blue one"]);
  assert.equal(rows.find(r => r.title.startsWith("ship it?")).done, false, "a pick on one row ticks that row only");
  await call(B, "POST", "/v1/terminal", {text: "yes ship", app: "chat", replyTo: {kind: "note", id: n.id}}, APP);
  assert.equal((await qrows(B)).filter(r => !r.done).length, 0, "a pick on the note answers its question with that option");
});

test("bridge: to-do #683: a reply on a row (and --done on that reply) never closes it; the coordinator reopens a question row nothing of his closed", async t => {
  const B = await startBridge(t);
  const APP = pairedApp(path.join(B.jobs, "state"));
  const asked = await call(B, "POST", "/v1/questions", {...ASK, app: "chat"}); // bridge.mjs --ask
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const q = asked.body.todo.id;
  const plain = (await call(B, "POST", "/v1/todos", {title: "Sign in to Xcode", kind: "for-you", detail: "why + steps"})).body.todo.id;
  const tasks = (await call(B, "POST", "/v1/todos", {title: "Fix the login", kind: "for-claude", detail: "why + steps"})).body.todo.id;
  const row = async id => (await call(B, "GET", "/v1/todos")).body.todos.find(x => x.id === id);
  for (const id of [q, plain, tasks]) {
    const m = (await call(B, "POST", "/v1/terminal", {text: "what about the other way? and the tests?", app: "chat", replyTo: {kind: "todo", id}}, APP)).body;
    assert.equal(m.replyTo.id, id, "the reply is linked to #" + id);
    assert.equal((await row(id)).done, false, "his reply leaves #" + id + " open");
    const d = await call(B, "POST", "/v1/terminal/done", {id: m.id, text: "Looking into it."}); // the coordinator's --done on his reply
    assert.equal(d.status, 200);
    assert.equal((await row(id)).done, false, "--done on his reply leaves #" + id + " open");
  }
  await call(B, "POST", "/v1/terminal", {text: "retry loop", app: "chat", replyTo: {kind: "todo", id: q}}, APP); // the option pick
  assert.deepEqual([(await row(q)).done, (await row(q)).outcome, (await row(q)).doneNote], [true, "answered", "Answered: retry loop"]);
  const undo = await call(B, "POST", "/v1/todos/" + q + "/action", {action: "undo"});
  assert.equal(undo.status, 403, "his own pick: the CLI's --todo-undo is refused");
  assert.equal((await row(q)).done, true);
  const q2 = (await call(B, "POST", "/v1/questions", {...ASK, text: "Which fix now?", app: "chat"})).body.todo.id;
  assert.equal((await call(B, "POST", "/v1/todos/" + q2 + "/action", {action: "decide", decided: "went with retry loop"})).status, 200);
  assert.equal((await call(B, "POST", "/v1/todos/" + q2 + "/action", {action: "undo"}, APP)).status, 200, "his tap may un-tick it too");
  assert.equal((await call(B, "POST", "/v1/todos/" + q2 + "/action", {action: "decide", decided: "went with retry loop"})).status, 200);
  const r2 = await call(B, "POST", "/v1/todos/" + q2 + "/action", {action: "undo"});
  assert.equal(r2.status, 200, "closed by Claude, not by him: the coordinator's --todo-undo reopens it");
  assert.deepEqual([r2.body.todo.done, r2.body.todo.outcome], [false, undefined]);
  assert.equal((await call(B, "POST", "/v1/todos/" + q2 + "/action", {action: "done"})).status, 403, "the CLI still never ticks a question row");
  assert.equal((await call(B, "POST", "/v1/todos/" + q2 + "/action", {action: "delete"})).status, 403, "nor deletes one");
});

test("questionReopenable: a note row closed by anything but his pick or his tick; never a card row", () => {
  const b = box();
  todosNoteQuestions(b, {id: 7, app: "chat", text: "QUESTION: a? Options: x (recommended) | y\nQUESTION: b? Options: x (recommended) | y\nQUESTION: c? [default: x; expires: 30m]"}, 1);
  const [a, bb, c] = b.todos;
  todosQuestionsAnswered(b, {todo: a.id}, 2, "x");
  todosAct(b, bb.id, "done", 2, {}, undefined, undefined, true); // his tap
  todosQuestionsExpire(b, 1e12);
  assert.deepEqual([a, bb, c].map(questionReopenable), [false, false, true]);
  const legacy = {id: 9, title: "old", kind: "for-you", source: "question", note: 1, done: true, doneBy: "source", outcome: "answered", doneNote: "Answered: what about it?"};
  assert.equal(questionReopenable(legacy), true, "a reply taken for an answer before #683 (no pick kept): the coordinator may reopen it");
  todosQuestionCards(b, [card("card-aaaaaa")], 3);
  todosQuestionCards(b, [], 4);
  const cr = b.todos.find(t => t.ask);
  assert.equal(cr.done, true); assert.equal(questionReopenable(cr), false, "a card row mirrors its card");
  todosAct(b, c.id, "undo", 5);
  assert.equal(questionReopenable(c), false, "open again");
});

test("bridge: an expired note question moves to Done and tells the asking Claude through the watcher's queue", async t => {
  const B = await startBridge(t, {BRIDGE_QUESTION_MIN_MS: "300"});
  await call(B, "POST", "/v1/inbox", {text: "QUESTION: Merge now? Options: now | wait (recommended) [default: wait; expires: 1s]\nQUESTION: Icon? [expires: 1s]", app: "chat"});
  let rows = await qrows(B);
  assert.equal(rows.length, 2); assert.ok(rows.every(r => r.expiresAt > Date.now() && !r.done));
  await new Promise(r => setTimeout(r, 1200));
  rows = await qrows(B); // a GET settles: expiry runs
  const m = rows.find(r => r.title.startsWith("Merge")), i = rows.find(r => r.title === "Icon?");
  assert.deepEqual([m.done, m.outcome, m.doneNote, m.default], [true, "timed out", "Claude went with: wait", "wait"]);
  assert.deepEqual([i.done, i.outcome], [true, "timed out"]);
  const term = (await call(B, "GET", "/v1/terminal?since=0&app=chat")).body.msgs.filter(x => x.kind === "qexpired");
  assert.deepEqual(term.map(x => [x.app, x.todo.id, x.todo.default || ""]).sort(), [["chat", i.id, ""], ["chat", m.id, "wait"]].sort());
  await qrows(B);
  assert.equal((await call(B, "GET", "/v1/terminal?since=0&app=chat")).body.msgs.filter(x => x.kind === "qexpired").length, 2, "once only");
});

test("bridge: --question-close (decide) from the CLI; refused from an app or the board; the CLI tick is still 403", async t => {
  const B = await startBridge(t);
  await call(B, "POST", "/v1/inbox", {text: "QUESTION: Which icon?\nQUESTION: Ship?", app: "chat"});
  const [a, s] = await qrows(B);
  assert.equal((await call(B, "POST", "/v1/todos/" + a.id + "/action", {action: "done"})).status, 403, "the CLI's --todo-done stays refused");
  assert.equal((await call(B, "POST", "/v1/todos/" + a.id + "/action", {action: "undo"})).status, 403);
  assert.equal((await call(B, "POST", "/v1/todos/" + a.id + "/action", {action: "delete"})).status, 403);
  assert.equal((await call(B, "POST", "/v1/todos/" + a.id + "/action", {action: "decide", decided: "blue"}, pairedApp(path.join(B.jobs, "state")))).status, 403, "his tap never makes a Claude-decided row");
  const r = await call(B, "POST", "/v1/todos/" + a.id + "/action", {action: "decide", decided: "went with blue"});
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.todo.done, r.body.todo.outcome, r.body.todo.doneNote], [true, "decided by Claude", "Claude decided: went with blue"]);
  assert.equal((await qrows(B)).find(x => x.id === s.id).done, false, "the other question stays open");
  const q = {id: "qcard-close-" + Date.now(), kind: "question", session: "s1", app: "chat", questions: [{question: "Which branch?", options: [{label: "main"}, {label: "release"}]}]};
  await call(B, "POST", "/v1/asks", q);
  const cr = (await qrows(B)).find(x => x.ask === q.id);
  assert.ok(cr.expiresAt > Date.now(), "a card row shows its card's expiry");
  assert.equal((await call(B, "POST", "/v1/todos/" + cr.id + "/action", {action: "decide", decided: "main"})).status, 400, "a live card is closed by his answer or its timeout");
});

test("bridge: a note whose question has options and no pick is refused (400), for every client; a pick or a reasoned opt-out is accepted", async t => {
  const B = await startBridge(t);
  const r = await call(B, "POST", "/v1/inbox", {text: "Two ways.\nQUESTION: Ship? Options: now | wait", app: "chat"});
  assert.equal(r.status, 400);
  assert.match(r.body.error.message, /none ends " \(recommended\)"/);
  assert.equal((await call(B, "POST", "/v1/inbox", {text: "QUESTION: Ship? Options: now | wait [no recommendation: ]", app: "chat"})).status, 400, "an empty reason is refused");
  assert.equal((await call(B, "GET", "/v1/inbox?since=0&app=chat")).body.notes.length, 0, "nothing was stored");
  assert.equal((await qrows(B)).length, 0);
  const ok = await call(B, "POST", "/v1/inbox", {text: "Two ways.\nQUESTION: Ship? Options: now (recommended) | wait", app: "chat"});
  assert.equal(ok.status, 200);
  const opt = await call(B, "POST", "/v1/inbox", {text: "QUESTION: Colour? Options: red | blue [no recommendation: it is his taste]", app: "chat"});
  assert.equal(opt.status, 200);
  const rows = await qrows(B);
  assert.deepEqual(rows.map(x => [x.options, x.recommended, x.noRecommendation, x.detail]).sort(), [[["now", "wait"], "now", undefined, "Two ways."], [["red", "blue"], undefined, "it is his taste", undefined]].sort());
  await call(B, "POST", "/v1/terminal", {text: "hello", app: "chat"});
  const row = (await call(B, "GET", "/v1/terminal?since=0&app=chat")).body.msgs.find(m => m.text === "hello");
  const d = await call(B, "POST", "/v1/terminal/done", {id: row.id, text: "QUESTION: Merge? Options: a | b"});
  assert.equal(d.status, 400, "--done's path refuses it too");
  assert.ok(!(await call(B, "GET", "/v1/terminal?since=0&app=chat")).body.msgs.find(m => m.id === row.id).done, "the row is not marked done");
});

test("CLI: --say and --done refuse a question with no pick before sending (exit 2, the reason on stderr); a pick goes", async t => {
  const B = await startBridge(t);
  const cli = (...args) => new Promise(resolve => {
    const c = spawn(process.execPath, [RUN, ...args, "--port", String(B.port)], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_CLI_RETRY_MS: "0"}});
    let out = "", err = "";
    c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
    c.on("exit", code => resolve({code, out, err}));
  });
  const say = await cli("--say", "Two ways.\nQUESTION: Ship? Options: now | wait", "--app", "chat");
  assert.equal(say.code, 2);
  assert.match(say.err, /note refused: QUESTION "Ship\? Options: now \| wait"/);
  assert.equal(say.out, "");
  assert.equal((await qrows(B)).length, 0, "nothing was sent");
  const done = await cli("--done", "999", "QUESTION: Merge? Options: a | b");
  assert.equal(done.code, 2);
  assert.match(done.err, /note refused: QUESTION "Merge\? Options: a \| b"/);
  const ok = await cli("--say", "QUESTION: Ship? Options: now (recommended) | wait", "--app", "chat");
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /note #\d+ delivered/);
  const row = (await qrows(B)).find(r => r.title.startsWith("Ship?"));
  assert.deepEqual([row.options, row.recommended], [["now", "wait"], "now"]);
});

test("bridge: POST /v1/questions refuses each bad field with a 400 naming it, stores nothing; a good one answers the note and its row", async t => {
  const B = await startBridge(t);
  for (const [q, field] of BAD_ASKS) {
    const r = await call(B, "POST", "/v1/questions", q === null ? [] : {...q, app: "chat"});
    assert.equal(r.status, 400, JSON.stringify(q));
    assert.equal(r.body.error.field, field, r.body.error.message);
  }
  assert.equal((await call(B, "POST", "/v1/questions", {...ASK, app: "chat", images: ["img_nope"]})).body.error.field, "images");
  assert.equal((await call(B, "GET", "/v1/inbox?since=0&app=chat")).body.notes.length, 0, "nothing was stored");
  const r = await call(B, "POST", "/v1/questions", {...ASK, default: "retry loop", expires: "30m", context: "Two ways to fix the login.", app: "chat"});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.note.text, /^Two ways to fix the login\.\n\nQUESTION: Which fix\? Options: refresh token \(recommended\) \| retry loop \[default: retry loop; expires: 30m\]$/);
  const row = (await qrows(B))[0];
  assert.equal(r.body.todo.id, row.id);
  assert.deepEqual([row.note, row.options, row.recommended, row.default, row.detail], [r.body.note.id, ["refresh token", "retry loop"], "refresh token", "retry loop", "Two ways to fix the login."]);
  assert.ok(row.expiresAt > Date.now() + 25 * 60000 && row.expiresAt <= Date.now() + 30 * 60000);
});

test("CLI: --question-close needs --decided and posts decide", async () => {
  const {todoArgs} = await import("../bridge/server.mjs");
  assert.deepEqual(todoArgs(["--question-close", "#12", "--decided", "went with blue"], "--question-close"), {method: "POST", path: "/v1/todos/12/action", body: {action: "decide", decided: "went with blue"}});
  assert.throws(() => todoArgs(["--question-close", "12"], "--question-close"), /--decided/);
});
