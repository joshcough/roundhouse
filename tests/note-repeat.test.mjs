// tests/note-repeat.test.mjs: `node --test tests/note-repeat.test.mjs`. Issue #484: one note per finished worker. A --say,
// --done or --agent-done about a worker the bridge sent a Finished note for in the last 2 minutes prints a warning (never a
// refusal): the same agent id, a --closes row of that agent, or the note naming its PR or branch.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {finishedRepeat, finishedRepeatWarning, changeMarks, REPEAT_WINDOW_MS} from "../bridge/note-repeat.mjs";
import {tempDir} from "./helpers/temp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WRAPPER = path.resolve(HERE, "../tools/bridge.mjs");
const NOW = 1_800_000_000_000;
const agent = {id: "a1b2", label: "One note per finished worker", result: {status: "done", change: "https://github.com/o/roundhouse/pull/484", branch: "roundhouse:one-note"}, todos: [2298]};
const other = {id: "zz9", label: "Something else", result: {change: "o/roundhouse#12", branch: "roundhouse:other-branch"}};
const note = (t, text = "Finished: One note per finished worker. The skill says one note.\nProved by: 5 tests\nFor you: nothing") => ({id: 77, t, from: "bridge", app: "chat", text});
const base = {notes: [note(NOW - 30_000)], agents: [other, agent], todos: [{id: 2300, work: {agent: "a1b2"}}, {id: 2301}], now: NOW};

test("the same agent id, a --closes row of it, or its PR or branch in the text: a repeat", () => {
  assert.equal(finishedRepeat({...base, text: "anything", agent: "a1b2"}).agent.id, "a1b2");
  assert.equal(finishedRepeat({...base, text: "anything", closes: [2298]}).agent.id, "a1b2", "a row its brief named");
  assert.equal(finishedRepeat({...base, text: "anything", closes: [2300]}).agent.id, "a1b2", "a row it worked on");
  for (const text of ["Done: https://github.com/o/roundhouse/pull/484 merged", "PR #484 is in", "roundhouse#484 merged", "branch one-note merged"])
    assert.ok(finishedRepeat({...base, text}), text);
});

test("another worker, an old note, a note not from the bridge, or no link to it: no warning", () => {
  assert.equal(finishedRepeat({...base, text: "PR #12 merged"}), null, "the other agent's PR: its label is not in the note");
  assert.equal(finishedRepeat({...base, text: "to-do #484 done", closes: [2301]}), null, "#484 alone may be a to-do");
  assert.equal(finishedRepeat({...base, text: "anything", agent: "zz9"}), null);
  assert.equal(finishedRepeat({...base, text: "PR #484", notes: [note(NOW - REPEAT_WINDOW_MS - 1)]}), null, "older than 2 minutes");
  assert.equal(finishedRepeat({...base, text: "PR #484", notes: [{...note(NOW - 1000), from: "terminal"}]}), null, "the coordinator's own note");
  assert.equal(finishedRepeat({...base, text: "one-note-v2 is a new branch"}), null, "a longer branch name is not this one");
  assert.equal(finishedRepeat({text: "x", agent: "a1b2"}), null, "nothing fetched: quiet");
});

test("the warning names the agent and says to send only what it missed", () => {
  const w = finishedRepeatWarning(finishedRepeat({...base, text: "x", agent: "a1b2"}), NOW);
  assert.match(w, /^warning: the bridge already sent a Finished note for One note per finished worker; send only what it missed \(note #77, 30s ago\)\.$/);
  assert.equal(finishedRepeatWarning(null), "");
  assert.equal(changeMarks({result: {branch: "main"}}).length, 0, "main names no worker");
});

// The CLI end to end, against a fake bridge: the warning goes to stderr and the note is still sent (exit 0).
const run = (args, env) => new Promise(resolve => {
  const p = spawn(process.execPath, [WRAPPER, ...args], {env, stdio: ["ignore", "pipe", "pipe"]});
  let out = "", err = ""; p.stdout.on("data", d => out += d); p.stderr.on("data", d => err += d);
  p.on("close", status => resolve({status, out, err}));
});
test("--say and --agent-done print the warning and still send", async t => {
  const posted = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", d => b += d); req.on("end", () => {
      const send = j => { res.writeHead(200, {"content-type": "application/json"}); res.end(JSON.stringify(j)); };
      const u = new URL(req.url, "http://x");
      if (req.method === "POST") posted.push(u.pathname);
      if (req.method === "GET" && u.pathname === "/v1/inbox") return send({last: 77, notes: [note(Date.now() - 20_000)]});
      if (req.method === "GET" && u.pathname === "/v1/agents") return send({agents: [agent]});
      if (req.method === "GET" && u.pathname === "/v1/todos") return send({todos: []});
      if (req.method === "POST" && u.pathname === "/v1/inbox") return send({id: 78});
      if (req.method === "POST" && u.pathname === "/v1/agents") return send({agent: {id: "a1b2", label: agent.label, state: "done", steps: []}});
      res.writeHead(404); res.end("{}");
    });
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const home = tempDir(t, "nr-repeat-home-"), port = String(srv.address().port);
  const env = {...process.env, HOME: home, BRIDGE_TOKEN: "", BRIDGE_PORT: "", BRIDGE_URL: "", NR_HOOK_STATE: ""};
  const say = await run(["--say", "Done: PR #484 merged. Proved by: 5 tests", "--port", port], env);
  assert.equal(say.status, 0, say.err);
  assert.match(say.err, /the bridge already sent a Finished note for One note per finished worker; send only what it missed/);
  assert.match(say.out, /note #78 delivered/);
  const quiet = await run(["--say", "Unrelated: the weather tool works. Proved by: 3 tests", "--port", port], env);
  assert.equal(quiet.status, 0, quiet.err);
  assert.doesNotMatch(quiet.err, /Finished note/);
  const done = await run(["--agent-done", "a1b2", "--state", "done", "--port", port], env);
  assert.equal(done.status, 0, done.err);
  assert.match(done.err, /already sent a Finished note for One note per finished worker/);
  assert.deepEqual(posted, ["/v1/inbox", "/v1/inbox", "/v1/agents"], "every note was still sent");
});
