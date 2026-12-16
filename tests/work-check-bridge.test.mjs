// tests/work-check-bridge.test.mjs — the Work check and ❓ on Work rows through a throwaway bridge (story #170,
// docs/plans/2026-12-16-work-check.md): the "work" watcher is listed and on by default (AC1); one real pass of
// tools/watch-work.mjs names a waiter on a job that already ended, the main session gets ONE WORK CHECK line and the row
// says why (AC1, AC2); a second pass sends nothing (AC7); ❓ on a Work row from the board is a REACTION line naming the
// row and the row shows it was sent (AC4).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {mkdirSync, readFileSync, writeFileSync, symlinkSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {watchersLoad} from "../bridge/watchers.mjs";
import {formatRows} from "../tools/ear-core.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools");
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = http.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
let TASKS = "";
async function bridge(t, rowsOf) {
  TASKS = path.join(tempDir(t, "nr-workcheck-tasks-"), "-proj", "s9", "tasks"); mkdirSync(TASKS, {recursive: true});
  for (const id of ["bdone", "bwait", "bjob1"]) writeFileSync(path.join(TASKS, id + ".output"), "");
  const rows = rowsOf();
  const dir = tempDir(t, "nr-workcheck-"), tools = tempDir(t, "nr-workcheck-tools-");
  symlinkSync(path.join(TOOLS, "watch-work.mjs"), path.join(tools, "watch-work.mjs")); // the real pass; no other watcher can run
  mkdirSync(path.join(dir, "jobs", "state"), {recursive: true});
  writeFileSync(path.join(dir, "jobs", "state", "agents.json"), JSON.stringify({last: 10, agents: rows}));
  const {port, out} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools, BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh")}});
  const st = path.join(dir, "jobs", "state"), origin = "http://127.0.0.1:" + port;
  const b = {port, st, out};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.keyed = async (method, p, body) => { b.key = b.key || (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1]; return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", origin, "content-type": "application/json"}, body); };
  b.agent = async id => (await b.req("GET", "/v1/agents")).json.agents.find(a => a.id === id);
  b.terminal = () => { try { return JSON.parse(readFileSync(path.join(st, "terminal.json"), "utf8")).msgs; } catch { return []; } };
  b.until = async (f, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out:\n" + out()); await new Promise(r => setTimeout(r, 100)); } };
  b.runNow = async () => { const at = (watchersLoad(path.join(st, "watchers-state.json")).watchers.work || {}).at || 0; const r = await b.keyed("POST", "/v1/watchers/work/run", {}); assert.equal(r.status, 200, r.text); await b.until(() => { const e = watchersLoad(path.join(st, "watchers-state.json")).watchers.work; return e && e.at > at && !e.pid; }); return watchersLoad(path.join(st, "watchers-state.json")).watchers.work; };
  return b;
}
const old = Date.now() - 60 * 60 * 1000;
const row = (id, over = {}) => ({id, auto: true, label: "Run " + id, model: "", state: "running", startedAt: old, lastAt: old, stateAt: old, session: "s9", rev: 5, act: {text: "Running", at: old}, ...over});

test("AC1/AC2/AC7: the Work check is on by default; a pass names the waiter on a job that already ended, sends ONE line, the row says why; the next pass sends nothing", async t => {
  const b = await bridge(t, () => [
    row("bdone", {state: "stopped", finishedAt: old, endedAt: old, label: "Build the app", task: {type: "shell", out: TASKS + "/bdone.output"}}),
    row("bwait", {label: "Wait for the build", task: {type: "monitor", service: true, out: TASKS + "/bwait.output", cmd: `until grep -q "BUILD OK" ${TASKS}/bdone.output; do sleep 5; done`}}),
  ]);
  const s = await b.keyed("GET", "/v1/watchers?settings=1");
  assert.equal(s.json.settings.work.on, true, "on by default");
  assert.equal(s.json.settings.work.everySec, 600, "every 10 min");
  assert.ok(s.json.watchers.some(w => w.id === "work" && w.label === "Work check" && w.on), "listed under Settings > Watchers");
  const e = await b.runNow();
  assert.equal(e.error, undefined, b.out());
  const lines = b.terminal().filter(m => m.kind === "workcheck");
  assert.equal(lines.length, 1, b.out());
  assert.equal(lines[0].text, 'WORK CHECK job bwait "Wait for the build": waits on a job that already ended ("Build the app") (started by another session); action: stop it');
  assert.deepEqual(formatRows(lines), [lines[0].text], "the watcher prints it as it is");
  const a = await b.agent("bwait");
  assert.equal(a.show.line, 'Claude was told: waits on a job that already ended ("Build the app") \u00b7 {last}');
  assert.equal(a.check.why, 'waits on a job that already ended ("Build the app")');
  const card = await b.keyed("GET", "/v1/watchers/work");
  assert.deepEqual(card.json.open, [], "its rows are Work rows, not to-dos");
  assert.match(card.json.about, /every row in Now/);
  await b.runNow();
  assert.equal(b.terminal().filter(m => m.kind === "workcheck").length, 1, "the same stuck row again: no second line");
});

test("AC4: ❓ on a Work row from the board is a REACTION line naming the row; the row shows it was sent; a repeat sends nothing; others are refused", async t => {
  const b = await bridge(t, () => [row("w1", {label: "Fix the login"}), row("bjob1", {label: "npm test", task: {type: "shell", out: TASKS + "/bjob1.output"}})]);
  assert.equal((await b.req("POST", "/v1/agents/w1/react", {"content-type": "application/json"}, {emoji: "❓"})).status, 403, "not the board");
  assert.equal((await b.keyed("POST", "/v1/agents/w1/react", {emoji: "❤️"})).status, 400, "❓ only");
  assert.equal((await b.keyed("POST", "/v1/agents/nope/react", {emoji: "❓"})).status, 404);
  const r = await b.keyed("POST", "/v1/agents/bjob1/react", {emoji: "❓"});
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.row > 0);
  assert.ok(r.json.agent.asked && r.json.agent.asked.at > 0, "served: the row shows it was sent");
  const rows = b.terminal().filter(m => m.kind === "reaction");
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].react, {agent: "bjob1", work: "job", emoji: "❓"});
  assert.match(formatRows(rows)[0], /^REACTION #\d+ \[[\w-]+\] ❓ on job bjob1: "npm test"$/);
  const again = await b.keyed("POST", "/v1/agents/bjob1/react", {emoji: "❓"});
  assert.deepEqual([again.status, again.json.again, again.json.row], [200, true, null]);
  assert.equal(b.terminal().filter(m => m.kind === "reaction").length, 1, "a double tap sends one line");
  assert.ok((await b.agent("bjob1")).asked.at > 0);
  const ag = await b.keyed("POST", "/v1/agents/w1/react", {emoji: "❓"});
  assert.equal(ag.status, 200);
  assert.match(formatRows(b.terminal().filter(m => m.kind === "reaction").slice(-1))[0], /❓ on agent w1: "Fix the login"$/);
});
