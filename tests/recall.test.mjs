// tests/recall.test.mjs — decision recall (story #493, tools/recall.mjs, docs/plans/2026-12-23-decision-recall.md): the
// local index of the owner's words, the query and its block, the hook's hand-off to a new worker, and AC5 (the home
// bridge never indexes the work bridge's data). Made-up text only: no chat, to-do or story of anyone's.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as R from "../tools/recall.mjs";
import {legacyOf} from "../tools/legacy.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";

const DAY = 86400000, T0 = Date.parse("2026-12-01T12:00:00Z");
const msg = (id, text, extra = {}) => ({id, t: T0 + id * 60000, app: "chat", text, ...extra});
function stateWith({msgs = [], live = [], todos = [], stories = {}} = {}, dir = fs.mkdtempSync(path.join(os.tmpdir(), "rh-recall-"))) {
  fs.mkdirSync(path.join(dir, "archive"), {recursive: true});
  fs.writeFileSync(path.join(dir, "archive", "terminal-2026-12.jsonl"), msgs.map(m => JSON.stringify(m)).join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "terminal.json"), JSON.stringify({last: 0, msgs: live}));
  fs.writeFileSync(path.join(dir, "todos.json"), JSON.stringify({todos}));
  fs.writeFileSync(path.join(dir, "stories.json"), JSON.stringify({stories}));
  return dir;
}
const keysIn = dir => { const db = R.openIndex(dir); try { R.refresh(db, dir); return db.prepare("SELECT key FROM docs").all().map(r => r.key); } finally { db.close(); } };
const allText = dir => { const db = R.openIndex(dir); try { return db.prepare("SELECT text || ' ' || ctx AS x FROM docs").all().map(r => r.x).join("\n"); } finally { db.close(); } };
const BASE = {
  msgs: [
    msg(1, "the zebra palette must never use purple on the tuner screen"),
    msg(2, "ok"), // too short
    msg(3, "merged roundhouse#9 zebra", {kind: "merge"}), // a bridge row
    msg(4, "quokka marker from the other mac claude", {kind: "peer"}), // a peer row (the other profile's Claude)
    msg(5, "please add a metronome to the tuner screen with a big tap button"),
    msg(6, "the tuner screen metronome should stay quiet on the work computer always"),
    msg(8, "yes go ahead with the tuner screen", {replyTo: {kind: "todo", id: 12, snippet: "quokka request from the other mac"}}),
  ],
  todos: [
    {id: 10, title: "Tuner metronome tap button", kind: "for-claude", created: T0, from: {app: "chat", msg: 5}},
    {id: 11, title: "Worker made row about tuner screen", kind: "for-claude", created: T0, from: {app: "chat", agent: "a1", msg: 5}},
    {id: 12, title: "quokka request from the other mac", kind: "for-claude", created: T0, from: {app: "chat", msg: 4}},
    {id: 14, title: "quokka question from the other mac answered", kind: "for-you", created: T0, picked: "yes", from: {app: "chat", msg: 4}},
    {id: 13, title: "CI red on tuner screen", kind: "for-claude", created: T0, source: "ci", ext: {}},
  ],
  stories: {
    "o/r#1": {ref: "o/r#1", title: "Tuner screen redesign", trusted: true, createdAt: "2026-12-02T00:00:00Z", why: "zebra palette", criteria: [{id: "AC1", text: "no purple"}]},
    "o/r#2": {ref: "o/r#2", title: "quokka untrusted issue tuner screen", trusted: false, createdAt: "2026-12-02T00:00:00Z", why: "", criteria: []},
  },
};

test("the index holds the owner's own words only: no bridge rows, short acks, peer rows, worker or peer to-dos, bot to-dos or untrusted stories", () => {
  const dir = stateWith(BASE), keys = keysIn(dir).sort();
  assert.deepEqual(keys, ["msg:1", "msg:5", "msg:6", "msg:8", "story:o/r#1", "todo:10"].sort());
  assert.doesNotMatch(allText(dir), /quokka/);
});

test("AC5: a work state folder beside the home one is never read, and a home profile pointed at the work bridge is refused", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "rh-recall-home-"));
  const home = stateWith(BASE, path.join(parent, ".roundhouse-bridge-home"));
  stateWith({msgs: [msg(1, "quokka secret from the work account tuner screen")]}, path.join(parent, ".roundhouse-bridge"));
  fs.mkdirSync(path.join(home, "peer-inbox"), {recursive: true});
  fs.writeFileSync(path.join(home, "peer-inbox", "1.json"), JSON.stringify(msg(99, "quokka peer inbox tuner screen")));
  keysIn(home);
  assert.doesNotMatch(allText(home), /quokka/);
  // a second profile (CLAUDE_CONFIG_DIR set, not ~/.claude) whose target is the default profile's bridge
  const env = {HOME: parent, CLAUDE_CONFIG_DIR: path.join(parent, ".claude-home")};
  assert.match(R.workRefusal({url: "http://127.0.0.1:8787", stateDir: home, env, home: parent}), /8787/);
  assert.match(R.workRefusal({url: "http://127.0.0.1:8788", stateDir: path.join(parent, ".roundhouse-bridge"), env, home: parent}), /default profile's/);
  assert.match(R.workRefusal({url: "http://127.0.0.1:8788", stateDir: legacyOf(path.join(parent, ".roundhouse-bridge")), env, home: parent}), /default profile's/, "the old folder name too");
  fs.symlinkSync(path.join(parent, ".roundhouse-bridge"), path.join(parent, "link"));
  assert.match(R.workRefusal({url: "http://127.0.0.1:8788", stateDir: path.join(parent, "link"), env, home: parent}), /default profile's/, "by real path");
  assert.equal(R.workRefusal({url: "http://127.0.0.1:8788", stateDir: home, env, home: parent}), "");
  // and the CLI refuses outright
  const code = R.main(["--refresh"], {HOME: parent, CLAUDE_CONFIG_DIR: path.join(parent, ".claude-home"), BRIDGE_URL: "http://127.0.0.1:8787", NR_HOOK_STATE: home});
  assert.equal(code, 2);
});

test("refresh is incremental: nothing changed reads nothing; a new chat row is added; a to-do gone from the file is dropped", () => {
  const dir = stateWith(BASE), db = R.openIndex(dir);
  try {
    assert.ok(R.refresh(db, dir).changed > 0);
    assert.deepEqual(R.refresh(db, dir), {changed: 0, rows: 0});
    fs.appendFileSync(path.join(dir, "archive", "terminal-2026-12.jsonl"), JSON.stringify(msg(7, "the tuner screen needle must glow green")) + "\n");
    fs.writeFileSync(path.join(dir, "todos.json"), JSON.stringify({todos: []}));
    const r = R.refresh(db, dir);
    assert.ok(r.changed >= 2);
    const keys = db.prepare("SELECT key FROM docs").all().map(x => x.key);
    assert.ok(keys.includes("msg:7")); assert.ok(!keys.includes("todo:10"));
  } finally { db.close(); }
});

test("the query: a brief's goal finds the matching decision, its own to-do is left out, the block fits the cap, oldest line first", () => {
  const dir = stateWith(BASE), db = R.openIndex(dir);
  try {
    const brief = "Goal: change the tuner screen metronome tap button.\nTo-do: #10\nTick each step: node x --agent-step --self <n>\n1. build";
    const hits = R.recallFor(db, dir, brief, {now: T0 + 2 * DAY});
    assert.ok(hits.some(h => h.key === "msg:6"), JSON.stringify(hits.map(h => h.key)));
    assert.ok(!hits.some(h => h.key === "todo:10"), "the brief's own to-do");
    const block = R.blockOf(hits);
    assert.ok(block.startsWith(R.HEADER));
    assert.ok(block.length <= R.MAX_CHARS);
    const dates = [...block.matchAll(/^- (\S+) msg #(\d+)/gm)].map(m => +m[2]);
    assert.deepEqual(dates, [...dates].sort((a, b) => a - b));
    assert.equal(R.blockOf(R.recallFor(db, dir, "Goal: rename the changelog script", {now: T0})), "", "no topic, no block");
  } finally { db.close(); }
});

test("the block never passes its cap (whole lines only), however many long hits", () => {
  const hits = Array.from({length: 20}, (_, i) => ({key: "msg:" + i, kind: "msg", num: String(i), t: T0 + i, text: "x".repeat(500), score: 20 - i}));
  const b = R.blockOf(hits);
  assert.ok(b.length <= R.MAX_CHARS, String(b.length));
  for (const l of b.split("\n").slice(1)) assert.match(l, /^- \S+ msg #\d+: x+\u2026$/);
  assert.equal(R.MAX_CHARS, Math.floor(R.RECALL_CAP_TOKENS * 2.7));
});

test("hand-off: a main-session spawn parks its block, the new worker's start claims it once; a helper's spawn gets nothing", async () => {
  const sb = sandbox(); stateWith(BASE, sb.state); R.rebuild(sb.state);
  const env = hookEnv(sb), session = "s-1", cwd = path.join(sb.root, "guitar-app");
  const prompt = "Goal: change the tuner screen metronome tap button so it stays quiet.";
  await run({hook_event_name: "PreToolUse", session_id: session, cwd, tool_name: "Agent", tool_use_id: "tu-1", tool_input: {description: "Build the tuner metronome", prompt}}, env);
  const parked = fs.readFileSync(path.join(sb.state, "recall", "pending", `${session}.tu-1.txt`), "utf8");
  assert.match(parked, /msg #6/);
  const start = await run({hook_event_name: "SubagentStart", session_id: session, cwd, agent_id: "a-1", agent_type: "general-purpose"}, env);
  assert.equal(start.json.hookSpecificOutput.hookEventName, "SubagentStart");
  assert.equal(start.json.hookSpecificOutput.additionalContext, parked);
  assert.equal((await run({hook_event_name: "SubagentStart", session_id: session, cwd, agent_id: "a-2"}, env)).out, "", "claimed once");
  const log = fs.readFileSync(path.join(sb.state, "recall", "log.jsonl"), "utf8");
  assert.match(log, /"agentId":"a-1"/); assert.doesNotMatch(log, /quiet/, "keys only, never text");
  // a worker's own helper: an empty marker, so its start adds nothing and takes no one else's block
  await run({hook_event_name: "PreToolUse", session_id: session, cwd, agent_id: "a-1", tool_name: "Agent", tool_use_id: "tu-2", tool_input: {description: "Review the tuner plan", prompt}}, env);
  assert.equal(fs.readFileSync(path.join(sb.state, "recall", "pending", `${session}.tu-2.txt`), "utf8"), "");
  assert.equal((await run({hook_event_name: "SubagentStart", session_id: session, cwd, agent_id: "a-3"}, env)).out, "");
});

test("hand-off: two spawns waiting with no meta.json is ambiguous (nothing); a failed spawn drops its marker; recall.off adds nothing", async () => {
  const sb = sandbox(); stateWith(BASE, sb.state); R.rebuild(sb.state);
  const env = hookEnv(sb), session = "s-2", cwd = path.join(sb.root, "guitar-app");
  const spawnOf = id => run({hook_event_name: "PreToolUse", session_id: session, cwd, tool_name: "Agent", tool_use_id: id, tool_input: {description: "Build the tuner metronome", prompt: "Goal: tuner screen metronome quiet"}}, env);
  await spawnOf("tu-a"); await spawnOf("tu-b");
  assert.equal((await run({hook_event_name: "SubagentStart", session_id: session, cwd, agent_id: "a-9"}, env)).out, "");
  await run({hook_event_name: "PostToolUseFailure", session_id: session, cwd, tool_name: "Agent", tool_use_id: "tu-a", error: "x"}, env);
  assert.ok(!fs.existsSync(path.join(sb.state, "recall", "pending", `${session}.tu-a.txt`)));
  assert.match((await run({hook_event_name: "SubagentStart", session_id: session, cwd, agent_id: "a-10"}, env)).json.hookSpecificOutput.additionalContext, /msg #6/, "one left: it is ours");
  fs.writeFileSync(path.join(sb.state, "recall.off"), "");
  await spawnOf("tu-c");
  assert.equal(fs.readFileSync(path.join(sb.state, "recall", "pending", `${session}.tu-c.txt`), "utf8"), "");
});

test("the hook builds no missing index itself: it starts a refresh on its own and parks an empty marker", () => {
  const dir = stateWith(BASE);
  assert.equal(R.prepare(dir, {session: "s-3", toolUseId: "tu-1", prompt: "Goal: tuner screen metronome", url: "http://127.0.0.1:8788"}), "");
  assert.equal(fs.readFileSync(path.join(dir, "recall", "pending", "s-3.tu-1.txt"), "utf8"), "");
});

test("the eval counts a case found when the brief's block holds the correction, cut at the correction's time", async () => {
  const {runEval} = await import("../tools/recall-eval.mjs");
  const dir = stateWith(BASE);
  fs.writeFileSync(path.join(dir, "agents-finished.jsonl"), [
    {id: "w1", label: "Tuner metronome", startedAt: T0, brief: "Goal: build the tuner screen metronome with a tap button and make it quiet at work, please, as asked."},
    {id: "w2", label: "Changelog script", startedAt: T0, brief: "Goal: rename the changelog script and its flags so the release notes read better for everyone."},
  ].map(a => JSON.stringify(a)).join("\n") + "\n");
  const r = runEval(dir, {cases: [{agent: "w1", msg: 6}, {agent: "w1", msg: 1}, {agent: "nobody", msg: 6}], controls: ["w2"]});
  assert.equal(r.of, 2); assert.equal(r.missing, 1);
  assert.equal(r.cases[0].found, true);
  assert.equal(r.controlBlocks, 0);
});
