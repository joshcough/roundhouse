// tests/todo-refs.test.mjs — to-do #835 (msg #946): a note never names a to-do number the bridge did not assign.
// bridge/todorefs.mjs: which "#n" of a text is a to-do (todoRefs), the refusal (todoRefRefusal), and --todo-add's
// --reply / --reply-app / --reply-text "... {row} ..." (the note goes after the row exists, its number filled in).
// The last two tests run a real bridge and the real CLI.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import path from "node:path";
import {todoRefs, todoRefRefusal, rowText, todoReplyArg, TODO_REF_GUESS_BAND} from "../bridge/todorefs.mjs";
import {todoArgs as todoArgsAt} from "../bridge/server.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const todoArgs = argv => todoArgsAt(argv, "--todo-add", () => null);
const kinds = text => todoRefs(text).map(r => r.as + ":" + r.n).join(" ");

test("todoRefs: the word before a #n says what it names; a list keeps its kind", () => {
  assert.equal(kinds("Queued as to-do #840."), "todo:840");
  assert.equal(kinds("todo #5, To-Do #6, that to-do (#7), to-do number #8"), "todo:5 todo:6 todo:7 todo:8");
  assert.equal(kinds("to-dos #12, #13 and #14 are done; row #15; rows #16/#17"), "todo:12 todo:13 todo:14 todo:15 todo:16 todo:17");
  assert.equal(kinds("terminal row #12, message row #13, chat row #14"), "other:12 other:13 other:14");
  assert.equal(kinds("msg #946, PR #135, note #1704, issue #52, step #2, run #88, MR #4, change #9, v #3"), "other:946 other:135 other:1704 other:52 other:2 other:88 other:4 other:9 other:3");
  assert.equal(kinds("PRs #4, #5 and #6; msgs (#7, #8)"), "other:4 other:5 other:6 other:7 other:8");
  assert.equal(kinds("owner/repo#12 and https://x.test/a#34 and &#56; and file.md#78"), "other:12 other:34 other:56 other:78");
  assert.equal(kinds("I've queued it (#757). The fix is #832, not #833 (#834, high)"), "bare:757 bare:832 bare:833 bare:834");
  assert.equal(kinds("to-do #835 and PR #136 (#137)"), "todo:835 other:136 bare:137");
  assert.equal(kinds("color #123abc, # 5, no numbers"), "", "a hex colour and a heading are not numbers");
});

test("todoRefRefusal: a to-do number above the newest is refused, by name or bare just past the newest", () => {
  const at = {todoNext: 835};
  assert.match(todoRefRefusal("Queued as to-do #836.", at), /^note refused: it names to-do #836, but no to-do has that number \(the newest is #835\); nothing was sent\./);
  assert.match(todoRefRefusal("Queued as to-do #836.", at), /--todo-add "<title>" \.\.\. --reply <msg n> --reply-text "\.\.\. \{row\} \.\.\."/, "the message names the fix");
  assert.match(todoRefRefusal("Queued as to-do #836.", at), /"msg #836", "PR #836", "note #836"/, "and how to say it is something else");
  assert.match(todoRefRefusal("See to-dos #835, #836 and #900", at), /names to-dos #836, #900, but no to-do has those numbers/);
  assert.match(todoRefRefusal("row #5000 is next", at), /to-do #5000/, "a named to-do is refused however far off");
  // the three real ones: bare numbers written before the add
  assert.match(todoRefRefusal("Good idea. I've queued it (#757): a plan first.", {todoNext: 752}), /to-do #757/);
  assert.match(todoRefRefusal("Finished builds wait for the morning (#776).", {todoNext: 775}), /to-do #776/);
  assert.match(todoRefRefusal("Fixing the board so a queued job says who holds the slot (#833, high).", {todoNext: 831}), /to-do #833/);
  assert.match(todoRefRefusal("the fix is #836, not #835", at), /to-do #836/);
  assert.match(todoRefRefusal("to-do #1", {todoNext: 0}), /there are none yet/);
  assert.match(todoRefRefusal("to-do #0", at), /to-do #0/);
});

test("todoRefRefusal: numbers that exist, messages, PRs, notes and issues pass", () => {
  const at = {todoNext: 835};
  for (const ok of [
    "to-do #835 is the newest; to-do #1 the oldest; row #400 was deleted", // any number ever assigned
    "Queued (#835). Next for you: pair it (#823).",
    "As you said in msg #836, and message #840 too",
    "PR #836 is merged; pull request #837; MR #838; issue #839; note #840; notes #841 and #842; change #843",
    "terminal row #836 is answered",
    "owner/repo#836, https://github.com/o/r/pull/836#issuecomment-837",
    "step #836 of 900; run #837; build #838; v#839",
    "Merged: Add-on install test (#" + (835 + TODO_REF_GUESS_BAND + 1) + ")", // a bare number well past the newest row: a PR or a message
    "Got it (#946).", // a message number far above the to-dos
    "no numbers at all", "",
  ]) assert.equal(todoRefRefusal(ok, at), "", ok);
  assert.equal(todoRefRefusal("Got it (#836).", {todoNext: 835, answers: [836]}), "", "the message this note answers");
  assert.match(todoRefRefusal("Got it (#836). Queued (#837).", {todoNext: 835, answers: [836]}), /names to-do #837,/);
  assert.match(todoRefRefusal("Got it (#" + (835 + TODO_REF_GUESS_BAND) + ").", at), /note refused/, "the band's last number");
});

test("--todo-add --reply: checked before anything is sent; {row} becomes the row's number", () => {
  assert.equal(rowText("Queued ({row}); to-do #{row} waits on {row}.", 835), "Queued (#835); to-do #835 waits on #835.");
  assert.equal(todoReplyArg({}), null);
  assert.deepEqual(todoReplyArg({reply: "#946", text: " Queued ({row}). "}), {msg: 946, text: "Queued ({row})."});
  assert.deepEqual(todoReplyArg({app: "chat", text: "Queued ({row})."}), {app: "chat", text: "Queued ({row})."});
  const base = ["--todo-add", "T", "--kind", "open"];
  assert.equal(todoArgs(base).reply, undefined);
  assert.deepEqual(todoArgs([...base, "--reply", "946", "--reply-text", "Queued ({row})."]).reply, {msg: 946, text: "Queued ({row})."});
  assert.equal(todoArgs([...base, "--reply", "946", "--reply-text", "Queued ({row})."]).body.reply, undefined, "the bridge's add request is unchanged");
  assert.deepEqual(todoArgs([...base, "--reply-app", "chat", "--reply-text", "Queued ({row})."]).reply, {app: "chat", text: "Queued ({row})."});
  assert.throws(() => todoArgs([...base, "--reply", "946"]), /needs --reply-text/);
  assert.throws(() => todoArgs([...base, "--reply-text", "Queued ({row})."]), /--reply-text needs where it goes/);
  assert.throws(() => todoArgs([...base, "--reply", "946", "--reply-app", "chat", "--reply-text", "Queued ({row})."]), /not both/);
  assert.throws(() => todoArgs([...base, "--reply", "946", "--reply-text", "Queued (#836)."]), /--reply-text has no \{row\}/, "a typed number is the bug");
  assert.throws(() => todoArgs([...base, "--reply", "soon", "--reply-text", "Queued ({row})."]), /--reply takes the message number/);
  assert.throws(() => todoArgs([...base, "--reply", "946", "--reply-text", "Queued ({row}).\nQUESTION: Ship? Options: now | wait"]), /note refused: QUESTION/, "the note rules hold before the row is made");
});

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
async function bridge(t) {
  const dir = tempDir(t, "nr-bridge-todorefs-");
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  const cli = (...args) => new Promise(resolve => {
    const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: dir, env: {...process.env, BRIDGE_CLI_RETRY_MS: "0", BRIDGE_TOKEN: "", CLAUDE_CODE_SESSION_ID: ""}, stdio: ["ignore", "pipe", "pipe"]});
    let o = "", e = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { e += d; });
    c.on("close", code => resolve({code, o, e}));
  });
  return {cli,
    post: (p, o) => fetch(B + p, {method: "POST", headers: H, body: JSON.stringify(o)}).then(async r => ({status: r.status, json: await r.json()})),
    get: p => fetch(B + p).then(r => r.json()),
    notes: async () => (await fetch(B + "/v1/inbox?app=chat").then(r => r.json())).notes,
    msg: async text => { await fetch(B + "/v1/terminal?since=0&app=chat"); return (await fetch(B + "/v1/terminal", {method: "POST", headers: H, body: JSON.stringify({text, app: "chat"})}).then(r => r.json())).id; },
    row: async id => (await fetch(B + "/v1/terminal?since=0&app=chat").then(r => r.json())).msgs.find(m => m.id === id)};
}
const ADD = ["--kind", "for-claude", "--why", "he asked", "--step", "do it"];

test("bridge: --say and --done refuse a to-do number that does not exist (exit 1, nothing sent, the row stays open)", async t => {
  const b = await bridge(t);
  const m = await b.msg("please queue the Android plan");
  assert.match((await b.cli("--todo-add", "First row", ...ADD)).o, /^to-do #1 added/);
  const before = (await b.notes()).length;

  let r = await b.cli("--done", String(m), "Queued: the Android plan is to-do #2.");
  assert.equal(r.code, 1, r.o + r.e);
  assert.match(r.e, /^note refused: it names to-do #2, but no to-do has that number \(the newest is #1\); nothing was sent\./);
  assert.match(r.e, /--reply <msg n> --reply-text/);
  assert.match(r.e, new RegExp("Row #" + m + " is still open\\."));
  assert.equal((await b.notes()).length, before, "no note");
  assert.ok(!(await b.row(m)).done, "his message is not marked answered");

  r = await b.cli("--say", "--app", "chat", "I've queued it (#2).");
  assert.equal(r.code, 1, r.o + r.e);
  assert.match(r.e, /^note refused: it names to-do #2,/);
  assert.doesNotMatch(r.e, /could not reach the bridge/, "a refusal is not an outage");
  assert.equal((await b.notes()).length, before);
  assert.equal((await b.post("/v1/inbox", {text: "see to-do #7", app: "chat"})).status, 400, "the bridge refuses every client");

  // what passes: a row that exists, and numbers that are not to-dos
  r = await b.cli("--say", "--app", "chat", "to-do #1 is queued (#1); msg #" + (m + 1) + ", PR #2, note #3 and issue #4 are not to-dos");
  assert.equal(r.code, 0, r.o + r.e);
  r = await b.cli("--done", String(m), "Got it (#" + m + ").");
  assert.equal(r.code, 0, r.o + r.e);
  assert.ok((await b.row(m)).done);
  assert.equal((await b.notes()).length, before + 2);
});

test("bridge: --todo-add --reply sends the note after the row exists, with the row's own number", async t => {
  const b = await bridge(t);
  const m = await b.msg("fix the board");
  await b.cli("--todo-add", "Earlier row", ...ADD);

  let r = await b.cli("--todo-add", "Board fix", ...ADD, "--reply", String(m), "--reply-text", "Fixing the board ({row}, high).");
  assert.equal(r.code, 0, r.o + r.e);
  assert.match(r.o, /^to-do #2 added: Board fix/);
  assert.match(r.o, new RegExp("#" + m + " done, note #\\d+ delivered to chat"));
  let notes = await b.notes();
  assert.equal(notes[notes.length - 1].text, "Fixing the board (#2, high).");
  assert.ok((await b.row(m)).done, "his message is answered, as --done would");

  r = await b.cli("--todo-add", "Second job", ...ADD, "--reply-app", "chat", "--reply-text", "Also queued: to-do {row}.");
  assert.equal(r.code, 0, r.o + r.e);
  assert.match(r.o, /^to-do #3 added: Second job\nnote #\d+ delivered to the bridge/);
  notes = await b.notes();
  assert.equal(notes[notes.length - 1].text, "Also queued: to-do #3.");

  // the same add again (a retry): no twin, and the reply carries the first row's number
  r = await b.cli("--todo-add", "Second job", ...ADD, "--reply-app", "chat", "--reply-text", "Again: {row}.");
  assert.equal(r.code, 0, r.o + r.e);
  assert.match(r.o, /^already #3/);
  notes = await b.notes();
  assert.equal(notes[notes.length - 1].text, "Again: #3.");

  // a reply that cannot be sent: the row stands, exit 1, and the line to send by hand has the real number
  r = await b.cli("--todo-add", "Third job", ...ADD, "--reply", "99999", "--reply-text", "Queued ({row}).");
  assert.equal(r.code, 1, r.o + r.e);
  assert.match(r.o, /^to-do #4 added/);
  assert.match(r.e, /to-do #4 is added, but its reply was not sent: no terminal row #99999/);
  assert.match(r.e, /send it: --done 99999 "Queued \(#4\)\."/);

  // a half-given reply is refused before the row is made
  r = await b.cli("--todo-add", "Fourth job", ...ADD, "--reply", String(m), "--reply-text", "Queued (#5).");
  assert.equal(r.code, 2);
  assert.match(r.e, /--reply-text has no \{row\}/);
  assert.equal((await b.get("/v1/todos")).todos.length, 4, "no row was added");
});
