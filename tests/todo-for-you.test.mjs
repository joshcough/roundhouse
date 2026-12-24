// tests/todo-for-you.test.mjs: to-do #2625: a row on the user's own list is one he can act on without the chat: it is
// refused without a why, a step and a done-when, or with proof, a commit, a file path or an acceptance criterion in its
// title or why, and the refusal says how to fix it (bridge/todos.mjs forYouRefusal).
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {forYouRefusal, todosAdd, todosAct} from "../bridge/todos.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const good = {kind: "for-you", title: "Try the new export on your iPad", why: "You asked for it; only you can say whether it feels right", steps: ["Open Export and tap Share"], doneWhen: "The file opens in Mail"};
const box = () => ({next: 0, last: 0, todos: []});
const add = (b, body) => todosAdd(b, body, 1000, () => null, () => null, {posted: true});

test("a whole row goes in", () => { assert.equal(forYouRefusal(good), ""); assert.equal(add(box(), good).kind, "for-you"); });
test("each missing part is named with its flag; Claude's own rows are not held to it", () => {
  assert.match(forYouRefusal({...good, why: ""}), /Add a why \(--why/);
  assert.match(forYouRefusal({...good, steps: []}), /Add a step \(--step/);
  assert.match(forYouRefusal({...good, doneWhen: " "}), /Add a done-when \(--done-when/);
  assert.match(forYouRefusal({kind: "for-you", title: "x"}), /why.* and a step.* and a done-when.*--kind for-claude/);
  assert.equal(forYouRefusal({kind: "for-claude", title: "x"}), "");
  assert.match(forYouRefusal({title: "Install it", detail: "Proof: 5/5 tests"}), /--why/, "no kind is for-you, and a detail is no way round it");
  assert.match(forYouRefusal({title: "Install it", kind: "for-me", noDetail: true}), /--why/, "nor is --no-detail");
});
test("proof, a commit, a path or a criterion in the title or the why is refused, with the fix", () => {
  for (const [field, text, rx] of [
    ["title", "Check bridge/server.mjs", /title has a file path.*bridge\/server\.mjs.*belongs in a step/],
    ["why", "The shots are in /tmp/shots/one.png", /why has a file path/],
    ["title", "Run ~/bin/update.sh", /file path/],
    ["why", "Proved by: the suite", /how the work was checked.*leave it out/],
    ["why", "It works: 12/12 tests", /a test count/],
    ["why", "14 tests pass on it", /a test count/],
    ["title", "Look at 1a2b3c4", /a commit/],
    ["title", "Confirm AC 3", /an acceptance criterion.*plain words/],
  ]) assert.match(forYouRefusal({...good, [field]: text}), rx, text);
});
test("ordinary words are fine: a web address, and/or, a date, a version, a device pair, a big number", () => {
  for (const why of ["See https://example.com/a/b.html first", "It is at example.com/docs/page.html", "On your iPad and/or iPhone", "Due 12/24", "Version 5.6 is out", "iPad/iPhone only", "It costs 1000000 credits", "Pick 2 of 4"]) assert.equal(forYouRefusal({...good, why}), "", why);
  assert.equal(forYouRefusal({...good, steps: ["Run ~/bin/update.sh"]}), "", "a step may name a path");
});
test("a rename is held to the same plain words", () => {
  const b = box(), t = add(b, good);
  assert.throws(() => todosAct(b, t.id, "title", 2000, {title: "Check bridge/server.mjs"}), /file path/);
});
test("on a real bridge: --todo-add for the user is refused with the fix (exit 1, nothing added), then goes in whole", async t => {
  const dir = tempDir(t, "nr-for-you-");
  const b = await startBridgeProc(t, {args: ["--no-claude", "--web", "none", "--jobs-dir", dir], env: {BRIDGE_OLD_FOR_YOU: "0", BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}});
  const cli = (...a) => spawnSync(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, ...a, "--port", String(b.port)], {encoding: "utf8", cwd: dir, timeout: 30000});
  const bare = cli("--todo-add", "Tell Sam: look again", "--kind", "for-you", "--detail", "Proof: 5/5 tests");
  assert.notEqual(bare.status, 0); assert.match(bare.stderr, /Add a why \(--why .* and a step .* and a done-when/);
  const noisy = cli("--todo-add", "Tell Sam: look at docs/a.md", "--kind", "for-you", "--why", "He asked", "--step", "Send it", "--done-when", "He answers");
  assert.notEqual(noisy.status, 0); assert.match(noisy.stderr, /file path/);
  const list = () => fetch(`http://127.0.0.1:${b.port}/v1/todos`).then(r => r.json()).then(j => j.todos);
  assert.equal((await list()).length, 0, "nothing was added");
  const ok = cli("--todo-add", "Tell Sam the export is ready", "--kind", "for-you", "--why", "He is waiting for it", "--step", "Send him this:\n```draft to=Sam\nThe export is ready.\n```", "--done-when", "He answers");
  assert.equal(ok.status, 0, ok.stderr);
  const [row] = await list();
  assert.equal(row.kind, "for-you"); assert.match(row.steps[0], /```draft to=Sam\nThe export is ready\.\n```/, "a message to pass on is a block in its step");
});
