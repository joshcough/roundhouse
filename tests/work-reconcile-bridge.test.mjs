// tests/work-reconcile-bridge.test.mjs — the Work reconcile and "This is wrong" through a throwaway bridge
// (docs/plans/2026-12-11-work-reconcile.md): a real `sleep` holding a job's output file keeps its row running, killing it
// ends the row "process gone" (real lsof); the board's POST /v1/agents/<id>/wrong closes a row and files a to-do.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawn} from "node:child_process";
import {mkdirSync, readFileSync, writeFileSync, openSync, closeSync, realpathSync, chmodSync} from "node:fs";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {waitFor} from "./helpers/wait.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;

function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : typeof body === "string" ? body : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
// A bridge on a spare port whose agents.json is seeded before it starts.
async function bridge(t, rows, env) {
  const dir = tempDir(t, "nr-recon-b-");
  mkdirSync(path.join(dir, "jobs", "state"), {recursive: true});
  writeFileSync(path.join(dir, "jobs", "state", "agents.json"), JSON.stringify({last: 10, agents: rows}));
  const {port, out} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", ...(env || {})}});
  const b = {port, dir, out, origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.keyed = async (method, p, body) => { b.key = b.key || (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1]; return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", origin: b.origin, "content-type": "application/json"}, body); };
  b.agent = async id => (await b.req("GET", "/v1/agents")).json.agents.find(a => a.id === id);
  b.todos = () => JSON.parse(readFileSync(path.join(dir, "jobs", "state", "todos.json"), "utf8")).todos;
  b.terminal = () => { try { return JSON.parse(readFileSync(path.join(dir, "jobs", "state", "terminal.json"), "utf8")).msgs; } catch { return []; } };
  return b;
}
const old = Date.now() - 5 * 60 * 1000;
const row = (id, over = {}) => ({id, auto: true, label: "Run " + id, model: "", state: "running", startedAt: old, lastAt: old, stateAt: old, brief: "SECRET-BRIEF", messages: [{at: old, from: "agent", text: "SECRET-MSG"}], session: "sess-secret", rev: 5, act: {text: "Running", at: old}, ...over});

test("bridge 1: a real background job: its row stays running while `sleep` holds the output file, and ends 'process gone' soon after the sleep is killed", async t => {
  const base = realpathSync(tempDir(t, "nr-recon-tasks-"));
  const tasks = path.join(base, "-proj", "s1", "tasks"); mkdirSync(tasks, {recursive: true});
  const out = path.join(tasks, "bjob1.output");
  const fd = openSync(out, "a");
  const job = spawn("/bin/sleep", ["60"], {stdio: ["ignore", fd, fd]}); // holds the file open, like a background Bash's shell
  closeSync(fd);
  stopFirst(t, () => { try { job.kill("SIGKILL"); } catch {} });
  const b = await bridge(t, [row("bjob1", {session: "s1", task: {type: "shell", out}})], {BRIDGE_TASKS_BASE: base, BRIDGE_RECONCILE_MS: "300"});
  // "process gone" is only ever said of a file a writer was once seen holding (task.held, store-only). A fixed 1.5 s
  // was not always enough for the first lsof under load (it takes seconds at a load of 250, or times out = unknown):
  // the job was then killed before any pass had seen its writer, and the row stayed running for good (to-do #702).
  const stored = () => { try { const j = JSON.parse(readFileSync(path.join(b.dir, "jobs", "state", "agents.json"), "utf8")); return [...j.agents, ...(j.young || [])].find(x => x.id === "bjob1"); } catch { return null; } };
  assert.ok(await waitFor(() => { const x = stored(); return x && x.task && x.task.held === true; }, 120000), "a reconcile pass saw the writer\n" + b.out());
  assert.equal((await b.agent("bjob1")).state, "running", "a live writer: still running");
  job.kill("SIGKILL");
  await new Promise(r => job.once("exit", r));
  // the wait ends as soon as two passes in a row (every 0.3 s) have seen no writer; a pass whose lsof timed out counts as none
  await waitFor(async () => (await b.agent("bjob1")).state !== "running", 120000);
  const a = await b.agent("bjob1");
  assert.deepEqual([a.state, a.ended, a.show.group], ["stopped", "process gone", "finished"], b.out());
  assert.match(a.show.line, /ended: process gone/);
  assert.match(b.out(), /work reconcile: bjob1 ended \(process gone\)/);
  assert.equal(b.out().includes(base), false, "the log names no path");
});

test("bridge 2: 'This is wrong' from the board closes the row, files one for-claude to-do with safe fields only, tells Claude's watcher; a second tap files nothing; other callers get 403", async t => {
  const b = await bridge(t, [row("w1"), row("w2", {state: "done", finishedAt: old, endedAt: old})]);
  assert.equal((await b.req("POST", "/v1/agents/w1/wrong", {"content-type": "application/json"}, {})).status, 403, "not the board");
  assert.equal((await b.keyed("POST", "/v1/agents/nope/wrong", {})).status, 404);
  const r = await b.keyed("POST", "/v1/agents/w1/wrong", {});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.agent.state, r.json.agent.ended], ["stopped", "closed by you"]);
  assert.equal(r.json.todo.title, "Work row looked wrong: Run w1");
  const todos = b.todos();
  assert.equal(todos.length, 1);
  assert.equal(todos[0].kind, "for-claude");
  assert.match(todos[0].detail, /Row: w1/);
  for (const bad of ["SECRET", "sess-secret"]) assert.equal(todos[0].detail.includes(bad), false, bad);
  assert.ok(b.terminal().some(m => m.kind === "todoready" && m.todo && m.todo.id === todos[0].id), "the watcher hears of it");
  const again = await b.keyed("POST", "/v1/agents/w1/wrong", {});
  assert.deepEqual([again.status, again.json.again, b.todos().length], [200, true, 1]);
  const fin = await b.keyed("POST", "/v1/agents/w2/wrong", {});
  assert.deepEqual([fin.status, fin.json.agent.state, b.todos().length], [200, "done", 2], "a finished row: reported, left as it is");
  assert.equal((await b.req("POST", "/v1/agents/w1/wrong", {"x-board-key": b.key, "sec-fetch-site": "same-site", origin: b.origin, "content-type": "application/json"}, {})).status, 403, "the board's header rules apply");
});

test("bridge 3 (code review 3): lsof missing or failing (exit 2) is unknown: a job whose writer is gone stays running", async t => {
  const base = realpathSync(tempDir(t, "nr-recon-tasks-"));
  const tasks = path.join(base, "-proj", "s1", "tasks"); mkdirSync(tasks, {recursive: true});
  const out = path.join(tasks, "bjob3.output"); writeFileSync(out, "x\n");
  const bad = path.join(base, "lsof-fails.sh"); writeFileSync(bad, "#!/bin/sh\nexit 2\n", {mode: 0o755});
  for (const lsof of [path.join(base, "no-such-lsof"), bad]) {
    const b = await bridge(t, [row("bjob3", {session: "s1", task: {type: "shell", out, held: true}})], {BRIDGE_TASKS_BASE: base, BRIDGE_RECONCILE_MS: "300", BRIDGE_LSOF: lsof});
    await sleep(2000);
    assert.equal((await b.agent("bjob3")).state, "running", lsof);
  }
});

test("bridge 4 (to-do #750): a job that prints nothing for 30 min but writes its own log is 'Running · quiet', not Stuck; one that only sleeps is Stuck (real ps and lsof)", async t => {
  const base = realpathSync(tempDir(t, "nr-recon-tasks-"));
  const tasks = path.join(base, "-proj", "s1", "tasks"); mkdirSync(tasks, {recursive: true});
  const log = path.join(base, "own.log");
  const start = (id, script) => {
    const out = path.join(tasks, id + ".output"), fd = openSync(out, "a");
    const job = spawn("/bin/sh", ["-c", script], {stdio: ["ignore", fd, fd], env: {LOG: log, PATH: "/usr/bin:/bin"}}); // like `xcodebuild test > own.log`: its output file stays empty
    closeSync(fd);
    stopFirst(t, () => { try { job.kill("SIGKILL"); } catch {} });
    return out;
  };
  const busy = start("bbusy", 'exec 3>>"$LOG"; while :; do echo line >&3; sleep 0.2; done');
  const idle = start("bidle", "exec sleep 120");
  const ago = Date.now() - 30 * 60 * 1000, at = {startedAt: ago, lastAt: ago, stateAt: ago};
  const b = await bridge(t, [row("bbusy", {session: "s1", label: "Run the guitar tests", ...at, task: {type: "shell", out: busy}}), row("bidle", {session: "s1", label: "Build the app", ...at, task: {type: "shell", out: idle}})], {BRIDGE_TASKS_BASE: base, BRIDGE_RECONCILE_MS: "300"});
  assert.equal((await b.agent("bidle")).show.kind, "stalled", "30 min with no output: stuck until the machine says otherwise");
  assert.ok(await waitFor(async () => (await b.agent("bbusy")).show.line === "Running · quiet {last}", 120000), "two passes saw its log grow\n" + b.out());
  const a = await b.agent("bbusy");
  assert.deepEqual([a.show.group, a.show.kind, a.lastAt, a.quietSince], ["working", "working", ago, ago]);
  const i = await b.agent("bidle");
  assert.deepEqual([i.show.group, i.show.kind, i.show.line], ["working", "stalled", "Quiet for {last} \u00b7 no output since it started"], "asleep: no CPU, no growth (to-do #1054: grey under Working)");
  assert.equal(b.out().includes(base), false, "the log names no path");
});

// To-do #819: a worker's tick answered "2 of 3 steps done" and the step was unticked again a moment later. The pass
// loaded agents.json, waited for ps and lsof (seconds on a busy Mac), then saved that old box over whatever was stored
// meanwhile. Here ps takes 1.5 s and a held job makes every pass save, so a tick made at any moment falls in a pass.
test("bridge: a tick stored while a reconcile pass waits for ps is kept (the pass saved the box it loaded before the wait)", async t => {
  const base = realpathSync(tempDir(t, "nr-recon-tasks-"));
  const tasks = path.join(base, "-proj", "s1", "tasks"); mkdirSync(tasks, {recursive: true});
  const out = path.join(tasks, "bjob1.output");
  const fd = openSync(out, "a");
  const job = spawn("/bin/sleep", ["120"], {stdio: ["ignore", fd, fd]});
  closeSync(fd);
  stopFirst(t, () => { try { job.kill("SIGKILL"); } catch {} });
  const slowPs = path.join(base, "slow-ps.sh");
  writeFileSync(slowPs, "#!/bin/sh\nsleep 1.5\nexec /bin/ps \"$@\"\n"); chmodSync(slowPs, 0o755);
  const now = Date.now();
  const worker = row("w1", {session: "s2", startedAt: now, lastAt: now, stateAt: now, steps: [{text: "one"}, {text: "two"}, {text: "three"}]});
  const b = await bridge(t, [row("bjob1", {session: "s1", task: {type: "shell", out}}), worker], {BRIDGE_TASKS_BASE: base, BRIDGE_RECONCILE_MS: "200", BRIDGE_PS: slowPs});
  const stored = id => { try { const j = JSON.parse(readFileSync(path.join(b.dir, "jobs", "state", "agents.json"), "utf8")); return [...j.agents, ...(j.young || [])].find(x => x.id === id); } catch { return null; } };
  assert.ok(await waitFor(() => { const x = stored("bjob1"); return x && x.task && x.task.held === true; }, 120000), "a reconcile pass saw the writer\n" + b.out());
  for (const n of [1, 2, 3]) {
    const r = await b.req("POST", "/v1/agents", {"content-type": "application/json"}, {id: "w1", event: "step", n});
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.agent.steps[n - 1].done, true);
    await sleep(700);
  }
  const first = stored("bjob1").task.heldAt;
  assert.ok(await waitFor(() => { const x = stored("bjob1"); return x && x.task.heldAt > first + 2000; }, 120000), "passes went on saving\n" + b.out());
  assert.deepEqual((await b.agent("w1")).steps.map(s => s.done), [true, true, true], "every tick is still there");
});
