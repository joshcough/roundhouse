// tests/agents-links.test.mjs — where an agent's work is (#2001): repo, branch, worktree, change, commits and fromMsg on
// an Agents row. The store (bridge/agents.mjs agentLinks, agentsApply, agentChangeFor, agentsSettleChanges,
// agentsChangeOwners, the stop's place, agentsDirty's place), the CLI (--agent-start / --agent-update links,
// --agent-link-change), a real bridge (POST /v1/changes fills the row; link-change checks the change), the terminal board's
// line and the hook's SubagentStop place (git argv, no shell).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, execFileSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync, mkdirSync, chmodSync, existsSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {agentsApply, agentsAuto, agentsView, agentsSweep, agentLinks, agentChangeFor, agentsSettleChanges, agentsChangeOwners, agentsDirty, agentsDirtyStart, agentsDirtyStop, agentsDupHint, AGENT_COMMITS_MAX, AGENT_YOUNG_MS, AGENT_DUP_MS} from "../bridge/agents.mjs";
import {agentArgs} from "../bridge/server.mjs";
import {agentWhere, boardLines} from "../bridge/termboard.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
// agentsDirty's git cap is 3 s; on a loaded runner a real `git status` can take longer, and then the folder is (rightly)
// unknown. These tests are about what it reads, so their git gets a cap it never hits.
const GIT_MS = 60000;
const box = () => ({last: 0, agents: []});
const served = (b, id) => agentsView(b, 0).agents.find(a => a.id === id);

test("links: agentLinks checks each field by charset and length; null, empty and none clear; commits are hashes; fromMsg a number", () => {
  assert.deepEqual(agentLinks({repo: "roundhouse", branch: "feat/agent-links", worktree: "/Users/x/wt/cb", change: "Org/roundhouse!41", commits: "ABC1234,def5678", fromMsg: "#2001"}),
    {repo: "roundhouse", branch: "feat/agent-links", worktree: "/Users/x/wt/cb", change: "Org/roundhouse!41", commits: ["abc1234", "def5678"], fromMsg: 2001});
  assert.deepEqual(agentLinks({branch: null, change: "none", worktree: "", commits: null}), {branch: null, change: null, worktree: null, commits: null});
  assert.deepEqual(agentLinks({}), {});
  for (const bad of [{branch: "-x"}, {branch: "a b"}, {branch: "a/../b"}, {branch: "$(rm)"}, {branch: "a;b"}, {repo: "../x"}, {worktree: "relative/path"}, {worktree: "/a/../b"}, {worktree: "/a b"},
    {change: "x y"}, {change: "a".repeat(81)}, {branch: "b".repeat(201)}, {commits: "xyz1234"}, {commits: "abc"}, {commits: Array.from({length: AGENT_COMMITS_MAX + 1}, (_, i) => "abcdef" + i)},
    {fromMsg: "zero"}, {fromMsg: 0}, {fromMsg: "1e3"}]) assert.throws(() => agentLinks(bad), err => err.code === 400, JSON.stringify(bad));
  assert.throws(() => agentLinks({branch: "q".repeat(100) + " " + "ZZLONG".repeat(40)}), err => err.message.length < 200, "the refusal echoes 80 characters at most");
});

test("links: start, upsert and update store them; commits are added (no repeats, newest kept); null clears; update and link-change never make a row", () => {
  const b = box();
  agentsApply(b, {id: "w1", event: "start", label: "Links", branch: "agent-links", repo: "roundhouse", worktree: "/Users/x/wt/cb", fromMsg: 2001}, 1000);
  let a = served(b, "w1");
  assert.deepEqual([a.branch, a.repo, a.worktree, a.fromMsg, a.change, a.commits], ["agent-links", "roundhouse", "/Users/x/wt/cb", 2001, undefined, undefined]);
  agentsApply(b, {id: "w1", event: "update", commits: ["aaaaaaa", "bbbbbbb"]}, 1100);
  agentsApply(b, {id: "w1", event: "update", commits: "bbbbbbb,ccccccc"}, 1200);
  assert.deepEqual(served(b, "w1").commits, ["aaaaaaa", "bbbbbbb", "ccccccc"]);
  for (let i = 0; i < AGENT_COMMITS_MAX; i++) agentsApply(b, {id: "w1", event: "update", commits: [(0xd000000 + i).toString(16)]}, 1300 + i);
  assert.equal(served(b, "w1").commits.length, AGENT_COMMITS_MAX, "the newest kept");
  agentsApply(b, {id: "w1", event: "link-change", change: "cb!7"}, 1400);
  assert.equal(served(b, "w1").change, "cb!7");
  agentsApply(b, {id: "w1", event: "update", branch: null, change: null}, 1500);
  a = served(b, "w1");
  assert.deepEqual([a.branch, a.change, a.repo], [undefined, undefined, "roundhouse"]);
  assert.equal(a.state, "running", "an update without a state leaves it");
  const n = b.agents.length;
  assert.throws(() => agentsApply(b, {id: "typo", event: "update", branch: "x"}), err => err.code === 404);
  assert.throws(() => agentsApply(b, {id: "typo", event: "link-change", change: "cb!7"}), err => err.code === 404);
  assert.throws(() => agentsApply(b, {id: "w1", event: "link-change"}), err => err.code === 400);
  assert.throws(() => agentsApply(b, {id: "w1", event: "update", branch: "bad branch"}), err => err.code === 400);
  assert.equal(served(b, "w1").repo, "roundhouse", "a refused body changes nothing");
  assert.equal(b.agents.length, n);
  // a queued row keeps its links when it starts
  agentsApply(b, {id: "q1", event: "upsert", state: "queued", label: "Held", branch: "held-branch"}, 2000);
  agentsApply(b, {id: "q1", event: "start", label: "q1"}, 2100);
  assert.deepEqual([served(b, "q1").branch, served(b, "q1").label, served(b, "q1").state], ["held-branch", "Held", "running"]);
});

test("links: agentChangeFor and agentsSettleChanges fill the change by the agent field (own id or aka), else by branch in the same repo; never a guess", () => {
  const b = box();
  agentsApply(b, {id: "by-agent", event: "start"}, 1);
  agentsApply(b, {id: "by-aka", event: "start"}, 2);
  agentsApply(b, {id: "by-aka", event: "link", aka: "a0b1c2"}, 3);
  agentsApply(b, {id: "by-branch", event: "start", branch: "feat-x", repo: "roundhouse"}, 4);
  agentsApply(b, {id: "other-repo", event: "start", branch: "feat-y", repo: "chat-app"}, 5);
  agentsApply(b, {id: "two", event: "start", branch: "feat-z"}, 6);
  agentsApply(b, {id: "hand", event: "start", branch: "feat-x", change: "keep!1"}, 7);
  agentsApply(b, {id: "fork", event: "start", branch: "main"}, 8);
  const changes = [
    {id: "Org/cb!1", agent: "by-agent", source: "s1", target: "main", repo: "Org/roundhouse"},
    {id: "Org/cb!2", agent: "a0b1c2", source: "s2", target: "main"},
    {id: "Org/cb!3", source: "feat-x", target: "main", repo: "Org/roundhouse"},
    {id: "Org/cb!4", source: "feat-y", target: "main", repo: "Org/roundhouse"},
    {id: "Org/cb!5", source: "feat-z", target: "main"}, {id: "Org/cb!6", source: "feat-z", target: "dev"},
    {id: "Org/cb!7", source: "main", target: "main"},
  ];
  assert.equal(agentChangeFor(b.agents.find(a => a.id === "by-agent"), changes).id, "Org/cb!1");
  const last = b.last;
  assert.equal(agentsSettleChanges(b, changes), true);
  assert.ok(b.last > last, "rev moves so ?since clients see it");
  const got = Object.fromEntries(b.agents.map(a => [a.id, a.change || null]));
  assert.deepEqual(got, {"by-agent": "Org/cb!1", "by-aka": "Org/cb!2", "by-branch": "Org/cb!3", "other-repo": null, two: null, hand: "keep!1", fork: null});
  assert.equal(agentsSettleChanges(b, changes), false, "a second settle changes nothing");
  // two changes name the same agent: none
  const c2 = box(); agentsApply(c2, {id: "w", event: "start"}, 1);
  assert.equal(agentsSettleChanges(c2, [{id: "a!1", agent: "w"}, {id: "a!2", agent: "w"}]), false);
  assert.equal(agentsSettleChanges(c2, []), false);
  // a change cleared by hand stays cleared (code review): the candidate that filled it must not fill it again
  const k = box();
  agentsApply(k, {id: "w7", event: "start", branch: "feat-k"}, 100);
  const kc = [{id: "cb!70", source: "feat-k", target: "main", agent: "w7"}];
  assert.equal(agentsSettleChanges(k, kc), true);
  agentsApply(k, {id: "w7", event: "link-change", change: null}, 200);
  assert.equal(agentsSettleChanges(k, kc), false, "none is a hand value too");
  assert.equal(served(k, "w7").change, undefined);
  assert.equal(served(k, "w7").changeOff, undefined, "a working field, not served");
  agentsApply(k, {id: "w7", event: "update", change: "cb!71"}, 300);
  agentsApply(k, {id: "w7", event: "update", change: null}, 400);
  agentsApply(k, {id: "w7", event: "link-change", change: "cb!70"}, 500);
  assert.equal(served(k, "w7").change, "cb!70", "naming a change again lifts it");
  delete k.agents[0].change;
  assert.equal(agentsSettleChanges(k, kc), true, "and the automatic fill works again");
  // the other direction: rows that name a change with no agent; a change another agent holds is left alone
  const owners = agentsChangeOwners(b, [...changes, {id: "keep!1", source: "q", target: "main"}]);
  assert.deepEqual(owners, [{id: "keep!1", agent: "hand"}, {id: "Org/cb!3", agent: "by-branch"}], "the newest start first");
});

test("links: the hook's stop place lands on a row with none (any state), never over a hand-set one; a bad value is dropped", () => {
  const b = box(), t0 = 1_000_000;
  agentsAuto(b, {event: "start", session: "s", agentId: "ag1", agentType: "general-purpose"}, t0);
  agentsSweep(b, t0 + AGENT_YOUNG_MS + 1);
  agentsAuto(b, {event: "stop", agentId: "ag1", inFlight: [], repo: "roundhouse", branch: "agent-x", worktree: "/Users/x/wt/cb-x"}, t0 + AGENT_YOUNG_MS + 2);
  let a = served(b, "ag1");
  assert.deepEqual([a.repo, a.branch, a.worktree, a.state], ["roundhouse", "agent-x", "/Users/x/wt/cb-x", "stopped"]);
  // cleared by hand (should-fix 11): --branch none --worktree none stays cleared, like changeOff
  agentsApply(b, {id: "ag1", event: "update", branch: null, worktree: null, repo: null}, t0 + AGENT_YOUNG_MS + 3);
  assert.equal(agentsAuto(b, {event: "stop", agentId: "ag1", repo: "roundhouse", branch: "agent-y", worktree: "/Users/x/wt/cb-y"}, t0 + AGENT_YOUNG_MS + 4).changed, false);
  assert.deepEqual([served(b, "ag1").branch, served(b, "ag1").worktree, "placeOff" in served(b, "ag1")], [undefined, undefined, false], "placeOff is never served");
  // a finished row with no place (never cleared by hand) still takes one, and its rev moves
  const f = box();
  agentsAuto(f, {event: "start", session: "s", agentId: "ag9", agentType: "general-purpose"}, t0);
  agentsSweep(f, t0 + AGENT_YOUNG_MS + 1);
  agentsAuto(f, {event: "stop", agentId: "ag9", inFlight: []}, t0 + AGENT_YOUNG_MS + 2);
  const rev = f.last;
  const r = agentsAuto(f, {event: "stop", agentId: "ag9", repo: "roundhouse", branch: "agent-y", worktree: "/Users/x/wt/cb-y"}, t0 + AGENT_YOUNG_MS + 4);
  assert.equal(r.changed, true); assert.ok(f.last > rev);
  assert.equal(served(f, "ag9").branch, "agent-y");
  // a hand-set branch wins
  agentsApply(b, {id: "ag1", event: "update", branch: "hand-branch", worktree: null}, t0 + AGENT_YOUNG_MS + 5);
  agentsAuto(b, {event: "stop", agentId: "ag1", branch: "agent-z", worktree: "/Users/x/wt/z"}, t0 + AGENT_YOUNG_MS + 6);
  a = served(b, "ag1");
  assert.deepEqual([a.branch, a.worktree], ["hand-branch", undefined]);
  // a hand-set repo alone wins too (code review): the seen place would put another checkout's branch beside it
  agentsApply(b, {id: "ag1", event: "update", branch: null, repo: "hand-repo"}, t0 + AGENT_YOUNG_MS + 7);
  assert.equal(agentsAuto(b, {event: "stop", agentId: "ag1", repo: "roundhouse", branch: "agent-z", worktree: "/Users/x/wt/z"}, t0 + AGENT_YOUNG_MS + 8).changed, false);
  a = served(b, "ag1");
  assert.deepEqual([a.repo, a.branch, a.worktree], ["hand-repo", undefined, undefined]);
  // a bad place is dropped whole, never stored
  const c = box();
  agentsAuto(c, {event: "start", session: "s", agentId: "ag2", agentType: "general-purpose"}, t0);
  agentsSweep(c, t0 + AGENT_YOUNG_MS + 1);
  agentsAuto(c, {event: "stop", agentId: "ag2", branch: "$(touch /tmp/x)", worktree: "/ok/path"}, t0 + AGENT_YOUNG_MS + 2);
  a = served(c, "ag2");
  assert.deepEqual([a.branch, a.worktree], [undefined, undefined]);
});

test("links: agentsDirty reads a linked worktree's branch and main folder; agentsDirtyStop records it when that is the one checkout it edited", async t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-links-git-")));
  t.after(() => rmSync(root, {recursive: true, force: true, maxRetries: 10}));
  const main = path.join(root, "roundhouse"), wt = path.join(root, "wt", "cb-links");
  const git = (...a) => execFileSync("git", a, {stdio: "ignore", env: {...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t"}});
  git("init", "-q", "-b", "main", main);
  writeFileSync(path.join(main, "a.txt"), "a"); git("-C", main, "add", "."); git("-C", main, "commit", "-qm", "a");
  git("-C", main, "worktree", "add", "-q", "-b", "agent-links", wt);
  const m = await agentsDirty(main, root, GIT_MS), w = await agentsDirty(wt, root, GIT_MS);
  assert.equal(m.linked, undefined, "the main checkout is not a linked worktree");
  assert.deepEqual([w.linked, w.branch, w.main, w.repo], [true, "agent-links", "roundhouse", wt]);
  const b = box(), t0 = 1_000_000;
  agentsAuto(b, {event: "start", session: "s", agentId: "ag3", agentType: "general-purpose"}, t0);
  agentsDirtyStart(b, "ag3", w);
  agentsSweep(b, t0 + AGENT_YOUNG_MS + 1);
  agentsAuto(b, {event: "stop", agentId: "ag3", inFlight: []}, t0 + AGENT_YOUNG_MS + 2);
  writeFileSync(path.join(wt, "new.txt"), "n");
  assert.equal(agentsDirtyStop(b, "ag3", [await agentsDirty(wt, root, GIT_MS)]), true);
  const a = served(b, "ag3");
  assert.deepEqual([a.repo, a.branch, a.worktree, a.unsaved && a.unsaved.n], ["roundhouse", "agent-links", wt, 1]);
  // the main checkout (where its session started) and one linked worktree (should-fix 9): the worktree is the place
  const c = box();
  agentsAuto(c, {event: "start", session: "s", agentId: "ag4", agentType: "general-purpose"}, t0);
  agentsDirtyStart(c, "ag4", m); agentsDirtyStart(c, "ag4", w);
  agentsSweep(c, t0 + AGENT_YOUNG_MS + 1);
  agentsAuto(c, {event: "stop", agentId: "ag4", inFlight: []}, t0 + AGENT_YOUNG_MS + 2);
  agentsDirtyStop(c, "ag4", [await agentsDirty(main, root, GIT_MS), await agentsDirty(wt, root, GIT_MS)]);
  assert.deepEqual([served(c, "ag4").branch, served(c, "ag4").worktree], ["agent-links", wt]);
  // two linked worktrees edited: no place (which one would be a guess)
  const wt2 = path.join(root, "wt", "cb-two");
  git("-C", main, "worktree", "add", "-q", "-b", "agent-two", wt2);
  const w2 = await agentsDirty(wt2, root, GIT_MS);
  const d = box();
  agentsAuto(d, {event: "start", session: "s", agentId: "ag5", agentType: "general-purpose"}, t0);
  agentsDirtyStart(d, "ag5", m); agentsDirtyStart(d, "ag5", w); agentsDirtyStart(d, "ag5", w2);
  agentsSweep(d, t0 + AGENT_YOUNG_MS + 1);
  agentsAuto(d, {event: "stop", agentId: "ag5", inFlight: []}, t0 + AGENT_YOUNG_MS + 2);
  agentsDirtyStop(d, "ag5", [await agentsDirty(main, root, GIT_MS), await agentsDirty(wt, root, GIT_MS), await agentsDirty(wt2, root, GIT_MS)]);
  assert.equal(served(d, "ag5").branch, undefined);
});

test("links CLI: --agent-start / --agent-queued / --agent-update take the link flags; --agent-link-change; none clears", () => {
  assert.deepEqual(agentArgs(["--agent-start", "w1", "--label", "L", "--branch", "feat-x", "--repo", "roundhouse", "--worktree", "/Users/x/wt/cb", "--from-msg", "2001"], "--agent-start"),
    {id: "w1", event: "start", label: "L", model: "", branch: "feat-x", repo: "roundhouse", worktree: "/Users/x/wt/cb", fromMsg: "2001"});
  assert.deepEqual(agentArgs(["--agent-update", "w1", "--commits", "abc1234,def5678", "--change", "cb!41"], "--agent-update"), {id: "w1", event: "update", commits: "abc1234,def5678", change: "cb!41"});
  assert.deepEqual(agentArgs(["--agent-update", "w1", "--branch", "none"], "--agent-update"), {id: "w1", event: "update", branch: null});
  assert.deepEqual(agentArgs(["--agent-queued", "w2", "--branch", "b"], "--agent-queued"), {id: "w2", event: "upsert", state: "queued", branch: "b"});
  assert.deepEqual(agentArgs(["--agent-link-change", "w1", "Org/cb!41"], "--agent-link-change"), {id: "w1", event: "link-change", change: "Org/cb!41"});
  assert.deepEqual(agentArgs(["--agent-link-change", "w1", "none"], "--agent-link-change"), {id: "w1", event: "link-change", change: null});
  assert.throws(() => agentArgs(["--agent-update", "w1"], "--agent-update"), /needs something to change/);
  assert.throws(() => agentArgs(["--agent-update", "w1", "--branch"], "--agent-update"), /--branch needs a value/);
  assert.throws(() => agentArgs(["--agent-link-change", "w1"], "--agent-link-change"), /needs the change id/);
});

function startBridge(t) {
  const jobs = mkdtempSync(path.join(tmpdir(), "nr-agent-links-")), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env}});
    let out = "";
    t.after(() => { child.kill("SIGKILL"); rmSync(jobs, {recursive: true, force: true, maxRetries: 10}); });
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port, jobs, out: () => out}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
const cli = (port, ...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN, "--port", String(port), ...args], {stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { out += d; });
  c.on("exit", code => resolve({code, out}));
});

test("bridge links: a change upsert fills the row (agent field, then branch); link-change checks the change and names the agent on it; the stop's place", async t => {
  const B = await startBridge(t);
  const post = (p, body) => fetch(B.base + p, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)}).then(async r => ({status: r.status, body: await r.json().catch(() => null)}));
  const row = async id => (await (await fetch(B.base + "/v1/agents")).json()).agents.find(a => a.id === id);
  const change = async id => (await (await fetch(B.base + "/v1/changes")).json()).changes.find(c => c.id === id);
  assert.equal((await cli(B.port, "--agent-start", "w1", "--label", "Builder", "--branch", "feat-x", "--repo", "roundhouse", "--worktree", "/Users/x/wt/cb", "--from-msg", "2001")).code, 0);
  assert.equal((await cli(B.port, "--agent-start", "w2", "--label", "Other")).code, 0);
  const bad = await cli(B.port, "--agent-start", "w3", "--branch", "a;b");
  assert.notEqual(bad.code, 0); assert.match(bad.out, /branch is not a branch/);
  assert.equal(await row("w3"), undefined, "a refused start makes no row");
  // the poll's upsert: the change whose source is w1's branch fills w1; the one that names w2 fills w2
  assert.equal((await post("/v1/changes", {changes: [{id: "cb!41", title: "Links", state: "open", repo: "Org/roundhouse", source: "feat-x", target: "main", url: "https://forge.example/cb/41"}, {id: "cb!42", title: "Other", state: "open", agent: "w2"}]})).status, 200);
  assert.equal((await row("w1")).change, "cb!41");
  assert.equal((await row("w2")).change, "cb!42");
  assert.equal((await change("cb!41")).agent, "w1", "the other direction: the change now names the agent");
  assert.equal((await change("cb!41")).agentLabel, "Builder");
  const stored = readFileSync(path.join(B.jobs, "state", "agents.json"), "utf8");
  assert.ok(!stored.includes("forge.example") && !stored.includes("\"Links\""), "the forge url and title stay out of agents.json");
  // link-change: an unknown change is 404 (a typo); a known one links and names the agent
  assert.equal((await cli(B.port, "--agent-start", "w4", "--label", "Fourth")).code, 0);
  const typo = await cli(B.port, "--agent-link-change", "w4", "cb!999");
  assert.equal(typo.code, 1); assert.match(typo.out, /no change cb!999/);
  assert.equal((await post("/v1/changes", {id: "cb!43", title: "Third", state: "draft"})).status, 200);
  assert.equal((await cli(B.port, "--agent-link-change", "w4", "cb!43")).code, 0);
  assert.equal((await row("w4")).change, "cb!43");
  assert.equal((await change("cb!43")).agent, "w4");
  assert.equal((await cli(B.port, "--agent-link-change", "nobody", "cb!43")).code, 1, "an unknown row is refused");
  // none clears it, and the settle in the same request (and the next poll) does not put it back (code review)
  assert.equal((await cli(B.port, "--agent-link-change", "w1", "none")).code, 0);
  assert.equal((await row("w1")).change, undefined);
  assert.equal((await post("/v1/changes", {id: "cb!41", state: "draft"})).status, 200);
  assert.equal((await row("w1")).change, undefined, "a later change write leaves the cleared row alone");
  // --agent-update commits on hand-back
  assert.equal((await cli(B.port, "--agent-update", "w4", "--commits", "abc1234,def5678")).code, 0);
  assert.deepEqual((await row("w4")).commits, ["abc1234", "def5678"]);
  // the hook's stop place on an automatic row, then a change on that branch fills it
  assert.equal((await post("/v1/agents/auto", {event: "start", session: "s1", agentId: "ag9", agentType: "general-purpose"})).status, 200);
  assert.equal((await cli(B.port, "--agent-label", "ag9", "Auto builder")).code, 0);
  assert.equal((await post("/v1/agents/auto", {event: "stop", agentId: "ag9", inFlight: [], repo: "chat-app", branch: "chat-links", worktree: "/Users/x/wt/chat-links"})).status, 200);
  assert.deepEqual([(await row("ag9")).branch, (await row("ag9")).worktree], ["chat-links", "/Users/x/wt/chat-links"]);
  assert.equal((await post("/v1/changes", {id: "chat!5", title: "Chat links", state: "open", repo: "Org/chat-app", source: "chat-links", target: "main"})).status, 200);
  assert.equal((await row("ag9")).change, "chat!5");
});

test("terminal board: an agent's line ends with its branch and its MR's ref", () => {
  const changes = [{id: "Org/cb!41", ref: "!41", state: "open"}, {id: "Org/cb!40", ref: "!40", state: "merged"}];
  assert.equal(agentWhere({branch: "feat-x", change: "Org/cb!41"}, changes), " · feat-x · !41");
  assert.equal(agentWhere({change: "Org/cb!40"}, changes), " · !40 merged");
  assert.equal(agentWhere({change: "Org/cb!99"}, changes), " · Org/cb!99", "a change the list does not hold yet: its id");
  assert.equal(agentWhere({}, changes), "");
  const L = boardLines({status: {}, agents: {agents: [{id: "w1", label: "Builder", state: "running", show: {group: "working", line: "Working", tone: "green"}, branch: "feat-x", change: "Org/cb!41"},
    {id: "w2", label: "Done one", state: "done", finishedAt: 5, show: {group: "finished", line: "Done", tone: "grey"}, change: "Org/cb!40"}], finished: 1}, todos: {todos: []}, changes: {changes}}, {now: 10});
  assert.ok(L.some(l => l.includes("Builder") && l.endsWith("· feat-x · !41")), L.join("\n"));
  assert.ok(L.some(l => l.includes("last finished: Done one") && l.endsWith("· !40 merged")), L.join("\n"));
});

test("hook (#2001): SubagentStop from a linked git worktree posts its repo, branch and worktree; from the main checkout, none", async t => {
  const sb = sandbox();
  const srv = await startServer(async (req, res) => sendJson(res, 200, {ok: true}));
  t.after(() => srv.close());
  // The hook's git cap is 400 ms; a real `git rev-parse` on a loaded runner (a full suite next to busy cores) can take
  // longer, and then the place is (rightly) left out. This test is about what the place is, so its own git gets a cap it
  // never hits; the cap itself is checked with the hanging git below, at the default.
  const env = hookEnv(sb, {BRIDGE_URL: srv.url, NR_GIT_PLACE_MS: "60000"});
  const main = path.join(sb.root, "roundhouse"), wt = path.join(sb.root, "wt", "cb-hook");
  const git = (...a) => execFileSync("git", a, {stdio: "ignore", env: {...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t"}});
  git("init", "-q", "-b", "main", main);
  writeFileSync(path.join(main, "a.txt"), "a"); git("-C", main, "add", "."); git("-C", main, "commit", "-qm", "a");
  git("-C", main, "worktree", "add", "-q", "-b", "hook-links", wt);
  const stop = cwd => ({session_id: "sess-1", transcript_path: "/tmp/t.jsonl", cwd, permission_mode: "auto", hook_event_name: "SubagentStop", agent_id: "agent-w1"});
  await run(stop(wt), env);
  await run(stop(main), env);
  const autos = srv.requests.filter(r => r.path === "/v1/agents/auto").map(r => r.json);
  assert.equal(autos.length, 2);
  assert.deepEqual([autos[0].repo, autos[0].branch, autos[0].worktree], ["roundhouse", "hook-links", realpathSync(wt)]);
  assert.deepEqual([autos[1].repo, autos[1].branch, autos[1].worktree], [undefined, undefined, undefined]);
  // a git that hangs and ignores SIGTERM (code review): killed at the (default) cap, the stop is still posted, with no
  // place. Whether the hook waited is read from the fake git itself, not the clock: it marks "finished" only after its
  // 60 s sleep, so a hook back with no mark did not wait; and its own process is gone (SIGKILL, past the TERM trap).
  const slow = path.join(sb.state, "slowbin"), gitPid = path.join(sb.state, "git.pid"), gitSleep = path.join(sb.state, "git-sleep.pid"), gitDone = path.join(sb.state, "git-finished"); mkdirSync(slow);
  writeFileSync(path.join(slow, "git"), `#!/bin/sh\necho $$ > ${gitPid}\ntrap '' TERM\nsleep 60 &\necho $! > ${gitSleep}\nwait\necho x > ${gitDone}\n`); chmodSync(path.join(slow, "git"), 0o755);
  t.after(() => { try { process.kill(+readFileSync(gitSleep, "utf8"), "SIGKILL"); } catch { /* gone */ } });
  const hookEnvSlow = {...env, PATH: slow + ":/usr/bin:/bin"}; delete hookEnvSlow.NR_GIT_PLACE_MS;
  const t0 = Date.now(), r = await run(stop(wt), hookEnvSlow);
  assert.equal(existsSync(gitDone), false, "the hook did not wait for git: " + (Date.now() - t0) + " ms");
  assert.ok(Date.now() - t0 < 60000, "back before git's sleep ends: " + (Date.now() - t0) + " ms");
  if (existsSync(gitPid)) assert.throws(() => process.kill(+readFileSync(gitPid, "utf8"), 0), err => err.code === "ESRCH", "the hanging git was killed"); // no pid file: killed before its first line
  assert.equal(r.code, 0); assert.equal(r.out, "");
  const late = srv.requests.filter(q => q.path === "/v1/agents/auto").map(q => q.json)[2];
  assert.deepEqual([late.event, late.agentId, late.worktree, late.branch], ["stop", "agent-w1", undefined, undefined]);
  // no git on the PATH, and a folder that is no checkout: the same
  await run(stop(wt), {...env, PATH: path.dirname(process.execPath)});
  await run(stop(path.join(sb.root, "night-roll-guitar")), env);
  assert.deepEqual(srv.requests.filter(q => q.path === "/v1/agents/auto").slice(3).map(q => [q.json.event, q.json.worktree]), [["stop", undefined], ["stop", undefined]]);
  // only SubagentStop runs git: a subagent's tool call and its start never do
  const spy = path.join(sb.state, "spybin"), mark = path.join(sb.state, "git-ran"); mkdirSync(spy);
  writeFileSync(path.join(spy, "git"), "#!/bin/sh\necho x >> " + mark + "\nexit 1\n"); chmodSync(path.join(spy, "git"), 0o755);
  for (const ev of [{hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls", description: "List"}, agent_id: "agent-w1"}, {hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: {file_path: path.join(wt, "a.txt")}, agent_id: "agent-w1"}, {hook_event_name: "SubagentStart", agent_id: "agent-w1"}, {hook_event_name: "SessionEnd"}, {hook_event_name: "Stop"}, {hook_event_name: "UserPromptSubmit"}, {hook_event_name: "SubagentStop"}])
    await run({session_id: "sess-1", cwd: wt, ...ev}, {...env, PATH: spy + ":/usr/bin:/bin:" + path.dirname(process.execPath)});
  assert.equal(existsSync(mark), false, "git ran on an event other than an agent's SubagentStop");
  const src = readFileSync(new URL("../tools/bridge-hook.mjs", import.meta.url), "utf8");
  assert.match(src, /spawnSync\("git", \[/, "git runs with an argument list");
  assert.ok(!/shell:\s*true/.test(src), "never through a shell");
});

// ---- should-fixes (code review of #2001)
test("should-fix 10: an agent's branch candidates prefer an open change; a merged or closed one only when no open one", () => {
  const a = {id: "w1", branch: "feat", repo: "r"};
  const rows = [{id: "r#1", source: "feat", target: "main", state: "merged", repo: "r"}, {id: "r#2", source: "feat", target: "main", state: "open", repo: "r"}];
  assert.equal(agentChangeFor(a, rows).id, "r#2");
  assert.equal(agentChangeFor(a, [rows[0], {id: "r#3", source: "feat", target: "main", state: "closed", repo: "r"}]), null, "two ended ones: none");
  assert.equal(agentChangeFor(a, [rows[0]]).id, "r#1");
});

test("should-fix 11: --branch none --worktree none stays cleared; naming a branch lifts it; placeOff is kept on a queued row's start", () => {
  const b = box(), t0 = 1_000_000;
  agentsApply(b, {id: "h1", event: "upsert", state: "queued", label: "Held", branch: "x", worktree: "/w/x"}, t0);
  agentsApply(b, {id: "h1", event: "update", branch: null, worktree: null}, t0 + 1);
  agentsApply(b, {id: "h1", event: "start", label: "h1"}, t0 + 2);
  assert.equal(b.agents.find(x => x.id === "h1").placeOff, true, "kept across the start");
  agentsApply(b, {id: "h1", event: "update", branch: "y"}, t0 + 3);
  assert.equal(b.agents.find(x => x.id === "h1").placeOff, undefined);
});

test("should-fix 14, 16: the server's git runs are killed with SIGKILL at their cap; a change link refuses a leading - and ..", () => {
  const src = readFileSync(new URL("../bridge/agents.mjs", import.meta.url), "utf8");
  const calls = src.split("\n").filter(l => /execFile\(/.test(l));
  assert.ok(calls.length >= 1);
  for (const l of calls) assert.match(l, /killSignal: "SIGKILL"/);
  assert.match(readFileSync(new URL("../bridge/server.mjs", import.meta.url), "utf8"), /export function todoGitPlace[\s\S]{0,400}killSignal: "SIGKILL"/);
  for (const change of ["-rf", "a..b#1"]) assert.throws(() => agentLinks({change}), /change is not a change/);
  assert.equal(agentLinks({change: "org/api#3"}).change, "org/api#3");
});

// ---- #2009: the brief's place on the automatic row, and the duplicate warning
const abox = () => ({last: 0, agents: [], young: [], spawns: [], made: []});
const T9 = 50_000_000;
const rowOf = (b, id) => [...b.agents, ...b.young].find(a => a.id === id || a.aka === id);
const sp = (tu, over = {}) => ({event: "spawn", session: "s1", toolUseId: tu, description: "Build ‮the\u0007 thing", model: "opus", agentType: "general-purpose", prompt: "Do it.\nWorktree: /Users/x/wt/p Branch: feat-p\nSENTINEL-2009 tail", worktree: "/Users/x/wt/p", branch: "feat-p", ...over});

test("#2009 place: the spawn's parsed place lands on the row; only the brief holds the prompt; the label is the cleaned description", () => {
  const b = abox();
  agentsAuto(b, sp("tu1", {extra: "SENTINEL-2009", repo: "../x"}), T9);
  assert.deepEqual(b.spawns[0].place, {branch: "feat-p", worktree: "/Users/x/wt/p"}, "a bad repo is dropped, the rest kept; nothing else of the event");
  agentsAuto(b, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, T9 + 1);
  const a = rowOf(b, "ag1");
  assert.deepEqual([a.label, a.worktree, a.branch, a.repo], ["Build the thing", "/Users/x/wt/p", "feat-p", undefined]);
  const {brief, ...rest} = a, {brief: nb, ...nrest} = b.spawns[0];
  assert.match(brief, /SENTINEL-2009/, "the brief is the prompt, as before");
  assert.ok(!JSON.stringify(rest).includes("SENTINEL") && !JSON.stringify(nrest).includes("SENTINEL"), "no other field holds prompt text");
  assert.equal(served(b, "ag1"), undefined, "young"); agentsSweep(b, T9 + AGENT_YOUNG_MS + 5);
  assert.equal("placeAuto" in served(b, "ag1"), false, "placeAuto is not served");
  // the stop's git place for the same worktree adds the repo; another worktree changes nothing
  agentsAuto(b, {event: "stop", agentId: "ag1", inFlight: [], repo: "roundhouse", branch: "other", worktree: "/Users/x/wt/p"}, T9 + AGENT_YOUNG_MS + 10);
  assert.deepEqual([a.repo, a.branch], ["roundhouse", "feat-p"], "missing fields filled, present ones kept");
  const c = abox();
  agentsAuto(c, sp("tu2"), T9); agentsAuto(c, {event: "start", session: "s1", agentId: "ag2", agentType: "general-purpose"}, T9);
  agentsAuto(c, {event: "stop", agentId: "ag2", inFlight: [], repo: "elsewhere", branch: "x", worktree: "/Users/x/wt/q"}, T9 + 5);
  assert.deepEqual([rowOf(c, "ag2").repo, rowOf(c, "ag2").worktree], [undefined, "/Users/x/wt/p"]);
});

test("#2009 place: a hand-set place or label wins; placeOff (--worktree none) is respected; a linked hand row keeps its own", () => {
  const b = abox();
  agentsAuto(b, sp("tu1"), T9); agentsAuto(b, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, T9);
  agentsApply(b, {id: "ag1", event: "update", branch: "hand-b", label: "Hand label"}, T9 + 1);
  agentsAuto(b, {event: "stop", agentId: "ag1", inFlight: [], repo: "r1", worktree: "/Users/x/wt/p", branch: "feat-p"}, T9 + 2);
  const a = rowOf(b, "ag1");
  assert.deepEqual([a.branch, a.repo, a.label], ["hand-b", undefined, "Hand label"], "a place touched by hand is never topped up");
  // placeOff: cleared by hand before the launch note arrives
  const c = abox();
  agentsAuto(c, {event: "start", session: "s1", agentId: "ag3", agentType: "general-purpose"}, T9);
  agentsApply(c, {id: "ag3", event: "update", worktree: "none", branch: "none"}, T9 + 1);
  agentsAuto(c, sp("tu3"), T9 + 2);
  agentsAuto(c, {event: "launched", agentId: "ag3", toolUseId: "tu3", status: "async_launched"}, T9 + 3);
  assert.deepEqual([rowOf(c, "ag3").worktree, rowOf(c, "ag3").branch, rowOf(c, "ag3").label], [undefined, undefined, "Build the thing"]);
  // a hand-made row linked to the agent keeps its hand place and label
  const d = abox();
  agentsApply(d, {id: "w1", event: "start", label: "Builder", worktree: "/Users/x/wt/hand"}, T9);
  agentsApply(d, {id: "w1", event: "link", aka: "ag4"}, T9 + 1);
  agentsAuto(d, sp("tu4"), T9 + 2);
  agentsAuto(d, {event: "start", session: "s1", agentId: "ag4", agentType: "general-purpose"}, T9 + 3);
  agentsAuto(d, {event: "launched", agentId: "ag4", toolUseId: "tu4", status: "async_launched"}, T9 + 4);
  assert.deepEqual([rowOf(d, "w1").worktree, rowOf(d, "w1").branch, rowOf(d, "w1").label], ["/Users/x/wt/hand", undefined, "Builder"]);
});

test("#2009 warning: agentsDupHint names the same session's unlinked automatic row from the last 60 s, for an unknown id only", () => {
  const b = abox();
  agentsAuto(b, sp("tu1"), T9); agentsAuto(b, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, T9);
  assert.deepEqual(agentsDupHint(b, "builder-x", "s1", T9 + 5000), {id: "ag1", label: "Build the thing", ago: 5});
  assert.equal(agentsDupHint(b, "builder-x", "s2", T9 + 5000), null, "another session");
  assert.equal(agentsDupHint(b, "builder-x", "", T9 + 5000), null, "no session known");
  assert.equal(agentsDupHint(b, "builder-x", "s1", T9 + AGENT_DUP_MS + 1), null, "older than 60 s");
  assert.equal(agentsDupHint(b, "ag1", "s1", T9 + 5000), null, "its own id is known");
  agentsApply(b, {id: "w1", event: "start", label: "W"}, T9 + 1000);
  assert.equal(agentsDupHint(b, "w1", "s1", T9 + 5000), null, "a known hand-made id");
  agentsApply(b, {id: "w1", event: "link", aka: "ag1"}, T9 + 2000);
  assert.equal(agentsDupHint(b, "builder-y", "s1", T9 + 5000), null, "already linked");
});

test("#2009 bridge: --agent-start with a made-up id warns on stderr (exit 0) when the hook just listed this session's worker", async t => {
  const B = await startBridge(t);
  const post = (p, body) => fetch(B.base + p, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)}).then(r => r.status);
  const cli2 = (session, ...args) => new Promise(resolve => {
    const env = {...process.env}; delete env.CLAUDE_CODE_SESSION_ID; if (session) env.CLAUDE_CODE_SESSION_ID = session;
    const c = spawn(process.execPath, [RUN, "--port", String(B.port), ...args], {stdio: ["ignore", "pipe", "pipe"], env});
    let out = "", err = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
    c.on("exit", code => resolve({code, out, err}));
  });
  assert.equal(await post("/v1/agents/auto", sp("tu1", {session: "sess-dup"})), 200);
  assert.equal(await post("/v1/agents/auto", {event: "start", session: "sess-dup", agentId: "agdup1", agentType: "general-purpose"}), 200);
  const other = await cli2("sess-other", "--agent-start", "made-up-0", "--label", "Other session");
  assert.deepEqual([other.code, other.err], [0, ""]);
  const r = await cli2("sess-dup", "--agent-start", "made-up-1", "--label", "Builder");
  assert.equal(r.code, 0); assert.match(r.out, /agent made-up-1: running/);
  assert.match(r.err, /^warning: .*agdup1 \("Build the thing"\).*--agent-link made-up-1 agdup1.*use agdup1 as the id/);
  const again = await cli2("sess-dup", "--agent-start", "made-up-1", "--label", "Builder");
  assert.equal(again.err, "", "a known id: no warning");
  const none = await cli2("", "--agent-start", "made-up-2", "--label", "No session");
  assert.equal(none.err, "", "no session in the env: no warning");
  const stored = readFileSync(path.join(B.jobs, "state", "agents.json"), "utf8");
  assert.ok(!stored.includes("sess-other"), "the CLI's session id is read, never stored");
});
