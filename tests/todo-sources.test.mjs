// tests/todo-sources.test.mjs — the To do lane's sources (docs/plans/2026-12-10-todo-sources.md): todos.mjs todosSync
// (upsert by ext, a missing row done, quick rows untouched, bounds, no hand actions on an external row), the CLI's
// --todo-sync-file and POST /v1/todos/sync on a real bridge, and tools/todo-sources-poll.mjs (plan parsing, a round with
// a fake forge and a real git repo).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {rmSync, writeFileSync, mkdirSync, chmodSync, symlinkSync, readFileSync} from "node:fs";
import http from "node:http";
import {tmpdir} from "node:os";
import path from "node:path";
import {todosAdd, todosAct, todosSync, todosView, todosText, TODOS_OPEN_MAX, TODO_SYNC_ROWS_MAX, TODO_SYNC_DETAIL_MAX} from "../bridge/todos.mjs";
import {todoArgs as todoArgsAt} from "../bridge/server.mjs";
import {parsePlan, readConfig, planRows, issueRows, jiraToken, jiraSearch, jiraRound, jiraLinks, jiraSyncBody, JIRA_SYNC_LINKS_MAX_BYTES} from "../tools/todo-sources-poll.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const POLL = new URL("../tools/todo-sources-poll.mjs", import.meta.url).pathname;
const box = () => ({last: 0, next: 0, todos: []});
const iss = (n, title, repo = "o/r") => ({ext: "issue:github:" + repo + "#" + n, title, repo, url: "https://github.com/" + repo + "/issues/" + n});

test("todosSync: adds, updates by ext, a row left out of a listed repo is done, quick rows untouched", () => {
  const b = box();
  const q = todosAdd(b, {title: "Quick one"}, 1);
  const r1 = todosSync(b, {source: "issue", repos: ["o/r", "o/s"], rows: [iss(12, "Fix login"), iss(3, "Docs", "o/s")]}, 10);
  assert.deepEqual(r1, {added: [2, 3], updated: [], done: [], reopened: []});
  const t2 = b.todos.find(t => t.id === 2);
  assert.deepEqual(t2, {id: 2, title: "Fix login", kind: "for-you", created: 10, done: false, source: "issue", ext: "issue:github:o/r#12", repo: "o/r", url: "https://github.com/o/r/issues/12", rev: 2});
  const last = b.last;
  assert.deepEqual(todosSync(b, {source: "issue", repos: ["o/r", "o/s"], rows: [iss(12, "Fix login"), iss(3, "Docs", "o/s")]}, 11), {added: [], updated: [], done: [], reopened: []});
  assert.equal(b.last, last, "an unchanged sync moves nothing");
  const r3 = todosSync(b, {source: "issue", repos: ["o/r"], rows: [iss(12, "Fix the login")]}, 20);
  assert.deepEqual(r3, {added: [], updated: [2], done: [], reopened: []}, "o/s is not listed this round: its row stays open");
  assert.equal(b.todos.find(t => t.id === 2).title, "Fix the login");
  const r4 = todosSync(b, {source: "issue", repos: ["o/r", "o/s"], rows: [iss(12, "Fix the login")]}, 30);
  assert.deepEqual(r4.done, [3]);
  const t3 = b.todos.find(t => t.id === 3);
  assert.equal(t3.done, true); assert.equal(t3.doneAt, 30); assert.equal(t3.doneBy, "source"); assert.equal(t3.doneNote, "closed in its issue");
  assert.deepEqual(todosSync(b, {source: "issue", repos: ["o/s"], rows: [iss(3, "Docs", "o/s")]}, 40).reopened, [3], "reopened on the forge: open again");
  assert.equal(b.todos.find(t => t.id === 3).doneBy, undefined);
  assert.deepEqual(todosSync(b, {source: "plan", repos: ["o/r"], rows: []}, 50).done, [], "another source's rows are not touched");
  assert.equal(b.todos.find(t => t.id === q.id).done, false, "a quick row is never touched");
  assert.equal(todosView(b).todos.find(t => t.id === 2).ext, "issue:github:o/r#12", "served as stored");
  assert.match(todosText(todosView(b).todos), /#2 \[for you\] \[issue o\/r\] Fix the login/);
});

test("todosSync: plan rows, (for Claude) → for-claude, a done line ticks, a never-stored done line is not added", () => {
  const b = box();
  const row = (h, title, done = false) => ({ext: "plan:cb:docs/plans/x.md:" + h, title, repo: "cb", path: "docs/plans/x.md", line: 4, done});
  const r = todosSync(b, {source: "plan", repos: ["cb"], rows: [row("a1", "Decide the icon"), row("b2", "Wire the poll (for Claude)"), row("c3", "Old", true)]}, 1);
  assert.deepEqual(r.added, [1, 2]);
  assert.deepEqual(b.todos.map(t => [t.kind, t.path, t.line]), [["for-you", "docs/plans/x.md", 4], ["for-claude", "docs/plans/x.md", 4]]);
  assert.deepEqual(todosSync(b, {source: "plan", repos: ["cb"], rows: [row("a1", "Decide the icon", true), row("b2", "Wire the poll (for Claude)")]}, 2).done, [1]);
  assert.equal(b.todos[0].doneNote, "ticked or gone in its plan");
});

test("todosSync: bounds and refusals leave the box as it was", () => {
  const b = box();
  todosSync(b, {source: "issue", repos: ["o/r"], rows: [iss(1, "One")]}, 1);
  const before = JSON.stringify(b);
  const bad = [
    [{source: "quick", repos: ["o/r"], rows: []}, /source is issue, plan, ci or review/],
    [{source: "issue", repos: [], rows: []}, /repos/],
    [{source: "issue", repos: ["../x"], rows: []}, /bad repo/],
    [{source: "issue", repos: ["o/r"], rows: [iss(2, "Two"), {...iss(3, "x"), ext: "plan:o/r:x"}]}, /row 2.*ext is issue/],
    [{source: "issue", repos: ["o/r"], rows: [iss(2, "Two"), iss(2, "Again")]}, /listed twice/],
    [{source: "issue", repos: ["o/r"], rows: [iss(2, "Two", "o/zz")]}, /not in repos/],
    [{source: "issue", repos: ["o/r"], rows: [{...iss(2, "Two"), url: "javascript:alert(1)"}]}, /url/],
    [{source: "issue", repos: ["o/r"], rows: [{...iss(2, "Two"), url: "https://x@evil.example/"}]}, /url/],
    [{source: "issue", repos: ["o/r"], rows: [{...iss(2, "   ")}]}, /needs a title/],
    [{source: "plan", repos: ["cb"], rows: [{ext: "plan:cb:x", title: "t", repo: "cb", path: "../etc/passwd"}]}, /bad path/],
    [{source: "issue", repos: ["o/r"], rows: Array.from({length: TODO_SYNC_ROWS_MAX + 1}, (_, i) => iss(i + 1, "t"))}, /at most 200 rows/],
  ];
  for (const [body, rx] of bad) assert.throws(() => todosSync(b, body, 2), e => e.code === 400 && rx.test(e.message), JSON.stringify(body).slice(0, 120));
  assert.equal(JSON.stringify(b), before, "nothing changed");
  const long = todosSync(b, {source: "issue", repos: ["o/r"], rows: [iss(1, "One"), iss(9, "x".repeat(2400))]}, 3);
  assert.equal(b.todos.find(t => t.id === long.added[0]).title.length, 2000, "a title is cut to 2000");
  const full = box();
  for (let i = 0; i < TODOS_OPEN_MAX; i++) full.todos.push({id: i + 1, title: "q", kind: "for-you", created: 0, done: false, rev: 0});
  full.next = TODOS_OPEN_MAX;
  assert.throws(() => todosSync(full, {source: "issue", repos: ["o/r"], rows: [iss(1, "One")]}, 4), e => e.code === 409);
});

test("an external row refuses done, undo, delete and foryou; order still works", () => {
  const b = box();
  todosSync(b, {source: "issue", repos: ["o/r"], rows: [iss(1, "One")]}, 1);
  for (const a of ["done", "undo", "delete", "foryou"]) assert.throws(() => todosAct(b, 1, a, 2), e => e.code === 400 && /comes from its issue/.test(e.message), a);
  assert.equal(todosAct(b, 1, "order", 3, {order: 2}).changed, true);
});

// ---------------------------------------------------------------- dismiss (to-do #255)
const ciRed = (run, title = "CI red: o/r tests") => ({ext: "ci:github:o/r:7", title, repo: "o/r", url: "https://github.com/o/r/actions/runs/" + run, detail: "Why: run " + run});
test("dismiss: hides a source row; a sync of the same state keeps it hidden; a new event (a later run) brings it back", () => {
  const b = box();
  todosSync(b, {source: "ci", repos: ["o/r"], rows: [ciRed(100)]}, 1);
  const r = todosAct(b, 1, "dismiss", 5, {}, () => null, () => null, true);
  assert.equal(r.changed, true);
  const t = b.todos[0];
  assert.deepEqual([t.done, t.doneBy, t.dismissedAt, t.dismissedBy, !!t.unseen], [true, "dismissed", 5, "user", false]);
  const v = todosView(b).todos[0];
  assert.deepEqual([v.tab, v.actions, v.status], ["done", ["undo", "delete"], {text: "Dismissed", tone: "ok"}]);
  assert.ok(!("dismissSig" in v), "the signature is never served");
  assert.equal(todosView(b).counts.forClaude, 0, "out of the open lists");
  assert.equal(todosAct(b, 1, "dismiss", 6).changed, false, "a second dismiss changes nothing");
  // the same run again (the detail may be reworded): still hidden
  assert.deepEqual(todosSync(b, {source: "ci", repos: ["o/r"], rows: [{...ciRed(100), detail: "Why: run 100 (reworded)"}]}, 10), {added: [], updated: [1], done: [], reopened: []});
  assert.deepEqual([b.todos[0].done, b.todos[0].doneBy], [true, "dismissed"]);
  assert.deepEqual(todosSync(b, {source: "ci", repos: ["o/r"], rows: [{...ciRed(100), detail: "Why: run 100 (reworded)"}]}, 11), {added: [], updated: [], done: [], reopened: []}, "an unchanged sync moves nothing");
  // a later red run: a new event, open again
  assert.deepEqual(todosSync(b, {source: "ci", repos: ["o/r"], rows: [ciRed(101)]}, 20).reopened, [1]);
  const o = b.todos[0];
  assert.deepEqual([o.done, o.doneBy, o.dismissedAt, o.dismissSig], [false, undefined, undefined, undefined]);
});

test("dismiss: an issue updated after (its event) or retitled comes back; the same event stays hidden", () => {
  const b = box();
  const row = (event, title = "Fix login") => ({...iss(12, title), event});
  todosSync(b, {source: "issue", repos: ["o/r"], rows: [row("2026-12-01T00:00:00Z")]}, 1);
  assert.ok(!("event" in todosView(b).todos[0]), "the event is stored, not served");
  todosAct(b, 1, "dismiss", 2);
  assert.equal(todosSync(b, {source: "issue", repos: ["o/r"], rows: [row("2026-12-01T00:00:00Z")]}, 3).reopened.length, 0);
  assert.deepEqual(todosSync(b, {source: "issue", repos: ["o/r"], rows: [row("2026-12-13T09:00:00Z")]}, 4).reopened, [1], "updated after the dismiss");
  todosAct(b, 1, "dismiss", 5);
  assert.deepEqual(todosSync(b, {source: "issue", repos: ["o/r"], rows: [row("2026-12-13T09:00:00Z", "Fix the login")]}, 6).reopened, [1], "a new title");
});

test("dismiss: the source closing it makes it an ordinary source-done row, so a reopen at the source brings it back", () => {
  const b = box();
  todosSync(b, {source: "issue", repos: ["o/r"], rows: [iss(1, "One")]}, 1);
  todosAct(b, 1, "dismiss", 2);
  assert.deepEqual(todosSync(b, {source: "issue", repos: ["o/r"], rows: []}, 3).done, [1]);
  const t = b.todos[0];
  assert.deepEqual([t.done, t.doneBy, t.doneNote, t.dismissedAt, todosView(b).todos[0].actions], [true, "source", "closed in its issue", undefined, []]);
  assert.deepEqual(todosSync(b, {source: "issue", repos: ["o/r"], rows: [iss(1, "One")]}, 4).reopened, [1], "reopened on the forge");
  todosAct(b, 1, "dismiss", 5);
  assert.deepEqual(todosSync(b, {source: "issue", repos: ["o/r"], rows: [{...iss(1, "One"), done: true}]}, 6).done, [1], "a row the file names done");
  assert.equal(b.todos[0].doneBy, "source");
});

test("dismiss: undo brings it back; a quick row refuses it; --todo-done --force on a source row dismisses (by Claude); dismissed rows outlive the done cap", () => {
  const b = box();
  todosSync(b, {source: "ci", repos: ["o/r"], rows: [ciRed(1)]}, 1);
  todosAct(b, 1, "dismiss", 2);
  assert.equal(todosAct(b, 1, "undo", 3).changed, true);
  assert.deepEqual([b.todos[0].done, b.todos[0].dismissedAt, b.todos[0].doneBy], [false, undefined, undefined]);
  assert.deepEqual(todosSync(b, {source: "ci", repos: ["o/r"], rows: [ciRed(1)]}, 4), {added: [], updated: [], done: [], reopened: []}, "un-dismissed: open, as the source says");
  assert.throws(() => todosAct(b, 1, "done", 5, {}, () => null, () => null, false), e => e.code === 400 && /--todo-dismiss 1/.test(e.message), "a plain tick is still refused, naming the dismiss");
  const r = todosAct(b, 1, "done", 6, {force: true}, () => null, () => null, false); // the CLI's --todo-done 1 --force
  assert.deepEqual([r.changed, r.dismissed, b.todos[0].doneBy, b.todos[0].dismissedBy], [true, true, "dismissed", "claude"]);
  assert.deepEqual(todosView(b).todos[0].status, {text: "Dismissed", tone: "claude"});
  assert.match(todosText(todosView(b).todos, {all: true}), /#1 \[dismissed\]/);
  const q = todosAdd(b, {title: "Quick", kind: "open"}, 7);
  assert.throws(() => todosAct(b, q.id, "dismiss", 8), e => e.code === 400 && /only a source's row is dismissed/.test(e.message));
  for (let i = 0; i < 205; i++) { const x = todosAdd(b, {title: "Q" + i, kind: "open"}, 10 + i); todosAct(b, x.id, "done", 10 + i); }
  assert.ok(b.todos.some(t => t.id === 1 && t.dismissedAt), "the 200-done cap never drops a dismissed row (it would come back as a new one)");
});

test("--todo-sync-file parses {source, repos, rows}", t => {
  const dir = tempDir(t, "todo-src-");
  const f = path.join(dir, "rows.json");
  writeFileSync(f, JSON.stringify({source: "issue", repos: ["o/r"], rows: [iss(1, "One")]}));
  assert.deepEqual(todoArgsAt(["--todo-sync-file", f], "--todo-sync-file", () => null), {method: "POST", path: "/v1/todos/sync", body: {source: "issue", repos: ["o/r"], rows: [iss(1, "One")]}});
  writeFileSync(f, "[]");
  assert.throws(() => todoArgsAt(["--todo-sync-file", f], "--todo-sync-file", () => null), /must hold/);
  assert.throws(() => todoArgsAt(["--todo-sync-file"], "--todo-sync-file", () => null), /needs a file/);
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

test("parsePlan: open and ticked lines, fences skipped, headings kept, repeats get their own hash", () => {
  const rows = parsePlan("# Plan\n\n## Open questions for the user\n- [ ] Which icon?\n  - [x] Done thing\n* [ ] Wire it (for Claude)\n```\n- [ ] not a task\n```\n- [ ] Which icon?\n- [] not a box\n");
  assert.deepEqual(rows.map(r => [r.title, r.done, r.line, r.heading]), [["Which icon?", false, 4, "Open questions for the user"], ["Done thing", true, 5, "Open questions for the user"], ["Wire it (for Claude)", false, 6, "Open questions for the user"], ["Which icon?", false, 10, "Open questions for the user"]]);
  assert.equal(rows[3].hash, rows[0].hash + "-2");
  assert.match(rows[0].hash, /^[0-9a-f]{10}$/);
});

test("parsePlan: a plan with a Status: backlog line at the top gives no rows", () => {
  assert.deepEqual(parsePlan("# Plan\n\nStatus: backlog, tracked in https://example.com/1\n\n- [ ] Which icon?\n"), []);
  assert.equal(parsePlan("# Plan\n\n- [ ] Which icon?\n").length, 1);
});

test("readConfig refuses a repo name a command could misread", t => {
  const dir = tempDir(t, "todo-src-");
  const f = path.join(dir, "c.json");
  for (const c of [{plans: [{name: "x", path: "/tmp", dirs: ["../up"]}]}, {plans: [{name: "x", path: "/tmp", dirs: ["-x"]}]}, {plans: [{name: "x", path: "/tmp", dirs: []}]}, {github: ["-R evil"]}, {github: ["o/../x"]}, {gitlab: [{host: "h;rm", project: "g/r"}]}, {plans: [{name: "../x", path: "/tmp"}]}]) {
    writeFileSync(f, JSON.stringify(c));
    assert.throws(() => readConfig(f), JSON.stringify(c));
  }
  writeFileSync(f, JSON.stringify({github: ["o/r"], plans: [{name: "cb", path: "~/x"}]}));
  assert.equal(readConfig(f).plans[0].ref, "origin/main");
  assert.deepEqual(readConfig(f).plans[0].dirs, ["docs/plans"], "dirs defaults to docs/plans");
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

// ---------------------------------------------------------------- a real bridge, a fake forge, a real git repo
function startBridge(t) {
  const jobs = tempDir(t, "nr-todosrc-"), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"]});
    let out = "";
    stopFirst(t, child);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port, jobs}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
const runNode = (args, cwd = tmpdir()) => new Promise(resolve => {
  const c = spawn(process.execPath, args, {cwd, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { out += d; });
  c.on("exit", code => resolve({code, out}));
});
const git = (cwd, ...a) => { const r = spawnSync("git", a, {cwd, encoding: "utf8"}); if (r.status !== 0) throw new Error("git " + a.join(" ") + ": " + r.stderr); return r.stdout; };
function planRepo(dir) {
  const bare = path.join(dir, "origin.git"), work = path.join(dir, "seed"), clone = path.join(dir, "clone");
  git(dir, "init", "-q", "--bare", "-b", "main", bare);
  git(dir, "clone", "-q", bare, work);
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git(work, "config", k, v);
  mkdirSync(path.join(work, "docs/plans"), {recursive: true});
  writeFileSync(path.join(work, "docs/plans/a.md"), "# A\n- [ ] First task\n- [x] Old task\n- [ ] Second task (for Claude)\n");
  mkdirSync(path.join(work, "plans"), {recursive: true});
  writeFileSync(path.join(work, "plans/b.md"), "- [ ] In plans/\n");
  writeFileSync(path.join(work, "docs/c.md"), "- [ ] In docs/\n");
  git(work, "add", "-A"); git(work, "commit", "-qm", "plans"); git(work, "push", "-q", "origin", "HEAD:main");
  git(dir, "clone", "-q", bare, clone);
  return {work, clone};
}

test("bridge: POST /v1/todos/sync from the CLI; a web page's sync is 403; a board tick on an issue row is refused", async t => {
  const B = await startBridge(t);
  const dir = tempDir(t, "todo-src-");
  const f = path.join(dir, "rows.json");
  writeFileSync(f, JSON.stringify({source: "issue", repos: ["o/r"], rows: [iss(1, "One"), iss(2, "Two")]}));
  const r = await runNode([RUN, "--port", String(B.port), "--todo-sync-file", f]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /issue sync: 2 added, 0 updated, 0 done, 0 reopened/);
  const web = await fetch(B.base + "/v1/todos/sync", {method: "POST", headers: {"content-type": "application/json", origin: "https://evil.example"}, body: JSON.stringify({source: "issue", repos: ["o/r"], rows: []})});
  assert.equal(web.status, 403);
  const tick = await fetch(B.base + "/v1/todos/1/action", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({action: "done"})});
  assert.equal(tick.status, 400);
  writeFileSync(f, JSON.stringify({source: "issue", repos: ["o/r"], rows: [iss(2, "Two")]}));
  assert.match((await runNode([RUN, "--port", String(B.port), "--todo-sync-file", f])).out, /1 done/);
  const j = await (await fetch(B.base + "/v1/todos")).json();
  assert.deepEqual(j.todos.map(x => [x.id, x.source, x.done]), [[2, "issue", false], [1, "issue", true]]);
  // to-do #255: --todo-done --force on a source row dismisses it (and says so); --todo-dismiss too; a same-state sync keeps it hidden
  const force = await runNode([RUN, "--port", String(B.port), "--todo-done", "2", "--force"]);
  assert.equal(force.code, 0, force.out);
  assert.match(force.out, /to-do #2: dismissed, not done \(it comes from its issue; hidden until the issue reports something new/);
  assert.match((await runNode([RUN, "--port", String(B.port), "--todo-sync-file", f])).out, /0 added, 0 updated, 0 done, 0 reopened/);
  let rows = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  assert.deepEqual(rows.filter(x => !x.done).map(x => x.id), [], "still hidden");
  assert.match((await runNode([RUN, "--port", String(B.port), "--todo-undo", "2"])).out, /to-do #2: open/);
  const dis = await runNode([RUN, "--port", String(B.port), "--todo-dismiss", "2"]);
  assert.match(dis.out, /to-do #2: dismissed, not done/);
  writeFileSync(f, JSON.stringify({source: "issue", repos: ["o/r"], rows: [iss(2, "Two, retitled")]}));
  assert.match((await runNode([RUN, "--port", String(B.port), "--todo-sync-file", f])).out, /1 reopened/);
  rows = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  assert.deepEqual(rows.filter(x => !x.done).map(x => x.id), [2], "a new title: back");
});

test("poll: one round with a fake forge and a real git repo writes issue and plan rows; a failed list ticks nothing", async t => {
  const B = await startBridge(t);
  const dir = tempDir(t, "todo-src-");
  const {work, clone} = planRepo(dir);
  const fake = path.join(dir, "fake-forge.mjs");
  writeFileSync(fake, `const [repo] = process.argv.slice(-1); if (repo === "o/broken") { console.error("rate limited"); process.exit(1); }
console.log(JSON.stringify([{number: 7, title: "Crash on $(whoami) start", url: "https://github.com/" + repo + "/issues/7"}]));`);
  const fakeGl = path.join(dir, "fake-glab.mjs");
  writeFileSync(fakeGl, `console.log(JSON.stringify([{iid: 4, title: "GL issue", web_url: "https://gl.example.com/g/r/-/issues/4", state: "opened"}]));`);
  const cfg = path.join(dir, "cfg.json");
  writeFileSync(cfg, JSON.stringify({github: ["o/r"], gitlab: [{host: "gl.example.com", project: "g/r"}], plans: [{name: "demo", path: clone}]}));
  const bridge = process.execPath + " " + RUN + " --port " + B.port;
  const poll = extra => runNode([POLL, cfg, "--bridge", bridge, "--once", "--list-github", process.execPath + " " + fake, "--list-gitlab", process.execPath + " " + fakeGl, ...extra]);
  const r = await poll([]);
  assert.equal(r.code, 0, r.out);
  let j = await (await fetch(B.base + "/v1/todos")).json();
  const open = j.todos.filter(x => !x.done);
  assert.deepEqual(open.map(x => [x.source, x.repo, x.title, x.kind]).sort(), [
    ["issue", "g/r", "GL issue", "for-you"], ["issue", "o/r", "Crash on $(whoami) start", "for-you"],
    ["plan", "demo", "First task", "for-you"], ["plan", "demo", "Second task (for Claude)", "for-claude"]]);
  const p = open.find(x => x.title === "First task");
  assert.equal(p.path, "docs/plans/a.md"); assert.equal(p.line, 2); assert.match(p.ext, /^plan:demo:docs\/plans\/a\.md:[0-9a-f]{10}$/);

  // the plan line is ticked on main; the issue list breaks for one repo: its rows stay open
  writeFileSync(path.join(work, "docs/plans/a.md"), "# A\n- [x] First task\n- [x] Old task\n- [ ] Second task (for Claude)\n");
  git(work, "commit", "-qam", "tick"); git(work, "push", "-q", "origin", "HEAD:main");
  writeFileSync(cfg, JSON.stringify({github: ["o/r", "o/broken"], plans: [{name: "demo", path: clone}]}));
  const r2 = await poll([]);
  assert.equal(r2.code, 1, "a failed list makes --once exit 1");
  assert.match(r2.out, /github o\/broken: rate limited/);
  j = await (await fetch(B.base + "/v1/todos")).json();
  assert.equal(j.todos.find(x => x.title === "First task").done, true, "ticked on main: done");
  assert.equal(j.todos.find(x => x.title === "First task").doneBy, "source");
  assert.equal(j.todos.find(x => x.title === "Crash on $(whoami) start").done, false);
  assert.equal(j.todos.find(x => x.title === "GL issue").done, false, "gitlab not in this round's config: untouched");
  assert.equal(git(clone, "status", "--porcelain"), "", "the clone's working tree is never touched");
});

test("poll: planRows and issueRows answer rows without a bridge", t => {
  const dir = tempDir(t, "todo-src-");
  const {clone} = planRepo(dir);
  const p = planRows({github: [], gitlab: [], plans: [{name: "demo", path: clone, ref: "origin/main"}]});
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.repos, ["demo"]);
  assert.equal(p.rows.length, 2);
  assert.match(p.rows[0].detail, /From docs\/plans\/a\.md line 2 in demo \(origin\/main\), under "A"\./);
  const q = planRows({github: [], gitlab: [], plans: [{name: "nr", path: clone, dirs: ["plans", "docs", "nope"], ref: "origin/main"}]}, {noFetch: true});
  assert.deepEqual(q.errors, []);
  assert.deepEqual(q.rows.map(r => r.path + ":" + r.title), ["plans/b.md:In plans/", "docs/c.md:In docs/"], "each dir's own files; a missing dir is no error");
  const i = issueRows({github: ["o/r"], gitlab: [], plans: []}, {listGithub: process.execPath + " -e process.exit(3)"});
  assert.deepEqual(i.repos, []); assert.equal(i.errors.length, 1);
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

// ---------------------------------------------------------------- Jira (docs/plans/2026-12-10-jira.md): a fake Jira over HTTP
// One fake Jira per test: Cloud (/rest/api/3) and Server (/rest/api/2) search and myself, with paging; `state` sets what it
// answers. Every request's auth header and body is kept in `seen`.
function fakeJira(t, state) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = ""; req.on("data", d => { body += d; });
    req.on("end", () => {
      const b = body ? JSON.parse(body) : null;
      seen.push({method: req.method, url: req.url, auth: req.headers.authorization, body: b});
      const send = (code, j, headers = {}) => { res.writeHead(code, {"content-type": "application/json", ...headers}); res.end(typeof j === "string" ? j : JSON.stringify(j)); };
      if (state.auth && req.headers.authorization !== state.auth) return send(401, {errorMessages: ["You are not logged in"]});
      if (state.answer) { const a = state.answer(req, b); if (a) { res.writeHead(a.code, a.headers || {}); return res.end(a.body); } }
      if (/\/myself$/.test(req.url)) return send(200, {accountId: "u1", name: "sam", displayName: "the user"});
      const all = state.lists[b.jql] || [];
      if (/\/rest\/api\/3\/search\/jql$/.test(req.url)) {
        const at = b.nextPageToken ? +b.nextPageToken : 0, page = all.slice(at, at + b.maxResults);
        return send(200, {issues: page, ...(at + page.length < all.length ? {nextPageToken: String(at + page.length), isLast: false} : {isLast: true})});
      }
      if (/\/rest\/api\/2\/search$/.test(req.url)) return send(200, {startAt: b.startAt, maxResults: b.maxResults, total: all.length, issues: all.slice(b.startAt, b.startAt + Math.min(b.maxResults, state.serverCap || 1000))});
      send(404, {errorMessages: ["no such route"]});
    });
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => { t.after(() => server.close()); resolve({host: "127.0.0.1:" + server.address().port, seen}); }));
}
const ticket = (n, summary, status = "To Do", cat = "new", who = "the user") => ({key: "ABC-" + n, self: "https://evil.example/x", fields: {summary, status: {name: status, statusCategory: {key: cat}}, assignee: who ? {displayName: who} : null, issuetype: {name: "Story"}}});
function tokenFile(dir, mode = 0o600, text = "tok-123\n") { const f = path.join(dir, "jira-token"); writeFileSync(f, text); chmodSync(f, mode); return f; }
const basic = (email, tok) => "Basic " + Buffer.from(email + ":" + tok).toString("base64");

test("readConfig: a jira entry is checked; the token is never the config's", t => {
  const dir = tempDir(t, "todo-src-"), f = path.join(dir, "c.json");
  const ok = {host: "acme.atlassian.net", email: "j@acme.com", token: {keychain: "roundhouse-jira"}, lists: [{name: "Ready", jql: "status = Ready", group: "status"}]};
  writeFileSync(f, JSON.stringify({jira: ok}));
  const c = readConfig(f).jira;
  assert.deepEqual(c, {host: "acme.atlassian.net", email: "j@acme.com", token: {keychain: "roundhouse-jira"}, api: "cloud", mine: true, max: 50, lists: [{name: "Ready", jql: "status = Ready", group: "status"}]});
  writeFileSync(f, JSON.stringify({jira: {host: "jira.corp.example", token: {file: "~/t"}}}));
  assert.equal(readConfig(f).jira.api, "server", "not atlassian.net: Server / Data Center");
  for (const bad of [{...ok, host: "a;b"}, {...ok, token: "abc123"}, {...ok, token: {keychain: "x", file: "y"}}, {...ok, token: {keychain: "-s evil"}}, {...ok, email: undefined},
    {...ok, api: "graphql"}, {...ok, mine: "yes"}, {...ok, max: 0}, {...ok, max: 201}, {...ok, lists: [{name: "Assigned to me", jql: "x"}]}, {...ok, lists: [{name: "A", jql: "x"}, {name: "A", jql: "y"}]},
    {...ok, lists: [{name: "A", jql: ""}]}, {...ok, lists: [{name: "A", jql: "x", group: "sprint"}]}, {...ok, mine: false, lists: []}, {...ok, email: "a b@c"}]) {
    writeFileSync(f, JSON.stringify({jira: bad}));
    assert.throws(() => readConfig(f), /jira: /, JSON.stringify(bad));
  }
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

test("jiraToken: a mode-600 file only (not 644, not a link); the keychain read passes no token in argv", t => {
  const dir = tempDir(t, "todo-src-");
  const f = tokenFile(dir);
  assert.equal(jiraToken({token: {file: f}}), "tok-123");
  chmodSync(f, 0o644);
  assert.throws(() => jiraToken({token: {file: f}}), /can be read by others: chmod 600/);
  chmodSync(f, 0o600);
  symlinkSync(f, path.join(dir, "link"));
  assert.throws(() => jiraToken({token: {file: path.join(dir, "link")}}), /not a plain file/);
  const sec = path.join(dir, "security"), log = path.join(dir, "argv.json");
  writeFileSync(sec, `#!${process.execPath}\nrequire("fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))); process.stdout.write("kc-secret\\n");\n`); chmodSync(sec, 0o755);
  assert.equal(jiraToken({email: "j@acme.com", token: {keychain: "roundhouse-jira"}}, {security: sec}), "kc-secret");
  assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), ["find-generic-password", "-s", "roundhouse-jira", "-a", "j@acme.com", "-w"]);
  writeFileSync(sec, `#!${process.execPath}\nprocess.exit(44);\n`);
  assert.throws(() => jiraToken({token: {keychain: "roundhouse-jira"}}, {security: sec}), /no keychain item roundhouse-jira \(security exit 44\)/);
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

test("jiraSearch: Cloud pages by nextPageToken with Basic auth, Server by startAt with Bearer; rows are built from the config host", async t => {
  const lists = {"q": Array.from({length: 130}, (_, i) => ticket(i + 1, "T" + (i + 1)))};
  const J = await fakeJira(t, {lists});
  const cloud = {host: J.host, email: "j@acme.com", api: "cloud", max: 120};
  const r = await jiraSearch(cloud, "tok", "q");
  assert.equal(r.rows.length, 120); assert.equal(r.more, true, "Cloud has no total: more");
  assert.deepEqual(J.seen.map(s => [s.url, s.body.maxResults, s.body.nextPageToken]), [["/rest/api/3/search/jql", 100, undefined], ["/rest/api/3/search/jql", 20, "100"]]);
  assert.equal(J.seen[0].auth, basic("j@acme.com", "tok"));
  assert.deepEqual(J.seen[0].body.fields, ["summary", "status", "assignee", "issuetype", "issuelinks", "parent"], "links and parent too: the Jira tab's graph (story #363)");
  assert.deepEqual(r.rows[0], {key: "ABC-1", summary: "T1", status: "To Do", cat: "new", assignee: "the user", type: "Story", url: "http://" + J.host + "/browse/ABC-1"}, "the url is the config host's, never the issue's self");
  J.seen.length = 0;
  const all = await jiraSearch(cloud, "tok", "q", {}, 200);
  assert.equal(all.rows.length, 130); assert.equal(all.more, undefined);
  const S = await fakeJira(t, {lists, serverCap: 30});
  const srv = await jiraSearch({host: S.host, api: "server", max: 50}, "pat", "q");
  assert.equal(srv.rows.length, 50); assert.equal(srv.total, 130);
  assert.deepEqual(S.seen.map(s => [s.url, s.body.startAt]), [["/rest/api/2/search", 0], ["/rest/api/2/search", 30]], "startAt moves by what the server sent, not what was asked");
  assert.equal(S.seen[0].auth, "Bearer pat");
});

test("jiraSearch: a 200 that is not a real answer is a failure (HTML sign-in page, {}, Seraph login failed, errorMessages); a redirect is refused; errors carry no token", async t => {
  let mode = "";
  const J = await fakeJira(t, {lists: {}, answer: () => ({
    html: {code: 200, headers: {"content-type": "text/html"}, body: "<html>Sign in</html>"},
    empty: {code: 200, headers: {"content-type": "application/json"}, body: "{}"},
    seraph: {code: 200, headers: {"content-type": "application/json", "x-seraph-loginreason": "AUTHENTICATED_FAILED"}, body: "{\"issues\": []}"},
    msgs: {code: 200, headers: {"content-type": "application/json"}, body: "{\"issues\": [], \"errorMessages\": [\"The value 'XYZ' does not exist\\u001b[31m\"]}"},
    redirect: {code: 302, headers: {location: "https://evil.example/steal"}, body: ""},
    bad: {code: 400, headers: {"content-type": "application/json"}, body: "{\"errorMessages\": [\"Error in the JQL Query: tok-secret is unknown\"]}"},
  })[mode]});
  const jc = {host: J.host, email: "j@acme.com", api: "cloud", max: 10};
  for (const [m, rx] of [["html", /not JSON/], ["empty", /no issues list/], ["seraph", /did not accept the login/], ["msgs", /The value 'XYZ' does not exist/], ["redirect", /fetch failed|redirect/i], ["bad", /HTTP 400: Error in the JQL/]]) {
    mode = m;
    await assert.rejects(jiraSearch(jc, "tok-secret", "q"), e => rx.test(e.message) && !/\u001b|tok-secret/.test(e.message), m);
  }
});

test("poll: Jira tickets become To do rows and the lists reach GET /v1/jira; a bad token or a failed list ticks nothing", async t => {
  const B = await startBridge(t);
  const dir = tempDir(t, "todo-src-");
  const MINE = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
  const state = {auth: basic("j@acme.com", "tok-123"), lists: {
    [MINE]: [ticket(1, "Fix $(whoami) login", "In Progress", "indeterminate"), ticket(2, "Write docs")],
    "project = ABC AND status = Ready": [ticket(7, "Ready one", "Ready", "new", null)],
    "sprint in openSprints()": [ticket(1, "Fix $(whoami) login", "In Progress", "indeterminate"), ticket(9, "Done one", "Done", "done", "Sam")]}};
  const J = await fakeJira(t, state);
  const cfg = path.join(dir, "cfg.json");
  writeFileSync(cfg, JSON.stringify({jira: {host: J.host, email: "j@acme.com", api: "cloud", token: {file: tokenFile(dir)},
    lists: [{name: "Ready stories", jql: "project = ABC AND status = Ready"}, {name: "Sprint", jql: "sprint in openSprints()", group: "status"}]}}));
  const poll = () => runNode([POLL, cfg, "--bridge", process.execPath + " " + RUN + " --port " + B.port, "--once"]);
  const r = await poll();
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /tok-123/);
  let todos = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  assert.deepEqual(todos.map(x => [x.source, x.ext, x.repo, x.title, x.kind, x.url]).sort(), [
    ["issue", "issue:jira:" + J.host + "/ABC-1", "127.0.0.1", "Fix $(whoami) login", "for-you", "http://" + J.host + "/browse/ABC-1"],
    ["issue", "issue:jira:" + J.host + "/ABC-2", "127.0.0.1", "Write docs", "for-you", "http://" + J.host + "/browse/ABC-2"]]);
  assert.equal(todos.find(x => x.title === "Write docs").detail, "ABC-2 · To Do · Story, in " + J.host + ".");
  let jira = await (await fetch(B.base + "/v1/jira")).json();
  assert.equal(jira.configured, true); assert.equal(jira.host, J.host);
  assert.deepEqual(jira.lists.map(l => [l.name, l.group, l.rows.map(x => x.key)]), [["Assigned to me", undefined, ["ABC-1", "ABC-2"]], ["Ready stories", undefined, ["ABC-7"]], ["Sprint", "status", ["ABC-1", "ABC-9"]]]);
  assert.equal(jira.lists[1].rows[0].assignee, undefined, "unassigned");
  assert.ok(J.seen.some(s => /\/myself$/.test(s.url)), "the token was checked first");

  // the token goes bad (401 on everything): nothing is ticked, every list keeps its rows with the error, --once exits 1
  state.auth = basic("j@acme.com", "other");
  const r2 = await poll();
  assert.equal(r2.code, 1); assert.match(r2.out, /jira 127\.0\.0\.1:\d+: HTTP 401: You are not logged in/);
  todos = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  assert.deepEqual(todos.filter(x => x.done), [], "a bad token ticks nothing");
  jira = await (await fetch(B.base + "/v1/jira")).json();
  assert.deepEqual(jira.lists.map(l => [l.rows.length, l.error]), [[2, "HTTP 401: You are not logged in"], [1, "HTTP 401: You are not logged in"], [2, "HTTP 401: You are not logged in"]]);

  // Jira answers myself as nobody-in-particular is not possible here, but a 200 sign-in page on the search is: nothing ticked
  state.auth = basic("j@acme.com", "tok-123");
  state.answer = req => /search/.test(req.url) ? {code: 200, headers: {"content-type": "text/html"}, body: "<html>SSO</html>"} : null;
  assert.equal((await poll()).code, 1);
  assert.deepEqual((await (await fetch(B.base + "/v1/todos")).json()).todos.filter(x => x.done), []);
  delete state.answer;

  // ABC-2 is closed in Jira: its row is ticked by the source; the Ready list fails alone and keeps its row
  state.lists[MINE] = [ticket(1, "Fix $(whoami) login", "In Progress", "indeterminate")];
  state.answer = (req, b) => b && b.jql === "project = ABC AND status = Ready" ? {code: 400, headers: {"content-type": "application/json"}, body: "{\"errorMessages\": [\"Field 'status' value Ready does not exist\"]}"} : null;
  const r4 = await poll();
  assert.equal(r4.code, 1); assert.match(r4.out, /"Ready stories": HTTP 400: Field 'status' value Ready does not exist/);
  todos = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  const closed = todos.find(x => x.title === "Write docs");
  assert.equal(closed.done, true); assert.equal(closed.doneBy, "source"); assert.equal(closed.doneNote, "closed in its issue");
  assert.equal(todos.find(x => x.ext.endsWith("/ABC-1")).done, false);
  jira = await (await fetch(B.base + "/v1/jira")).json();
  assert.deepEqual(jira.lists.map(l => [l.name, l.rows.map(x => x.key), l.error || ""]), [["Assigned to me", ["ABC-1"], ""], ["Ready stories", ["ABC-7"], "HTTP 400: Field 'status' value Ready does not exist"], ["Sprint", ["ABC-1", "ABC-9"], ""]]);
});

test("jiraRound: mine is not synced when a ticket could not be read, when Cloud stops paging early, or when Server gives no total", async t => {
  const dir = tempDir(t, "todo-src-");
  const MINE = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
  const state = {lists: {[MINE]: [ticket(1, "One"), {key: "abc-2", fields: {summary: "lower-case key"}}]}};
  const J = await fakeJira(t, state);
  const jc = {host: J.host, email: "j@acme.com", api: "cloud", max: 50, mine: true, lists: [], token: {file: tokenFile(dir)}};
  let r = await jiraRound({jira: jc});
  assert.deepEqual(r.mine.repos, [], "a dropped ticket: the host is not listed, so nothing is ticked");
  assert.match(r.errors.join(), /1 of your tickets could not be read/);
  assert.deepEqual(r.lists[0].rows.map(x => x.key), ["ABC-1"], "the lane still shows what could be read");
  state.lists[MINE] = [ticket(1, "One"), ticket(2, "Two")];
  state.answer = (req, b) => b && b.maxResults ? {code: 200, headers: {"content-type": "application/json"}, body: JSON.stringify({issues: [ticket(1, "One")], nextPageToken: "x", isLast: false})} : null;
  r = await jiraRound({jira: jc});
  assert.deepEqual(r.mine.repos, [], "Cloud pages that never end: not complete");
  delete state.answer;
  const S = await fakeJira(t, {lists: state.lists, answer: (req, b) => b && b.startAt != null ? {code: 200, headers: {"content-type": "application/json"}, body: JSON.stringify({issues: [ticket(1, "One")]})} : null});
  r = await jiraRound({jira: {...jc, host: S.host, api: "server"}});
  assert.deepEqual(r.mine.repos, []); assert.match(r.errors.join(), /no total/);
  delete state.answer;
  r = await jiraRound({jira: jc});
  assert.deepEqual(r.mine.repos, ["127.0.0.1"]); assert.equal(r.mine.rows.length, 2);
});

test("jiraRound: the default mine list drops cancelled-type statuses by name; mineJql replaces the query and is used as written", async t => {
  const dir = tempDir(t, "todo-src-");
  const MINE = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
  const rows = [ticket(1, "Open"), ticket(2, "Gone", "Cancelled"), ticket(3, "Gone too", "Won't Do"), ticket(4, "Dup", "Duplicate", "new"), ticket(5, "Busy", "In Progress", "indeterminate"), ticket(6, "US spelling", "Canceled")];
  const state = {lists: {[MINE]: rows, "assignee = currentUser() AND resolution = Unresolved": rows}};
  const J = await fakeJira(t, state);
  const jc = {host: J.host, email: "j@acme.com", api: "cloud", max: 50, mine: true, lists: [], token: {file: tokenFile(dir)}};
  let r = await jiraRound({jira: jc});
  assert.deepEqual(r.mine.rows.map(x => x.ext.split("/")[1]), ["ABC-1", "ABC-5"]);
  assert.deepEqual(r.lists[0].rows.map(x => x.key), ["ABC-1", "ABC-5"]);
  assert.equal(r.lists[0].jql, MINE, "the query itself has no status names, so it cannot fail on a site without them");
  r = await jiraRound({jira: {...jc, mineJql: "assignee = currentUser() AND resolution = Unresolved"}});
  assert.equal(r.lists[0].jql, "assignee = currentUser() AND resolution = Unresolved");
  assert.equal(r.mine.rows.length, 6, "an override is exact: no name filter");
});

// ---- story #363 (docs/plans/2026-12-21-jira-graph.md): the Jira tab's graph, from a hand-written Cloud answer
const GRAPH_FX = JSON.parse(readFileSync(new URL("./fixtures/jira-graph/search.json", import.meta.url), "utf8"));
const byKey = k => GRAPH_FX.issues.find(x => x.key === k);

test("jiraLinks: Blocks links from either end (outward: it blocks; inward: it is blocked), the parent epic, the other ticket's own fields; Relates left out", () => {
  assert.deepEqual(jiraLinks(byKey("ABC-12")), [
    {key: "ABC-10", rel: "parent", summary: "Rate limiting for the public API", status: "In Progress", cat: "indeterminate"},
    {key: "ABC-14", rel: "blocks", summary: "Per-tenant limits in the admin page", status: "To Do", cat: "new"},
    {key: "ABC-13", rel: "blockedBy", summary: "Bucket store on Redis", status: "In Review", cat: "indeterminate"}]);
  assert.deepEqual(jiraLinks(byKey("ABC-13")).map(l => l.rel + " " + l.key + " " + l.cat), ["parent ABC-10 indeterminate", "blocks ABC-12 indeterminate", "blockedBy OPS-7 done"], "OPS-7 is in no list: its link still names it");
  assert.deepEqual(jiraLinks(byKey("ABC-14")).map(l => l.rel + " " + l.key), ["blockedBy ABC-12"], "the Relates link to ABC-16 is left out");
  assert.deepEqual(jiraLinks(byKey("ABC-15")), []);
  const renamed = {key: "X-1", fields: {issuelinks: [{type: {name: "Dependency", outward: "blocks", inward: "is blocked by"}, outwardIssue: {key: "X-2", fields: {}}}, {type: {name: "Blocks"}, inwardIssue: {key: "x-3"}}, {type: {name: "Blocks"}, outwardIssue: {key: "X-1"}}]}};
  assert.deepEqual(jiraLinks(renamed), [{key: "X-2", rel: "blocks", summary: "X-2", status: "", cat: ""}], "a renamed Blocks type counts; a bad key and a link to itself do not; no summary: the key");
  const many = {key: "M-1", fields: {issuelinks: Array.from({length: 15}, (_, i) => ({type: {name: "Blocks"}, outwardIssue: {key: "M-" + (i + 2), fields: {summary: "t"}}}))}};
  assert.equal(jiraLinks(many).length, 10, "at most 10 a row (the bridge's cap)");
});

test("jiraRound: rows carry their links; a row with none has no links key (the To do rows from mine are as before)", async t => {
  const dir = tempDir(t, "todo-src-");
  const JQL = "project = ABC";
  const J = await fakeJira(t, {lists: {[JQL]: GRAPH_FX.issues}});
  const jc = {host: J.host, email: "j@acme.com", api: "cloud", max: 50, mine: false, lists: [{name: "ABC", jql: JQL}], token: {file: tokenFile(dir)}};
  const r = await jiraRound({jira: jc});
  assert.deepEqual(r.errors, []);
  const rows = r.lists[0].rows;
  assert.deepEqual(rows.map(x => x.key + ":" + (x.links || []).length), ["ABC-12:3", "ABC-13:3", "ABC-14:1", "ABC-10:0", "ABC-15:0"]);
  assert.equal("links" in rows[3], false);
  assert.equal(J.seen.find(x => x.body && x.body.jql === JQL).auth, basic("j@acme.com", "tok-123"), "the poll's own login; nothing new");
});

test("jiraSyncBody: past 3 MB the links are dropped and the lists still go", () => {
  const row = n => ({key: "B-" + n, summary: "s".repeat(250), status: "To Do", cat: "new", url: "https://x/browse/B-" + n, links: Array.from({length: 10}, (_, i) => ({key: "L-" + i, rel: "blocks", summary: "l".repeat(250), status: "To Do", cat: "new"}))});
  const small = [{name: "A", jql: "x", rows: [row(1)]}];
  assert.deepEqual(JSON.parse(jiraSyncBody("h", small)).lists[0].rows[0].links.length, 10);
  const big = Array.from({length: 20}, (_, i) => ({name: "L" + i, jql: "x", rows: Array.from({length: 200}, (_, k) => row(k + 1))}));
  const out = jiraSyncBody("h", big);
  assert.ok(out.length < JIRA_SYNC_LINKS_MAX_BYTES);
  assert.equal(JSON.parse(out).lists[19].rows.length, 200);
  assert.equal(JSON.parse(out).lists[0].rows[0].links, undefined);
  // bytes, not characters: 1.2 M three-byte characters are 3.6 MB
  const wide = [{name: "W", jql: "x", rows: Array.from({length: 4}, (_, k) => ({...row(k + 1), summary: "界".repeat(300000)}))}];
  assert.equal(JSON.parse(jiraSyncBody("h", wide)).lists[0].rows[0].links, undefined);
});

test("readConfig: jira.mineJql is checked and kept", t => {
  const dir = tempDir(t, "todo-src-"), f = path.join(dir, "c.json");
  const ok = {host: "acme.atlassian.net", email: "j@acme.com", token: {keychain: "roundhouse-jira"}};
  writeFileSync(f, JSON.stringify({jira: {...ok, mineJql: "assignee = currentUser()\n AND resolution = Unresolved"}}));
  assert.equal(readConfig(f).jira.mineJql, "assignee = currentUser() AND resolution = Unresolved");
  for (const bad of ["", "  ", 5, "x".repeat(1001)]) { writeFileSync(f, JSON.stringify({jira: {...ok, mineJql: bad}})); assert.throws(() => readConfig(f), /mineJql/); }
});
