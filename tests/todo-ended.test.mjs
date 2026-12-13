// tests/todo-ended.test.mjs — issue #52: to-dos that name a change no longer go stale when it ends. A row added through
// POST /v1/todos is linked to the tracked changes its words name; when one merges or closes, an open row no rule can close
// is flagged "MR ended: still needed?"; a row with a closes-on rule closes by it (change:<id>:merged|closed|ended).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {todosAdd, todosAct, todosSettle, todosRow, todosText, todosView, todosNeedChanges, todoNamedChanges} from "../bridge/todos.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const box = () => ({last: 0, next: 0, todos: []});
const chg = (id, state = "open", extra = {}) => ({id, title: "Title of " + id, state, ...extra});
const ids = list => list.map(c => c.id);

test("todoNamedChanges: a full URL, owner/repo#n, repo!n, a bare !n only when one change fits; a bare #n never", () => {
  const ch = [
    chg("roundhouse#22", "open", {repo: "roundhouse", url: "https://github.com/example-org/roundhouse/pull/22"}),
    chg("grp/shop!68", "open", {repo: "grp/shop", url: "https://gitlab.example/grp/shop/-/merge_requests/68"}),
    chg("grp/other!68", "merged", {repo: "grp/other"}),
    chg("o/r!5", "open", {repo: "o/r"}), chg("x/y!5", "open", {repo: "x/y"}),
  ];
  assert.deepEqual(ids(todoNamedChanges("Tell the team about !68", ch)), ["grp/shop!68"], "two !68: the one still open");
  assert.deepEqual(ids(todoNamedChanges("see https://github.com/example-org/roundhouse/pull/22.", ch)), ["roundhouse#22"]);
  assert.deepEqual(ids(todoNamedChanges("https://github.com/example-org/roundhouse/pull/223", ch)), [], "a longer number is another change");
  assert.deepEqual(ids(todoNamedChanges("Run https://gitlab.example/grp/shop/-/merge_requests/68's e2e", ch)), ["grp/shop!68"]);
  assert.deepEqual(ids(todoNamedChanges("example-org/roundhouse#22 and roundhouse#22", ch)), ["roundhouse#22"], "each once");
  assert.deepEqual(ids(todoNamedChanges("to-do #22 waits", ch)), [], "a bare #n is a to-do number");
  assert.deepEqual(ids(todoNamedChanges("!5 is ambiguous", ch)), [], "two open !5: none (never a guess)");
  assert.deepEqual(ids(todoNamedChanges("!5 in my repo", ch, "x/y")), ["x/y!5"], "the row's repo settles it");
  assert.deepEqual(ids(todoNamedChanges("shop!68 e2e, o/r!5 too", ch)), ["grp/shop!68", "o/r!5"]);
  assert.deepEqual(ids(todoNamedChanges("nothing here", ch)), []);
  assert.deepEqual(ids(todoNamedChanges("!68", null)), []);
});

test("todosAdd links the named changes and the closes-on ones, never a waited one; links served without their state", () => {
  const b = box(), ch = [chg("g/a!68"), chg("g/a!69"), chg("g/a!70"), chg("g/a!71", "merged")], fc = id => ch.find(c => c.id === id) || null;
  const t = todosAdd(b, {title: "Tell the team about !68", detail: "and !69's e2e, after !70; old !71", blockedBy: ["change:g/a!70"]}, 1, () => null, fc, {changes: ch});
  assert.deepEqual(t.links, [{change: "g/a!68", label: "!68", st: "open"}, {change: "g/a!69", label: "!69", st: "open"}, {change: "g/a!71", label: "!71", st: "merged"}]);
  assert.deepEqual(todosRow(b, t.id).links, [{change: "g/a!68", label: "!68"}, {change: "g/a!69", label: "!69"}, {change: "g/a!71", label: "!71"}]);
  const c = todosAdd(b, {title: "Release", closesOn: "change:g/a!70:ended"}, 2, () => null, fc, {changes: ch});
  assert.deepEqual(c.links, [{change: "g/a!70", label: "!70", st: "open"}], "its closes-on change is linked too");
  assert.equal(todosAdd(b, {title: "Plain !68"}, 3, () => null, fc).links, undefined, "no opts.changes (the store's own callers): no links");
  assert.equal(todosAdd(b, {title: "A result about !68", kind: "result"}, 4, () => null, fc, {changes: ch}).links, undefined, "a result is a record");
  assert.equal(todosNeedChanges({todos: [t]}), true, "a live link has the settle read changes.json");
  assert.equal(todosNeedChanges({todos: [{id: 9, done: false, links: [{change: "g/a!71", st: "merged"}]}]}), false, "an ended one does not");
});

test("settle: a linked change that closes or merges flags a rule-less row; undo drops the flag for good", () => {
  const b = box(), ch = [chg("g/a!68"), chg("g/a!69")], fc = id => ch.find(c => c.id === id) || null;
  const t = todosAdd(b, {title: "Tell the team about !68", kind: "for-claude", detail: "x"}, 1, () => null, fc, {changes: ch});
  const e = todosAdd(b, {title: "Run !69's e2e", kind: "for-claude", detail: "x"}, 1, () => null, fc, {changes: ch});
  assert.deepEqual(todosSettle(b, null, 2, ch), {changed: false, ready: []}, "open: nothing");
  ch[0].state = "closed"; ch[1].state = "merged";
  const r = todosSettle(b, null, 3, ch);
  assert.deepEqual([r.changed, r.flagged, r.closed], [true, [t.id, e.id], undefined], "flagged, not ticked");
  assert.deepEqual(todosRow(b, t.id).ended, {change: "g/a!68", label: "!68", state: "closed"});
  assert.deepEqual(todosRow(b, e.id).ended, {change: "g/a!69", label: "!69", state: "merged"});
  assert.match(todosText(todosView(b).todos), /Tell the team about !68 · MR ended: still needed\? \(change g\/a!68 closed\)/);
  assert.equal(todosSettle(b, null, 4, ch).flagged, undefined, "once");
  todosAct(b, t.id, "done", 5);
  assert.equal("ended" in todosRow(b, t.id), false, "a done row serves no flag");
  todosAct(b, t.id, "undo", 6, {}, () => null, fc);
  assert.equal(b.todos.find(x => x.id === t.id).ended, undefined, "his un-tick: still needed");
  assert.equal(todosSettle(b, null, 7, ch).flagged, undefined, "and it does not come back");
});

test("settle: a row with a closing rule closes by it; a rule that can no longer fire gets the flag; a started row or an agent rule does not", () => {
  const ch = [chg("g/a!68")], fc = id => ch.find(c => c.id === id) || null;
  const run = (body, state, agents = null, fa = () => null) => {
    ch[0].state = "open";
    const b = box(); const t = todosAdd(b, {kind: "for-claude", detail: "x", ...body}, 1, fa, fc, {changes: ch});
    ch[0].state = state;
    const r = todosSettle(b, agents, 2, ch);
    return {closed: r.closed, flagged: r.flagged, row: b.todos.find(x => x.id === t.id)};
  };
  let r = run({title: "Tell team about !68", closesOn: "change:g/a!68:ended"}, "closed");
  assert.deepEqual([r.closed, r.flagged, r.row.doneNote], [[1], undefined, "closed by change g/a!68 closed"], ":ended closes on closed");
  r = run({title: "x", closesOn: "change:g/a!68:closed"}, "closed");
  assert.deepEqual([r.closed, r.flagged], [[1], undefined], ":closed closes on closed");
  r = run({title: "x", closesOn: "change:g/a!68:closed"}, "merged");
  assert.deepEqual([r.closed, r.flagged], [undefined, [1]], ":closed on a merged change: no rule left, flagged");
  r = run({title: "x", closesOn: "change:g/a!68:merged"}, "merged");
  assert.deepEqual([r.closed, r.flagged], [[1], undefined]);
  const ag = [{id: "w9", label: "W", state: "running"}], fa = id => ag.find(a => a.id === id) || null;
  r = run({title: "about !68", closesOn: "agent:w9"}, "closed", ag, fa);
  assert.deepEqual([r.closed, r.flagged], [undefined, undefined], "an agent rule can still close it");
});

// ---------------------------------------------------------------- end to end on a throwaway bridge
function startBridge(t) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-ended-")), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"]});
    let out = "";
    t.after(() => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true, maxRetries: 10}); });
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port, log: () => out}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
}
const cli = (port, ...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {cwd: tmpdir(), stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_CLI_RETRY_MS: "3000"}});
  let out = "", err = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
  c.on("exit", code => resolve({code, out, err}));
});

test("bridge: --todo-add prints the changes it linked; the change closing flags the row; :ended closes its row", async t => {
  const B = await startBridge(t);
  const H = {"content-type": "application/json"};
  const upsert = async (id, state) => assert.equal((await fetch(B.base + "/v1/changes", {method: "POST", headers: H, body: JSON.stringify({id, title: "T " + id, state})})).status, 200);
  const get = async () => (await (await fetch(B.base + "/v1/todos")).json()).todos;
  await upsert("grp/shop!68", "open"); await upsert("grp/shop!69", "open");
  const a = await cli(B.port, "--todo-add", "Tell the team about !68", "--kind", "for-claude", "--detail", "why + steps");
  assert.equal(a.code, 0, a.err); assert.match(a.out, /to-do #1 added: Tell the team about !68 · linked to change grp\/shop!68/);
  const c = await cli(B.port, "--todo-add", "Run grp/shop!69's e2e", "--kind", "for-claude", "--detail", "why", "--closes-on", "change:grp/shop!69:ended");
  assert.equal(c.code, 0, c.err); assert.match(c.out, /closes when change grp\/shop!69 ends · linked to change grp\/shop!69/);
  const n = await cli(B.port, "--todo-add", "Nothing named", "--kind", "open");
  assert.doesNotMatch(n.out, /linked/);
  await upsert("grp/shop!68", "closed"); await upsert("grp/shop!69", "closed");
  const rows = await get();
  assert.deepEqual(rows.find(x => x.id === 1).ended, {change: "grp/shop!68", label: "!68", state: "closed"});
  assert.equal(rows.find(x => x.id === 1).done, false);
  assert.deepEqual([rows.find(x => x.id === 2).done, rows.find(x => x.id === 2).doneNote], [true, "closed by change grp/shop!69 closed"]);
  const list = await cli(B.port, "--todo-list");
  assert.match(list.out, /#1 \[for Claude\] Tell the team about !68 · MR ended: still needed\? \(change grp\/shop!68 closed\)/);
});
