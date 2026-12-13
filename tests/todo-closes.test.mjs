// tests/todo-closes.test.mjs — a note that reports work finished ticks its to-do in the same call: --closes <row>[,<row>]
// on --say, --done and --agent-done; without it those three print the open for-claude rows Claude could tick by hand.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {closesArg, todoReminder, TODO_REMIND_MAX} from "../bridge/server.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const HEAD = "Open for-claude to-dos — tick any this finished: --todo-done <id>";

test("closesArg: absent → null; one, several, #n, duplicates; a bad value throws", () => {
  assert.equal(closesArg(["--say", "hi"]), null);
  assert.deepEqual(closesArg(["--say", "hi", "--closes", "12"]), [12]);
  assert.deepEqual(closesArg(["--done", "3", "x", "--closes", "#12, 14,12"]), [12, 14]);
  for (const bad of [[], ["--app"], ["x"], ["0"], ["12,a"], [","]]) assert.throws(() => closesArg(["--say", "hi", "--closes", ...bad]), /--closes (takes to-do numbers|needs a value)/, JSON.stringify(bad)); // no value, or one that is a flag: the command table refuses it (bridge/cli.mjs)
});

test("todoReminder: open hand-ticked for-claude rows only, newest first, at most 8; empty when none", () => {
  assert.equal(todoReminder([]), "");
  const rows = [
    {id: 1, kind: "for-claude", title: "Old one"},
    {id: 2, kind: "for-you", title: "His"},
    {id: 3, kind: "for-claude", title: "Done", done: true},
    {id: 4, kind: "for-claude", title: "Closes itself", closesOn: [{change: "c1", when: "merged"}]},
    {id: 5, kind: "for-claude", title: "CI", source: "ci", repo: "r"},
    {id: 6, kind: "for-claude", title: "Run MR71 e2e"},
  ];
  assert.equal(todoReminder(rows), HEAD + "\n  #6 Run MR71 e2e\n  #1 Old one");
  assert.equal(todoReminder(rows.filter(t => t.id !== 1 && t.id !== 6)), "", "nothing Claude can tick: no reminder");
  const many = Array.from({length: 11}, (_, k) => ({id: k + 1, kind: "for-claude", title: "r" + (k + 1)}));
  const out = todoReminder(many).split("\n");
  assert.equal(out.length, 1 + TODO_REMIND_MAX + 1);
  assert.equal(out[1], "  #11 r11"); assert.equal(out[TODO_REMIND_MAX], "  #4 r4");
  assert.match(out.at(-1), /3 more: --todo-list --kind for-claude/);
});

function startBridge(t) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-closes-")), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"]});
    let out = "";
    t.after(() => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true, maxRetries: 10}); });
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
}
const cli = (port, ...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: tmpdir(), stdio: ["ignore", "pipe", "pipe"]});
  let out = "", err = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
  c.on("exit", code => resolve({code, out, err}));
});

test("bridge: --say / --done / --agent-done --closes tick their rows; without it the open for-claude rows are listed", async t => {
  const B = await startBridge(t);
  const rows = async () => (await (await fetch(B.base + "/v1/todos?since=0")).json()).todos;
  const done = async id => (await rows()).find(x => x.id === id).done;

  // no for-claude rows: no reminder line at all
  const quiet = await cli(B.port, "--say", "hello", "--app", "chat");
  assert.equal(quiet.code, 0, quiet.err);
  assert.equal(quiet.out.trim(), "note #" + quiet.out.match(/note #(\d+)/)[1] + " delivered to the bridge");

  const add = async title => +(await cli(B.port, "--todo-add", title, "--kind", "for-claude", "--detail", "why + steps")).out.match(/to-do #(\d+)/)[1];
  const a = await add("Run MR71 e2e"), b = await add("Rebase MR72"), c = await add("Write notes"), d = await add("Spare");
  assert.equal((await cli(B.port, "--todo-add", "Sign in", "--detail", "steps")).code, 0, "a for-you row never shows");

  // --say without --closes: the reminder, newest first
  const said = await cli(B.port, "--say", "MR71 is building", "--app", "chat");
  assert.equal(said.code, 0, said.err);
  assert.ok(said.out.includes(HEAD + "\n  #" + d + " Spare\n  #" + c + " Write notes\n  #" + b + " Rebase MR72\n  #" + a + " Run MR71 e2e"), said.out);
  assert.doesNotMatch(said.out, /Sign in/);

  // --say --closes: ticked, no reminder
  const s2 = await cli(B.port, "--say", "MR71 e2e passed", "--app", "chat", "--closes", String(a));
  assert.equal(s2.code, 0, s2.err);
  assert.match(s2.out, new RegExp("to-do #" + a + ": done"));
  assert.ok(!s2.out.includes(HEAD), s2.out);
  assert.equal(await done(a), true);

  // --done n "text" --closes: the answer and the tick in one call
  const term = await (await fetch(B.base + "/v1/terminal", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text: "is MR72 rebased?", app: "chat"})})).json();
  const dn = await cli(B.port, "--done", String(term.id), "rebased and pushed", "--closes", b + "," + c);
  assert.equal(dn.code, 0, dn.err);
  assert.match(dn.out, new RegExp("#" + term.id + " done"));
  assert.match(dn.out, new RegExp("to-do #" + b + ": done\nto-do #" + c + ": done"));
  assert.equal(await done(b), true); assert.equal(await done(c), true);

  // --agent-done --closes
  assert.equal((await cli(B.port, "--agent-start", "w1", "--label", "Spare work")).code, 0);
  const ag = await cli(B.port, "--agent-done", "w1", "--report", "all green", "--closes", String(d));
  assert.equal(ag.code, 0, ag.err);
  assert.match(ag.out, /agent w1: done/);
  assert.match(ag.out, new RegExp("to-do #" + d + ": done"));
  assert.equal(await done(d), true);

  // --agent-done without --closes: the reminder lists the one open for-claude row
  assert.equal((await cli(B.port, "--agent-start", "w2", "--label", "Other")).code, 0);
  const e = await add("Later step");
  const ag2 = await cli(B.port, "--agent-done", "w2", "--report", "ok");
  assert.ok(ag2.out.includes(HEAD + "\n  #" + e + " Later step"), ag2.out);

  // a bad --closes: nothing is sent (exit 2); a missing row: the note goes, the tick fails, exit 1
  const before = (await rows()).length;
  const bad = await cli(B.port, "--say", "x", "--closes", "abc");
  assert.equal(bad.code, 2); assert.match(bad.err, /--closes takes to-do numbers/);
  const miss = await cli(B.port, "--say", "y", "--app", "chat", "--closes", "999");
  assert.equal(miss.code, 1); assert.match(miss.out, /delivered/); assert.match(miss.err, /could not tick to-do #999/);
  assert.equal((await rows()).length, before);
});
