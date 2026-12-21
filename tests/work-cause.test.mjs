// tests/work-cause.test.mjs — issue #435 (#1986, #1988): Stuck comes from the agent's own activity. An agent's newest
// commit in its worktree is a fact on its row (and counts as activity); a server it left running never keeps a silent
// agent from being Stuck (the Fable review of docs/plans/2026-12-21-work-stuck.md); a Work card's own Reply quotes its
// to-do and the row its header names (`about`), and the watcher prints that row.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {writeFileSync, mkdirSync} from "node:fs";
import path from "node:path";
import {agentsStalls, agentsView, activityQuiet, reflogCommit, worktreeCommit, AGENT_STALL_SILENT_MS} from "../bridge/agents.mjs";
import {formatRows} from "../tools/ear-core.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const T0 = 1_796_980_000_000, MIN = 60 * 1000;
const SHA = "a".repeat(40), SHA2 = "b".repeat(40);
const worker = (over = {}) => ({id: "w1", label: "Build it", auto: true, state: "running", startedAt: T0, lastAt: T0, ...over});

test("cause 1: the newest commit entry of a reflog (a checkout or reset is no commit); the subject is clipped to one line", () => {
  const log = [
    `${"0".repeat(40)} ${SHA} Dev <d@x> 1796980000 -0800\tcommit (initial): First`,
    `${SHA} ${SHA2} Dev <d@x> 1796980600 -0800\tcommit: Board: card cause`,
    `${SHA2} ${SHA} Dev <d@x> 1796980900 -0800\tcheckout: moving from a to b`,
  ].join("\n") + "\n";
  assert.deepEqual(reflogCommit(log), {at: 1796980600 * 1000, sha: "bbbbbbb", subject: "Board: card cause"});
  assert.equal(reflogCommit("junk\n"), null);
  assert.equal(reflogCommit(`${SHA} ${SHA2} J <j@x> 1796980600 +0000\tcommit (amend): ${"x".repeat(300)}`).subject.length, 120);
});

test("cause 2: a real worktree's newest commit is read without git; the sweep stores it on the agent row and serves it", t => {
  const dir = tempDir(t, "nr-cause-wt-");
  const git = (...a) => { const r = spawnSync("git", ["-C", dir, ...a], {encoding: "utf8"}); assert.equal(r.status, 0, r.stderr); };
  git("init", "-q"); git("config", "user.email", "t@x"); git("config", "user.name", "T");
  writeFileSync(path.join(dir, "f"), "1"); git("add", "f"); git("commit", "-q", "-m", "Make the card say why");
  const c = worktreeCommit({worktree: dir});
  assert.equal(c.subject, "Make the card say why");
  assert.match(c.sha, /^[0-9a-f]{7}$/);
  const b = {last: 0, agents: [worker({worktree: dir})], young: []};
  const r = agentsStalls(b, T0 + MIN, {facts: {commit: worktreeCommit}});
  assert.equal(r.changed, true);
  assert.deepEqual(agentsView(b, 0, T0 + MIN).agents[0].commit, {at: c.at, sha: c.sha, subject: c.subject});
  assert.equal(agentsStalls(b, T0 + 2 * MIN, {facts: {commit: worktreeCommit}}).changed, false, "the same commit again: no new rev");
  assert.equal(worktreeCommit({worktree: path.join(dir, "nope")}), null);
});

test("cause 3: a new commit is activity: an agent quiet by its hook events but committing is not quiet", () => {
  const now = T0 + AGENT_STALL_SILENT_MS + MIN;
  assert.equal(activityQuiet(worker(), now), true);
  assert.equal(activityQuiet(worker({commit: {at: now - 2 * MIN, sha: "abc1234", subject: "x"}}), now), false);
});

test("cause 4: a hung worker whose only live child is its server is still Stuck (a service never stands in for its agent); a live job still does", () => {
  const now = T0 + AGENT_STALL_SILENT_MS + MIN;
  const svc = {id: "s1", label: "make run", parent: "w1", state: "running", startedAt: T0, lastAt: now, task: {type: "shell", service: true}};
  const b = {last: 0, agents: [worker(), svc], young: []};
  agentsStalls(b, now);
  assert.equal(b.agents[0].stall && b.agents[0].stall.reason, "silent", "the server's output does not keep its agent alive");
  const job = {id: "j1", label: "npm test", parent: "w1", state: "running", startedAt: T0, lastAt: now, task: {type: "shell"}};
  const b2 = {last: 0, agents: [worker(), job], young: []};
  agentsStalls(b2, now);
  assert.equal(b2.agents[0].stall, undefined, "to-do #1054: waiting on its own live job is not silent");
});

test("cause 5: the watcher prints the row a card's Reply is about, under the to-do line", () => {
  const lines = formatRows([{id: 7, text: "what is going on?", app: "chat", replyTo: {kind: "todo", id: 41, snippet: "Fix the tick", about: {why: "stuck", agent: "j1", work: "job", snippet: "Start \"isolated\" stack"}}}]);
  assert.match(lines[0], /\[re to-do #41 "Fix the tick"\] what is going on\?/);
  assert.equal(lines[1], `  about: stuck job j1 "Start 'isolated' stack"`);
});

test("cause 6: the route keeps `about` only for a stored row and a known word, with the store's label and kind", async t => {
  const dir = tempDir(t, "nr-cause-");
  const state = path.join(dir, "jobs", "state");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}});
  mkdirSync(state, {recursive: true});
  writeFileSync(path.join(state, "agents.json"), JSON.stringify({last: 2, agents: [
    {id: "w1", label: "Build it", state: "running", startedAt: Date.now(), lastAt: Date.now()},
    {id: "j1", label: "Start isolated stack", state: "running", startedAt: Date.now(), lastAt: Date.now(), task: {type: "shell"}},
  ]}));
  writeFileSync(path.join(state, "todos.json"), JSON.stringify({last: 41, todos: [{id: 41, title: "Fix the tick", kind: "for-claude", at: Date.now()}]}));
  const sent = async replyTo => (await fetch(`http://127.0.0.1:${port}/v1/terminal`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text: "why?", app: "chat", replyTo})}).then(r => r.json())).replyTo;
  const q = await sent({kind: "todo", id: 41, about: {agent: "j1", why: "stuck"}});
  assert.equal(q.kind, "todo"); assert.equal(q.id, 41);
  assert.deepEqual(q.about, {why: "stuck", agent: "j1", work: "job", snippet: "Start isolated stack"});
  assert.equal((await sent({kind: "agent", agent: "w1", snippet: "", about: {agent: "w1", why: "waiting"}})).about.work, "agent");
  assert.equal((await sent({kind: "todo", id: 41, about: {agent: "j1", why: "on fire"}})).about, undefined, "an unknown word: no about");
  assert.equal((await sent({kind: "todo", id: 41, about: {agent: "gone", why: "stuck"}})).about, undefined, "a row the store lacks: no about");
});

// To-do #2148: a story's or a Jira ticket's card is answered as that story or ticket, never as one of its agents.
const quoted = (replyTo, text = "why?") => formatRows([{id: 7, text, app: "chat", replyTo}]);
test("reply 1: the watcher tags a story card's reply with the story and a Jira card's with the ticket, the agent under it", () => {
  const about = {why: "stuck", agent: "w1", work: "agent", snippet: "Build it"};
  const s = quoted({kind: "story", id: 0, ref: "acme/app#14", snippet: "Export a song", about});
  assert.equal(s[0], "TERMINAL MSG #7 [chat]: [re story acme/app#14] why?");
  assert.equal(s[1], '  about: stuck agent w1 "Build it"');
  assert.equal(quoted({kind: "ticket", id: 0, ref: "ABC-12", snippet: 'Rate "limits"'})[0], "TERMINAL MSG #7 [chat]: [re ticket ABC-12 \"Rate 'limits'\"] why?");
  assert.equal(quoted({kind: "ticket", id: 0, ref: "ABC-12", snippet: "ABC-12"})[0], "TERMINAL MSG #7 [chat]: [re ticket ABC-12] why?", "no title known: the key once");
  assert.equal(quoted({kind: "agent", id: 0, agent: "w1", work: "agent", snippet: "Build it"})[0], 'TERMINAL MSG #7 [chat]: [re agent w1 "Build it"] why?', "one agent's own Reply stays about that agent");
});

test("reply 2: the route stores a story or ticket quote with the store's title, and refuses a ref of another shape", async t => {
  const dir = tempDir(t, "nr-cause-ref-");
  const state = path.join(dir, "jobs", "state");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}});
  mkdirSync(state, {recursive: true});
  writeFileSync(path.join(state, "agents.json"), JSON.stringify({last: 1, agents: [{id: "w1", label: "Build it", state: "running", startedAt: Date.now(), lastAt: Date.now()}]}));
  writeFileSync(path.join(state, "stories.json"), JSON.stringify({last: 1, repos: [{repo: "acme/app"}], stories: [{ref: "acme/app#14", title: "Export a song"}]}));
  writeFileSync(path.join(state, "jira.json"), JSON.stringify({last: 1, host: "https://jira.example", lists: [{name: "Mine", rows: [{key: "ABC-12", summary: "Rate limits", status: "To Do", cat: "new", url: "https://jira.example/browse/ABC-12"}]}]}));
  const post = replyTo => fetch(`http://127.0.0.1:${port}/v1/terminal`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text: "why?", app: "chat", replyTo})});
  const sent = async replyTo => (await (await post(replyTo)).json()).replyTo;
  assert.deepEqual(await sent({kind: "story", ref: "Acme/App#14", snippet: "a client's words", about: {agent: "w1", why: "stuck"}}),
    {kind: "story", id: 0, ref: "acme/app#14", snippet: "Export a song", about: {why: "stuck", agent: "w1", work: "agent", snippet: "Build it"}, who: "Story acme/app#14"});
  assert.deepEqual(await sent({kind: "ticket", ref: "abc-12"}), {kind: "ticket", id: 0, ref: "ABC-12", snippet: "Rate limits", who: "Ticket ABC-12"});
  assert.deepEqual(await sent({kind: "ticket", ref: "ABC-99", snippet: "From its to-do"}), {kind: "ticket", id: 0, ref: "ABC-99", snippet: "From its to-do", who: "Ticket ABC-99"}, "a ticket the poll does not hold: the card's title");
  assert.equal((await sent({kind: "story", ref: "acme/app#99"})).snippet, "acme/app#99", "no title anywhere: its own name");
  for (const bad of [{kind: "story", ref: "../x#1"}, {kind: "story", ref: "acme/app"}, {kind: "ticket", ref: "ABC-12] forged"}, {kind: "ticket", snippet: "x"}]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
});
