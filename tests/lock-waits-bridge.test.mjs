// tests/lock-waits-bridge.test.mjs — to-do #832 through a throwaway bridge, with real processes, real ps and real lsof.
//   - a job whose script queues behind the machine's test slot (a folder holding the holder's pid, as the app repos'
//     test scripts make it) reads "Waiting for test slot · held by <the holder's job>" instead of Stuck
//   - a wait loop on the empty output file of a task that is gone is flagged Orphaned; the board's Stop
//     (POST /v1/agents/<id>/wrong {stop: true}) ends its processes and closes the row; any other row is refused
// The rules themselves: tests/lock-waits.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawn} from "node:child_process";
import {mkdirSync, readFileSync, writeFileSync, openSync, closeSync, realpathSync, existsSync, chmodSync, rmSync} from "node:fs";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {waitFor} from "./helpers/wait.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t, rows, env) {
  const dir = tempDir(t, "rh-lockw-b-");
  mkdirSync(path.join(dir, "jobs", "state"), {recursive: true});
  writeFileSync(path.join(dir, "jobs", "state", "agents.json"), JSON.stringify({last: 10, agents: rows}));
  const {port, out} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", ...env}});
  const b = {port, dir, out, origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.keyed = async (method, p, body) => { b.key = b.key || (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1]; return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", origin: b.origin, "content-type": "application/json"}, body); };
  b.agent = async id => (await b.req("GET", "/v1/agents")).json.agents.find(a => a.id === id);
  b.todos = () => { try { return JSON.parse(readFileSync(path.join(dir, "jobs", "state", "todos.json"), "utf8")).todos; } catch { return []; } };
  return b;
}
const old = Date.now() - 25 * 60 * 1000; // every job here started 25 minutes ago and printed nothing: Stuck, by the old rules
const row = (id, label, over = {}) => ({id, auto: true, label, model: "", state: "running", startedAt: old, lastAt: old, stateAt: old, brief: "", messages: [], session: "s1", rev: 5, act: {text: "Running", at: old}, ...over});
// a process that holds `out` open like a background Bash's shell
function holding(t, out, cmd, args) {
  const fd = openSync(out, "a");
  const c = spawn(cmd, args, {stdio: ["ignore", fd, fd]});
  closeSync(fd);
  stopFirst(t, () => { try { c.kill("SIGKILL"); } catch {} });
  return c;
}

test("bridge: a job queued behind the test slot says who holds it; an orphaned wait loop is flagged, and Stop ends its processes (only its)", async t => {
  const base = realpathSync(tempDir(t, "rh-lockw-tasks-"));
  const tasks = path.join(base, "-proj", "s1", "tasks"); mkdirSync(tasks, {recursive: true});
  const outOf = id => path.join(tasks, id + ".output");
  const tools = path.join(base, "tools"); mkdirSync(tools);
  const script = path.join(tools, "test.sh");
  writeFileSync(script, "#!/bin/sh\nsleep 300\necho over\n"); // the holder "tests", the waiter "queues": both just sleep
  const slot = path.join(base, "state", "test.lock"), waits = path.join(base, "waits");
  mkdirSync(slot, {recursive: true}); mkdirSync(waits);
  const holder = holding(t, outOf("jhold"), "/bin/sh", [script, "one", "AppUITests"]);
  const waiter = holding(t, outOf("jwait"), "/bin/sh", [script, "quick"]);
  writeFileSync(path.join(slot, "pid"), holder.pid + "\n"); writeFileSync(path.join(slot, "repo"), "app-ui\n");
  const loop = holding(t, outOf("jloop"), "/bin/sh", ["-c", "while :; do sleep 1; done"]);
  writeFileSync(outOf("gone1"), ""); // the task it waits on: ended, wrote nothing, no row
  // lsof as the bridge runs it, except that while `blind` exists it gives no answer (as when its cap runs out on a loaded Mac)
  const blind = path.join(base, "lsof-blind"), lsof = path.join(tools, "lsof");
  writeFileSync(lsof, `#!/bin/sh\n[ -e '${blind}' ] && exit 2\nexec ${existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "lsof"} "$@"\n`); chmodSync(lsof, 0o755);
  const b = await bridge(t, [
    row("jhold", "Run the UI tests", {task: {type: "shell", out: outOf("jhold")}}),
    row("jwait", "Run the quick tests", {task: {type: "shell", out: outOf("jwait")}}),
    row("jloop", "Waiting for another job", {task: {type: "shell", out: outOf("jloop"), cmd: `until [ -s ${outOf("gone1")} ]; do sleep 5; done`}}),
  ], {BRIDGE_TASKS_BASE: base, BRIDGE_RECONCILE_MS: "300", BRIDGE_TEST_SLOT: slot, BRIDGE_LOCK_WAITS_DIR: waits, BRIDGE_LSOF: lsof});

  assert.ok(await waitFor(async () => (await b.agent("jwait")).show.kind === "waiting", 120000), "the queued job is seen waiting\n" + JSON.stringify(await b.agent("jwait")) + "\n" + b.out());
  const w = await b.agent("jwait");
  assert.deepEqual([w.show.group, w.show.tone, w.show.line], ["working", "grey", "Waiting for test slot · held by Run the UI tests · {last}"]);
  assert.equal(w.lock.by, "Run the UI tests");
  assert.notEqual((await b.agent("jhold")).show.kind, "waiting", "the holder itself does not wait");

  assert.ok(await waitFor(async () => (await b.agent("jloop")).show.kind === "orphaned", 120000), "the loop is flagged\n" + JSON.stringify(await b.agent("jloop")) + "\n" + b.out());
  const o = await b.agent("jloop");
  assert.deepEqual([o.show.group, o.actions], ["working", ["stop"]]); // to-do #1054: Claude's, grey under Working

  // Stop: the board only, and only the orphaned row
  assert.equal((await b.req("POST", "/v1/agents/jloop/wrong", {"content-type": "application/json"}, {stop: true})).status, 403, "not the board");
  const no = await b.keyed("POST", "/v1/agents/jwait/wrong", {stop: true});
  assert.equal(no.status, 409, no.text);
  assert.equal(waiter.exitCode === null && waiter.signalCode === null, true, "a row that is not orphaned keeps its processes");
  assert.equal((await b.agent("jwait")).state, "running");
  // to-do #1730: lsof gives no answer at Stop: nothing was signalled, so Stop says so and the row stays (it once said
  // stopped, and this test then waited on the loop's exit until the suite's 5-minute cap killed it)
  writeFileSync(blind, "");
  const unseen = await b.keyed("POST", "/v1/agents/jloop/wrong", {stop: true});
  assert.equal(unseen.status, 503, unseen.text);
  assert.match(unseen.json.error.message, /nothing was stopped/);
  assert.equal(loop.exitCode === null && loop.signalCode === null, true, "its shell still runs");
  assert.equal((await b.agent("jloop")).state, "running", "the row is not closed");
  rmSync(blind);
  assert.ok(await waitFor(async () => (await b.agent("jloop")).show.kind === "orphaned", 120000), "the loop is flagged again\n" + JSON.stringify(await b.agent("jloop")));

  let capped; // a loop that never ends fails here with a message, not at the suite's cap
  const gone = Promise.race([new Promise(r => loop.once("exit", (code, sig) => r(sig))), new Promise(r => { capped = setTimeout(() => r("still running after 60 s"), 60000); })]);
  const yes = await b.keyed("POST", "/v1/agents/jloop/wrong", {stop: true});
  assert.equal(yes.status, 200, yes.text);
  assert.deepEqual([yes.json.stopped, yes.json.agent.state, yes.json.agent.show.group], [true, "stopped", "finished"]);
  const sig = await gone; clearTimeout(capped);
  assert.equal(sig, "SIGTERM", "its shell was ended");
  assert.equal(holder.exitCode === null && waiter.exitCode === null && holder.signalCode === null && waiter.signalCode === null, true, "no other job was touched");
  assert.equal(b.todos().length, 0, "Stop files no to-do");
  assert.match(b.out(), /work row jloop stopped from the board/);
  assert.equal(b.out().includes(base), false, "the log names no path");
  assert.equal((await b.keyed("POST", "/v1/agents/jloop/wrong", {stop: true})).status, 409, "a second Stop: the row is no longer orphaned");
});
