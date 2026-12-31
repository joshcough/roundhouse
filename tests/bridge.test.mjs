// tests/bridge.test.mjs — bridge/server.mjs against a fake OpenAI upstream,
// run through tests/helpers/run-bridge.mjs with a neutral test profile:
// model merging, a streamed job that survives a dropped client, re-attach
// replay, GET /v1/jobs/:id, DELETE, the token gate. No Claude Code needed
// (--no-claude); no network beyond 127.0.0.1.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawn, spawnSync} from "node:child_process";
import {rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync} from "node:fs";
import path from "node:path";
import {targetOf, readConfig} from "./fixtures/addons-chat/doc-chat/addon.mjs";
import {routesLoad} from "../bridge/server.mjs";
import {gitRepo} from "./helpers/git-repo.mjs";
const CHAT_ADDONS = new URL("./fixtures/addons-chat", import.meta.url).pathname; // the tests' chat add-on (doc-chat): lean chats and the hand-off
const DOC_CFG = readConfig(path.join(CHAT_ADDONS, "doc-chat"));
import zlibSync from "node:zlib";
import {spawnWatcher, killWatcher} from "./helpers/watcher.mjs";
import {bridgeUp, startBridgeProc, BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {stopFirst, stopProc, tempDir} from "./helpers/temp.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));

// a fake OpenAI server: /v1/models lists two ids; /v1/chat/completions streams
// five words slowly (so a client can drop mid-way), or a tool call on request
function fakeUpstream() {
  return new Promise(resolve => {
    const srv = http.createServer(async (req, res) => {
      if (req.url === "/v1/models") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({data: [{id: "fake-7b"}, {id: "shared-id"}]})); }
      let body = ""; for await (const d of req) body += d;
      const j = JSON.parse(body);
      res.writeHead(200, {"content-type": "text/event-stream"});
      const send = o => res.write("data: " + JSON.stringify(o) + "\n\n");
      const last = (j.messages || []).slice(-1)[0] || {};
      if (/tool/i.test(last.content || "") && j.tools) {
        send({choices: [{delta: {tool_calls: [{index: 0, id: "c1", function: {name: "add_annotation", arguments: "{\"kind\":\"chord\","}}]}}]});
        send({choices: [{delta: {tool_calls: [{index: 0, function: {arguments: "\"text\":\"F#m\",\"bar\":2,\"beat\":1}"}}]}}]});
        send({choices: [{delta: {}, finish_reason: "tool_calls"}]});
      } else {
        for (const w of ["one ", "two ", "three ", "four ", "five"]) { send({choices: [{delta: {content: w}}]}); await sleep(250); }
        send({choices: [{delta: {}, finish_reason: "stop"}]});
      }
      res.write("data: [DONE]\n\n"); res.end();
    });
    srv.listen(0, "127.0.0.1", () => resolve({srv, url: "http://127.0.0.1:" + srv.address().port}));
  });
}
function startBridge(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, ...args], {stdio: ["ignore", "pipe", "pipe"]});
    let out = "";
    child.stdout.on("data", d => { out += d; if (/roundhouse-test:/.test(out) && /jobs:/.test(out)) resolve({child, out}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
async function sse(url, opts) { // collect an SSE body into chunks
  const r = await fetch(url, opts);
  const text = await r.text();
  return {status: r.status, headers: r.headers, chunks: text.split("\n").filter(l => l.startsWith("data: ") && !l.includes("[DONE]")).map(l => JSON.parse(l.slice(6)))};
}

test("bridge: models merge from upstreams, jobs survive a dropped client, replay, fetch, kill, token", async t => {
  const up1 = await fakeUpstream(), up2 = await fakeUpstream();
  const jobsDir = tempDir(t, "nr-bridge-");
  const port = testPort();
  const {child, out} = await startBridge(["--no-claude", "--port", String(port), "--upstream", "alpha=" + up1.url, "--upstream", "beta=" + up2.url, "--jobs-dir", jobsDir, "--token", "t0k"]);
  stopFirst(t, async () => { await stopProc(child); up1.srv.close(); up2.srv.close(); });
  const B = "http://127.0.0.1:" + port, H = {authorization: "Bearer t0k", "content-type": "application/json"};
  assert.match(out, /claude code: off/);
  // token gate
  assert.equal((await fetch(B + "/v1/models")).status, 401);
  assert.equal((await fetch(B + "/health")).status, 200);
  // models: shared ids get the upstream prefix
  const models = (await (await fetch(B + "/v1/models", {headers: H})).json()).data.map(m => m.id).sort();
  assert.deepEqual(models, ["beta/fake-7b", "beta/shared-id", "fake-7b", "shared-id"]);
  assert.deepEqual(await (await fetch(B + "/v1/jobs", {headers: H})).json(), {ok: true, running: 0, inbox: true, terminal: true, terminalLive: false, desk: true, sessions: true, transcribe: false, parts: false, addons: {dictation: "not-installed", "write-part": "not-installed"}});
  // a streamed job; the client drops after the first chunk
  const ctl = new AbortController();
  const r = await fetch(B + "/v1/chat/completions", {method: "POST", headers: {...H, "x-nr-job": "nr_t1"}, body: JSON.stringify({model: "fake-7b", stream: true, messages: [{role: "user", content: "count"}]}), signal: ctl.signal});
  assert.equal(r.headers.get("x-nr-job"), "nr_t1");
  const reader = r.body.getReader(); await reader.read(); ctl.abort();
  await sleep(200);
  let j = await (await fetch(B + "/v1/jobs/nr_t1", {headers: H})).json();
  assert.equal(j.status, "running", "the job outlives the client");
  for (let i = 0; i < 30 && j.status === "running"; i++) { await sleep(200); j = await (await fetch(B + "/v1/jobs/nr_t1", {headers: H})).json(); }
  assert.equal(j.status, "done"); assert.equal(j.text, "one two three four five"); assert.equal(j.result.content, "one two three four five");
  // re-attach: the whole reply replays
  const again = await sse(B + "/v1/chat/completions", {method: "POST", headers: {...H, "x-nr-job": "nr_t1"}, body: JSON.stringify({model: "fake-7b", stream: true, messages: []})});
  assert.equal(again.chunks.map(c => c.choices[0].delta.content || "").join(""), "one two three four five");
  assert.equal(again.chunks.slice(-1)[0].choices[0].finish_reason, "stop");
  // a tool-call reply comes through as tool_calls with the arguments assembled
  const tc = await sse(B + "/v1/chat/completions", {method: "POST", headers: {...H, "x-nr-job": "nr_t2"}, body: JSON.stringify({model: "beta/fake-7b", stream: true, tools: [{type: "function", function: {name: "add_annotation"}}], messages: [{role: "user", content: "use the tool"}]})});
  const j2 = await (await fetch(B + "/v1/jobs/nr_t2", {headers: H})).json();
  assert.equal(j2.status, "done"); assert.equal(j2.result.tool_calls[0].function.name, "add_annotation");
  assert.deepEqual(JSON.parse(j2.result.tool_calls[0].function.arguments), {kind: "chord", text: "F#m", bar: 2, beat: 1});
  assert.equal(tc.chunks.slice(-1)[0].choices[0].finish_reason, "tool_calls");
  // non-stream on a finished job
  const ns = await (await fetch(B + "/v1/chat/completions", {method: "POST", headers: {...H, "x-nr-job": "nr_t1"}, body: JSON.stringify({model: "fake-7b", messages: []})})).json();
  assert.equal(ns.choices[0].message.content, "one two three four five");
  // kill a running job
  const ctl3 = new AbortController();
  const r3 = await fetch(B + "/v1/chat/completions", {method: "POST", headers: {...H, "x-nr-job": "nr_t3"}, body: JSON.stringify({model: "fake-7b", stream: true, messages: [{role: "user", content: "count"}]}), signal: ctl3.signal});
  await r3.body.getReader().read(); ctl3.abort();
  assert.deepEqual(await (await fetch(B + "/v1/jobs/nr_t3", {method: "DELETE", headers: H})).json(), {ok: true});
  await sleep(300);
  const j3 = await (await fetch(B + "/v1/jobs/nr_t3", {headers: H})).json();
  assert.equal(j3.status, "error"); assert.equal(j3.error, "stopped");
  // unknown job
  assert.equal((await fetch(B + "/v1/jobs/nope", {headers: H})).status, 404);
  // the inbox: notes from the terminal, in order, ?since= skips what the app already showed; the probe advertises it
  assert.equal((await (await fetch(B + "/v1/jobs", {headers: H})).json()).inbox, true);
  assert.deepEqual(await (await fetch(B + "/v1/inbox", {headers: H})).json(), {last: 0, notes: []});
  assert.equal((await fetch(B + "/v1/inbox", {method: "POST", headers: H, body: JSON.stringify({text: "  "})})).status, 400);
  const n1 = await (await fetch(B + "/v1/inbox", {method: "POST", headers: H, body: JSON.stringify({text: "pushed the Game Boy branch", from: "terminal"})})).json();
  assert.equal(n1.id, 1); assert.equal(n1.from, "terminal");
  // the --say client posts to a running bridge (token from the env)
  const say = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--say", "tests green", "--port", String(port)], {env: {...process.env, BRIDGE_TOKEN: "t0k"}, stdio: ["ignore", "pipe", "pipe"]});
  let sayOut = ""; say.stdout.on("data", d => { sayOut += d; }); say.stderr.on("data", d => { sayOut += d; });
  const sayCode = await new Promise(r => say.on("exit", r));
  assert.equal(sayCode, 0, sayOut); assert.match(sayOut, /note #2 delivered/);
  const box = await (await fetch(B + "/v1/inbox?since=1", {headers: H})).json();
  assert.equal(box.last, 2); assert.equal(box.notes.length, 1); assert.equal(box.notes[0].text, "tests green");
  assert.equal((await (await fetch(B + "/v1/inbox?since=2", {headers: H})).json()).notes.length, 0);
  assert.equal((await fetch(B + "/v1/inbox")).status, 401, "the inbox is behind the token too");
  // notes are per app: untagged = chat, ?app= filters, --say --app tags
  const post = (path, o) => fetch(B + path, {method: "POST", headers: H, body: JSON.stringify(o)}).then(r => r.json());
  const g = async q => (await (await fetch(B + q, {headers: H})).json());
  await post("/v1/inbox", {text: "guitar note", app: "guitar"});
  const sayG = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--say", "tuner note", "--app", "tuner", "--port", String(port)], {env: {...process.env, BRIDGE_TOKEN: "t0k"}, stdio: "ignore"});
  assert.equal(await new Promise(r => sayG.on("exit", r)), 0);
  assert.deepEqual((await g("/v1/inbox?app=guitar")).notes.map(n => n.text), ["guitar note"]);
  assert.deepEqual((await g("/v1/inbox?app=tuner")).notes.map(n => n.text), ["tuner note"]);
  assert.deepEqual((await g("/v1/inbox?app=chat")).notes.map(n => n.text), ["pushed the Game Boy branch", "tests green"], "legacy + untagged go to chat");
  assert.deepEqual((await g("/v1/inbox")).notes.map(n => n.text), ["pushed the Game Boy branch", "tests green"], "no app = chat");
  // terminal messages carry the app; each watcher sees only its own
  await post("/v1/terminal", {text: "from nr"});
  await post("/v1/terminal", {text: "from guitar", app: "guitar"});
  const tg = await g("/v1/terminal?since=0&app=guitar");
  assert.deepEqual(tg.msgs.map(m => [m.text, m.app]), [["from guitar", "guitar"]]);
  assert.deepEqual((await g("/v1/terminal?since=0")).msgs.map(m => [m.text, m.app]), [["from nr", "chat"]]);
  const fw = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--forward", "--app", "tuner", "check the A4 drift"], {env: {...process.env, BRIDGE_TOKEN: "t0k"}, stdio: "ignore"});
  assert.equal(await new Promise(r => fw.on("exit", r)), 0);
  assert.deepEqual((await g("/v1/terminal?since=0&app=tuner")).msgs.map(m => [m.text, m.app, m.fwd]), [["check the A4 drift", "tuner", "chat"]]);
  // status lines are per app
  await post("/v1/status", {text: "guitar busy", app: "guitar"});
  assert.equal((await g("/v1/status?app=guitar")).now.text, "guitar busy");
  assert.equal((await g("/v1/status")).now, null);
  assert.equal((await g("/v1/status?app=guitar")).terminalLive, true);
  assert.equal((await g("/v1/status?app=other")).terminalLive, false);
  await post("/v1/status", {text: ""});
});

test("bridge: Claude Code always gets a model — claude-code runs the default (opus), claude-code-<m> runs <m>", async t => {
  const {writeFileSync, readFileSync, existsSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-claude-");
  const argsLog = path.join(dir, "args.log"), bin = path.join(dir, "fake-claude");
  // a stand-in claude: --version succeeds; a -p turn records its argv and prints one result line
  // (with usage + total_cost_usd, the real field names read off a live turn); a "/compact" turn
  // instead prints a compact_boundary line with the exact before/after token counts
  writeFileSync(bin, `#!/bin/sh
[ "$1" = "--version" ] && exit 0
printf '%s\\n' "$*" >> "${argsLog}"
cat >/dev/null
case "$*" in
  *"/compact"*)
    echo '{"type":"system","subtype":"compact_boundary","compact_metadata":{"pre_tokens":24000,"post_tokens":3000}}'
    echo '{"type":"result","subtype":"success","result":"","is_error":false,"total_cost_usd":0.01}'
    ;;
  *)
    echo '{"type":"result","subtype":"success","result":"ok","is_error":false,"total_cost_usd":0.002,"usage":{"input_tokens":5,"output_tokens":7,"cache_read_input_tokens":100,"cache_creation_input_tokens":50}}'
    ;;
esac
`);
  chmodSync(bin, 0o755);
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs")],
    {env: {...process.env, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const base = "http://127.0.0.1:" + port;
  const ids = (await (await fetch(base + "/v1/models")).json()).data.map(m => m.id);
  for (const id of ["claude-code", "claude-code-opus", "claude-code-sonnet", "claude-code-haiku", "claude-code-fable"]) assert.ok(ids.includes(id), id + " listed");
  const ask = (model, song) => fetch(base + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": song}, body: JSON.stringify({model, messages: [{role: "user", content: "hi"}]})}).then(r => r.text());
  await ask("claude-code", "song-a");
  await ask("claude-code-sonnet", "song-b");
  await waitFor(() => existsSync(argsLog) && readFileSync(argsLog, "utf8").trim().split("\n").length >= 2);
  const lines = readFileSync(argsLog, "utf8").trim().split("\n");
  assert.ok(lines.some(l => /--model opus\b/.test(l)), "the plain id runs the default model");
  assert.ok(lines.some(l => /--model sonnet\b/.test(l)), "the chosen model reaches Claude Code: " + lines.join(" / ").replace(/--append-system-prompt[^/]*/g, ""));

  // AI session controls (open-items.md "NEXT: AI SESSION CONTROLS"): usage
  // accumulates per session from each turn's real field names (input_tokens/
  // output_tokens/cache_read_input_tokens/cache_creation_input_tokens, total_cost_usd)
  const usageA = await (await fetch(base + "/v1/sessions/song-a")).json();
  assert.deepEqual(usageA, {turns: 1, tokens: 5 + 7 + 100 + 50, cost: 0.002, lastCompact: null});
  const usageB = await (await fetch(base + "/v1/sessions/song-b")).json();
  assert.equal(usageB.turns, 1); assert.equal(usageB.tokens, 162); assert.equal(usageB.cost, 0.002);
  // a chat nobody has asked anything in yet: zeros, not a 404
  assert.deepEqual(await (await fetch(base + "/v1/sessions/never-asked")).json(), {turns: 0, tokens: 0, cost: 0, lastCompact: null});
  // Clear chat really resets: DELETE drops the session id — the next turn starts a brand new Claude Code session (a fresh --session-id, not --resume)
  assert.deepEqual(await (await fetch(base + "/v1/sessions/song-a", {method: "DELETE"})).json(), {ok: true});
  assert.deepEqual(await (await fetch(base + "/v1/sessions/song-a")).json(), {turns: 0, tokens: 0, cost: 0, lastCompact: null});
  await ask("claude-code", "song-a");
  await waitFor(() => readFileSync(argsLog, "utf8").trim().split("\n").length >= 3);
  const lines2 = readFileSync(argsLog, "utf8").trim().split("\n");
  assert.equal(lines2.filter(l => /--session-id\b/.test(l)).length, 3, "song-a and song-b's own first turns plus song-a's cleared restart: three fresh --session-id, never --resume for any of them: " + lines2.join(" / ").replace(/--append-system-prompt[^/]*/g, ""));
  // Compact: the real `/compact` against the resumed session id, reporting the exact before/after token counts (compact_boundary's own numbers)
  const comp = await (await fetch(base + "/v1/sessions/song-b/compact", {method: "POST", headers: {"content-type": "application/json"}, body: "{}"})).json();
  assert.deepEqual(comp, {ok: true, turnsBefore: 1, turnsAfter: 1, tokensBefore: 24000, tokensAfter: 3000, cost: 0.01});
  const afterCompact = await (await fetch(base + "/v1/sessions/song-b")).json();
  assert.equal(afterCompact.turns, 1); assert.equal(afterCompact.tokens, 0, "the running usage sum resets to the new baseline after a compact");
  assert.equal(afterCompact.cost, 0.012, "cost is money actually spent — it keeps accumulating, compact included");
  assert.deepEqual(afterCompact.lastCompact, {at: afterCompact.lastCompact.at, preTokens: 24000, postTokens: 3000, cost: 0.01});
  // a note on what to keep (to-do #2064): one argument with /compact, its line breaks folded; too long or not JSON: refused, claude never runs
  const compactWith = body => fetch(base + "/v1/sessions/song-b/compact", {method: "POST", headers: {"content-type": "application/json"}, body});
  const ran = () => readFileSync(argsLog, "utf8").trim().split("\n").length, ranBefore = ran();
  const long = await compactWith(JSON.stringify({instructions: "x".repeat(501)}));
  assert.deepEqual([long.status, (await long.json()).error.message], [400, "The note is too long: 501 characters, and at most 500 fit."]);
  assert.equal((await compactWith("{")).status, 400);
  assert.equal(ran(), ranBefore);
  assert.equal((await compactWith(JSON.stringify({instructions: "keep $(id)\n--model x; `ls`\r\n/clear"}))).status, 200);
  assert.equal(ran(), ranBefore + 1, "one claude run");
  assert.ok(readFileSync(argsLog, "utf8").endsWith(" /compact keep $(id) --model x; `ls` /clear \n"), "the note rides on /compact, unread by any shell");
  // compacting a chat with no session yet: 404, not a crash
  assert.equal((await fetch(base + "/v1/sessions/never-asked/compact", {method: "POST"})).status, 404);
});

test("bridge: ask-token-plan.md step 0 (cost delta, per-turn ring, x-nr-ctx-parts) and step 1 (flattenTail stops duplicating the context on a tool round)", async t => {
  const {writeFileSync, readFileSync, existsSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-ring-");
  const argsLog = path.join(dir, "args.log"), promptLog = path.join(dir, "prompt.log"), counter = path.join(dir, "n"), bin = path.join(dir, "fake-claude");
  // a stand-in claude: logs argv (args.log) and the WHOLE prompt it was sent
  // on stdin (prompt.log, "-----END-----"-separated — step 1 checks this);
  // a counter file makes call N emit a distinct message.usage (for ctxTokens)
  // and total_cost_usd (0.002 on the first turn, 0.005 on the second — a
  // RUNNING total, same underlying session, the way the real CLI reports it).
  writeFileSync(bin, `#!/bin/sh
[ "$1" = "--version" ] && exit 0
printf '%s\\n' "$*" >> "${argsLog}"
STDIN=$(cat)
{ printf '%s' "$STDIN"; printf '\\n-----END-----\\n'; } >> "${promptLog}"
N=$(cat "${counter}" 2>/dev/null || echo 0)
N=$((N+1))
echo "$N" > "${counter}"
case "$*" in
  *"/compact"*)
    echo '{"type":"result","subtype":"success","result":"","is_error":false,"total_cost_usd":0.0}'
    ;;
  *)
    IN=$((N*10)); CR=$((N*20)); CC=$((N*5))
    echo "{\\"type\\":\\"assistant\\",\\"message\\":{\\"content\\":[{\\"type\\":\\"text\\",\\"text\\":\\"ok\\"}],\\"usage\\":{\\"input_tokens\\":$IN,\\"output_tokens\\":5,\\"cache_read_input_tokens\\":$CR,\\"cache_creation_input_tokens\\":$CC}}}"
    if [ "$N" = "1" ]; then COST=0.002; else COST=0.005; fi
    echo "{\\"type\\":\\"result\\",\\"subtype\\":\\"success\\",\\"result\\":\\"ok\\",\\"is_error\\":false,\\"total_cost_usd\\":$COST,\\"usage\\":{\\"input_tokens\\":5,\\"output_tokens\\":7,\\"cache_read_input_tokens\\":100,\\"cache_creation_input_tokens\\":50}}"
    ;;
esac
`);
  chmodSync(bin, 0o755);
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs")],
    {env: {...process.env, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const base = "http://127.0.0.1:" + port;
  const ask = (song, messages, headers) => fetch(base + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": song, ...(headers || {})}, body: JSON.stringify({model: "claude-code", messages})}).then(r => r.json());

  // --- step 0: cost delta + ring -----------------------------------------
  await ask("ring-song", [{role: "user", content: "hi"}]); // turn 1: total_cost_usd 0.002 (N=1)
  await sleep(1100); // so turn 2's gapS is measurably > 0
  await ask("ring-song", [{role: "user", content: "hi again"}], {"x-nr-ctx-parts": JSON.stringify({notes: 120, annotations: 45})}); // turn 2: total_cost_usd 0.005 (N=2, same session)

  const plain = await (await fetch(base + "/v1/sessions/ring-song")).json();
  assert.equal(plain.turns, 2);
  assert.equal(plain.cost, 0.005, "a running total 0.002 then 0.005 adds only the delta — session cost 0.005, not 0.007");
  assert.ok(!("ring" in plain), "no ?turns=1 — the plain usage shape is unchanged");

  const withRing = await (await fetch(base + "/v1/sessions/ring-song?turns=1")).json();
  assert.equal(withRing.cost, 0.005);
  assert.equal(withRing.ring.length, 2, "ring has 2 rows");
  const [row1, row2] = withRing.ring;
  assert.equal(row1.gapS, null, "no previous turn yet on the session's first row");
  assert.ok(row2.gapS >= 1, "gapS measures the gap since the previous turn: " + row2.gapS);
  assert.equal(row1.ctxTokens, 10 + 20 + 5, "ctxTokens = input+cache_read+cache_creation from the LAST assistant stream event, N=1");
  assert.equal(row2.ctxTokens, 20 + 40 + 10, "…and N=2 on the second row");
  assert.equal(row1.apiCalls, 1); assert.equal(row2.apiCalls, 1);
  assert.equal(row1.in, 5); assert.equal(row1.out, 7); assert.equal(row1.cacheRead, 100); assert.equal(row1.cacheCreate, 50);
  assert.equal(row1.parts, null, "no x-nr-ctx-parts header on turn 1");
  assert.deepEqual(row2.parts, {notes: 120, annotations: 45}, "x-nr-ctx-parts is stored as-is");

  // --- step 1: flattenTail stops re-sending <context> mid tool-round -----
  const contextMsg = {role: "user", content: "<context>song: Foo\nnotes here</context>\nWhat chord is this?"};
  const toolRound = [
    {role: "system", content: "blue moon system"},
    contextMsg,
    {role: "assistant", tool_calls: [{id: "c1", type: "function", function: {name: "read_song", arguments: "{}"}}]},
    {role: "tool", tool_call_id: "c1", content: "TOOL RESULT PAYLOAD 12345"},
  ];
  await ask("toolround-song", [{role: "user", content: "first turn"}]); // establishes turns>0 so the next call is "resumed"
  await ask("toolround-song", toolRound); // mid tool-round, on a RESUMED session
  await ask("fresh-song", toolRound); // the SAME shape, but this song's very first turn — not resumed

  await waitFor(() => (readFileSync(promptLog, "utf8").match(/-----END-----/g) || []).length >= 5);
  const prompts = readFileSync(promptLog, "utf8").split("-----END-----\n").map(s => s.trim()).filter(Boolean);
  assert.equal(prompts.length, 5);
  const [, , , resumedToolRoundPrompt, freshToolRoundPrompt] = prompts;
  assert.match(resumedToolRoundPrompt, /TOOL RESULT PAYLOAD 12345/);
  assert.doesNotMatch(resumedToolRoundPrompt, /<context>/, "resumed + mid tool-round: only the tool result, not the whole <context> message again");
  assert.match(freshToolRoundPrompt, /<context>/, "a fresh (non-resumed) session is unchanged — it still sends everything via flatten()");
});

// a stand-in claude for step 7: a Node script (not /bin/sh — we need Date.now()
// millisecond timestamps in the args log to prove a turn actually WAITED for a
// running compact, not just that it happened to run later). --version
// succeeds; every other invocation logs "<ms-epoch> <argv…>\n" to argsLog, then
// either runs the real /compact path (a 400ms delay, so a turn fired right
// after the triggering reply has a wide window to land mid-compact) or a
// normal turn, whose reported ctxTokens/cost are controlled by CTRL_* markers
// in the piped prompt (the bridge never sees these — they are the test's own
// knobs) rather than an invocation counter, so every scenario is independent
// of call order.
function fakeClaudeForCompact(argsLog) {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") process.exit(0);
// "--append-system-prompt"'s own value has embedded real newlines, so a plain
// "\\n"-joined log can't be split back into one entry per call — a sentinel
// line (as tests/bridge.test.mjs's other fake-claudes use for prompt.log) can.
fs.appendFileSync(${JSON.stringify(argsLog)}, Date.now() + " " + args.join(" ") + "\\n-----END-----\\n");
let stdin = "";
process.stdin.on("data", d => { stdin += d; });
process.stdin.on("end", () => {
  if (args.includes("/compact")) {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({type: "system", subtype: "compact_boundary", compact_metadata: {pre_tokens: 80000, post_tokens: 5000}}) + "\\n");
      process.stdout.write(JSON.stringify({type: "result", subtype: "success", result: "", is_error: false, total_cost_usd: 0.025}) + "\\n");
    }, 400);
  } else {
    let IN = 50;
    if (stdin.includes("CTRL_IN_HIGH")) IN = 60000;
    else if (stdin.includes("CTRL_IN_LOW")) IN = 1000;
    let COST = 0.001;
    if (stdin.includes("CTRL_COST_1")) COST = 0.02;
    else if (stdin.includes("CTRL_COST_2")) COST = 0.03;
    process.stdout.write(JSON.stringify({type: "assistant", message: {content: [{type: "text", text: "ok"}], usage: {input_tokens: IN, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0}}}) + "\\n");
    process.stdout.write(JSON.stringify({type: "result", subtype: "success", result: "ok", is_error: false, total_cost_usd: COST, usage: {input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 0}}) + "\\n");
  }
});
`;
}
async function startFakeBridge(t, {argsLog, extraArgs}) {
  const {writeFileSync, chmodSync} = await import("node:fs");
  const dir = path.dirname(argsLog);
  const bin = path.join(dir, "fake-claude");
  writeFileSync(bin, fakeClaudeForCompact(argsLog));
  chmodSync(bin, 0o755);
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), ...extraArgs],
    {env: {...process.env, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  if (!/jobs:/.test(out)) throw new Error("fake bridge did not start\n" + out);
  return "http://127.0.0.1:" + port;
}

test("bridge: ask-token-plan.md step 7 — warm auto-Compact fires over --compact-at, never overlaps, and changes x-nr-session-epoch", async t => {
  const {readFileSync, existsSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-autocompact-");
  const argsLog = path.join(dir, "args.log");
  const base = await startFakeBridge(t, {argsLog, extraArgs: ["--compact-at", "50000"]});
  const askRaw = (song, content) => fetch(base + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": song}, body: JSON.stringify({model: "claude-code", messages: [{role: "user", content}]})});

  // turn 1: ctxTokens (60000, from CTRL_IN_HIGH) is over --compact-at (50000)
  // and total_cost_usd 0.02 (CTRL_COST_1, this session's first running total)
  const r1 = await askRaw("auto-song", "hi CTRL_IN_HIGH CTRL_COST_1");
  assert.equal(r1.status, 200);
  const epoch1 = r1.headers.get("x-nr-session-epoch");
  await r1.json();
  assert.match(epoch1 || "", /:0$/, "no compact has landed yet — the epoch's compact timestamp is 0");

  // turn 2, fired immediately after: ctxTokens (1000, CTRL_IN_LOW) is under
  // threshold, so it must not itself trigger a second compact — it exists only
  // to prove a turn arriving mid-compact WAITS for it rather than racing the
  // same --resume session id (a non-stream reply waits for its job to end, and
  // runClaude defers the whole turn behind the in-flight compact's promise)
  const r2 = await askRaw("auto-song", "hi again CTRL_IN_LOW CTRL_COST_2");
  assert.equal(r2.status, 200);
  const epoch2 = r2.headers.get("x-nr-session-epoch");
  await r2.json();

  // the --append-system-prompt argument has embedded real newlines, so calls
  // are separated by a "-----END-----" sentinel (readCalls), not split("\n")
  const readCalls = log => (readFileSync(log, "utf8").split("\n-----END-----\n").map(s => s.trim()).filter(Boolean)).map(entry => { const sp = entry.indexOf(" "); return {t: +entry.slice(0, sp), rest: entry.slice(sp + 1)}; });
  await waitFor(() => readCalls(argsLog).length >= 3);
  const parsed = readCalls(argsLog);
  assert.equal(parsed.length, 3, "turn 1, the auto-compact, then turn 2 — not two compacts, not a 4th call: " + parsed.map(p => p.rest.slice(0, 60)).join(" / "));
  const [t1, tc, t2] = parsed;
  assert.ok(!t1.rest.includes("/compact"), "call 1 is the turn, not a compact");
  assert.ok(tc.rest.includes("/compact"), "call 2 is the auto-compact, run right after turn 1's job ended: " + tc.rest);
  assert.ok(!t2.rest.includes("/compact"), "call 3 is turn 2, not a second compact — two compacts never overlap");
  assert.ok(t2.t - tc.t >= 350, `turn 2 only started ${t2.t - tc.t}ms after the compact began — it waited for the FULL 400ms compact to finish (the guard), not just for it to start`);

  const sess = await (await fetch(base + "/v1/sessions/auto-song")).json();
  assert.equal(sess.lastCompact.preTokens, 80000); assert.equal(sess.lastCompact.postTokens, 5000);
  assert.ok(Math.abs(sess.lastCompact.cost - 0.005) < 1e-9, "lastCompact.cost is the DELTA (0.025 total − the 0.02 turn-1 total), not /compact's own raw total_cost_usd: " + sess.lastCompact.cost);
  assert.equal(sess.turns, 2, "the compact reset turns to 1 (sessionUpdate turns:1); turn 2 then made it 2");
  assert.equal(sess.tokens, 5 + 7, "the compact reset the running token counters to 0; only turn 2's usage remains");
  assert.equal(sess.cost, 0.03, "0.02 (turn 1) + 0.005 (the compact's delta) + 0.005 (turn 2: 0.03 − 0.025)");

  // the app's way of noticing: x-nr-session-epoch changes once the compact lands
  assert.notEqual(epoch2, epoch1, "x-nr-session-epoch changes after an automatic compact");
  assert.equal(epoch2, epoch1.split(":")[0] + ":" + sess.lastCompact.at, "the new epoch carries the compact's own timestamp");

  // a song whose ctxTokens stay under --compact-at never auto-compacts
  const before = readCalls(argsLog).filter(c => c.rest.includes("/compact")).length;
  await (await askRaw("below-song", "hi CTRL_IN_LOW CTRL_COST_1")).json();
  await sleep(600); // longer than the fake compact's own 400ms — plenty of time for a wrongly-fired one to show up
  const after = readCalls(argsLog).filter(c => c.rest.includes("/compact")).length;
  assert.equal(after, before, "ctxTokens under --compact-at: no auto-compact");
  assert.equal((await (await fetch(base + "/v1/sessions/below-song")).json()).lastCompact, null);

  // --compact-at 0 disables it outright, even with huge ctxTokens
  const dir0 = tempDir(t, "nr-bridge-autocompact-off-");
  const argsLog0 = path.join(dir0, "args.log");
  const base0 = await startFakeBridge(t, {argsLog: argsLog0, extraArgs: ["--compact-at", "0"]});
  await (await fetch(base0 + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": "never-song"}, body: JSON.stringify({model: "claude-code", messages: [{role: "user", content: "hi CTRL_IN_HIGH CTRL_COST_1"}]})})).json();
  await sleep(600);
  assert.ok(!existsSync(argsLog0) || !readFileSync(argsLog0, "utf8").includes("/compact"), "--compact-at 0 disables auto-compact even over any ctxTokens");
  assert.equal((await (await fetch(base0 + "/v1/sessions/never-song")).json()).lastCompact, null);
});

test("bridge: --deploy-in warns the app — GET /v1/status carries deployInMs until it runs out; 0 cancels (2026-10-02)", async t => {
  const jobsDir = tempDir(t, "nr-bridge-");
  const port = testPort();
  const {child} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", jobsDir]);
  stopFirst(t, child);
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  assert.equal((await (await fetch(B + "/v1/status")).json()).deployInMs, undefined, "no warning before one is sent");
  const cli = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--deploy-in", "15"], {stdio: ["ignore", "pipe", "pipe"]});
  assert.equal(await new Promise(r => cli.on("exit", r)), 0, "the CLI posts and exits");
  const ms = (await (await fetch(B + "/v1/status")).json()).deployInMs;
  assert.ok(ms > 13000 && ms <= 15000, "about 15 s left: " + ms);
  await fetch(B + "/v1/deploy", {method: "POST", headers: H, body: JSON.stringify({inSec: 0})});
  assert.equal((await (await fetch(B + "/v1/status")).json()).deployInMs, undefined, "0 cancels");
});

test("bridge: a long tool call that comes back one '}' short still runs as a tool call, not raw JSON (2026-10-02: a 130-note write_notes)", async t => {
  const {writeFileSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-short-");
  const bin = path.join(dir, "fake-claude");
  const broken = '{"tool_call":{"name":"write_notes","arguments":{"track":"triangle","notes":[{"pitch":"C3","bar":7,"beat":1,"dur_beats":0.5}]}}'; // one } short
  writeFileSync(path.join(dir, "result.json"), JSON.stringify({type: "result", subtype: "success", result: broken, stop_reason: "end_turn", is_error: false, total_cost_usd: 0}) + "\n");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\ncat "${path.join(dir, "result.json")}"\n`);
  chmodSync(bin, 0o755);
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs")],
    {env: {...process.env, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const r = await (await fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": "s"},
    body: JSON.stringify({model: "claude-code", messages: [{role: "user", content: "write it"}], tools: [{type: "function", function: {name: "write_notes", parameters: {type: "object"}}}]})})).json();
  const msg = r.choices[0].message;
  assert.ok(msg.tool_calls, "ran as a tool call: " + JSON.stringify(msg).slice(0, 200));
  assert.equal(msg.tool_calls[0].function.name, "write_notes");
  assert.equal(JSON.parse(msg.tool_calls[0].function.arguments).notes[0].pitch, "C3");
});

test("bridge: a tool call with one '}' too many (a '}' where a ']' is open) still runs as a tool call, not raw JSON (2026-10-11: a write_notes with replace)", async t => {
  const {writeFileSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-extra-");
  const bin = path.join(dir, "fake-claude");
  const broken = '{"tool_call":{"name":"act","arguments":{"do":[{"action":"write_notes","track":"triangle","notes":[{"pitch":67,"bar":2,"beat":3.3125,"dur_beats":0.125}],"replace":{"from_bar":2,"from_beat":3,"to_bar":2,"to_beat":5}}}]}}}'; // the 2026-10-11 reply: "}}}]" — one } too many
  writeFileSync(path.join(dir, "result.json"), JSON.stringify({type: "result", subtype: "success", result: broken, stop_reason: "end_turn", is_error: false, total_cost_usd: 0}) + "\n");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\ncat "${path.join(dir, "result.json")}"\n`);
  chmodSync(bin, 0o755);
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs")],
    {env: {...process.env, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const r = await (await fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": "s"},
    body: JSON.stringify({model: "claude-code", messages: [{role: "user", content: "write it"}], tools: [{type: "function", function: {name: "act", parameters: {type: "object"}}}]})})).json();
  const msg = r.choices[0].message;
  assert.ok(msg.tool_calls, "ran as a tool call: " + JSON.stringify(msg).slice(0, 200));
  assert.equal(msg.tool_calls[0].function.name, "act");
  const step = JSON.parse(msg.tool_calls[0].function.arguments).do[0];
  assert.equal(step.notes[0].beat, 3.3125);
  assert.deepEqual(step.replace, {from_bar: 2, from_beat: 3, to_bar: 2, to_beat: 5});
});

test("bridge: a sentence before the tool-call line still runs the tool, and the JSON never streams as chat text (2026-10-05: a section on chaos-temple)", async t => {
  const {writeFileSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-prose-");
  const bin = path.join(dir, "fake-claude");
  const reply = 'Adding the section now.\n{"tool_call":{"name":"add_annotation","arguments":{"kind":"section","text":"Turn","bar":14,"end_bar":16}}}';
  writeFileSync(path.join(dir, "result.json"), JSON.stringify({type: "result", subtype: "success", result: reply, is_error: false, total_cost_usd: 0}) + "\n");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\ncat "${path.join(dir, "result.json")}"\n`);
  chmodSync(bin, 0o755);
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs")],
    {env: {...process.env, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const body = JSON.stringify({model: "claude-code", stream: true, messages: [{role: "user", content: "add it"}], tools: [{type: "function", function: {name: "add_annotation", parameters: {type: "object"}}}]});
  const sse = await (await fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": "s"}, body})).text();
  const chunks = sse.split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
  const text = chunks.map(c => (c.choices[0].delta || {}).content || "").join("");
  const calls = chunks.flatMap(c => (c.choices[0].delta || {}).tool_calls || []);
  assert.ok(!text.includes("tool_call"), "the JSON did not stream as text: " + text);
  assert.equal(calls.length, 1, "one tool call: " + sse.slice(0, 400));
  assert.equal(calls[0].function.name, "add_annotation");
  assert.equal(JSON.parse(calls[0].function.arguments).text, "Turn");
});

// ---- Deploy safeguards (2026-10-02: "I'm really concerned now about
// doing work because every time there's a deployment I worry something bad
// is gonna happen" — a bad build wiped notes in his Untitled song).

test("bridge: trailing junk after the tool-call JSON (</parameter></invoke>) still runs the tool and never streams the JSON (2026-10-05, Terminal #149)", async t => {
  const {writeFileSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-prose-");
  const bin = path.join(dir, "fake-claude");
  const reply = '{"tool_call":{"name":"add_annotation","arguments":{"kind":"section","text":"Turn","bar":14,"end_bar":16}}}</parameter>\n</invoke>';
  writeFileSync(path.join(dir, "result.json"), JSON.stringify({type: "result", subtype: "success", result: reply, is_error: false, total_cost_usd: 0}) + "\n");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\ncat "${path.join(dir, "result.json")}"\n`);
  chmodSync(bin, 0o755);
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs")],
    {env: {...process.env, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const body = JSON.stringify({model: "claude-code", stream: true, messages: [{role: "user", content: "add it"}], tools: [{type: "function", function: {name: "add_annotation", parameters: {type: "object"}}}]});
  const sse = await (await fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": "s"}, body})).text();
  const chunks = sse.split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
  const text = chunks.map(c => (c.choices[0].delta || {}).content || "").join("");
  const calls = chunks.flatMap(c => (c.choices[0].delta || {}).tool_calls || []);
  assert.ok(!text.includes("tool_call"), "the JSON did not stream as text: " + text);
  assert.equal(calls.length, 1, "one tool call: " + sse.slice(0, 400));
  assert.equal(calls[0].function.name, "add_annotation");
  assert.equal(JSON.parse(calls[0].function.arguments).text, "Turn");
});

// ---- Deploy safeguards (2026-10-02: "I'm really concerned now about
// doing work because every time there's a deployment I worry something bad
// is gonna happen" — a bad build wiped notes in his Untitled song).
test("bridge: prose, then the tool-call JSON, then junk — the tool runs, the prose streams, the JSON does not (Terminal #149)", async t => {
  const {writeFileSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-prose-");
  const bin = path.join(dir, "fake-claude");
  const reply = 'Adding the section now.\n{"tool_call":{"name":"add_annotation","arguments":{"kind":"section","text":"Turn","bar":14,"end_bar":16}}}</parameter>\n</invoke>';
  writeFileSync(path.join(dir, "result.json"), JSON.stringify({type: "result", subtype: "success", result: reply, is_error: false, total_cost_usd: 0}) + "\n");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\ncat "${path.join(dir, "result.json")}"\n`);
  chmodSync(bin, 0o755);
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs")],
    {env: {...process.env, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const body = JSON.stringify({model: "claude-code", stream: true, messages: [{role: "user", content: "add it"}], tools: [{type: "function", function: {name: "add_annotation", parameters: {type: "object"}}}]});
  const sse = await (await fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": "s"}, body})).text();
  const chunks = sse.split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
  const text = chunks.map(c => (c.choices[0].delta || {}).content || "").join("");
  const calls = chunks.flatMap(c => (c.choices[0].delta || {}).tool_calls || []);
  assert.ok(!text.includes("tool_call"), "the JSON did not stream as text: " + text);
  assert.equal(calls.length, 1, "one tool call: " + sse.slice(0, 400));
  assert.equal(calls[0].function.name, "add_annotation");
  assert.equal(JSON.parse(calls[0].function.arguments).text, "Turn");
});

// ---- Deploy safeguards (2026-10-02: "I'm really concerned now about
// doing work because every time there's a deployment I worry something bad
// is gonna happen" — a bad build wiped notes in his Untitled song).

test("bridge: POST /v1/backup writes/lists/reads an off-device copy of a song's draft, skips a byte-identical write, 400s on a bad body, 404s an unknown file, 413s past the ~20MB cap", async t => {
  const jobsDir = tempDir(t, "nr-bridge-backup-");
  const port = testPort();
  const {child} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", jobsDir]);
  stopFirst(t, child);
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  const key = "albums/compositions/demo/backup-test.mid";
  const dirName = key.replace(/\//g, "__"); // same rule the bridge applies (sanitizeSongKey leaves every char of this key alone)
  const now = Date.now(), at1 = now - 9000, at2 = now - 7000;

  const r1 = await fetch(B + "/v1/backup", {method: "POST", headers: H, body: JSON.stringify({key, doc: {tracks: [1]}, notes: "bar 1: C", at: at1})});
  assert.deepEqual(await r1.json(), {ok: true, file: new Date(at1).toISOString().replace(/[:.]/g, "-") + ".json"});

  const list1 = await (await fetch(B + "/v1/backups?key=" + encodeURIComponent(key))).json();
  assert.equal(list1.backups.length, 1);
  assert.equal(list1.backups[0].at, at1);
  assert.ok(list1.backups[0].bytes > 0);

  const one = await (await fetch(B + "/v1/backups/" + encodeURIComponent(dirName) + "/" + encodeURIComponent(list1.backups[0].file))).json();
  assert.deepEqual(one, {key, at: at1, doc: {tracks: [1]}, notes: "bar 1: C"});

  // byte-identical doc (notes differ — only the doc is compared): skipped, no new file
  const r2 = await fetch(B + "/v1/backup", {method: "POST", headers: H, body: JSON.stringify({key, doc: {tracks: [1]}, notes: "a different note", at: at2})});
  assert.deepEqual(await r2.json(), {ok: true, skipped: true});
  assert.equal((await (await fetch(B + "/v1/backups?key=" + encodeURIComponent(key))).json()).backups.length, 1);

  // a changed doc writes a new one
  const r3 = await fetch(B + "/v1/backup", {method: "POST", headers: H, body: JSON.stringify({key, doc: {tracks: [1, 2]}, at: at2})});
  assert.deepEqual(await r3.json(), {ok: true, file: new Date(at2).toISOString().replace(/[:.]/g, "-") + ".json"});
  assert.equal((await (await fetch(B + "/v1/backups?key=" + encodeURIComponent(key))).json()).backups.length, 2);

  // bad bodies
  assert.equal((await fetch(B + "/v1/backup", {method: "POST", headers: H, body: JSON.stringify({key})})).status, 400, "a backup needs doc too");
  assert.equal((await fetch(B + "/v1/backups")).status, 400, "backups need ?key=");
  assert.equal((await fetch(B + "/v1/backups/" + encodeURIComponent(dirName) + "/nope.json")).status, 404);

  // 413 past the ~20MB cap
  const huge = "x".repeat(21 * 1024 * 1024);
  const rBig = await fetch(B + "/v1/backup", {method: "POST", headers: H, body: JSON.stringify({key: "albums/compositions/demo/huge.mid", doc: {blob: huge}, at: now})});
  assert.equal(rBig.status, 413);
});

test("bridge: backup retention — newest 300 kept, but nothing younger than 7 days is ever pruned past that (2026-10-02)", async t => {
  const jobsDir = tempDir(t, "nr-bridge-retain-");
  const port = testPort();
  const {child} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", jobsDir]);
  stopFirst(t, child);
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  const key = "albums/compositions/demo/retain.mid";
  const dirName = key.replace(/\//g, "__");
  const dir = path.join(jobsDir, "state", "backups", dirName); // --jobs-dir is custom here, so STATE_DIR nests inside it
  mkdirSync(dir, {recursive: true});
  const now = Date.now(), DAY = 24 * 3600 * 1000;
  const write = (at, i) => writeFileSync(path.join(dir, new Date(at).toISOString().replace(/[:.]/g, "-") + ".json"), JSON.stringify({key, at, doc: {i}}));
  for (let i = 0; i < 4; i++) write(now - 10 * DAY + i * 1000, i);          // 4 old backups (older than 7 days — eligible for pruning)
  for (let i = 0; i < 305; i++) write(now - 6 * DAY + i * 1000, 100 + i);  // 305 recent ones (younger than 7 days — never pruned, however far past 300 they push the folder)
  assert.equal(readdirSync(dir).length, 309);
  // one more HTTP write (a changed doc, the newest of all) triggers pruneBackups — 310 total, 10 past the 300 cap
  await fetch(B + "/v1/backup", {method: "POST", headers: H, body: JSON.stringify({key, doc: {final: true}, at: now})});
  const after = readdirSync(dir);
  assert.equal(after.length, 306, "only the 4 old files were pruned — the 6 recent ones sitting in that same oldest-10 slice past the 300 cap survive");
  assert.equal((await (await fetch(B + "/v1/backups?key=" + encodeURIComponent(key))).json()).backups.length, 306);
});

test('bridge: "Not now" — POST /v1/deploy {hold:true} blocks --deploy-wait until released; GET /v1/status carries deployHold (2026-10-02)', async t => {
  const jobsDir = tempDir(t, "nr-bridge-hold-");
  const port = testPort();
  const {child} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", jobsDir]);
  stopFirst(t, child);
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  await fetch(B + "/v1/deploy", {method: "POST", headers: H, body: JSON.stringify({hold: true})});
  const st1 = await (await fetch(B + "/v1/status")).json();
  assert.equal(st1.deployHold, true);
  assert.equal(st1.deployInMs, undefined, "a hold sent with no inSec carries no countdown either");

  let waitExited = false, waitCode = null;
  const waiter = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--deploy-wait"], {stdio: ["ignore", "pipe", "pipe"]});
  waiter.on("exit", code => { waitExited = true; waitCode = code; });
  stopFirst(t, () => { if (!waitExited) waiter.kill("SIGKILL"); });
  await sleep(2500); // one 2s poll cycle has had time to run
  assert.equal(waitExited, false, "still held — --deploy-wait must not have exited");

  await fetch(B + "/v1/deploy", {method: "POST", headers: H, body: JSON.stringify({hold: false})});
  assert.equal((await (await fetch(B + "/v1/status")).json()).deployHold, undefined, "released");
  await waitFor(() => waitExited);
  assert.equal(waitExited, true, "--deploy-wait exits once released");
  assert.equal(waitCode, 0);
});

test("bridge: --deploy-wait also waits out a plain countdown with no hold, and exits immediately if the bridge is unreachable", async t => {
  const jobsDir = tempDir(t, "nr-bridge-wait-");
  const port = testPort();
  const {child} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", jobsDir]);
  stopFirst(t, child);
  const H = {"content-type": "application/json"};
  const B = "http://127.0.0.1:" + port;
  await fetch(B + "/v1/deploy", {method: "POST", headers: H, body: JSON.stringify({inSec: 3})});
  const t0 = Date.now();
  const waiter = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--deploy-wait"], {stdio: ["ignore", "pipe", "pipe"]});
  const code = await new Promise(r => waiter.on("exit", r));
  assert.equal(code, 0);
  assert.ok(Date.now() - t0 >= 2900, "waited out the ~3s countdown: " + (Date.now() - t0));

  // unreachable bridge: exits 0 on its first failed poll, never waiting a 2 s cycle. Read from what it says (its only
  // line is the unreachable one: no poll answered, no "clear to install" after a wait), not a stopwatch: a node start
  // alone can pass 2 s on a loaded runner. The generous cap only catches a hang.
  const t1 = Date.now();
  const waiter2 = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(testPort()), "--deploy-wait"], {stdio: ["ignore", "pipe", "pipe"]});
  let out2 = "", err2 = ""; waiter2.stdout.on("data", d => { out2 += d; }); waiter2.stderr.on("data", d => { err2 += d; });
  const code2 = await new Promise(r => waiter2.on("close", r));
  assert.equal(code2, 0);
  assert.equal(out2, "deploy-wait: bridge unreachable — going ahead\n", "no bridge there: goes ahead on the first poll");
  assert.equal(err2, "", "no CLI connection retry (to-do #48: the 10 s retry made an install wait on a dead bridge)");
  assert.ok(Date.now() - t1 < 15000, "no bridge there: " + (Date.now() - t1) + " ms");
  // and it tries once: a listener that drops every connection (the poll fails like an unreachable bridge's) sees one
  const net = await import("node:net");
  let conns = 0;
  const drop = net.createServer(sock => { conns++; sock.destroy(); });
  await new Promise(r => drop.listen(0, "127.0.0.1", r));
  t.after(() => drop.close());
  const waiter3 = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(drop.address().port), "--deploy-wait"], {stdio: ["ignore", "pipe", "pipe"]});
  let out3 = ""; waiter3.stdout.on("data", d => { out3 += d; });
  assert.equal(await new Promise(r => waiter3.on("close", r)), 0);
  assert.deepEqual([out3, conns], ["deploy-wait: bridge unreachable — going ahead\n", 1], "one poll, no retry");
  // --deploy-in, the install step's other half, asks once too: refused at once, exit 1, never "retrying"
  const warn = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(testPort()), "--deploy-in", "20"], {stdio: ["ignore", "pipe", "pipe"]});
  let errW = ""; warn.stderr.on("data", d => { errW += d; });
  assert.equal(await new Promise(r => warn.on("close", r)), 1);
  assert.match(errW, /^could not reach the bridge on port \d+: /, "refused once: " + errW);
  assert.doesNotMatch(errW, /not answering|retrying/, "no CLI connection retry");
});

test("bridge: a countdown names its app — --deploy-in --app guitar shows in ?app=guitar only; --deploy-wait --app guitar waits for it, --deploy-wait (chat) does not", async t => {
  const jobsDir = tempDir(t, "nr-bridge-app-");
  const port = testPort();
  const {child} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", jobsDir]);
  stopFirst(t, child);
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"}, cli = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
  const warn = spawn(process.execPath, [cli, "--port", String(port), "--deploy-in", "3", "--app", "guitar"], {stdio: ["ignore", "pipe", "pipe"]});
  assert.equal(await new Promise(r => warn.on("exit", r)), 0);
  assert.ok((await (await fetch(B + "/v1/status?app=guitar")).json()).deployInMs > 0, "the guitar app sees its countdown");
  assert.equal((await (await fetch(B + "/v1/status?app=chat")).json()).deployInMs, undefined, "Blue Moon does not");
  await fetch(B + "/v1/deploy", {method: "POST", headers: H, body: JSON.stringify({hold: true, app: "guitar"})});
  assert.equal((await (await fetch(B + "/v1/status?app=chat")).json()).deployHold, undefined, "nor its hold");
  assert.equal((await (await fetch(B + "/v1/status?app=guitar")).json()).deployHold, true);

  // The guitar's hold stands until it is lifted below, so a Blue Moon --deploy-wait that exits at all was not held by it
  // (read from the CLI, not the clock: a node start alone can take over a second on a loaded runner).
  const other = spawn(process.execPath, [cli, "--port", String(port), "--deploy-wait"], {stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, () => { try { other.kill("SIGKILL"); } catch { /* gone */ } });
  const otherCode = await Promise.race([new Promise(r => other.on("exit", r)), new Promise(r => setTimeout(r, 30000, "still waiting after 30 s").unref())]);
  assert.equal(otherCode, 0, "Blue Moon's --deploy-wait is clear: the hold is the guitar's");
  let waitExited = false;
  const waiter = spawn(process.execPath, [cli, "--port", String(port), "--deploy-wait", "--app", "guitar"], {stdio: ["ignore", "pipe", "pipe"]});
  waiter.on("exit", () => { waitExited = true; });
  stopFirst(t, () => { if (!waitExited) waiter.kill("SIGKILL"); });
  await sleep(2500);
  assert.equal(waitExited, false, "the guitar's --deploy-wait is held");
  await fetch(B + "/v1/deploy", {method: "POST", headers: H, body: JSON.stringify({hold: false, inSec: 0, app: "guitar"})});
  await waitFor(() => waitExited);
  assert.equal(waitExited, true, "released and cancelled: it goes ahead");
  assert.equal((await (await fetch(B + "/v1/status?app=guitar")).json()).deployInMs, undefined);
});

// ---- Front Desk (Fable amendments §E/§F, 2026-10-13): the shared session's queue, thread window, hand-offs, one-offs and archives

// A GET on a kept-alive connection the bridge closed meanwhile (idle 5 s: the Mac slept 12 s mid-suite, to-do #2145) is
// refused with a reset before any answer: it is asked once more on a new one, as a browser does. A bridge that is gone
// refuses that one too, and any other failure is thrown as it is.
const getAgain = async url => { try { return await fetch(url); } catch (e) { if (!["ECONNRESET", "UND_ERR_SOCKET"].includes(e.cause && e.cause.code)) throw e; return await fetch(url); } };
async function plainBridge(t, extraEnv, extraArgs) {
  const dir = tempDir(t, "nr-bridge-desk-");
  const {neverListened, ...env} = extraEnv || {}; // else: a Mac where a session has listened before (ear.seen)
  if (!neverListened) { mkdirSync(path.join(dir, "jobs", "state"), {recursive: true}); writeFileSync(path.join(dir, "jobs", "state", "ear.seen"), ""); }
  const {port, out} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), ...(extraArgs || ["--no-claude"])], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", ...env}});
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  return {dir, port, B, H, state: path.join(dir, "jobs", "state"), out,
    post: (p, o, h) => fetch(B + p, {method: "POST", headers: {...H, ...(h || {})}, body: JSON.stringify(o)}).then(r => r.json()),
    get: p => getAgain(B + p).then(r => r.json())};
}

test("front desk: with nobody reading the queue a post is a one-off (live:false), hidden from the watcher, visible in /v1/desk; /v1/desk never makes the desk live; the watcher's GET does", async t => {
  const b = await plainBridge(t);
  const a = await b.post("/v1/terminal", {app: "front-desk", src: "guitar", label: "C major · position 3", text: "[Guitar] why is this tense?"});
  assert.equal(a.live, false); assert.equal(a.oneoff, true); assert.equal(a.src, "guitar"); assert.equal(a.label, "C major · position 3");
  let d = await b.get("/v1/desk?since=0");
  assert.deepEqual(d.rows.map(r => [r.kind, r.id, r.src, r.label, r.oneoff]), [["msg", a.id, "guitar", "C major · position 3", true]]);
  assert.equal((await b.get("/v1/status?app=guitar")).deskLive, false, "reading the thread is not watching the queue");
  assert.equal((await b.get("/v1/status?app=guitar")).desk, true); assert.equal((await b.get("/v1/jobs")).desk, true);
  assert.deepEqual((await b.get("/v1/terminal?since=0&app=front-desk")).msgs, [], "the watcher never sees a one-off row");
  assert.equal((await b.get("/v1/status?app=tuner")).deskLive, true, "the watcher's GET is what makes the desk live");
  const c = await b.post("/v1/terminal", {app: "front-desk", src: "tuner", label: "Drop D", text: "[Tuner] hello"});
  assert.equal(c.live, true); assert.equal(c.oneoff, undefined);
  const w = await b.get("/v1/terminal?since=0&app=front-desk");
  assert.deepEqual(w.msgs.map(m => [m.id, m.src, m.label, m.app]), [[c.id, "tuner", "Drop D", "front-desk"]]);
  const before = (await b.get("/v1/status")).deskLive; await b.get("/v1/desk?since=0"); assert.equal((await b.get("/v1/status")).deskLive, before);
  d = await b.get("/v1/desk?since=0");
  assert.deepEqual(d.rows.map(r => r.id), [a.id, c.id]); assert.equal(d.last, d.rows[1].t);
  assert.deepEqual((await b.get("/v1/desk?since=" + d.last)).rows.map(r => r.id), [c.id], "since is a timestamp: t >= since");
});

test("front desk: a forward from the desk writes the hand-off note; --forward --app all reaches the three Workers and never the desk; each watcher gets exactly its own row", async t => {
  const b = await plainBridge(t);
  for (const app of ["chat", "guitar", "tuner", "front-desk"]) await b.get("/v1/terminal?since=0&app=" + app);
  await b.post("/v1/terminal", {text: "nr"}); await b.post("/v1/terminal", {text: "g", app: "guitar"}); await b.post("/v1/terminal", {text: "t", app: "tuner"}); await b.post("/v1/terminal", {text: "d", app: "front-desk"});
  for (const [app, want] of [["chat", "nr"], ["guitar", "g"], ["tuner", "t"], ["front-desk", "d"]]) assert.deepEqual((await b.get("/v1/terminal?since=0&app=" + app)).msgs.map(m => m.text), [want], app);
  const h = await b.post("/v1/terminal", {text: "bump the capo UI", app: "guitar", fwd: "front-desk"});
  assert.equal(h.fwd, "front-desk");
  const notes = (await b.get("/v1/desk?since=0")).rows.filter(r => r.kind === "note");
  assert.deepEqual(notes.map(n => [n.from, n.text]), [["front-desk", "→ handed to the Guitar Worker: bump the capo UI"]]);
  assert.deepEqual((await b.get("/v1/inbox?app=guitar")).notes.filter(n => !n.auto), [], "the note is the desk's, not the Guitar app's (the canned acks of the app's own messages are auto)");
  const fw = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(b.port), "--forward", "--app", "all", "--from-app", "front-desk", "roundhouse is now at abc1234 — bump your pin"], {stdio: ["ignore", "pipe", "ignore"]});
  let o = ""; fw.stdout.on("data", d => { o += d; });
  assert.equal(await new Promise(r => fw.on("exit", r)), 0);
  assert.match(o, /^forwarded to guitar, tuner, chat, piano \(#\d+, #\d+, #\d+, #\d+\)$/m);
  for (const app of ["chat", "guitar", "tuner"]) {
    const m = (await b.get("/v1/terminal?since=0&app=" + app)).msgs.filter(x => /bump your pin/.test(x.text));
    assert.equal(m.length, 1, app); assert.equal(m[0].fwd, "front-desk"); assert.equal(m[0].app, app);
  }
  assert.deepEqual((await b.get("/v1/terminal?since=0&app=front-desk")).msgs.filter(x => /bump your pin/.test(x.text)), [], "never fans out to the desk itself");
  assert.deepEqual((await b.get("/v1/terminal?since=0&app=all")).msgs, [], "no row is ever written for app 'all'");
});

test("front desk: rows trimmed past 200 go to archive/<file>-YYYY-MM.jsonl, never dropped; ids keep counting from 1", async t => {
  const b = await plainBridge(t);
  for (let i = 1; i <= 201; i++) { await b.post("/v1/terminal", {text: "m" + i}); await b.post("/v1/inbox", {text: "n" + i}); }
  const { readFileSync } = await import("node:fs");
  const month = new Date().toISOString().slice(0, 7);
  const tm = readFileSync(path.join(b.state, "archive", "terminal-" + month + ".jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  const im = readFileSync(path.join(b.state, "archive", "inbox-" + month + ".jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(tm.map(r => [r.id, r.text]), [[1, "m1"]]); assert.equal(im[0].auto, true, "m1's canned ack is note #1"); assert.equal(im[1].text, "n1", "…then the first real note");
  const live = await b.get("/v1/terminal?since=0");
  assert.equal(live.last, 201); assert.equal(live.msgs.length, 200); assert.equal(live.msgs[0].id, 2);
  assert.equal((await b.get("/v1/inbox?since=0")).notes.length, 200);
});

test("front desk: a completion carrying x-nr-desk makes the bridge itself write the one-off answer into the thread and mark the row answered", async t => {
  const {writeFileSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-oneoff-");
  const bin = path.join(dir, "fake-claude");
  writeFileSync(path.join(dir, "result.json"), JSON.stringify({type: "result", subtype: "success", result: "A quick answer from the bridge.", is_error: false, total_cost_usd: 0}) + "\n");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\ncat "${path.join(dir, "result.json")}"\n`);
  chmodSync(bin, 0o755);
  const b = await plainBridge(t, {CLAUDE_BIN: bin}, []);
  const row = await b.post("/v1/terminal", {app: "front-desk", src: "chat", label: "Terra · bar 12", text: "[Demo] hi"});
  assert.equal(row.live, false);
  const r = await b.post("/v1/chat/completions", {model: "claude-code", messages: [{role: "user", content: "hi"}]}, {"x-nr-song": "front-desk-oneoff", "x-nr-app": "front-desk", "x-nr-desk": String(row.id)});
  assert.equal(r.choices[0].message.content, "A quick answer from the bridge.");
  const d = await b.get("/v1/desk?since=0");
  const note = d.rows.find(x => x.kind === "note");
  assert.deepEqual([note.from, note.text], ["one-off", "A quick answer from the bridge."]);
  assert.equal(d.rows.find(x => x.kind === "msg").answered, note.id);
  assert.deepEqual((await b.get("/v1/inbox?app=chat")).notes, [], "the answer is the desk's note, not a Blue Moon one");
});

// ---- Performance takes (2026-10-18): an app's recorded run, PUT one file at a time.

async function takesBridge(t) {
  const jobsDir = tempDir(t, "nr-bridge-takes-");
  const port = testPort();
  const {child} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", jobsDir]);
  stopFirst(t, child);
  return {B: "http://127.0.0.1:" + port, jobsDir};
}

test("bridge: PUT /v1/takes stores under takes/<app>/<id>/ and answers path", async t => {
  const {B, jobsDir} = await takesBridge(t);
  const audio = Buffer.from("not really audio, but bytes");
  const r = await fetch(B + "/v1/takes/guitar/20261018-120000-ab12/audio.m4a", {method: "PUT", body: audio});
  assert.equal(r.status, 200);
  const {path: stored} = await r.json();
  assert.equal(stored, path.join(jobsDir, "state", "takes", "guitar", "20261018-120000-ab12", "audio.m4a"));
  assert.deepEqual(readFileSync(stored), audio);
  const j = await fetch(B + "/v1/takes/guitar/20261018-120000-ab12/take.json", {method: "PUT", body: "{\"version\":1}"});
  assert.equal(j.status, 200);
  assert.deepEqual(readdirSync(path.dirname(stored)).sort(), ["audio.m4a", "take.json"], "no .part left behind");
  const list = await (await fetch(B + "/v1/takes/guitar")).json();
  assert.deepEqual(list, {takes: [{id: "20261018-120000-ab12", files: [{name: "audio.m4a", bytes: audio.length}, {name: "take.json", bytes: 13}]}]});
  assert.deepEqual(await (await fetch(B + "/v1/takes/tuner")).json(), {takes: []});
});

test("bridge: PUT /v1/takes rejects bad app, id and name with 400", async t => {
  const {B} = await takesBridge(t);
  const put = p => fetch(B + p, {method: "PUT", body: "x"}).then(r => r.status);
  assert.equal(await put("/v1/takes/guitar/ok-1/evil.sh"), 400, "only audio.m4a, take.json and usage.json");
  assert.equal(await put("/v1/takes/guitar/ok-1/audio.m4a.part"), 400);
  // the URL parser folds %2E%2E / %2E away before the route sees them, so they never match it: anything but 200 is safe
  assert.ok([400, 404].includes(await put("/v1/takes/guitar/%2E%2E/take.json")), "..");
  assert.ok([400, 404].includes(await put("/v1/takes/%2E/ok-1/take.json")), ".");
  assert.equal(await put("/v1/takes/guitar/a%2Fb/take.json"), 400, "a slash inside the id");
  assert.equal(await put("/v1/takes/gui%20tar/ok-1/take.json"), 400, "a space");
  assert.equal(await put("/v1/takes/guitar/" + "x".repeat(81) + "/take.json"), 400, "81 chars");
  assert.deepEqual(await (await fetch(B + "/v1/takes/guitar")).json(), {takes: []}, "nothing was stored");
});

test("bridge: PUT /v1/takes answers 413 over the 300 MB cap and leaves nothing behind", async t => {
  const {B, jobsDir} = await takesBridge(t);
  const r = await fetch(B + "/v1/takes/guitar/big-1/audio.m4a", {method: "PUT", body: Buffer.alloc(301 * 1024 * 1024)});
  assert.equal(r.status, 413);
  await sleep(200);
  const dir = path.join(jobsDir, "state", "takes", "guitar", "big-1");
  assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []);
});

test("bridge: PUT usage.json replaces the stored one; a different take.json still answers 409", async t => {
  const {B, jobsDir} = await takesBridge(t);
  const put = (p, body) => fetch(B + p, {method: "PUT", body});
  assert.equal((await put("/v1/takes/guitar/_usage/usage.json", "{\"a\":1}")).status, 200);
  assert.equal((await put("/v1/takes/guitar/_usage/usage.json", "{\"a\":1,\"b\":22}")).status, 200, "the daily counts grow");
  assert.equal(readFileSync(path.join(jobsDir, "state", "takes", "guitar", "_usage", "usage.json"), "utf8"), "{\"a\":1,\"b\":22}");
  assert.deepEqual(readdirSync(path.join(jobsDir, "state", "takes", "guitar", "_usage")), ["usage.json"], "no .part left behind");
  assert.equal((await put("/v1/takes/guitar/t-1/take.json", "{}")).status, 200);
  assert.equal((await put("/v1/takes/guitar/t-1/take.json", "{\"x\":1}")).status, 409, "takes stay immutable");
});

test("bridge: GET /v1/takes/<app> skips a take folder with no files (a PUT that broke off)", async t => {
  const {B, jobsDir} = await takesBridge(t);
  mkdirSync(path.join(jobsDir, "state", "takes", "guitar", "empty-1"), {recursive: true});
  assert.deepEqual(await (await fetch(B + "/v1/takes/guitar")).json(), {takes: []});
  await fetch(B + "/v1/takes/guitar/full-1/take.json", {method: "PUT", body: "{}"});
  assert.deepEqual((await (await fetch(B + "/v1/takes/guitar")).json()).takes.map(x => x.id), ["full-1"]);
});

test("bridge: PUT /v1/takes same file twice is skipped; a different size is 409 and the first stays", async t => {
  const {B} = await takesBridge(t);
  const u = B + "/v1/takes/guitar/dup-1/take.json";
  const first = await (await fetch(u, {method: "PUT", body: "{\"a\":1}"})).json();
  const again = await fetch(u, {method: "PUT", body: "{\"a\":1}"});
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), {path: first.path, skipped: true});
  const clash = await fetch(u, {method: "PUT", body: "{\"a\":12345}"});
  assert.equal(clash.status, 409);
  assert.equal(readFileSync(first.path, "utf8"), "{\"a\":1}");
  assert.deepEqual(readdirSync(path.dirname(first.path)), ["take.json"]);
});

// ---- One AI, Phase 1 (#644): the instant reply, read-only children, the watcher's multi-app long-poll

async function oneAiBridge(t, extraArgs, env) { // a bridge whose claude is a stand-in that logs argv + env (args.log) and the prompt (prompt.log)
  const {writeFileSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-oneai-");
  const argsLog = path.join(dir, "args.log"), promptLog = path.join(dir, "prompt.log"), bin = path.join(dir, "fake-claude");
  writeFileSync(bin, `#!/bin/sh
[ "$1" = "--version" ] && exit 0
printf '%s | NO_AUTO_MEMORY=%s NR_BRIDGE_CHILD=%s\\n' "$(printf '%s' "$*" | tr '\\n' ' ')" "$CLAUDE_CODE_DISABLE_AUTO_MEMORY" "$NR_BRIDGE_CHILD" >> "${argsLog}"
{ cat; printf '\\n-----END-----\\n'; } >> "${promptLog}"
case "$*" in
  *"/compact"*) echo '{"type":"system","subtype":"compact_boundary","compact_metadata":{"pre_tokens":9000,"post_tokens":900}}'; echo '{"type":"result","subtype":"success","result":"","is_error":false,"total_cost_usd":0.01}' ;;
  *) if [ -f "${dir}/gate" ]; then i=0; while [ -d "${dir}" ] && [ ! -f "${dir}/go" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done; fi
     [ -f "${dir}/sleep" ] && sleep "$(cat "${dir}/sleep")"
     echo '{"type":"assistant","message":{"content":[{"type":"text","text":"x"}],"usage":{"input_tokens":500,"output_tokens":5,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}'; echo '{"type":"result","subtype":"success","result":"'"$([ -f "${dir}/reply" ] && cat "${dir}/reply" || echo 'the quick answer')"'","is_error":false,"total_cost_usd":0.001}'
     [ -f "${dir}/after" ] && sleep "$(cat "${dir}/after")"
     if [ -f "${dir}/hold" ]; then i=0; while [ -d "${dir}" ] && [ ! -f "${dir}/go" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done; touch "${dir}/exited" 2>/dev/null; fi ;;
esac
`);
  chmodSync(bin, 0o755);
  const b = await plainBridge(t, {CLAUDE_BIN: bin, ...(env || {})}, extraArgs || []);
  const lines = () => existsSync(argsLog) ? readFileSync(argsLog, "utf8").trim().split("\n").filter(Boolean) : [];
  const prompts = () => existsSync(promptLog) ? readFileSync(promptLog, "utf8").split("\n-----END-----\n").filter(x => x.trim()) : [];
  return {...b, dir, lines, prompts, fake: (k, v) => writeFileSync(path.join(dir, k), v)};
}
// a generous cap: a wait ends as soon as the condition holds, so only a loaded runner ever uses it
const waitFor = async (fn, ms = 20000) => { for (let i = 0; i < ms / 50; i++) { const v = await fn(); if (v) return v; await sleep(50); } return await fn(); };
const READ_ONLY = /--tools Read Glob Grep WebFetch WebSearch\b/;

test("one AI: every claude spawn is read-only with NR_BRIDGE_CHILD=1 — chat turns (even with --claude full), the manual compact and the warm auto-compact", async t => {
  const b = await oneAiBridge(t, ["--claude", "full", "--compact-at", "1"]);
  const ask = (song, h) => fetch(b.B + "/v1/chat/completions", {method: "POST", headers: {...b.H, "x-nr-song": song, ...(h || {})}, body: JSON.stringify({model: "claude-code", messages: [{role: "user", content: "hi"}]})}).then(r => r.json());
  await ask("song-a");
  const man = await b.post("/v1/sessions/song-a/compact", {});
  assert.equal(man.ok, true);
  assert.ok(b.lines().length >= 2);
  await waitFor(() => b.lines().filter(l => /\/compact/.test(l)).length >= 2); // the manual one, then the warm one the first turn (500 ctx tokens > --compact-at 1) fired
  const all = b.lines();
  assert.ok(all.filter(l => /\/compact/.test(l)).length >= 2, "manual + warm auto-compact both ran: " + all.join(" // "));
  for (const l of all) {
    assert.match(l, /--tools Read[ ,]Glob[ ,]Grep[ ,]WebFetch[ ,]WebSearch\b/, "read-only tools on EVERY spawn: " + l.slice(0, 200));
    assert.match(l, /NR_BRIDGE_CHILD=1$/);
    if (/\/compact/.test(l)) { assert.match(l, / \/compact /, "the positional survives: " + l.slice(0, 200)); assert.doesNotMatch(l, /--tools [\w,]+ \/compact/, "--tools is variadic: a bare /compact right after it is read as a tool name and the prompt is empty: " + l.slice(0, 200)); }
  }
  assert.ok(!all.some(l => /Full test mode/.test(l)) && all.some(l => /Read-only test mode/.test(l)), "the prompt matches the tools: sys.read even under --claude full");
});

test("lean chat (an add-on's chatKind): a NEW one gets no Worker-note backlog, runs --safe-mode without auto-memory and with the add-on's sys; other chats are unchanged", async t => {
  const b = await oneAiBridge(t, ["--compact-at", "0"], {BRIDGE_ADDONS_DIRS: CHAT_ADDONS});
  const ask = song => fetch(b.B + "/v1/chat/completions", {method: "POST", headers: {...b.H, "x-nr-song": song}, body: JSON.stringify({model: "claude-code", messages: [{role: "user", content: "hi"}]})}).then(r => r.json());
  await b.post("/v1/inbox", {text: "old worker backlog note", from: "terminal"});
  const SONG = "docs/test/scratch.doc";
  await ask(SONG);
  await ask("general");
  assert.doesNotMatch(b.prompts()[0], /NOTES FROM THE TERMINAL|old worker backlog/, "a new lean chat starts at the newest note");
  assert.match(b.prompts()[1], /old worker backlog note/, "another chat still gets the notes it has not seen");
  await b.post("/v1/inbox", {text: "a later note", from: "terminal"});
  await ask(SONG);
  assert.match(b.prompts()[2], /a later note/, "notes after the lean chat started still reach it");
  assert.doesNotMatch(b.prompts()[2], /old worker backlog/);
  await ask("draft:untitled");
  await ask(SONG.replace(/\.doc$/, ".doc_normal")); // "#normal" after sanitizeSongKey
  await b.post("/v1/sessions/" + encodeURIComponent(SONG) + "/compact", {});
  const [song1, general, song2, draft, normal, compact] = b.lines();
  for (const l of [song1, song2, draft, normal, compact]) {
    assert.match(l, /--safe-mode --settings \{"autoMemoryEnabled":false\}/, "lean chat spawn: " + l.slice(0, 160));
    assert.match(l, /NO_AUTO_MEMORY=1 NR_BRIDGE_CHILD=1$/);
    assert.match(l, /--tools Read[ ,]Glob[ ,]Grep[ ,]WebFetch[ ,]WebSearch\b/, "still read-only");
  }
  for (const l of [song1, song2, draft, normal]) { assert.match(l, /Doc chat test mode/); assert.doesNotMatch(l, /Read-only test mode/); }
  assert.match(compact, / \/compact /, "the positional survives the extra flags");
  assert.doesNotMatch(general, /--safe-mode|autoMemoryEnabled/); assert.match(general, /NO_AUTO_MEMORY= NR_BRIDGE_CHILD=1$/); assert.match(general, /Read-only test mode/);
});

test("one AI: on a Mac where no session ever listened Claude's answer comes plain, with nothing about a Claude that isn't running, now or a minute later (to-do #4066)", async t => {
  const b = await oneAiBridge(t, [], {neverListened: true, BRIDGE_EAR_SWEEP_MS: "50", BRIDGE_OWED_NEW_MS: "50"});
  await b.post("/v1/terminal", {text: "why is bar 3 tense?", app: "guitar"});
  const inbox = () => b.get("/v1/inbox?app=guitar").then(j => j.notes);
  const quick = await waitFor(async () => (await inbox()).find(n => n.quick));
  assert.equal(quick.text, "the quick answer");
  await new Promise(r => setTimeout(r, 400));
  assert.deepEqual((await inbox()).filter(n => !n.routine).map(n => n.text), ["the quick answer"]);
  assert.equal((await b.get("/v1/status?app=guitar")).aiSeenAt, null);
  await b.post("/v1/terminal", {text: "why is bar 4 tense?", app: "chat"}, {"x-nr-app": "guitar"}); // another app, in Roundhouse's own conversation
  const chat = await waitFor(async () => (await b.get("/v1/inbox?app=chat")).notes.find(n => n.quick));
  assert.equal(chat.text, "the quick answer");
  await b.get("/v1/terminal?app=chat,guitar&since=0&ear=1");
  assert.ok(existsSync(path.join(b.state, "ear.seen")), "a session listened: from now on its absence is said");
});

test("one AI: a POST with no poll answers live:false, writes the offline ack to the row's app, starts ONE read-only quick job, and the row stays in the queue with quick:true", async t => {
  const b = await oneAiBridge(t);
  const a = await b.post("/v1/terminal", {text: "why is bar 3 tense?", app: "guitar"});
  assert.equal(a.live, false);
  assert.match(a.ack, /^Claude isn't running on the Mac \(not seen since the bridge started\)\. #1 is saved and Claude will get it when it starts\. A quick read-only answer is coming\.$/);
  const inbox = () => b.get("/v1/inbox?app=guitar").then(j => j.notes);
  const first = (await inbox())[0];
  assert.deepEqual([first.text, first.from, first.auto], [a.ack, "terminal", true], "the ack is in the row's own app, from terminal, auto");
  const quick = await waitFor(async () => (await inbox()).find(n => n.quick));
  assert.deepEqual([quick.text, quick.from, quick.auto], ["Quick answer, read-only (Claude isn't running on the Mac): the quick answer", "terminal", true]);
  assert.deepEqual((await b.get("/v1/inbox?app=chat")).notes, []); assert.deepEqual((await b.get("/v1/inbox?app=front-desk")).notes, []);
  const spawned = b.lines();
  assert.equal(spawned.length, 1, "one job: " + spawned.join(" // "));
  assert.match(spawned[0], READ_ONLY); assert.match(spawned[0], /--session-id/);
  assert.match(b.prompts()[0], /why is bar 3 tense\?/);
  const row = (await b.get("/v1/terminal?since=0&app=guitar")).msgs[0];
  assert.equal(row.quick, true); assert.equal(row.text, "why is bar 3 tense?");
  assert.equal((await b.get("/v1/terminal?since=0&app=guitar")).msgs.length, 1, "the AI still gets the row when it starts");
  // a later AI turn on the same app does not feed the bridge's own canned words to a model
  await b.post("/v1/inbox", {text: "REAL NOTE from the terminal", app: "guitar", from: "terminal"});
  await fetch(b.B + "/v1/chat/completions", {method: "POST", headers: {...b.H, "x-nr-song": "song-x", "x-nr-app": "guitar"}, body: JSON.stringify({model: "claude-code", messages: [{role: "user", content: "next"}]})});
  const last = b.prompts().slice(-1)[0];
  assert.match(last, /REAL NOTE from the terminal/);
  assert.ok(!/isn't running|Quick answer|Claude has #1|Got it \(#/.test(last), "auto notes never reach a model: " + last);
});

test("one AI: a POST with a recent poll answers live:true with the live ack and starts no job; the GET that returns the row adds no second note (#686)", async t => {
  const b = await plainBridge(t); // no claude: the live path without the helper
  await b.get("/v1/terminal?since=0&app=chat,guitar,tuner,front-desk");
  const a = await b.post("/v1/terminal", {text: "hello", app: "guitar"});
  assert.equal(a.live, true); assert.equal(a.ack, "Got it (#1).");
  assert.deepEqual((await b.get("/v1/inbox?app=guitar")).notes.map(n => [n.text, n.from, n.auto]), [["Got it (#1).", "terminal", true]]);

  assert.equal((await b.get("/v1/terminal?since=0&app=guitar")).msgs.length, 1);
  await b.get("/v1/terminal?since=0&app=guitar"); await b.get("/v1/terminal?since=0&app=chat,guitar");
  assert.deepEqual((await b.get("/v1/inbox?app=guitar")).notes.map(n => n.text), ["Got it (#1)."], "a live ack is the only note (#686)");
  // hand-offs and broadcasts are not an app's message: no canned reply
  await b.post("/v1/terminal", {text: "from the AI", app: "tuner", fwd: "chat"});
  await b.post("/v1/terminal", {text: "all of you", app: "all", fwd: "front-desk"});
  assert.deepEqual((await b.get("/v1/inbox?app=tuner")).notes, []);
});

test("one AI: with the quick answer impossible (--no-claude) the offline ack does not promise one", async t => {
  const b = await plainBridge(t);
  const a = await b.post("/v1/terminal", {text: "anyone?", app: "tuner"});
  assert.equal(a.live, false); assert.doesNotMatch(a.ack, /quick/); assert.match(a.ack, /#1 is saved and Claude will get it when it starts\.$/);
  const a2 = await (async () => { await b.get("/v1/terminal?since=0&app=tuner"); return b.post("/v1/terminal", {text: "again", app: "tuner"}); })();
  assert.equal(a2.live, true);
  const a3 = await b.post("/v1/terminal", {text: "desk", app: "front-desk"}); // the web's Front Desk keeps its own one-off path: no canned note in its thread
  assert.equal(a3.ack, undefined); assert.deepEqual((await b.get("/v1/desk?since=0")).rows.filter(r => r.kind === "note"), []);
});

// The park is 25 s and "woken" means under 20 s, so a wake is told from a timeout with 5 s to spare on a loaded Mac; the
// lower bounds (it did wait the second it was asked to) cannot be hurt by load.
test("one AI: long-poll returns on a new row, not at its 25 s wait, and is empty at the timeout (wait=1)", async t => {
  const b = await plainBridge(t);
  const t0 = Date.now();
  const parked = fetch(b.B + "/v1/terminal?since=0&app=chat,guitar&wait=25").then(r => r.json());
  await sleep(300);
  await b.post("/v1/terminal", {text: "wake up", app: "guitar"});
  const got = await parked;
  assert.ok(Date.now() - t0 < 20000, "woken by the row, not the 25 s wait: answered " + (Date.now() - t0) + " ms after the GET");
  assert.deepEqual(got.msgs.map(m => [m.id, m.app, m.text]), [[1, "guitar", "wake up"]]);
  const t1 = Date.now();
  const empty = await b.get("/v1/terminal?since=" + got.last + "&app=chat,guitar&wait=1");
  assert.deepEqual(empty.msgs, []); assert.equal(empty.last, got.last);
  assert.ok(Date.now() - t1 >= 900 && Date.now() - t1 < 20000, "empty at the 1 s timeout after " + (Date.now() - t1) + " ms");
  // a row for an app the poll is not watching does not wake it
  const t2 = Date.now();
  const other = fetch(b.B + "/v1/terminal?since=" + got.last + "&app=tuner&wait=1").then(r => r.json());
  await sleep(200); await b.post("/v1/terminal", {text: "not yours", app: "guitar"});
  assert.deepEqual((await other).msgs, []); assert.ok(Date.now() - t2 >= 900);
});

test("one AI: one multi-app GET makes terminalLive true for every listed app; ?app=a,b is split, never mangled into 'a_b'", async t => {
  const b = await plainBridge(t);
  await b.post("/v1/terminal", {text: "nr"}); await b.post("/v1/terminal", {text: "g", app: "guitar"});
  const r = await b.get("/v1/terminal?since=0&app=chat,guitar,tuner,front-desk");
  assert.deepEqual(r.msgs.map(m => [m.text, m.app]), [["nr", "chat"], ["g", "guitar"]]);
  for (const app of ["chat", "guitar", "tuner", "front-desk"]) assert.equal((await b.get("/v1/status?app=" + app)).terminalLive, true, app);
  assert.equal((await b.get("/v1/status?app=chat_guitar")).terminalLive, false, "no app named after the comma list");
  assert.equal((await b.get("/v1/status?app=other")).terminalLive, false);
  assert.equal((await b.get("/v1/status")).aiState, "offline", "a plain GET is not the AI's ear (#1753): a health check must not look like listening");
  await b.get("/v1/terminal?since=0&app=chat,guitar&ear=1");
  const s = await b.get("/v1/status"); assert.equal(s.aiLive, true); assert.ok(s.aiSeenAt > 0);
});

test("one AI: --done 12 lands on row 12's own app and marks it done; --status --msg takes the app from the row", async t => {
  const b = await plainBridge(t);
  await b.post("/v1/terminal", {text: "one", app: "tuner"}); const g = await b.post("/v1/terminal", {text: "two", app: "guitar"});
  const cli = (...args) => new Promise(res => { const c = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(b.port), ...args], {stdio: ["ignore", "pipe", "pipe"]}); let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; }); c.on("exit", code => res({code, o})); });
  const d = await cli("--done", String(g.id), "answered in guitar");
  assert.equal(d.code, 0, d.o); assert.match(d.o, /#2 done, note #\d+ delivered to guitar/);
  const gi = (await b.get("/v1/inbox?app=guitar")).notes.find(n => n.text === "answered in guitar");
  assert.deepEqual([gi.from, gi.app], ["terminal", "guitar"]);
  assert.ok(!(await b.get("/v1/inbox?app=tuner")).notes.some(n => n.text === "answered in guitar"), "not the default app, not the tuner");
  assert.ok((await b.get("/v1/terminal?since=0&app=guitar")).msgs[0].done > 0);
  assert.equal((await cli("--done", "99", "x")).code, 1, "an unknown row is an error, not a silent note");
  const st = await cli("--status", "building the capo UI", "--msg", String(g.id), "--app", "chat");
  assert.equal(st.code, 0, st.o);
  assert.equal((await b.get("/v1/status?app=guitar")).now.text, "building the capo UI"); assert.equal((await b.get("/v1/status")).now, null, "--app is overridden by the row");
  assert.equal((await cli("--status", "x", "--msg", "99")).code, 1);
});

test("one AI: POST /v1/ai-session — a second session gets 409 while the first polled in the last 90 s; takeover, the same session and a quiet bridge are accepted", async t => {
  const b = await plainBridge(t);
  const reg = (session, takeover, terminal) => fetch(b.B + "/v1/ai-session", {method: "POST", headers: b.H, body: JSON.stringify({session, takeover, terminal})});
  assert.equal((await reg("sess-A")).status, 200);
  assert.equal((await reg("sess-B")).status, 200, "nobody has polled yet: nothing to protect");
  await b.get("/v1/terminal?since=0&app=guitar&ear=1");
  const r = await reg("sess-A"); assert.equal(r.status, 409); assert.match((await r.json()).error.message, /another AI session is live/);
  assert.equal((await reg("sess-B")).status, 200, "the registered session may re-register");
  assert.equal((await reg("sess-A", true)).status, 200, "takeover");
  assert.equal((await reg("")).status, 400);
  // the same terminal tab (a /clear gives a new id) may re-register over its own live watcher; another tab may not
  assert.equal((await reg("sess-A", false, "tab-1")).status, 200, "the live session learns its tab");
  assert.equal((await reg("sess-C", false, "tab-2")).status, 409, "another tab");
  assert.equal((await reg("sess-C", false, "tab-1")).status, 200, "the same tab, new id");
  assert.equal((await b.get("/v1/ai-session")).session, "sess-C");
  assert.equal((await reg("", false, "tab-1")).status, 200, "the watcher's check from the AI's tab registers nothing");
  assert.equal((await reg("", false, "tab-2")).status, 409, "the watcher's check from another tab is refused");
  assert.equal((await b.get("/v1/ai-session")).session, "sess-C");
});

test("one AI: a GRANT row passes through GET /v1/terminal untouched and draws no 'Claude has' note", async t => {
  const jobsDir = tempDir(t, "nr-bridge-grant-");
  mkdirSync(path.join(jobsDir, "state"), {recursive: true});
  writeFileSync(path.join(jobsDir, "state", "terminal.json"), JSON.stringify({last: 7, msgs: [{id: 7, t: Date.now(), app: "guitar", kind: "grant", text: "the user allowed on the iPad: git push. Retry it exactly as before.", shot: null}]}));
  const port = testPort();
  const {child} = await startBridge(["--no-claude", "--port", String(port), "--jobs-dir", jobsDir]);
  stopFirst(t, child);
  const B = "http://127.0.0.1:" + port;
  const r = await (await fetch(B + "/v1/terminal?since=0&app=guitar")).json();
  assert.deepEqual(r.msgs.map(m => [m.id, m.kind, m.app]), [[7, "grant", "guitar"]]);
  assert.deepEqual((await (await fetch(B + "/v1/inbox?app=guitar")).json()).notes, []);
});

// ---- #681: a plain question while the AI is live is judged (and answered) by the read-only helper

test("one AI: a question while live is answered by the helper — note in the app, row done and hidden from the AI, an ANSWERED FYI row instead", async t => {
  const b = await oneAiBridge(t);
  b.fake("reply", "ANSWER: It lives in bridge/server.mjs.");
  await b.get("/v1/terminal?since=0&app=guitar");
  const a = await b.post("/v1/terminal", {text: "where is the router?", app: "guitar"});
  assert.equal(a.live, true); assert.equal(a.ack, "Got it (#1).", "the canned ack still goes out first");
  const note = await waitFor(async () => (await b.get("/v1/inbox?app=guitar")).notes.find(n => n.quick));
  assert.deepEqual([note.text, note.from, note.auto], ["Quick answer: It lives in bridge/server.mjs.", "terminal", true]);
  assert.deepEqual(note.replyTo, {kind: "msg", id: a.id, who: "You", snippet: "where is the router?"}, "the quick answer quotes his row (#1779)");
  assert.match(b.lines()[0], /--tools Read Glob Grep --add-dir/); assert.doesNotMatch(b.lines()[0], /WebFetch|WebSearch|--resume/); assert.match(b.lines()[0], /--model sonnet/); assert.match(b.lines()[0], /NR_BRIDGE_CHILD=1$/);
  assert.match(b.prompts()[0], /Message:\nwhere is the router\?/);
  assert.match(b.lines()[0], /ROUTE TEST RULE: never volunteer/, "the helper's system prompt carries the profile's sys.route rule");
  const done = await fetch(b.B + "/v1/terminal/done", {method: "POST", headers: b.H, body: JSON.stringify({id: 1, text: "again"})});
  assert.equal(done.status, 409, "a helper-answered row takes no --done");
  const msgs = (await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=guitar"); return r.msgs.length ? r : null; })).msgs;
  assert.deepEqual(msgs.map(m => [m.id, m.kind || null]), [[2, "fyi"]], "the question itself is not forwarded");
  assert.equal(msgs[0].text, "ANSWERED #1 [guitar] by helper: where is the router? \u2192 It lives in bridge/server.mjs.");
  assert.equal(b.lines().length, 1);
  assert.deepEqual((await b.get("/v1/inbox?app=chat")).notes, []);
});

test("one AI: a NEEDS_AI verdict forwards the row to the AI untouched, with no answer note", async t => {
  const b = await oneAiBridge(t);
  b.fake("reply", "NEEDS_AI");
  await b.get("/v1/terminal?since=0&app=guitar");
  await b.post("/v1/terminal", {text: "fix bar 3 and tell me why", app: "guitar"});
  const msgs = (await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=guitar"); return r.msgs.length ? r : null; })).msgs;
  assert.deepEqual(msgs.map(m => [m.id, m.text, m.kind || null, m.answered || null]), [[1, "fix bar 3 and tell me why", null, null]]);
  await sleep(300);
  assert.ok(!(await b.get("/v1/inbox?app=guitar")).notes.some(n => n.quick), "no answer note");
});

test("with no add-on that claims a key, no chat is lean: the same key runs as every chat (the notes it has not seen, no --safe-mode, sys.read)", async t => {
  const b = await oneAiBridge(t, ["--compact-at", "0"]);
  await b.post("/v1/inbox", {text: "old worker backlog note", from: "terminal"});
  await fetch(b.B + "/v1/chat/completions", {method: "POST", headers: {...b.H, "x-nr-song": "docs/test/scratch.doc"}, body: JSON.stringify({model: "claude-code", messages: [{role: "user", content: "hi"}]})}).then(r => r.json());
  await b.post("/v1/sessions/" + encodeURIComponent("docs/test/scratch.doc") + "/compact", {});
  assert.match(b.prompts()[0], /old worker backlog note/);
  const [turn, compact] = b.lines();
  for (const l of [turn, compact]) { assert.doesNotMatch(l, /--safe-mode|autoMemoryEnabled/, l.slice(0, 160)); assert.match(l, /NO_AUTO_MEMORY= NR_BRIDGE_CHILD=1$/); }
  assert.match(turn, /Read-only test mode/);
});

// ---- the hand-off (the tests' chat add-on, tests/fixtures/addons-chat/doc-chat): a message that writes the open doc goes to that doc's own chat: the add-on's route, or the helper's CHAT verdict

const WEB_ROW = "<context>\nopen doc: Fight 1 (docs/a/fight-1.doc, Published) — bar 3 of 40\nNew since your last message:\n- x\n</context>\n\nNext harmony for two bars is A minor, then C for two bars";
const NATIVE_ROW = "<context>\nopen doc: \"Battle (Boss)\" (album: FF4), 0:12 of 2:00, stopped, speed 100%\nmeter: 4/4\n</context>\n\n[Native] put a C in bar 4";

test("chat hand-off: targetOf reads the web's open-doc line (title + path), a native quoted title, a doc path line, and the [App] tag", () => {
  assert.deepEqual(targetOf(WEB_ROW, DOC_CFG), {target: "docs/a/fight-1.doc", title: "Fight 1", tag: null, text: "Next harmony for two bars is A minor, then C for two bars"});
  assert.deepEqual(targetOf(NATIVE_ROW, DOC_CFG), {target: "Battle (Boss)", title: "Battle (Boss)", tag: "Native", text: "put a C in bar 4"});
  assert.deepEqual(targetOf(NATIVE_ROW.replace("meter: 4/4", "doc path: docs/b/boss.doc"), DOC_CFG), {target: "docs/b/boss.doc", title: "Battle (Boss)", tag: "Native", text: "put a C in bar 4"});
  assert.deepEqual(targetOf("<context>\nopen doc: Battle (Boss) (docs/x/boss.doc, Local) — bar 1\n</context>\n\nhi", DOC_CFG), {target: "docs/x/boss.doc", title: "Battle (Boss)", tag: null, text: "hi"}, "a title with its own parentheses");
  assert.deepEqual(targetOf("no block at all", DOC_CFG), {target: null, title: null, tag: null, text: "no block at all"});
  assert.deepEqual(targetOf("<context>\nnothing open\n</context>\n\nwords", DOC_CFG), {target: null, title: null, tag: null, text: "words"});
});

test("chat hand-off: the add-on's route marks the row done and writes the short note + the kind:chat note (song, title, text, row) to the row's own app; target overrides; a second call is 409; no target is 400", async t => {
  const b = await plainBridge(t, {BRIDGE_ADDONS_DIRS: CHAT_ADDONS});
  const hand = body => fetch(b.B + "/v1/doc-chat", {method: "POST", headers: b.H, body: JSON.stringify(body)}).then(async r => ({status: r.status, j: await r.json()}));
  await b.post("/v1/terminal", {text: "unrelated", app: "guitar"});
  const row = await b.post("/v1/terminal", {text: WEB_ROW, app: "chat"});
  const r = await hand({id: row.id});
  assert.equal(r.status, 200, JSON.stringify(r.j));
  const notes = (await b.get("/v1/inbox?app=chat")).notes.filter(n => !n.auto);
  assert.deepEqual(r.j, {id: 2, app: "chat", target: "docs/a/fight-1.doc", title: "Fight 1", note: notes[0].id, chat: notes[1].id});
  assert.deepEqual(notes.map(n => [n.from, n.text, n.kind || null]), [["terminal", "→ sent to the chat for Fight 1", null], ["terminal", "Next harmony for two bars is A minor, then C for two bars", "chat"]]);
  assert.deepEqual([notes[1].song, notes[1].songTitle, notes[1].tag, notes[1].row], ["docs/a/fight-1.doc", "Fight 1", undefined, row.id]);
  const stored = (await b.get("/v1/terminal?since=0&app=chat")).msgs[0];
  assert.ok(stored.done > 0 && stored.readAt > 0, "done and read"); assert.equal(stored.answered, notes[0].id); assert.equal(stored.chat, notes[1].id);
  assert.ok(!stored.helper, "the AI's own hand-off stays visible to the watcher");
  assert.deepEqual((await b.get("/v1/inbox?app=guitar")).notes.filter(n => !n.auto), [], "nothing lands in another app");
  const again = await hand({id: row.id});
  assert.equal(again.status, 409); assert.match(again.j.error.message, /already sent to the doc chat/);
  // target overrides the context, text is the note, a native [App] tag travels as `tag`
  const nat = await b.post("/v1/terminal", {text: NATIVE_ROW, app: "chat"});
  const r2 = await hand({id: nat.id, target: "docs/b/boss.doc", text: "running it in the Boss chat"});
  assert.equal(r2.status, 200, JSON.stringify(r2.j));
  const n2 = (await b.get("/v1/inbox?app=chat")).notes.filter(n => !n.auto).slice(-2);
  assert.deepEqual(n2.map(n => [n.text, n.kind || null, n.song || null, n.songTitle || null, n.tag || null]), [["running it in the Boss chat", null, null, null, null], ["put a C in bar 4", "chat", "docs/b/boss.doc", "boss", "Native"]]);
  // no open doc and no target: nothing is written
  const bare = await b.post("/v1/terminal", {text: "no context here", app: "chat"});
  const r3 = await hand({id: bare.id});
  assert.equal(r3.status, 400); assert.match(r3.j.error.message, /names no open doc/);
  assert.equal((await b.get("/v1/terminal?since=0&app=chat")).msgs.find(m => m.id === bare.id).done, undefined);
  assert.equal((await hand({id: 99})).status, 404, "an unknown row is an error");
  assert.equal((await fetch(b.B + "/v1/terminal/done", {method: "POST", headers: b.H, body: JSON.stringify({id: row.id, text: "late"})})).status, 200, "a done after a hand-off is still allowed (the AI may add words)");
});

test("with no chat add-on the bridge has no hand-off: its route is not found, the old /v1/terminal/chat is gone, and the helper is never offered another verdict (a CHAT reply releases the row)", async t => {
  const b = await oneAiBridge(t);
  b.fake("reply", "CHAT");
  await b.get("/v1/terminal?since=0&app=tuner");
  await b.post("/v1/terminal", {text: WEB_ROW, app: "tuner"});
  const rel = await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=tuner"); return r.msgs.length ? r : null; });
  assert.deepEqual(rel.msgs.map(m => [m.id, m.kind || null, m.done || null]), [[1, null, null]]);
  assert.doesNotMatch(b.lines()[0], /exactly CHAT|One more verdict/);
  assert.deepEqual((await b.get("/v1/inbox?app=tuner")).notes.filter(n => n.kind === "chat"), []);
  for (const p of ["/v1/doc-chat", "/v1/terminal/chat"]) assert.equal((await fetch(b.B + p, {method: "POST", headers: b.H, body: JSON.stringify({id: 1})})).status, 404, p);
});

test("chat hand-off: the helper's CHAT verdict does the same by itself — chat note in the app, row hidden from the AI, a FORWARDED FYI row; without a doc in the context the row goes to the AI", async t => {
  const b = await oneAiBridge(t, undefined, {BRIDGE_ADDONS_DIRS: CHAT_ADDONS});
  b.fake("reply", "CHAT");
  await b.get("/v1/terminal?since=0&app=tuner");
  const a = await b.post("/v1/terminal", {text: WEB_ROW, app: "tuner"});
  assert.equal(a.ack, "Got it (#1).");
  const chat = await waitFor(async () => (await b.get("/v1/inbox?app=tuner")).notes.find(n => n.kind === "chat"));
  assert.deepEqual([chat.text, chat.song, chat.songTitle, chat.row], ["Next harmony for two bars is A minor, then C for two bars", "docs/a/fight-1.doc", "Fight 1", 1]);
  const notes = (await b.get("/v1/inbox?app=tuner")).notes.filter(n => !n.auto);
  assert.deepEqual(notes.map(n => n.text), ["→ sent to the chat for Fight 1", chat.text]);
  const msgs = (await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=tuner"); return r.msgs.length ? r : null; })).msgs;
  assert.deepEqual(msgs.map(m => [m.id, m.kind || null]), [[2, "fyi"]], "the message itself is not forwarded to the AI");
  assert.equal(msgs[0].text, "FORWARDED #1 [tuner] to the doc chat for Fight 1: Next harmony for two bars is A minor, then C for two bars");
  assert.equal((await fetch(b.B + "/v1/terminal/done", {method: "POST", headers: b.H, body: JSON.stringify({id: 1, text: "again"})})).status, 409, "a helper hand-off takes no --done");
  assert.equal((await fetch(b.B + "/v1/doc-chat", {method: "POST", headers: b.H, body: JSON.stringify({id: 1})})).status, 409, "nor a second hand-off");
  assert.match(b.lines()[0], /exactly CHAT/, "the router is told about the verdict");
  // CHAT for a row whose context names no doc: released to the AI untouched
  await b.post("/v1/terminal", {text: "<context>\nnothing open\n</context>\n\nmake bar 3 louder", app: "tuner"});
  const rel = await waitFor(async () => { const r = await b.get("/v1/terminal?since=2&app=tuner"); return r.msgs.length ? r : null; });
  assert.deepEqual(rel.msgs.map(m => [m.id, m.text, m.kind || null]), [[3, "<context>\nnothing open\n</context>\n\nmake bar 3 louder", null]]);
  assert.equal((await b.get("/v1/inbox?app=tuner")).notes.filter(n => n.kind === "chat").length, 1, "no second chat note");
  assert.doesNotMatch(b.lines()[1], /exactly CHAT/, "a row that names no doc is never offered the verdict");
});

test("chat hand-off is conservative: an app without doc chats is never offered CHAT (a CHAT reply releases the row), CHAT with words after it releases the row, and the sender's device rides on the chat note", async t => {
  const b = await oneAiBridge(t, undefined, {BRIDGE_ADDONS_DIRS: CHAT_ADDONS});
  b.fake("reply", "CHAT");
  await b.get("/v1/terminal?since=0&app=tuner,guitar");
  // guitar: a doc-shaped context and a CHAT verdict — the row still goes to the AI, untouched, and the helper was never told about CHAT
  await b.post("/v1/terminal", {text: WEB_ROW, app: "guitar"});
  const g = await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=guitar"); return r.msgs.length ? r : null; });
  assert.deepEqual(g.msgs.map(m => [m.id, m.kind || null, m.done || null]), [[1, null, null]]);
  assert.doesNotMatch(b.lines()[0], /exactly CHAT/);
  assert.deepEqual((await b.get("/v1/inbox?app=guitar")).notes.filter(n => n.kind === "chat"), []);
  // tuner, CHAT followed by an explanation: not the exact verdict — released
  b.fake("reply", "CHAT — this is about the doc");
  await b.post("/v1/terminal", {text: WEB_ROW, app: "tuner"});
  const n = await waitFor(async () => { const r = await b.get("/v1/terminal?since=1&app=tuner"); return r.msgs.length ? r : null; });
  assert.deepEqual(n.msgs.map(m => [m.id, m.kind || null, m.done || null]), [[2, null, null]]);
  assert.match(b.lines()[1], /exactly CHAT/, "offered, since the row names a doc");
  assert.deepEqual((await b.get("/v1/inbox?app=tuner")).notes.filter(n => n.kind === "chat"), []);
  // the device: the sending client's x-nr-device header is kept on the row and echoed on the chat note (both hand-offs)
  b.fake("reply", "CHAT");
  const r3 = await fetch(b.B + "/v1/terminal", {method: "POST", headers: {...b.H, "x-nr-device": "ipad-7f3a.b"}, body: JSON.stringify({text: WEB_ROW, app: "tuner"})}).then(r => r.json());
  const c3 = await waitFor(async () => (await b.get("/v1/inbox?app=tuner")).notes.find(n => n.kind === "chat" && n.row === r3.id));
  assert.equal(c3.device, "ipad-7f3a.b");
  const r4 = await b.post("/v1/terminal", {text: WEB_ROW, app: "tuner", device: "web/x;y"}); // the web sends it in the body; odd characters are dropped
  await waitFor(async () => (await b.get("/v1/inbox?app=tuner")).notes.find(n => n.kind === "chat" && n.row === r4.id));
  assert.equal((await b.get("/v1/inbox?app=tuner")).notes.find(n => n.kind === "chat" && n.row === r4.id).device, "webxy");
  const r5 = await b.post("/v1/terminal", {text: WEB_ROW, app: "tuner", fwd: "front-desk", device: "desk-1"}); // a hand-off from the Front Desk is not a device's own message: no device, and no router
  assert.equal((await b.get("/v1/terminal?since=0&app=tuner")).msgs.find(m => m.id === r5.id).device, undefined);
});

// ---- the helper's checkouts: <state>/routes.json (bridge/server.mjs routesLoad)
test("routesLoad: root (~ or absolute) and the app → folder table; a missing or unreadable file, a relative root, a folder with a slash are left out", t => {
  const dir = tempDir(t, "nr-routes-"), f = path.join(dir, "routes.json");
  assert.deepEqual(routesLoad(f), {root: "", repos: {}}, "no file");
  writeFileSync(f, "{nope"); assert.deepEqual(routesLoad(f), {root: "", repos: {}});
  writeFileSync(f, JSON.stringify({root: "~/code", repos: {tuner: "tuner-app", bad: "../x", worse: "a/b", "no good": "x", n: 3}}));
  assert.deepEqual(routesLoad(f, "/Users/x"), {root: "/Users/x/code", repos: {tuner: "tuner-app"}});
  writeFileSync(f, JSON.stringify({root: "code", repos: []})); assert.deepEqual(routesLoad(f), {root: "", repos: {}});
  writeFileSync(f, JSON.stringify({root: dir})); assert.deepEqual(routesLoad(f), {root: dir, repos: {}});
});

test("the helper's checkout: with routes.json it gets the app's recent commits; with no file it gets none and still answers", async t => {
  const repo = gitRepo(t), root = path.dirname(repo.dir), stateDir = tempDir(t, "nr-routes-state-");
  writeFileSync(path.join(stateDir, "routes.json"), JSON.stringify({root, repos: {tuner: path.basename(repo.dir)}}));
  for (const [args, want] of [[["--state-dir", stateDir], true], [[], false]]) {
    const b = await oneAiBridge(t, args);
    b.fake("reply", "ANSWER: a fix");
    await b.get("/v1/terminal?since=0&app=tuner,guitar");
    await b.post("/v1/terminal", {text: "what changed last?", app: "tuner"});
    assert.ok(await waitFor(async () => (await b.get("/v1/inbox?app=tuner")).notes.some(n => n.quick)), "the helper answered from there");
    await b.post("/v1/terminal", {text: "and here?", app: "guitar"}); // no folder named for this app
    const [tuner, guitar] = await waitFor(() => b.prompts().length >= 2 ? b.prompts() : null) || [b.prompts()[0], "(no second prompt)"];
    assert.equal(/Recent commits \(git log --oneline -20\):\n\w+ base/.test(tuner), want, tuner.slice(0, 200));
    assert.doesNotMatch(guitar, /Recent commits|no second prompt/);
  }
});

// busy (the session works but its watcher is not polling): the hooks' heartbeat says so
const beat = (b, session, event, pid) => fetch(b.B + "/v1/ai-session/heartbeat", {method: "POST", headers: b.H, body: JSON.stringify({session, event, pid})}).then(r => r.json());
const regAI = (b, session, pid) => fetch(b.B + "/v1/ai-session", {method: "POST", headers: b.H, body: JSON.stringify({session, pid})});

test("one AI busy: hook activity without watcher polls = busy; busy ack, no offline quick answer, the router still runs; aiLive stays true", async t => {
  const b = await oneAiBridge(t);
  assert.equal((await regAI(b, "sess-1")).status, 200);
  assert.equal((await b.get("/v1/status")).aiState, "offline", "registered but no hook seen yet");
  assert.equal((await beat(b, "sess-1", "PreToolUse")).aiState, "busy");
  assert.equal((await beat(b, "other", "PreToolUse")).ok, false, "only the registered session counts");
  const s = await b.get("/v1/status"); assert.deepEqual([s.aiState, s.aiLive], ["busy", true]);
  b.fake("reply", "ANSWER: it is in bar 3");
  const a = await b.post("/v1/terminal", {text: "where is the tense chord?", app: "guitar"});
  assert.deepEqual([a.live, a.aiState], [true, "busy"]);
  assert.equal(a.ack, "Claude is busy and will see #1 shortly.");
  const note = await waitFor(async () => (await b.get("/v1/inbox?app=guitar")).notes.find(n => /^Quick answer: /.test(n.text)));
  assert.equal(note.text, "Quick answer: it is in bar 3", "the router answered");
  assert.ok(!(await b.get("/v1/inbox?app=guitar")).notes.some(n => /Claude is offline|isn't running/.test(n.text)), "no offline quick answer");
  await b.get("/v1/terminal?since=0&app=guitar&ear=1");
  assert.equal((await b.get("/v1/status")).aiState, "live", "the ear's poll makes it live again");
});

test("one AI busy: a work request while busy queues for the AI (router says NEEDS_AI) with the busy ack and no quick job", async t => {
  const b = await oneAiBridge(t);
  await regAI(b, "sess-1"); await beat(b, "sess-1", "PostToolUse");
  b.fake("reply", "NEEDS_AI");
  const a = await b.post("/v1/terminal", {text: "build the capo UI", app: "guitar"});
  assert.match(a.ack, /Claude is busy and will see #1 shortly\.$/);
  const r = await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=guitar"); return r.msgs.length ? r : null; });
  assert.deepEqual(r.msgs.map(m => [m.id, m.quick || false]), [[1, false]]);
});

// The AI's state after its last hook, read once it changes (to-do #902): the windows used to be 300 ms of grace inside a
// 400 ms busy window, read after fixed sleeps, and a loaded CI runner slept past both ('offline' where 'deaf' was due).
// Now the "deaf, heard recently" stretch is 1.8 s wide and each read waits on the state leaving the one before.
const stateAfter = (b, from) => waitFor(async () => { const s = await b.get("/v1/status"); return s.aiState !== from ? s : null; });

test("one AI states (#1753): busy ends 90 s after a Stop and after the hook window; then a live pid is deaf (not busy for ever), no pid is offline; a dead pid is offline", async t => {
  const b = await oneAiBridge(t, [], {BRIDGE_BUSY_MS: "2000", BRIDGE_STOP_GRACE_MS: "200"});
  await regAI(b, "sess-1");
  assert.equal((await beat(b, "sess-1", "Stop")).aiState, "busy", "just after a Stop: the watcher is about to be restarted");
  assert.equal((await stateAfter(b, "busy")).aiState, "deaf", "a Stop past its grace, heard recently, no ear: not listening");
  assert.equal((await beat(b, "sess-1", "UserPromptSubmit")).aiState, "busy");
  assert.equal((await stateAfter(b, "busy")).aiState, "offline", "no hook for longer than the window and no pid to check");
  assert.equal((await beat(b, "sess-1", "PreToolUse", process.pid)).aiState, "busy", "live pid");
  const st = await stateAfter(b, "busy");
  assert.deepEqual([st.aiState, st.aiLive], ["deaf", false], "a live pid with no hook for the whole window is deaf, and old apps see it as not live");
  assert.equal((await beat(b, "sess-1", "PreToolUse", process.pid)).aiState, "busy");
  assert.equal((await beat(b, "sess-1", "Stop", process.pid)).aiState, "busy", "a Stop: busy for its grace");
  assert.equal((await stateAfter(b, "busy")).aiState, "deaf", "the Stop's grace is over");
  assert.equal((await fetch(b.B + "/v1/ai-session/heartbeat", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", event: "PreToolUse", pid: process.pid, agent: true})}).then(r => r.json())).aiState, "deaf", "a subagent's hook proves the process, not the main thread: still deaf");
  const da = await b.post("/v1/terminal", {text: "anyone?", app: "guitar"});
  assert.deepEqual([da.live, da.aiState], [false, "deaf"]);
  assert.match(da.ack, /^Claude on the Mac isn't listening right now \(last heard|^Claude on the Mac isn't listening right now \(not heard/);
  assert.match(da.ack, /#\d+ is saved and Claude gets it at its next turn\. A quick read-only answer is coming\.$/);
  const dead = spawn(process.execPath, ["-e", "0"]); await new Promise(r => dead.on("exit", r));
  assert.equal((await beat(b, "sess-1", "PreToolUse", dead.pid)).aiState, "offline", "dead pid beats a fresh hook");
  const a = await b.post("/v1/terminal", {text: "hello", app: "guitar"});
  assert.deepEqual([a.live, a.aiState], [false, "offline"]);
  assert.match(a.ack, /^Claude isn't running on the Mac/);
});

test("one AI (#1753 review): a deaf session blocks a new registration only while it was heard from in the last 15 min (here 2 s)", async t => {
  const b = await oneAiBridge(t, [], {BRIDGE_BUSY_MS: "2000", BRIDGE_STOP_GRACE_MS: "100"});
  await regAI(b, "sess-1");
  const heard = Date.now();
  assert.equal((await beat(b, "sess-1", "Stop", process.pid)).aiState, "busy");
  assert.equal((await stateAfter(b, "busy")).aiState, "deaf");
  const reg = s => fetch(b.B + "/v1/ai-session", {method: "POST", headers: b.H, body: JSON.stringify({session: s, terminal: "tab-other", pid: process.pid})});
  assert.equal((await reg("sess-2")).status, 409, "heard moments ago: still the AI");
  assert.equal((await b.get("/v1/status")).aiState, "deaf", "the pid is alive");
  assert.ok(await waitFor(async () => (await reg("sess-2")).status === 200), "deaf and silent for the whole window: a new session may take over");
  assert.ok(Date.now() - heard >= 2000, "not before the window is over");
});

// The helper answers only when the test lets it (gate/go), so only the cap can release the row, and its answer comes
// after. The cap is 5 s, not 0.4 s: the "held" read right after the POST raced a 0.4 s cap on a loaded runner.
test("one AI: a helper that passes the cap forwards the row to the AI, and the late answer is dropped", async t => {
  const b = await oneAiBridge(t, [], {BRIDGE_ROUTE_MS: "5000"});
  b.fake("gate", "1"); b.fake("reply", "ANSWER: too late");
  await b.get("/v1/terminal?since=0&app=guitar");
  await b.post("/v1/terminal", {text: "where is X?", app: "guitar"});
  assert.deepEqual((await b.get("/v1/terminal?since=0&app=guitar")).msgs, [], "held while the helper is judging");
  const msgs = (await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=guitar"); return r.msgs.length ? r : null; })).msgs;
  assert.deepEqual(msgs.map(m => [m.id, m.kind || null]), [[1, null]], "the cap released it: the helper had not answered");
  b.fake("go", ""); // the helper may answer now: too late
  await sleep(1500);
  assert.ok(!(await b.get("/v1/inbox?app=guitar")).notes.some(n => n.quick), "no late answer note");
});

test("one AI: the helper's own words without ANSWER: (the empty-turn fallback, or prose like 'queued') release the row to the AI", async t => {
  for (const reply of ["", "I've queued it for Claude."]) {
    const b = await oneAiBridge(t);
    b.fake("reply", reply);
    await b.get("/v1/terminal?since=0&app=guitar");
    await b.post("/v1/terminal", {text: "where is X?", app: "guitar"});
    const msgs = (await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=guitar"); return r.msgs.length ? r : null; })).msgs;
    assert.deepEqual(msgs.map(m => [m.id, m.kind || null]), [[1, null]], JSON.stringify(reply));
    await sleep(200);
    assert.ok(!(await b.get("/v1/inbox?app=guitar")).notes.some(n => n.quick), "no note for " + JSON.stringify(reply));
  }
});

// The child prints NEEDS_AI and then never exits on its own (it holds until the test lets it go), and the helper's cap
// is far past the test: so the row coming out at all means the first token released it, with no stopwatch involved.
test("one AI: a first token that is not ANSWER: releases the row at once, without waiting for the child to exit", async t => {
  const b = await oneAiBridge(t, [], {BRIDGE_ROUTE_MS: "600000"});
  b.fake("reply", "NEEDS_AI"); b.fake("hold", "1");
  await b.get("/v1/terminal?since=0&app=guitar");
  await b.post("/v1/terminal", {text: "fix it", app: "guitar"});
  const r = await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=guitar"); return r.msgs.length ? r : null; });
  assert.deepEqual(r.msgs.map(m => m.id), [1], "released by the first token: the child had not exited and the cap is 10 min away");
  assert.equal(existsSync(path.join(b.dir, "exited")), false, "the child never finished on its own");
  b.fake("go", "");
});

test("one AI: two held rows in a row — nothing leaks while held, then the cursor and both FYI rows come out", async t => {
  const b = await oneAiBridge(t);
  b.fake("reply", "ANSWER: a"); b.fake("sleep", "1");
  await b.get("/v1/terminal?since=0&app=guitar");
  await b.post("/v1/terminal", {text: "q one", app: "guitar"});
  await b.post("/v1/terminal", {text: "q two", app: "guitar"});
  const held = await b.get("/v1/terminal?since=0&app=guitar");
  assert.deepEqual([held.msgs, held.last], [[], 0], "held rows and the one behind them wait; the cursor does not move");
  const r = await waitFor(async () => { const r = await b.get("/v1/terminal?since=0&app=guitar"); return r.msgs.length >= 2 ? r : null; });
  assert.deepEqual(r.msgs.map(m => [m.id, m.kind]), [[3, "fyi"], [4, "fyi"]]);
  // The two helpers run concurrently, so which finishes first is the OS's call: the FYI rows come out in completion order, not row order.
  const texts = r.msgs.map(m => m.text).sort();
  assert.match(texts[0], /^ANSWERED #1 .*q one/); assert.match(texts[1], /^ANSWERED #2 .*q two/); assert.equal(r.last, 4);
});

test("ticks: receivedAt on post, deliveredAt on the watcher's GET, readAt on --status --msg / --done; the live ack is routine", async t => {
  const b = await plainBridge(t);
  await b.get("/v1/terminal?since=0&app=guitar");
  await b.post("/v1/terminal", {text: "one", app: "guitar"});
  await b.post("/v1/terminal", {text: "two", app: "guitar"});
  const ib = await b.get("/v1/inbox?app=guitar");
  assert.deepEqual(ib.notes.map(n => [n.text, n.routine]), [["Got it (#1).", true], ["Got it (#2).", true]], "the live ack is flagged routine");
  assert.deepEqual(ib.ticks.map(x => [x.id, !!x.receivedAt, x.deliveredAt, x.readAt]), [[1, true, null, null], [2, true, null, null]], "one grey tick each");
  await b.get("/v1/terminal?since=0&app=guitar");
  let tk = (await b.get("/v1/inbox?app=guitar&since=99")).ticks;
  assert.ok(tk.every(x => x.deliveredAt && !x.readAt), "two grey ticks: ticks come even when no note is new");
  await b.post("/v1/status", {text: "working on it", msg: 1});
  await b.post("/v1/terminal/done", {id: 2, text: "done"});
  tk = (await b.get("/v1/inbox?app=guitar")).ticks;
  assert.ok(tk[0].readAt >= tk[0].deliveredAt && tk[1].readAt, "both read");
  assert.equal((await b.get("/v1/inbox?app=tuner")).ticks, undefined, "another app sees none");
  // the terminal row itself keeps the old fields and gains the new ones
  const row = (await b.get("/v1/terminal?since=0&app=guitar")).msgs[0];
  assert.ok(row.delivered && row.deliveredAt && row.readAt);
});

test("replies (#1448): a terminal POST, --say and --done carry replyTo; the snippet is the stored row's or note's (to-do #195); a quote the bridge does not take is a 400 bad-reply", async t => {
  const b = await plainBridge(t);
  const note = await b.post("/v1/inbox", {text: "Images work now, try one", app: "chat"});
  const row = await b.post("/v1/terminal", {text: "<context>\nx\n</context>\n\n[NR Chat] yes do that", app: "chat", replyTo: {kind: "note", id: note.id, snippet: "Images work now\u2026"}});
  assert.deepEqual(row.replyTo, {kind: "note", id: note.id, who: "Claude", snippet: "Images work now, try one"}, "the stored note's words, never the client's");
  assert.deepEqual((await b.get("/v1/terminal?since=0&app=chat")).msgs[0].replyTo, row.replyTo, "the watcher sees it");
  const said = await b.post("/v1/inbox", {text: "on it", app: "chat", replyTo: {kind: "msg", id: row.id}});
  assert.deepEqual(said.replyTo, {kind: "msg", id: row.id, who: "You", snippet: "yes do that"}, "the context block and [App] tag are left out of the quote");
  const cap = await b.post("/v1/terminal", {text: "cut off\n(shot from: Work, Now; 390 by 844)\n(screenshot: /tmp/a.jpg)", app: "chat"}), noNote = await b.post("/v1/terminal", {text: "(screenshot only)\n(shot from: Work, Now; 390 by 844)\n(screenshot: /tmp/b.jpg)", app: "chat"});
  assert.equal((await b.post("/v1/terminal", {text: "fixed?", app: "chat", replyTo: {kind: "msg", id: cap.id}})).replyTo.snippet, "cut off", "story #512: where a screenshot is from is no part of the quote");
  assert.equal((await b.post("/v1/terminal", {text: "fixed?", app: "chat", replyTo: {kind: "msg", id: noNote.id}})).replyTo.snippet, "\u{1F4F7} picture");
  const about = await b.post("/v1/terminal", {text: "What's going on with \"Rebel Army fix\"?", app: "chat", replyTo: {kind: "agent", agent: "a-77", snippet: "Rebel Army fix \u00b7 Working"}});
  assert.deepEqual(about.replyTo, {kind: "agent", id: 0, who: "Agent", agent: "a-77", snippet: "Rebel Army fix \u00b7 Working"}, "an Agents row he asks about keeps its id (#1842)");
  assert.deepEqual((await b.post("/v1/terminal", {text: "x", app: "chat", replyTo: {kind: "agent", snippet: "no id"}})).replyTo, {kind: "note", id: 0, who: "Claude", snippet: "no id"}, "an agent quote without its id is a plain quote");
  const td = (await b.post("/v1/todos", {title: "Sign in to Xcode", kind: "for-you", detail: "why + steps"})).todo;
  assert.deepEqual((await b.post("/v1/terminal", {text: "which?", app: "chat", replyTo: {kind: "todo", id: td.id, snippet: "a title the client made up"}})).replyTo, {kind: "todo", id: td.id, who: "To-do #" + td.id, snippet: "Sign in to Xcode", facts: {kind: "for-you", priority: "normal", status: "open"}}, "a To-do row he replies to keeps its number; the title is the store's (#1856, #2013); the row's facts ride along (plan item 10)");
  assert.equal((await b.post("/v1/terminal", {text: "gone?", app: "chat", replyTo: {kind: "todo", id: td.id + 50, snippet: "gone row"}})).error.code, "bad-reply", "a to-do that is not in the store: refused, never sent as plain words (to-do #195)");
  for (const bad of [1.5, -1, "x", "3x", true]) assert.equal((await b.post("/v1/terminal", {text: "bad", app: "chat", replyTo: {kind: "todo", id: bad}})).error.code, "bad-reply", "a to-do id must be a whole number: " + JSON.stringify(bad));
  assert.deepEqual((await b.post("/v1/terminal", {text: "str", app: "chat", replyTo: {kind: "todo", id: String(td.id)}})).replyTo, {kind: "todo", id: td.id, who: "To-do #" + td.id, snippet: "Sign in to Xcode", facts: {kind: "for-you", priority: "normal", status: "open"}}, "a digits string is the same number");
  const later = (await b.post("/v1/todos", {title: "Try it on the iPad", kind: "for-you", detail: "why + steps", priority: "high", blockedBy: [String(td.id)]})).todo;
  assert.deepEqual((await b.post("/v1/terminal", {text: "when?", app: "chat", replyTo: {kind: "todo", id: later.id}})).replyTo.facts, {kind: "for-you", priority: "high", status: "blocked", waits: [`to-do #${td.id}`]}, "a blocked row says what it waits on");
  await b.post("/v1/inbox", {text: "about that row", app: "chat", replyTo: {kind: "todo", id: td.id}});
  assert.equal((await b.get("/v1/inbox?app=chat")).notes.pop().replyTo.facts, undefined, "a note keeps the plain replyTo: facts are for the watcher's messages only");
  const bare = await b.post("/v1/terminal", {text: "plain", app: "chat", replyTo: {id: "nope"}});
  assert.equal(bare.error.code, "bad-reply", "a bad replyTo is refused (400), nothing is sent");
  await b.post("/v1/terminal/done", {id: row.id, text: "done", replyTo: {kind: "note", id: note.id}});
  const last = (await b.get("/v1/inbox?app=chat")).notes.pop();
  assert.deepEqual(last.replyTo, {kind: "note", id: note.id, who: "Claude", snippet: "Images work now, try one"});
  const cli = (...args) => new Promise(res => { const c = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(b.port), ...args], {stdio: ["ignore", "pipe", "pipe"]}); let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; }); c.on("exit", code => res({code, o})); });
  assert.equal((await cli("--say", "plain note", "--app", "chat")).code, 0, "--say without --reply-to still works");
  assert.equal((await cli("--done", String(row.id), "quoted", "--reply-to", String(row.id))).code, 0);
  assert.deepEqual((await b.get("/v1/inbox?app=chat")).notes.pop().replyTo, {kind: "msg", id: row.id, who: "You", snippet: "yes do that"});
  assert.equal((await cli("--say", "q", "--app", "chat", "--reply-to", "note:" + note.id)).code, 0);
  assert.equal((await b.get("/v1/inbox?app=chat")).notes.pop().replyTo.kind, "note");
  assert.equal((await cli("--say", "q", "--reply-to", "x")).code, 2, "a bad --reply-to is refused");
});

test("reply everywhere: a Work row he replies to gets the store's label and kind (agent, job, service; a workflow is a job); an MRs row its ref and title; a row the store lacks is no quote", async t => {
  const b = await plainBridge(t);
  mkdirSync(b.state, {recursive: true});
  writeFileSync(path.join(b.state, "agents.json"), JSON.stringify({last: 4, agents: [
    {id: "w1", label: "Fix \"login\" bug", state: "running", startedAt: Date.now(), lastAt: Date.now()},
    {id: "bjob1", label: "npm test", state: "running", startedAt: Date.now(), lastAt: Date.now(), task: {type: "shell"}},
    {id: "bsvc1", label: "dev server", state: "running", startedAt: Date.now(), lastAt: Date.now(), task: {type: "monitor", service: true}},
    {id: "wf1", label: "nightly", state: "running", startedAt: Date.now(), lastAt: Date.now(), task: {type: "workflow"}},
  ]}));
  writeFileSync(path.join(b.state, "changes.json"), JSON.stringify({last: 1, changes: [{id: "cb!69", title: "Reply chips", state: "open", ref: "!69"}]}));
  const sent = async replyTo => (await b.post("/v1/terminal", {text: "about this", app: "chat", replyTo})).replyTo;
  assert.deepEqual(await sent({kind: "agent", agent: "w1", snippet: "made up"}), {kind: "agent", id: 0, who: "Agent", agent: "w1", work: "agent", snippet: "Fix \"login\" bug"}, "the label is the store's, never the client's");
  assert.equal((await sent({kind: "agent", agent: "bjob1"})).work, "job");
  assert.equal((await sent({kind: "agent", agent: "bsvc1"})).work, "service");
  assert.equal((await sent({kind: "agent", agent: "wf1"})).work, "job", "a workflow counts as a job, as the lane's kinds");
  assert.equal(await sent({kind: "agent", agent: "gone1"}), undefined, "not in the store and no words of its own (the board): a plain message");
  assert.deepEqual(await sent({kind: "agent", agent: "gone1", snippet: "Old row"}), {kind: "agent", id: 0, who: "Agent", agent: "gone1", snippet: "Old row"}, "the Swift app's quote for a row the store lacks, as before (#1842)");
  assert.deepEqual(await sent({kind: "agent", agent: "a] x", snippet: "Old row"}), {kind: "note", id: 0, who: "Claude", snippet: "Old row"}, "an id of other characters is no agent id");
  assert.deepEqual(await sent({kind: "change", change: "cb!69", snippet: "made up"}), {kind: "change", id: 0, change: "cb!69", ref: "!69", snippet: "Reply chips", who: "Change !69"});
  for (const bad of ["cb!70", "", 69, null]) assert.equal(await sent({kind: "change", change: bad}), undefined, "an MR the store lacks: no quote: " + JSON.stringify(bad));
});

test("replies (#1779): --done n quotes row n by itself; --say stays unquoted; the quote holds ~2 lines", async t => {
  const b = await plainBridge(t);
  const long = "first question about the bass line in the B part, and why the low notes drop out when the drums come in at bar nine of the second verse";
  const qs = [];
  for (const q of ["why is the B part so quiet?", long, "can you add a count-in?"]) qs.push(await b.post("/v1/terminal", {text: "<context>\nx\n</context>\n\n[NR Chat] " + q, app: "chat"}));
  await b.post("/v1/terminal/done", {id: qs[1].id, text: "answer to the second"});
  const second = (await b.get("/v1/inbox?app=chat")).notes.pop();
  assert.deepEqual([second.replyTo.kind, second.replyTo.id], ["msg", qs[1].id], "the note carries the id of the row it answers");
  assert.ok(second.replyTo.snippet.length > 80 && second.replyTo.snippet.length <= 160, "two lines of his words, not one: " + second.replyTo.snippet.length);
  assert.ok(second.replyTo.snippet.startsWith("first question about the bass line"));
  const cli = (...args) => new Promise(res => { const c = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(b.port), ...args], {stdio: ["ignore", "pipe", "pipe"]}); let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; }); c.on("exit", code => res({code, o})); });
  assert.equal((await cli("--done", String(qs[0].id), "answer to the first")).code, 0);
  assert.deepEqual((await b.get("/v1/inbox?app=chat")).notes.pop().replyTo, {kind: "msg", id: qs[0].id, who: "You", snippet: "why is the B part so quiet?"}, "the CLI's --done needs no --reply-to");
  assert.equal((await cli("--say", "a plain note", "--app", "chat")).code, 0);
  assert.equal((await b.get("/v1/inbox?app=chat")).notes.pop().replyTo, undefined, "a plain --say is not a reply");
  await b.post("/v1/terminal/done", {id: qs[2].id, text: "it quotes what I name", replyTo: {kind: "msg", id: qs[0].id}});
  assert.equal((await b.get("/v1/inbox?app=chat")).notes.pop().replyTo.id, qs[0].id, "a named --reply-to wins");
});

test("ticks: the busy ack and the offline line stay visible (not routine)", async t => {
  const b = await plainBridge(t);
  await b.post("/v1/terminal", {text: "x", app: "guitar"});
  const n = (await b.get("/v1/inbox?app=guitar")).notes[0];
  assert.match(n.text, /isn't running/); assert.equal(n.routine, undefined);
});

test("ticks: a --say reply to an app marks its delivered, undone rows read; undelivered rows stay at one tick; ticks carry t", async t => {
  const b = await plainBridge(t);
  await b.get("/v1/terminal?since=0&app=guitar");
  await b.post("/v1/terminal", {text: "one", app: "guitar"});
  await b.get("/v1/terminal?since=0&app=guitar");   // row 1 delivered
  await b.post("/v1/terminal", {text: "two", app: "guitar"});   // row 2 not yet
  await b.post("/v1/inbox", {text: "hello back", app: "guitar", from: "terminal"});
  const tk = (await b.get("/v1/inbox?app=guitar")).ticks;
  assert.ok(tk[0].readAt && tk[0].t > 0, "delivered row read by the reply");
  assert.equal(tk[1].readAt, null, "row 2 was never picked up");
  assert.equal(tk[1].deliveredAt, null);
});

test("bridge: a resumed session Claude Code no longer has (cleaned up after 30 days) restarts the chat once instead of failing (#1195)", async t => {
  const {writeFileSync, readFileSync, existsSync, chmodSync} = await import("node:fs");
  const dir = tempDir(t, "nr-bridge-lost-");
  const argsLog = path.join(dir, "args.log"), bin = path.join(dir, "fake-claude");
  // the real CLI's shape, read off a live run: stderr says "No conversation found…" FIRST, then a
  // result line with is_error and an empty result — the stderr text is what the retry must see
  writeFileSync(bin, `#!/bin/sh
[ "$1" = "--version" ] && exit 0
printf '%s\\n' "$*" >> "${argsLog}"
cat >/dev/null
case "$*" in
  *"--resume"*)
    echo "No conversation found with session ID: gone" >&2
    sleep 0.2
    echo '{"type":"result","subtype":"error_during_execution","is_error":true,"num_turns":0,"total_cost_usd":0}'
    exit 1
    ;;
  *)
    echo '{"type":"result","subtype":"success","result":"fresh","is_error":false,"total_cost_usd":0.001}'
    ;;
esac
`);
  chmodSync(bin, 0o755);
  const port = testPort();
  const jobs = path.join(dir, "jobs");
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", jobs],
    {env: {...process.env, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const base = "http://127.0.0.1:" + port;
  const ask = () => fetch(base + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": "old-song"}, body: JSON.stringify({model: "claude-code", messages: [{role: "user", content: "hi"}]})}).then(r => r.text());
  await ask(); // first turn: fresh --session-id, turns becomes 1
  const second = await ask(); // second turn resumes; the fake has "lost" it
  const lines = readFileSync(argsLog, "utf8").trim().split("\n");
  assert.equal(lines.filter(l => /--resume\b/.test(l)).length, 1, "one resume attempt");
  assert.equal(lines.filter(l => /--session-id\b/.test(l)).length, 2, "then a fresh session, once: " + lines.length);
  assert.match(second, /fresh/, "the turn still answers");
});

test("NR Chat (#1439): any live watcher makes app chat live — ticks only, no helper, no quick answer; with no watcher anywhere the quick answer says it is read-only", async t => {
  const b = await oneAiBridge(t);
  b.fake("reply", "ANSWER: should never be sent");
  await b.get("/v1/terminal?since=0&app=chat,guitar"); // a watcher that does not list chat still counts
  const a = await b.post("/v1/terminal", {text: "TEST: hello", app: "chat"});
  assert.equal(a.live, true); assert.equal(a.quick, undefined);
  await sleep(400);
  assert.deepEqual((await b.get("/v1/inbox?app=chat")).notes.map(n => [n.text, n.routine]), [["Got it (#1).", true]], "only the routine ack: the app shows ticks");
  assert.equal(b.lines().length, 0, "no helper job for app chat");
  const r = (await b.get("/v1/terminal?since=0&app=chat")).msgs[0];
  assert.equal(r.hold || 0, 0, "the row goes to the AI at once");
});

// a solid-grey PNG of w x h (zlib-deflated rows), for the image tests
function pngOf(w, h) {
  const crcT = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h, 0x80); for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk("IHDR", ihdr), chunk("IDAT", zlibSync.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("shots (#1542): POST /v1/shot stores the picture, GET /v1/shots/<name> serves it back; unknown names and paths 404", async t => {
  const b = await plainBridge(t);
  const png = pngOf(20, 10);
  const up = await (await fetch(b.B + "/v1/shot", {method: "POST", headers: {"content-type": "image/png"}, body: png})).json();
  const name = path.basename(up.path);
  const g = await fetch(b.B + "/v1/shots/" + encodeURIComponent(name));
  assert.equal(g.status, 200); assert.equal(g.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await g.arrayBuffer()), png);
  assert.equal((await fetch(b.B + "/v1/shots/nope.png")).status, 404);
  assert.equal((await fetch(b.B + "/v1/shots/..%2F..%2Finbox.json")).status, 404, "names only, never paths");
  assert.equal((await fetch(b.B + "/v1/shots/%2Fetc%2Fhosts")).status, 404);
});

test("images (#1442): --say --image and --done --image upload, the note carries {id, w, h}, GET serves the bytes; bad ids and non-images refused", async t => {
  const b = await plainBridge(t);
  const dir = tempDir(t, "nr-img-");
  const small = path.join(dir, "small.png"), big = path.join(dir, "big.png");
  writeFileSync(small, pngOf(40, 30)); writeFileSync(big, pngOf(3000, 20));
  const cli = (...args) => new Promise(res => { const c = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(b.port), ...args], {stdio: ["ignore", "pipe", "pipe"]}); let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; }); c.on("exit", code => res({code, o})); });
  const s = await cli("--say", "TEST image", "--image", small, "--image", big, "--app", "chat");
  assert.equal(s.code, 0, s.o); assert.match(s.o, /with 2 images/);
  const note = (await b.get("/v1/inbox?app=chat")).notes.find(n => n.text === "TEST image");
  assert.equal(note.images.length, 2);
  assert.deepEqual([note.images[0].w, note.images[0].h], [40, 30]);
  if (process.platform === "darwin") assert.equal(note.images[1].w, 2048, "sips scaled the long edge to 2048");
  const g = await fetch(b.B + "/v1/images/" + note.images[0].id);
  assert.equal(g.status, 200); assert.equal(g.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await g.arrayBuffer()), readFileSync(small));
  assert.equal((await fetch(b.B + "/v1/images/img_nope000")).status, 404);
  assert.equal((await fetch(b.B + "/v1/images/..%2Finbox.json")).status, 404, "only ids, never paths");
  // images alone, no caption
  const only = await cli("--say", "--image", small, "--app", "chat"); assert.equal(only.code, 0, only.o);
  // an unknown id and a non-image are refused
  assert.equal((await fetch(b.B + "/v1/inbox", {method: "POST", headers: b.H, body: JSON.stringify({text: "x", images: ["img_missing00"]})})).status, 400);
  assert.equal((await fetch(b.B + "/v1/images", {method: "POST", body: "hello"})).status, 400);
  // --done n "text" --image
  const row = await b.post("/v1/terminal", {text: "show me", app: "guitar"});
  const d = await cli("--done", String(row.id), "here it is", "--image", small);
  assert.equal(d.code, 0, d.o);
  const dn = (await b.get("/v1/inbox?app=guitar")).notes.find(n => n.text === "here it is");
  assert.equal(dn.images.length, 1);
});

// ---- the ear's truth (#1753, docs/plans/2026-12-04-robust-watcher.md C and 8b)
test("ear: the AI registration survives a bridge restart (ai-session.json), so the hooks still know the AI", async t => {
  const dir = tempDir(t, "nr-bridge-ear-"), port = testPort();
  const up = async () => { const c = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]}); let o = ""; c.stdout.on("data", d => { o += d; }); for (let i = 0; i < 80 && !/jobs:/.test(o); i++) await sleep(100); return c; };
  const B = "http://127.0.0.1:" + port;
  const a = await up();
  await fetch(B + "/v1/ai-session", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({session: "sess-keep", terminal: "tab-9", pid: process.pid})});
  a.kill("SIGKILL"); await new Promise(r => a.on("exit", r));
  const b = await up(); stopFirst(t, b);
  const s = await (await fetch(B + "/v1/ai-session")).json();
  assert.equal(s.session, "sess-keep");
  assert.equal(s.aiState, "deaf", "alive (this pid), no ear, no hook since the restart: not listening — never 'offline' for a live session");
  assert.equal((await (await fetch(B + "/v1/ai-session/heartbeat", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({session: "sess-keep", event: "PreToolUse", pid: process.pid})})).json()).ok, true, "its hooks still count");
});

test("ear: owed rows (an app's own message, past 60 s and never handed over, or handed over 10 min ago and unanswered), pending for B.2, the hook's hand-over (no ear stamp), shown once, --read", async t => {
  const seenDir = tempDir(t, "nr-ear-seen-"), seen = path.join(seenDir, "term-seen-ai");
  const b = await plainBridge(t, {BRIDGE_OWED_NEW_MS: "200", BRIDGE_OWED_PRINTED_MS: "500", BRIDGE_TERM_SEEN: seen});
  await fetch(b.B + "/v1/ai-session", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", pid: process.pid})});
  writeFileSync(seen, "0");
  const r1 = await b.post("/v1/terminal", {text: "did it land?", app: "chat"});
  await b.post("/v1/terminal", {text: "a hand-off", app: "chat", fwd: "front-desk"});
  assert.equal((await b.get("/v1/ai-session")).owed, 0, "not yet 60 s (here 200 ms)");
  await sleep(300);
  const s = await b.get("/v1/ai-session");
  assert.equal(s.owed, 1, "the app's own message is owed; a forwarded row is not");
  assert.equal(s.aiState, "deaf");
  const hb = await fetch(b.B + "/v1/ai-session/heartbeat", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", event: "PostToolUse", pid: process.pid})}).then(r => r.json());
  assert.equal(hb.pending, 2, "both rows are past the cursor for over 60 s");
  const h = await b.get("/v1/terminal?since=0&app=chat&by=hook&wait=25");
  assert.deepEqual(h.msgs.map(m => m.id), [r1.id, r1.id + 1], "the hook gets them at once (never parked)");
  assert.equal((await b.get("/v1/ai-session")).aiState, "busy", "the hook's GET is not an ear: no live stamp");
  writeFileSync(seen, String(h.last));
  assert.equal((await b.get("/v1/ai-session")).owed, 0, "handed over: not owed while it is fresh");
  await sleep(600);
  assert.equal((await b.get("/v1/ai-session")).owed, 1, "handed over 10 min ago (here 500 ms) and unanswered: owed again");
  const o = await fetch(b.B + "/v1/ai-session/owed?show=" + r1.id, {headers: b.H}).then(r => r.json());
  assert.equal((await fetch(b.B + "/v1/ai-session/owed", {headers: {origin: "http://evil", "content-type": "application/json"}})).status, 403, "local programs only");
  assert.deepEqual(o.msgs.map(m => [m.id, m.app]), [[r1.id, "chat"]]);
  assert.deepEqual((await fetch(b.B + "/v1/ai-session/owed?show=" + r1.id, {headers: b.H}).then(r => r.json())).msgs, [], "each owed row is shown once");
  const r3 = await b.post("/v1/terminal", {text: "thanks", app: "chat"});
  await sleep(300);
  assert.equal((await b.get("/v1/ai-session")).owed, 1);
  const cli = await new Promise(res => { const c = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(b.port), "--read", String(r3.id), "--no-reply"], {stdio: ["ignore", "pipe", "pipe"]}); let x = ""; c.stdout.on("data", d => { x += d; }); c.stderr.on("data", d => { x += d; }); c.on("exit", code => res({code, x})); });
  assert.equal(cli.code, 0, cli.x); assert.match(cli.x, new RegExp("#" + r3.id + " read"));
  assert.equal((await b.get("/v1/ai-session")).owed, 0, "--read: no longer owed, and no note was sent");
  assert.ok(!(await b.get("/v1/inbox?app=chat")).notes.some(n => !n.auto), "--read sends no note");
});

// The real watcher is a zsh script: skipped like ear/watch.test.mjs where zsh, python3 or curl is missing.
const haveWatcher = ["zsh", "python3"].every(x => spawnSync("sh", ["-c", "command -v " + x]).status === 0) && existsSync("/usr/bin/curl");
test("ear: a cursor past the bridge's last row (a test run once wrote 21 on a bridge whose last was 13) never swallows messages: the real watcher prints the undelivered ones, says CURSOR RESET and sets it back to last", {skip: !haveWatcher && "needs zsh, python3 and curl"}, async t => {
  const seenDir = tempDir(t, "nr-ear-ahead-"), seen = path.join(seenDir, "term-seen-ai");
  const b = await plainBridge(t, {BRIDGE_OWED_NEW_MS: "100", BRIDGE_TERM_SEEN: seen});
  const APPS = "chat";
  const r1 = await b.post("/v1/terminal", {text: "delivered already", app: "chat"});
  assert.deepEqual((await b.get(`/v1/terminal?since=0&app=${APPS}&by=hook`)).msgs.map(m => m.id), [r1.id]);
  const r2 = await b.post("/v1/terminal", {text: "twelve", app: "chat"}), r3 = await b.post("/v1/terminal", {text: "yes", app: "chat"});
  writeFileSync(seen, String(r3.id + 8) + "\n"); // ahead of every real row
  assert.equal((await b.get(`/v1/terminal?since=999999999&app=${APPS}`)).msgs.length, 0, "the first-start probe for `last` lists nothing and delivers nothing");
  await sleep(200);
  await fetch(b.B + "/v1/ai-session", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", pid: process.pid})});
  const hb = await fetch(b.B + "/v1/ai-session/heartbeat", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", event: "PostToolUse", pid: process.pid})}).then(r => r.json());
  assert.equal(hb.pending, 2, "the server does not count rows under a bogus cursor as handed over");
  const w = await new Promise(resolve => {
    const env = {...profileFree(), HOME: seenDir, BRIDGE_URL: b.B, TERM_SEEN: seen, CLAUDE_CODE_SESSION_ID: "", TMUX_PANE: "", ITERM_SESSION_ID: "", TERM_SESSION_ID: ""};
    const c = spawnWatcher([], {env, stdio: ["ignore", "pipe", "pipe"]}); // its own process group: a kill takes curl and python3 too
    let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; });
    const timer = setTimeout(() => killWatcher(c), 30000);
    c.on("exit", code => { clearTimeout(timer); resolve({code, o}); });
  });
  assert.equal(w.code, 0, w.o);
  assert.match(w.o, new RegExp(`^TERMINAL MSG #${r2.id} \\[chat(?: · [^\\]]+)?\\]: twelve$`, "m")); assert.match(w.o, new RegExp(`^TERMINAL MSG #${r3.id} \\[chat(?: · [^\\]]+)?\\]: yes$`, "m"));
  assert.doesNotMatch(w.o, new RegExp(`#${r1.id} `), "a row already delivered is not printed again");
  assert.match(w.o, new RegExp(`^CURSOR RESET: the cursor was ${r3.id + 8}, past the bridge's last row ${r3.id}`, "m"));
  assert.equal(readFileSync(seen, "utf8").trim(), String(r3.id), "back to the bridge's last row");
  assert.match(b.out(), /cursor \d+ is past the last row/);
});

test("ear ladder: deaf past its limit = one note in the row's app (quiet apps too) and an outage; a second row adds no second note; the ear's return writes the recovery note and one outages.jsonl line", async t => {
  const b = await plainBridge(t, {BRIDGE_OWED_NEW_MS: "100", BRIDGE_ALARM_DEAF_MS: "400", BRIDGE_EAR_SWEEP_MS: "100", BRIDGE_STOP_GRACE_MS: "100"});
  await fetch(b.B + "/v1/ai-session", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", pid: process.pid})});
  await fetch(b.B + "/v1/ai-session/heartbeat", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", event: "Stop", pid: process.pid})});
  await sleep(200);
  assert.equal((await b.get("/v1/ai-session")).aiState, "deaf");
  const r = await b.post("/v1/terminal", {text: "hello?", app: "chat"});
  // to-do #2015: the alarm says the very sentence of the instant answer (one away note, not two wordings)
  const told = n => n.outage === "deaf" && /^Claude on the Mac isn't listening right now \(last heard .*\)\. #\d+ is saved and Claude gets it at its next turn\.$/.test(n.text);
  const note = await waitFor(async () => (await b.get("/v1/inbox?app=chat")).notes.find(told), 3000);
  const ack = (await b.get("/v1/inbox?app=chat")).notes.find(n => !n.outage && n.text.includes("#" + r.id + " is saved"));
  assert.equal(ack && ack.text, note.text, "the instant answer and the alarm are one sentence");
  assert.ok(note, "the user is told in the row's own app"); assert.equal(note.outage, "deaf"); assert.ok(!note.routine, "not a routine tick: a quiet app shows it");
  assert.match(note.text, new RegExp("#" + r.id + " is saved"));
  await b.post("/v1/terminal", {text: "still there?", app: "chat"});
  await sleep(700);
  assert.equal((await b.get("/v1/inbox?app=chat")).notes.filter(told).length, 1, "one note per outage");
  await b.get("/v1/terminal?since=0&app=chat&ear=1");
  const back = await waitFor(async () => (await b.get("/v1/inbox?app=chat")).notes.find(n => /^Claude has #/.test(n.text)), 3000);
  assert.ok(back, "the recovery note");
  assert.match(back.text, new RegExp("^Claude has #" + r.id + ", #" + (r.id + 1) + " now \\(it was not listening for \\d+ min\\)\\.$"));
  const lines = readFileSync(path.join(b.state, "outages.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.equal(lines.length, 1); assert.equal(lines[0].state, "deaf"); assert.equal(lines[0].alarmed, true); assert.deepEqual(lines[0].rows, [r.id, r.id + 1]); assert.equal(lines[0].repairedBy, "ear");
});

test("ear ladder: busy waits its own longer limit and says mid-task; a stalled row (live, handed over, no hook since) is told", async t => {
  const b = await plainBridge(t, {BRIDGE_OWED_NEW_MS: "100", BRIDGE_ALARM_BUSY_MS: "600", BRIDGE_ALARM_DEAF_MS: "100", BRIDGE_ALARM_STALLED_MS: "300", BRIDGE_EAR_SWEEP_MS: "100"});
  await fetch(b.B + "/v1/ai-session", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", pid: process.pid})});
  await fetch(b.B + "/v1/ai-session/heartbeat", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", event: "PreToolUse", pid: process.pid})});
  const r = await b.post("/v1/terminal", {text: "busy?", app: "chat"});
  await sleep(350);
  assert.ok(!(await b.get("/v1/inbox?app=chat")).notes.some(n => n.outage), "busy: not yet (its limit is longer than deaf's)");
  const busy = await waitFor(async () => (await b.get("/v1/inbox?app=chat")).notes.find(n => n.outage === "busy"), 3000);
  assert.equal(busy.text, `Claude on the Mac is mid-task and hasn't picked up #${r.id} for 0 min. It is saved.`);
  await b.get("/v1/terminal?since=0&app=chat&ear=1"); // live, and #r handed over; no hook after it
  const st = await waitFor(async () => (await b.get("/v1/inbox?app=chat")).notes.find(n => n.outage === "stalled"), 3000);
  assert.equal(st.text, `Claude on the Mac got #${r.id} but has done nothing for 0 min.`);
});

test("ear ladder: a session silent past every limit tells the app (a note) but sends no push (#1916); a real note still pushes", async t => {
  const seen = [], h2 = http2.createServer();
  h2.on("stream", (stream, headers) => { let body = ""; stream.on("data", c => { body += c; }); stream.on("end", () => { seen.push(JSON.parse(body || "{}")); stream.respond({":status": 200}); stream.end(""); }); });
  await new Promise(r => h2.listen(0, "127.0.0.1", r)); t.after(() => h2.close());
  const apnsDir = tempDir(t, "nr-outage-apns-");
  const {privateKey} = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"});
  writeFileSync(path.join(apnsDir, "AuthKey_KEY1234567.p8"), privateKey.export({type: "pkcs8", format: "pem"}));
  writeFileSync(path.join(apnsDir, "config.json"), JSON.stringify({keyId: "KEY1234567", teamId: "TEAM123456"}));
  const b = await plainBridge(t, {BRIDGE_APNS_DIR: apnsDir, BRIDGE_APNS_TEST_HOST: "http://127.0.0.1:" + h2.address().port, BRIDGE_OWED_NEW_MS: "100", BRIDGE_ALARM_DEAF_MS: "300", BRIDGE_EAR_SWEEP_MS: "100", BRIDGE_STOP_GRACE_MS: "100"});
  assert.equal((await fetch(b.B + "/v1/apns/register", {method: "POST", headers: {...b.H, "x-nr-app": "chat"}, body: JSON.stringify({app: "chat", bundleId: "com.example.chat", token: "ab".repeat(32), env: "development"})})).status, 200);
  await fetch(b.B + "/v1/ai-session", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", pid: process.pid})});
  await fetch(b.B + "/v1/ai-session/heartbeat", {method: "POST", headers: b.H, body: JSON.stringify({session: "sess-1", event: "Stop", pid: process.pid})});
  await sleep(200);
  await b.post("/v1/terminal", {text: "hello?", app: "chat"});
  const told = await waitFor(async () => (await b.get("/v1/inbox?app=chat")).notes.find(n => n.outage === "deaf"), 3000);
  assert.ok(told, "the app still shows the outage note");
  await sleep(600);
  assert.equal(seen.length, 0, "no push for it");
  await b.post("/v1/inbox", {text: "all done", from: "terminal", app: "chat"});
  await waitFor(async () => seen.length ? true : null, 3000);
  assert.equal(seen.length, 1, "an ordinary note still pushes");
});

// ---------------------------------------------------------------- browser lock (work-ready plan B2)
function rawReq(port, method, p, headers = {}, body) { // node:http, so a test can send any Host, Origin or Sec-Fetch-Site
  return new Promise((resolve, reject) => {
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {...(body != null ? {"content-type": "application/json"} : {}), ...headers}}, res => {
      let t = ""; res.on("data", d => { t += d; }); res.on("end", () => resolve({status: res.statusCode, headers: res.headers, text: t}));
    });
    r.on("error", reject);
    if (body != null) r.write(typeof body === "string" ? body : JSON.stringify(body));
    r.end();
  });
}
const acHeaders = h => Object.keys(h).filter(k => k.startsWith("access-control-")).sort();

test("browser lock: --web none refuses Origin, Sec-Fetch-Site, OPTIONS and a foreign Host (no row, no CORS header); the same POST with none of those is 200", async t => {
  const b = await plainBridge(t, {}, ["--no-claude", "--web", "none"]);
  const rows = async () => (await rawReq(b.port, "GET", "/v1/terminal?since=0&app=chat")).text;
  const before = JSON.parse(await rows()).msgs.length;
  const msg = {app: "chat", text: "from a web page"};
  let r = await rawReq(b.port, "POST", "/v1/terminal", {origin: "https://example.org"}, msg);
  assert.equal(r.status, 403); assert.deepEqual(acHeaders(r.headers), [], "no access-control-* header on a refusal");
  r = await rawReq(b.port, "POST", "/v1/terminal", {"sec-fetch-site": "cross-site"}, msg);
  assert.equal(r.status, 403);
  r = await rawReq(b.port, "GET", "/v1/terminal?since=0", {origin: "https://example.org"});
  assert.equal(r.status, 403); assert.deepEqual(acHeaders(r.headers), []);
  r = await rawReq(b.port, "OPTIONS", "/v1/terminal", {origin: "https://example.org", "access-control-request-method": "POST"});
  assert.equal(r.status, 403); assert.deepEqual(acHeaders(r.headers), []);
  r = await rawReq(b.port, "OPTIONS", "/v1/terminal");
  assert.equal(r.status, 403, "OPTIONS is refused even without an Origin");
  r = await rawReq(b.port, "POST", "/v1/terminal", {host: "evil.example:" + b.port}, msg);
  assert.equal(r.status, 403, "DNS rebinding: a foreign Host name");
  r = await rawReq(b.port, "GET", "/health", {origin: "https://example.org"});
  assert.equal(r.status, 403, "the lock comes before /health");
  r = await rawReq(b.port, "GET", "/v1/terminal?since=0", {"sec-fetch-site": "none"});
  assert.equal(r.status, 200, "Sec-Fetch-Site: none (a typed URL) is not a page");
  assert.equal(JSON.parse(await rows()).msgs.length, before, "no refused request added a row");
  for (const host of ["127.0.0.1:" + b.port, "localhost:" + b.port, "[::1]:" + b.port, "100.64.0.9:" + b.port]) {
    r = await rawReq(b.port, "GET", "/health", {host});
    assert.equal(r.status, 200, host);
  }
  r = await rawReq(b.port, "POST", "/v1/terminal", {}, msg);
  assert.equal(r.status, 200, r.text); assert.deepEqual(acHeaders(r.headers), [], "an allowed answer carries no CORS header either");
  assert.equal(JSON.parse(await rows()).msgs.length, before + 1);
});

test("browser lock: BRIDGE_HOSTS names extra Host names; an unknown --web value means none; BRIDGE_WEB=none works; the banner says so", async t => {
  const b = await plainBridge(t, {BRIDGE_HOSTS: "my-mac.example.ts.net"}, ["--no-claude", "--web", "banana"]);
  assert.equal((await rawReq(b.port, "GET", "/health", {host: "my-mac.example.ts.net"})).status, 200);
  assert.equal((await rawReq(b.port, "GET", "/health", {host: "other.example.ts.net"})).status, 403);
  assert.equal((await rawReq(b.port, "GET", "/health", {origin: "https://example.org"})).status, 403, "banana locks");
  assert.match(b.out(), /web pages:   refused \(did not understand --web\/BRIDGE_WEB banana\)/);
  const e = await plainBridge(t, {BRIDGE_WEB: "none"}, ["--no-claude"]);
  assert.equal((await rawReq(e.port, "OPTIONS", "/v1/terminal")).status, 403);
  assert.match(e.out(), /web pages:   refused\n/);
});

test("browser lock: open (the default, home) is unchanged: preflight 204 with today's four headers, a POST with an Origin is 200 with allow-origin *", async t => {
  const b = await plainBridge(t);
  assert.match(b.out(), /web pages:   allowed \(any origin\)/);
  const pre = await rawReq(b.port, "OPTIONS", "/v1/terminal", {origin: "https://other.example", "access-control-request-method": "POST"});
  assert.equal(pre.status, 204);
  assert.equal(pre.headers["access-control-allow-origin"], "*");
  assert.equal(pre.headers["access-control-allow-methods"], "GET, POST, PUT, DELETE, OPTIONS");
  assert.equal(pre.headers["access-control-allow-headers"], "*");
  assert.equal(pre.headers["access-control-expose-headers"], "x-nr-job, x-nr-session-epoch");
  assert.deepEqual(acHeaders(pre.headers), ["access-control-allow-headers", "access-control-allow-methods", "access-control-allow-origin", "access-control-expose-headers"]);
  const r = await rawReq(b.port, "POST", "/v1/terminal", {origin: "https://other.example", "sec-fetch-site": "cross-site", host: "mac.example.ts.net"}, {app: "chat", text: "from the web app"});
  assert.equal(r.status, 200); assert.equal(r.headers["access-control-allow-origin"], "*");
  const g = await rawReq(b.port, "GET", "/v1/terminal?since=0", {origin: "https://other.example"});
  assert.equal(g.status, 200); assert.equal(g.headers["access-control-allow-origin"], "*");
});

// ---------------------------------------------------------------- helper off means off (work-ready plan B1)
// The run from the plan's section 2, kept: a logging fake claude (tests/helpers/fake-claude-log.sh, never the real
// CLI) counts every call the bridge makes, --version included.
const FAKE_CLAUDE_LOG = new URL("./helpers/fake-claude-log.sh", import.meta.url).pathname;
async function helperCalls(t, env, args) {
  const dir = tempDir(t, "nr-helper-off-"), log = path.join(dir, "calls.log");
  const b = await plainBridge(t, {CLAUDE_BIN: FAKE_CLAUDE_LOG, FAKE_CLAUDE_LOG: log, ...env}, args);
  const post = (p, o, h) => fetch(b.B + p, {method: "POST", headers: {...b.H, ...(h || {})}, body: JSON.stringify(o)});
  await post("/v1/terminal", {app: "chat", text: "what does the README say?"});
  await post("/v1/terminal", {app: "front-desk", src: "chat", text: "[Chat] a front desk question"});
  const comp = await post("/v1/chat/completions", {model: "claude-code", messages: [{role: "user", content: "hi"}]}, {"x-nr-song": "song-x"});
  const compact = await post("/v1/sessions/song-x/compact", {});
  await post("/v1/terminal", {app: "chat", text: "restart claude"});
  await sleep(1500); // a quick answer or route judge would have started by now
  const lines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  return {lines, comp: comp.status, compBody: await comp.text(), compact: compact.status, out: b.out(), state: b.state};
}

test("helper off means off: --no-claude, --claude off, BRIDGE_CLAUDE=off|no|0 and an unknown value start the fake claude zero times; a claude-code request is 503, not a local model", async t => {
  for (const [env, args, note] of [[{}, ["--no-claude"], ""], [{}, ["--claude", "off"], ""], [{BRIDGE_CLAUDE: "off"}, [], ""], [{BRIDGE_CLAUDE: "no"}, [], ""], [{BRIDGE_CLAUDE: "0"}, [], ""],
    [{BRIDGE_CLAUDE: "banana"}, [], "BRIDGE_CLAUDE=banana"], [{}, ["--claude", "Banana"], "--claude banana"]]) {
    const r = await helperCalls(t, env, args);
    const what = JSON.stringify(env) + " " + args.join(" ");
    assert.deepEqual(r.lines, [], what + ": the fake claude was never called");
    assert.equal(r.comp, 503, what); assert.match(r.compBody, /Let Roundhouse answer my apps/);
    assert.equal(r.compact, 503, what);
    assert.ok(existsSync(path.join(r.state, "keeper.restart")), what + ": restart claude still writes keeper.restart");
    if (note) assert.match(r.out, new RegExp("claude code: off \\(did not understand " + note.replace(/[-=]/g, "\\$&") + "\\)"), what);
    else assert.match(r.out, /claude code: off\n/, what);
  }
});

test("helper off means off, the control: no setting at all (home's default) and --claude read do start the fake claude", async t => {
  for (const [env, args] of [[{}, []], [{}, ["--claude", "read"]], [{BRIDGE_CLAUDE: "read"}, []]]) {
    const r = await helperCalls(t, env, args);
    assert.ok(r.lines.length >= 2, JSON.stringify(env) + " " + args.join(" ") + ": --version and at least one turn: " + r.lines.length);
    assert.equal(r.lines[0], "--version");
    assert.match(r.out, /claude code: yes/);
  }
});

// ---- the Changes panel (#1977, docs/plans/2026-12-09-changes-panel.md): routes, the hint on /v1/todos, change waits, privacy
import http2 from "node:http2";
import crypto from "node:crypto";
import {testPort} from "./helpers/port.mjs";
import {profileFree} from "./helpers/profile-free.mjs";
function changesBridge(t, env = {}) {
  const jobs = tempDir(t, "nr-changes-"), port = testPort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, ...env}});
    const B = {port, base: "http://127.0.0.1:" + port, jobs, state: path.join(jobs, "state"), out: ""};
    stopFirst(t, child);
    child.stdout.on("data", d => { B.out += d; if (/jobs:/.test(B.out)) resolve(B); });
    child.stderr.on("data", d => { B.out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + B.out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + B.out)), BRIDGE_START_MS).unref(); // a loaded runner can take seconds to start a bridge
  });
}
const changesCli = (port, ...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), ...args], {stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { out += d; });
  c.on("exit", code => resolve({code, out}));
});
const JH = {"content-type": "application/json"}, TAILNET_H = {...JH, "tailscale-user-login": "someone@example.test"};

test("bridge changes: no changes.json and no `changes` key until the first write; the hint on both answers; gone after the last remove; tailnet writes 403", async t => {
  const B = await changesBridge(t);
  const todos = async q => (await fetch(B.base + "/v1/todos" + (q || ""))).json();
  const post = (body, h = JH) => fetch(B.base + "/v1/changes", {method: "POST", headers: h, body: JSON.stringify(body)});
  const remove = (id, h = JH) => fetch(B.base + "/v1/changes/" + encodeURIComponent(id) + "/action", {method: "POST", headers: h, body: JSON.stringify({action: "remove"})});
  await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "a to-do"})});
  const before = await (await fetch(B.base + "/v1/todos")).text();
  assert.ok(!("changes" in JSON.parse(before))); assert.ok(!existsSync(path.join(B.state, "changes.json")));
  assert.deepEqual(await (await fetch(B.base + "/v1/changes")).json(), {last: 0, changes: []});
  assert.ok(!existsSync(path.join(B.state, "changes.json")), "a GET writes nothing");
  assert.equal((await post({id: "a!1", title: "A", state: "open"}, TAILNET_H)).status, 403);
  assert.equal((await post({id: "a!1", title: "A", state: "open"}, {...JH, origin: "https://evil.example"})).status, 403);
  assert.equal((await fetch(B.base + "/v1/changes", {headers: {"tailscale-user-login": "someone@example.test"}})).status, 200, "a tailnet GET is allowed");
  assert.equal(await (await fetch(B.base + "/v1/todos")).text(), before, "a refused write changes nothing");
  const w = await post({id: "a!1", title: "A", state: "open"});
  assert.equal(w.status, 200);
  const wj = await w.json();
  assert.equal(wj.changes[0].id, "a!1"); assert.equal(wj.written, 1);
  const full = await todos();
  assert.equal(full.changes, wj.last);
  assert.deepEqual(await todos("?since=" + full.last), {last: full.last, unchanged: true, changes: wj.last}, "the unchanged answer carries the hint too");
  assert.equal((await remove("a!1", TAILNET_H)).status, 403);
  assert.equal((await remove("nope!1")).status, 404);
  assert.equal((await remove("a!1")).status, 200);
  assert.ok(!("changes" in await todos()), "the last row removed: the key is gone");
  assert.equal((await post({id: "x!1", title: "t", state: "open", pad: "y".repeat(1024 * 1024)})).status, 413, "1 MB at most");
  assert.equal((await post({id: "x!1", title: "t", state: "open", url: "javascript:alert(1)"})).status, 400);
  const many = Array.from({length: 101}, (_, k) => ({id: "m!" + k, title: "t", state: "open"}));
  assert.equal((await post({changes: many})).status, 400, "at most 100 in one request");
  // the CLI
  const u = await changesCli(B.port, "--change-upsert", "shop-api!40", "--title", "Quota core", "--state", "open", "--source", "feature/quota-core", "--target", "main", "--repo", "shop-api");
  assert.equal(u.code, 0, u.out); assert.match(u.out, /change shop-api!40: open/);
  const again = await changesCli(B.port, "--change-upsert", "shop-api!40", "--state", "open");
  assert.match(again.out, /\(no change\)/);
  assert.equal((await changesCli(B.port, "--change-upsert", "shop-api!41", "--title", "Add rate limiter", "--state", "open", "--target", "feature/quota-core", "--repo", "shop-api", "--pipeline", "failed", "--comments", "3/7")).code, 0);
  assert.equal((await changesCli(B.port, "--changes-names", "--one", "MR", "--many", "MRs")).code, 0);
  const list = await changesCli(B.port, "--change-list");
  assert.equal(list.out.trim(), "shop-api!40 [open] Quota core · feature/quota-core → main\n  shop-api!41 [open] Add rate limiter · → !40, then main · pipeline failed · comments 3/7");
  const lj = JSON.parse((await changesCli(B.port, "--change-list", "--json")).out);
  assert.deepEqual(lj.map(c => [c.id, c.depth]), [["shop-api!40", 0], ["shop-api!41", 1]]);
  const view = await (await fetch(B.base + "/v1/changes")).json();
  assert.deepEqual(view.names, {one: "MR", many: "MRs"}); assert.ok(view.checkedAt > 0);
  assert.deepEqual(await (await fetch(B.base + "/v1/changes?since=" + view.last)).json(), {last: view.last, unchanged: true, checkedAt: view.checkedAt});
  const bad = await changesCli(B.port, "--change-upsert", "shop-api!41", "--state", "shipped");
  assert.equal(bad.code, 1); assert.match(bad.out, /state is/);
  assert.equal((await changesCli(B.port, "--change-remove", "shop-api!41")).code, 0);
});

test("bridge changes: a to-do waiting on a change turns ready in the request that reports the merge; the log holds the id and the state, never the title", async t => {
  const B = await changesBridge(t);
  const up = body => fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify(body)}).then(r => r.json());
  await up({id: "A!1", title: "Secret title words", state: "open", source: "secret-branch-x", target: "main"});
  const added = await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "T", kind: "for-claude", blockedBy: ["change:A!1"]})})).json();
  const T = added.todo.id;
  assert.deepEqual(added.todo.waits, [{change: "A!1", label: "!1"}]);
  assert.match((await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "x", blockedBy: ["change:none!9"]})})).json()).error.message, /no change none!9: upsert it first/);
  const v = await (await fetch(B.base + "/v1/todos")).json();
  assert.deepEqual(await (await fetch(B.base + "/v1/todos?since=" + v.last)).json(), {last: v.last, unchanged: true, changes: v.changes});
  const ready = await changesCli(B.port, "--todo-list", "--ready", "--kind", "for-claude");
  assert.doesNotMatch(ready.out, new RegExp("#" + T + " "));
  assert.match((await changesCli(B.port, "--todo-list")).out, /waits on change A!1/);
  await up({id: "A!1", state: "merged"});
  const w = await (await fetch(B.base + "/v1/todos?since=" + v.last)).json();
  assert.ok(!w.unchanged);
  const row = w.todos.find(x => x.id === T);
  assert.deepEqual([row.waits, row.readyAt > 0], [undefined, true]);
  assert.match((await changesCli(B.port, "--todo-list", "--ready", "--kind", "for-claude")).out, new RegExp("#" + T + " "));
  const term = await (await fetch(B.base + "/v1/terminal?since=0&app=chat")).json();
  assert.deepEqual(term.msgs.filter(m => m.kind === "todoready").map(m => m.todo.id), [T], "TODO READY, as for any wait");
  await new Promise(r => setTimeout(r, 100));
  assert.match(B.out, /change A!1: open\n/); assert.match(B.out, /change A!1: open → merged/);
  assert.doesNotMatch(B.out, /Secret title|secret-branch/);
});

test("bridge changes: a changes.json that does not parse leaves a change wait blocked and unmarked (GET and the timed settle); writes refuse rather than overwrite it", async t => {
  const B = await changesBridge(t, {BRIDGE_AGENTS_SWEEP_MS: "150"});
  await fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify({id: "A!1", title: "A", state: "open"})});
  const T = (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "T", blockedBy: ["change:A!1"]})})).json()).todo.id;
  writeFileSync(path.join(B.state, "changes.json"), "{");
  await sleep(600);
  const row = (await (await fetch(B.base + "/v1/todos")).json()).todos.find(x => x.id === T);
  assert.deepEqual(row.waits, [{change: "A!1", label: "!1"}]);
  assert.equal((await fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify({id: "A!1", state: "merged"})})).status, 500);
  assert.equal(readFileSync(path.join(B.state, "changes.json"), "utf8"), "{");
});

// Privacy 2: forge text lives in changes.json and GET /v1/changes and nowhere else (every other state file, every other GET,
// the server's output, the APNs stub's request log).
test("bridge changes privacy: the sentinel word is only in changes.json and GET /v1/changes; nothing reaches APNs", async t => {
  const seen = [], h2 = http2.createServer();
  h2.on("stream", (stream, headers) => { let body = ""; stream.on("data", c => { body += c; }); stream.on("end", () => { seen.push({headers, body}); stream.respond({":status": 200}); stream.end(""); }); });
  await new Promise(r => h2.listen(0, "127.0.0.1", r)); t.after(() => h2.close());
  const apnsDir = tempDir(t, "nr-changes-apns-");
  const {privateKey} = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"});
  writeFileSync(path.join(apnsDir, "AuthKey_KEY1234567.p8"), privateKey.export({type: "pkcs8", format: "pem"}));
  writeFileSync(path.join(apnsDir, "config.json"), JSON.stringify({keyId: "KEY1234567", teamId: "TEAM123456"}));
  const B = await changesBridge(t, {BRIDGE_APNS_DIR: apnsDir, BRIDGE_APNS_TEST_HOST: "http://127.0.0.1:" + h2.address().port, BRIDGE_AGENTS_SWEEP_MS: "150"});
  const S = "ZZSENTINEL";
  for (const app of ["chat", "chat"]) assert.equal((await fetch(B.base + "/v1/apns/register", {method: "POST", headers: {"x-nr-app": app}, body: JSON.stringify({app, bundleId: "com.example." + app.replace("-", ""), token: (app === "chat" ? "ab" : "cd").repeat(32), env: "development"})})).status, 200);
  assert.equal((await fetch(B.base + "/v1/agents", {method: "POST", headers: JH, body: JSON.stringify({id: "w1", event: "start", label: "Builder"})})).status, 200);
  assert.equal((await fetch(B.base + "/v1/agents", {method: "POST", headers: JH, body: JSON.stringify({id: "w2", event: "start", label: "Branch builder", branch: "plain-branch"})})).status, 200); // #2001: joined by branch
  const row = {id: "z!41", title: "Title " + S, state: "open", url: "https://forge.example/" + S + "/41", repo: "repo-" + S, source: "src-" + S, target: "tgt-" + S, base: "base-" + S,
    author: "author-" + S, agent: "nobody-" + "x", agentLabel: "label " + S, pipeline: "failed", role: "review",
    comments: {open: 1, total: 1, latest: [{author: "a-" + S, text: "text " + S, where: "file-" + S + ":1"}]}};
  const w = await fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify({changes: [row, {id: "z!42", title: "Child " + S, state: "draft", repo: "repo-" + S, source: "kid-" + S, target: "src-" + S, agent: "w1"}]})});
  assert.equal(w.status, 200);
  assert.equal((await fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify({id: "z!44", title: "Branch " + S, state: "open", url: "https://forge.example/" + S + "/44", source: "plain-branch", target: "main"})})).status, 200);
  const agentRows = (await (await fetch(B.base + "/v1/agents")).json()).agents;
  assert.deepEqual(agentRows.filter(a => a.change).map(a => [a.id, a.change]).sort(), [["w1", "z!42"], ["w2", "z!44"]], "#2001: the agents' rows hold the change id only; title and url are joined by the clients");
  // role (#1997) is an enum: a bad one holding the word is refused, and the refusal neither echoes nor stores it
  const bad = await fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify({id: "z!43", title: "t", state: "open", role: S})});
  assert.equal(bad.status, 400); assert.ok(!(await bad.text()).includes(S), "the refusal does not echo the role");
  assert.deepEqual(Object.fromEntries((await (await fetch(B.base + "/v1/changes")).json()).changes.map(c => [c.id, c.role])), {"z!41": "review", "z!42": "mine", "z!44": "mine"}, "served: review as written, mine for a row written with none");
  const T = (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "Wait for it", kind: "for-claude", blockedBy: ["change:z!41"]})})).json()).todo.id;
  const U = (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "Also waits", blockedBy: ["change:z!42"]})})).json()).todo.id;
  const Y = (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "Your turn row", blockedBy: ["change:z!41"]})})).json()).todo.id; // O3: its push must carry no forge text
  const walk = d => readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const check = async when => {
    await sleep(500); // timed settles and prunes run
    assert.ok((await (await fetch(B.base + "/v1/changes")).text()).includes(S), "served to the apps");
    assert.ok(readFileSync(path.join(B.state, "changes.json"), "utf8").includes(S), "stored");
    for (const p of ["/v1/todos", "/v1/todos?since=0", "/v1/todos/graph", "/v1/todos/graph?days=90", "/v1/agents", "/v1/status", "/v1/terminal?since=0", "/v1/terminal?since=0&app=chat", "/v1/terminal?since=0&app=chat", "/health", "/v1/inbox?since=0", "/v1/jobs"]) {
      const body = await (await fetch(B.base + p)).text();
      assert.ok(!body.includes(S), when + ": " + p + " holds the sentinel");
    }
    for (const f of [...walk(B.jobs), ...walk(apnsDir)]) if (path.basename(f) !== "changes.json") {
      let text = ""; try { text = readFileSync(f).toString("utf8"); } catch (err) { if (err.code !== "ENOENT") throw err; } // a write's <name>.<pid>.tmp renamed away since the walk
      assert.ok(!text.includes(S), when + ": " + f + " holds the sentinel");
    }
    assert.ok(!B.out.includes(S), when + ": the server's output holds the sentinel");
  };
  await check("while waiting");
  const gn = (await (await fetch(B.base + "/v1/todos/graph")).json()).nodes; // the graph (#1980) draws both changes by ref, so the check above read real change boxes
  assert.deepEqual(gn.filter(x => x.type === "change").map(x => [x.id, x.label]), [["c:z!41", "!41"], ["c:z!42", "!42"]]);
  assert.ok((await (await fetch(B.base + "/v1/todos")).json()).todos.find(x => x.id === T).waits.length === 1);
  await fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify({id: "z!41", state: "merged"})});
  await fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify({id: "z!42", state: "closed"})});
  await fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify({names: {one: "MR", many: "MRs"}})});
  const after = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  assert.ok(after.find(x => x.id === T).readyAt > 0, "the merge made it ready");
  assert.equal(after.find(x => x.id === U).waits[0].problem, "closed", "the closed one is still a stored wait");
  assert.deepEqual((await (await fetch(B.base + "/v1/todos/graph")).json()).nodes.filter(x => x.type === "change"), [{id: "c:z!42", type: "change", change: "z!42", label: "!42", problem: "closed"}], "the closed change is still a box: ref and state, no title");
  await check("after the merge");
  // O3 + O5: the merge made one for-you row ready, so exactly one push went out: "Your turn" + the row's own title, the badge,
  // and nothing of the change (no title, ref, url, repo, label)
  assert.equal(seen.length, 1, "no push for a change; one Your turn for the row");
  const j = JSON.parse(seen[0].body);
  assert.deepEqual(Object.keys(j).sort(), ["aps", "todo"]); assert.equal(j.todo, Y);
  assert.deepEqual(Object.keys(j.aps).sort(), ["alert", "badge", "interruption-level", "sound", "thread-id"]);
  assert.deepEqual(j.aps.alert, {title: "Your turn", body: "Your turn row"});
  assert.ok(!seen.some(x => x.body.includes(S) || JSON.stringify(x.headers).includes(S) || x.body.includes("!41")), "no forge text in any push");
});

test("browser lock: a page polling every second logs its refusal once a minute, not once a poll (code review of work-ready batch 1, should-fix 5)", async t => {
  const b = await plainBridge(t, {}, ["--no-claude", "--web", "none"]);
  for (let i = 0; i < 12; i++) assert.equal((await rawReq(b.port, "GET", "/v1/terminal?since=" + i, {origin: "https://example.org"})).status, 403);
  assert.equal((await rawReq(b.port, "POST", "/v1/terminal", {origin: "https://example.org"}, {text: "x"})).status, 403);
  await sleep(200);
  const lines = b.out().split("\n").filter(l => /web request refused/.test(l));
  assert.equal(lines.filter(l => /GET \/v1\/terminal/.test(l)).length, 1, "twelve polls (different query strings), one line:\n" + lines.join("\n"));
  assert.equal(lines.filter(l => /POST \/v1\/terminal/.test(l)).length, 1, "another kind still gets its own line");
});

// ---- Changes filters (#1998, the plan's "Filters" and "Review (Filters)")
const fpost = (B, body, h = JH) => fetch(B.base + "/v1/changes/filters", {method: "POST", headers: h, body: typeof body === "string" ? body : JSON.stringify(body)});
const cpost = (B, body) => fetch(B.base + "/v1/changes", {method: "POST", headers: JH, body: JSON.stringify(body)}).then(r => r.json());
const NEWT = () => new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();

test("bridge errors carry a code; a replyTo the bridge does not take is a 400 bad-reply and nothing is sent (to-do #195)", async t => {
  const B = await changesBridge(t);
  const send = body => fetch(B.base + "/v1/terminal?app=chat", {method: "POST", headers: JH, body: JSON.stringify(body)});
  const before = (await (await fetch(B.base + "/v1/inbox?since=0&app=chat")).json()).last;
  for (const replyTo of [{kind: "todo", id: 999}, {kind: "change", change: "nope!1"}, {kind: "note"}]) {
    const r = await send({text: "hello", app: "chat", replyTo});
    assert.equal(r.status, 400, JSON.stringify(replyTo));
    assert.equal((await r.json()).error.code, "bad-reply");
  }
  const note = await fetch(B.base + "/v1/inbox", {method: "POST", headers: JH, body: JSON.stringify({text: "x", replyTo: {kind: "todo", id: 999}})});
  assert.equal(note.status, 400); assert.equal((await note.json()).error.code, "bad-reply");
  assert.equal((await (await fetch(B.base + "/v1/inbox?since=0&app=chat")).json()).last, before, "nothing was added");
  const bad = await fetch(B.base + "/v1/inbox", {method: "POST", headers: JH, body: "{"});
  assert.deepEqual(await bad.json(), {error: {message: "bad JSON", code: "bad-request"}});
});

test("bridge change filters dry run (to-do #195): the count the sweep would take, a to-do's wait kept, nothing changed; reset and an empty list are 400", async t => {
  const B = await changesBridge(t);
  await cpost(B, {id: "old-tool!1", title: "waited", state: "open", repo: "old-tool", updated: NEWT()});
  await cpost(B, {id: "old-tool!2", title: "unwaited", state: "open", repo: "old-tool", updated: NEWT()});
  await cpost(B, {id: "shop-api!1", title: "fine", state: "open", repo: "shop-api", updated: NEWT()});
  await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "after the merge", kind: "for-claude", blockedBy: ["change:old-tool!1"]})});
  const dry = body => fetch(B.base + "/v1/changes/filters/dry-run", {method: "POST", headers: JH, body: JSON.stringify(body)});
  const before = await (await fetch(B.base + "/v1/changes")).json();
  const r = await dry({patches: [{ignoreAdd: ["old-tool"]}, {ignoreAdd: ["shop-api"]}, {maxAgeDays: 30}]});
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j.leave, [{leave: 1, repo: 1, age: 0, ids: ["old-tool!2"]}, {leave: 1, repo: 1, age: 0, ids: ["shop-api!1"]}, {leave: 0, repo: 0, age: 0, ids: []}]);
  assert.equal(j.last, before.last);
  assert.deepEqual(await (await fetch(B.base + "/v1/changes")).json(), before, "nothing changed");
  for (const bad of [{patches: []}, {patches: [{reset: true}]}, {}, {patches: [{ignoreAdd: ["a b"]}]}]) assert.equal((await dry(bad)).status, 400, JSON.stringify(bad));
});

test("bridge change filters: a waited row stays (pin wait) while an unwaited one goes; the merge readies the to-do and the same request removes the row; undo brings both back", async t => {
  const B = await changesBridge(t);
  await cpost(B, {id: "old-tool!1", title: "waited", state: "open", repo: "old-tool", updated: NEWT()});
  await cpost(B, {id: "old-tool!2", title: "unwaited", state: "open", repo: "old-tool", updated: NEWT()});
  await cpost(B, {id: "shop-api!1", title: "fine", state: "open", repo: "shop-api", updated: NEWT()});
  const T = (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "after the merge", kind: "for-claude", blockedBy: ["change:old-tool!1"]})})).json()).todo.id;
  const add = await changesCli(B.port, "--change-filters", "--ignore-add", "old-tool");
  assert.equal(add.code, 0, add.out); assert.match(add.out, /ignored repos: old-tool/); assert.match(add.out, /hidden now: 1 ignored/); assert.match(add.out, /kept: old-tool!1 \(wait, ignored repo\)/);
  let v = await (await fetch(B.base + "/v1/changes")).json();
  assert.deepEqual(v.changes.map(c => [c.id, c.pin || "", c.filtered || ""]), [["shop-api!1", "", ""], ["old-tool!1", "wait", "repo"]].sort((a, b) => v.changes.findIndex(c => c.id === a[0]) - v.changes.findIndex(c => c.id === b[0])));
  assert.deepEqual([v.filters, v.hidden], [{ignoreRepos: ["old-tool"], maxAgeDays: 365}, {repo: 1}]);
  assert.match((await changesCli(B.port, "--change-list")).out, /old-tool!1 \[open\] waited · kept \(wait, ignored repo\)/);
  const json = JSON.parse((await changesCli(B.port, "--change-filters", "--json")).out);
  assert.deepEqual(json, {ignoreRepos: ["old-tool"], maxAgeDays: 365, held: v.changes.map(c => c.id)}, "the poll's read: held = what the bridge stores");
  // an old poll still sends the unwaited row every round: skipped, counted, never stored
  const round = await cpost(B, {changes: [{id: "old-tool!2", title: "unwaited", state: "open", repo: "old-tool", updated: NEWT()}, {id: "shop-api!1", title: "fine", state: "open", repo: "shop-api", updated: NEWT()}]});
  assert.deepEqual(round.skipped, {repo: 1}); assert.deepEqual((await (await fetch(B.base + "/v1/changes")).json()).hidden, {repo: 1}, "a batch replaces hidden with what it left out");
  const single = await changesCli(B.port, "--change-upsert", "old-tool!7", "--title", "by hand", "--state", "open", "--repo", "old-tool");
  assert.equal(single.code, 0); assert.match(single.out, /change old-tool!7: not stored \(filtered: repo\)/);
  // the merge: T turns ready and the row is swept in the same request; T is not "gone"
  await cpost(B, {changes: [{id: "old-tool!1", title: "waited", state: "merged", repo: "old-tool", updated: NEWT()}]});
  v = await (await fetch(B.base + "/v1/changes")).json();
  assert.deepEqual(v.changes.map(c => c.id), ["shop-api!1"], "swept once the wait ended");
  const todo = (await (await fetch(B.base + "/v1/todos")).json()).todos.find(x => x.id === T);
  assert.ok(todo.readyAt > 0 && !todo.waits, "ready, not gone");
  assert.match((await changesCli(B.port, "--todo-list", "--ready", "--kind", "for-claude")).out, new RegExp("#" + T + " "));
  // undo: the next round stores both again
  assert.equal((await changesCli(B.port, "--change-filters", "--ignore-remove", "old-tool")).code, 0);
  await cpost(B, {changes: [{id: "old-tool!1", title: "waited", state: "merged", repo: "old-tool", updated: NEWT()}, {id: "old-tool!2", title: "unwaited", state: "open", repo: "old-tool", updated: NEWT()}]});
  v = await (await fetch(B.base + "/v1/changes")).json();
  assert.deepEqual(v.changes.map(c => c.id).sort(), ["old-tool!1", "old-tool!2", "shop-api!1"]);
  assert.ok(!("hidden" in v), "nothing hidden after the undo round");
  assert.match(B.out, /change filters: 1 repo ignored, older than 365 days/);
  assert.match(B.out, /changes: 1 removed by filters/);
});

test("should-fix 2: done then undo on a to-do that waits on a filtered change: the swept change comes back and the wait is not gone", async t => {
  const B = await changesBridge(t);
  await cpost(B, {id: "old-tool!1", title: "waited", state: "open", repo: "old-tool", updated: NEWT()});
  const T = (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "after it", kind: "for-claude", blockedBy: ["change:old-tool!1"]})})).json()).todo.id;
  assert.equal((await fpost(B, {ignoreAdd: ["old-tool"]})).status, 200);
  const act = a => fetch(B.base + "/v1/todos/" + T + "/action", {method: "POST", headers: JH, body: JSON.stringify({action: a})});
  assert.equal((await act("done")).status, 200);
  await cpost(B, {id: "shop-api!1", title: "fine", state: "open", repo: "shop-api", updated: NEWT()}); // a write sweeps: nothing waits on it now
  let v = await (await fetch(B.base + "/v1/changes")).json();
  assert.deepEqual([v.changes.map(c => c.id), v.hidden], [["shop-api!1"], {repo: 1}]);
  assert.equal((await act("undo")).status, 200);
  const todo = (await (await fetch(B.base + "/v1/todos")).json()).todos.find(x => x.id === T);
  assert.deepEqual(todo.waits, [{change: "old-tool!1", label: "!1"}], "waiting again, not gone");
  v = await (await fetch(B.base + "/v1/changes")).json();
  assert.deepEqual(v.changes.map(c => [c.id, c.pin || ""]).sort(), [["old-tool!1", "wait"], ["shop-api!1", ""]]);
  assert.equal(v.hidden, undefined, "taken off the hidden count");
  assert.match(B.out, /changes: 1 brought back/);
  const raw = JSON.parse(readFileSync(path.join(B.state, "changes.json"), "utf8"));
  assert.equal(raw.swept, undefined, "the tombstone went with it");
});

test("code review of the should-fixes: a tombstone past 24 h leaves changes.json on the timer, even with no row left; a young one stays", async t => {
  const B = await changesBridge(t, {BRIDGE_AGENTS_SWEEP_MS: "150"});
  const S = "ZZTOMBSENTINEL", file = path.join(B.state, "changes.json");
  await cpost(B, {id: "old-tool!1", title: S, state: "open", repo: "old-tool", updated: NEWT()});
  assert.equal((await fpost(B, {ignoreAdd: ["old-tool"]})).status, 200);
  await sleep(500); // a few timer rounds: a young tombstone stays
  let raw = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual([raw.changes.length, raw.swept.map(x => x.row.id)], [0, ["old-tool!1"]]);
  assert.ok(!(await (await fetch(B.base + "/v1/changes")).text()).includes(S), "never served");
  raw.swept[0].at = Date.now() - 25 * 3600 * 1000; // as if it was swept 25 hours ago
  writeFileSync(file, JSON.stringify(raw));
  await sleep(600);
  const text = readFileSync(file, "utf8");
  assert.equal(JSON.parse(text).swept, undefined, "the timer took it");
  assert.ok(!text.includes(S), "the ignored repo's text is out of the file");
  assert.deepEqual(JSON.parse(text).hidden, {repo: 1}, "the count stays");
});

test("should-fix 4: an agent pin stops once its agent row is finished more than 7 days, or gone; the agent field stays", async t => {
  const B = await changesBridge(t);
  const now = Date.now();
  writeFileSync(path.join(B.state, "agents.json"), JSON.stringify({last: 3, agents: [
    {id: "old", label: "Old", state: "done", startedAt: now - 9 * 864e5, endedAt: now - 8 * 864e5, finishedAt: now - 8 * 864e5, messages: [], rev: 1},
    {id: "recent", label: "Recent", state: "done", startedAt: now - 3 * 864e5, endedAt: now - 2 * 864e5, finishedAt: now - 2 * 864e5, messages: [], rev: 2},
    {id: "live", label: "Live", state: "running", startedAt: now, messages: [], rev: 3}]}));
  for (const [id, agent] of [["r!1", "old"], ["r!2", "recent"], ["r!3", "live"], ["r!4", "nobody"]]) await cpost(B, {id, title: "t", state: "open", repo: "r", agent, updated: NEWT()});
  assert.equal((await fpost(B, {ignoreAdd: ["r"]})).status, 200);
  const v = await (await fetch(B.base + "/v1/changes")).json();
  assert.deepEqual(v.changes.map(c => [c.id, c.pin]).sort(), [["r!2", "agent"], ["r!3", "agent"]]);
  assert.deepEqual(v.hidden, {repo: 2});
  const raw = JSON.parse(readFileSync(path.join(B.state, "changes.json"), "utf8"));
  assert.deepEqual(raw.swept.map(x => [x.row.id, x.row.agent]).sort(), [["r!1", "old"], ["r!4", "nobody"]], "the field is not erased");
});

test("should-fix 18: after settle links a to-do's from.change, the change's title and url reach neither todos.json, /v1/todos nor the graph", async t => {
  const B = await changesBridge(t);
  const S = "ZZS18SENTINEL";
  const T = (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "from a branch", from: {branch: "feat-s18", repo: "repo18"}})})).json()).todo.id;
  await cpost(B, {id: "repo18!7", title: "Title " + S, url: "https://forge.example/" + S + "/7", state: "open", repo: "repo18", source: "feat-s18", target: "main"});
  const U = (await (await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "waits on it", kind: "for-claude", blockedBy: ["change:repo18!7"]})})).json()).todo.id;
  const todos = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  assert.equal(todos.find(x => x.id === T).from.change, "repo18!7", "settle linked the change by its branch");
  assert.ok(todos.find(x => x.id === U).waits.length === 1);
  for (const p of ["/v1/todos", "/v1/todos?since=0", "/v1/todos/graph", "/v1/todos/graph?days=90"]) assert.ok(!(await (await fetch(B.base + p)).text()).includes(S), p + " holds the change's text");
  assert.ok(!readFileSync(path.join(B.state, "todos.json"), "utf8").includes(S), "todos.json holds the change's text");
  assert.ok((await (await fetch(B.base + "/v1/changes")).text()).includes(S), "(the changes route does serve it)");
});

test("should-fix 3: an unknown --change-* / --todo-* / --agent-* command never starts a server", async t => {
  const port = testPort();
  for (const flag of ["--change-frobnicate", "--changes-nope", "--todo-bogus", "--agent-whatever"]) {
    const r = await changesCli(port, flag, "--json");
    assert.equal(r.code, 2, flag + ": " + r.out);
    assert.match(r.out, /no server was started/);
  }
  assert.equal(await fetch("http://127.0.0.1:" + port + "/health").then(() => "up", () => "down"), "down");
});

test("should-fix 12, 13: clearing an agent's change clears the Changes row's agent; only link events read changes.json", async t => {
  const B = await changesBridge(t);
  const ag = b => fetch(B.base + "/v1/agents", {method: "POST", headers: JH, body: JSON.stringify(b)}).then(r => r.json());
  await ag({id: "w1", event: "start", label: "Builder"});
  await cpost(B, {id: "c!1", title: "t", state: "open", agent: "w1"});
  assert.equal((await ag({id: "w1", event: "status", text: "x"})).agent.change, "c!1");
  await ag({id: "w1", event: "link-change", change: null});
  const c = (await (await fetch(B.base + "/v1/changes")).json()).changes.find(x => x.id === "c!1");
  assert.equal(c.agent, undefined, "the Changes row names no agent now");
  assert.equal((await ag({id: "w1", event: "status", text: "y"})).agent.change, undefined, "and nothing links them again");
  assert.match(B.out, /change c!1: agent cleared/);
  // a change that appears without a write through the bridge (the file edited by hand) is read on a link event only
  await ag({id: "w2", event: "start", label: "Branch", branch: "feat-13"});
  const f = path.join(B.state, "changes.json"), box = JSON.parse(readFileSync(f, "utf8"));
  box.changes.push({id: "c!2", title: "t2", state: "open", source: "feat-13", target: "main", created: 1, rev: ++box.last});
  writeFileSync(f, JSON.stringify(box));
  assert.equal((await ag({id: "w2", event: "status", text: "s"})).agent.change, undefined, "a status event does not read changes.json");
  assert.equal((await ag({id: "w2", event: "update", label: "Branch builder"})).agent.change, "c!2", "an update does (the cache saw the new file)");
});

test("bridge change filters: everything hidden keeps the hint (review R4); with the defaults the 60 s timer sweeps an old row; a bridge that never had a change has no hint and no filters key", async t => {
  const B = await changesBridge(t, {BRIDGE_AGENTS_SWEEP_MS: "150"});
  assert.deepEqual(await (await fetch(B.base + "/v1/changes")).json(), {last: 0, changes: []});
  await cpost(B, {id: "old-tool!1", title: "only row", state: "open", repo: "old-tool", updated: NEWT()});
  const r = await (await fpost(B, {ignoreAdd: ["old-tool"]})).json();
  assert.deepEqual([r.changes, r.hidden, r.filters], [[], {repo: 1}, {ignoreRepos: ["old-tool"], maxAgeDays: 365}], "the same answer says what is hidden");
  const todos = await (await fetch(B.base + "/v1/todos")).json();
  assert.equal(todos.changes, r.last, "the hint outlives the last row");
  // a stored row that grows old: written fresh, then its time moves back by hand (no poll running), the timer takes it
  assert.equal((await fpost(B, {ignoreRemove: ["old-tool"]})).status, 200);
  await cpost(B, {id: "web-app!1", title: "aging", state: "open", repo: "web-app", updated: NEWT()});
  await cpost(B, {id: "web-app!1", updated: new Date(Date.now() - 400 * 24 * 3600 * 1000).toISOString(), keep: false});
  await sleep(600);
  const v = await (await fetch(B.base + "/v1/changes")).json();
  assert.deepEqual([v.changes.map(c => c.id), v.hidden], [[], {age: 1}], "the timer swept it and counted it (the un-ignore dropped the stale repo count: should-fix 1)");
  assert.ok("changes" in await (await fetch(B.base + "/v1/todos")).json());
});

test("bridge change filters: a todos.json that does not parse stops every sweep (timer, write, filters write 500) (review R2)", async t => {
  const B = await changesBridge(t, {BRIDGE_AGENTS_SWEEP_MS: "150"});
  await cpost(B, {id: "old-tool!1", title: "a to-do may wait on it", state: "open", repo: "old-tool", updated: NEWT()});
  await fetch(B.base + "/v1/todos", {method: "POST", headers: JH, body: JSON.stringify({detail: "why + steps", title: "waits", blockedBy: ["change:old-tool!1"]})});
  const stored = readFileSync(path.join(B.state, "changes.json"), "utf8");
  writeFileSync(path.join(B.state, "changes.json"), JSON.stringify({...JSON.parse(stored), filters: {ignoreRepos: ["old-tool"], maxAgeDays: 365}}));
  writeFileSync(path.join(B.state, "todos.json"), "{");
  await sleep(500); // timer ticks
  const r = await fpost(B, {maxAgeDays: 730});
  assert.equal(r.status, 500); assert.match((await r.json()).error.message, /todos\.json does not parse/);
  await cpost(B, {id: "old-tool!1", title: "a to-do may wait on it", state: "open", repo: "old-tool", updated: NEWT()});
  await sleep(400);
  assert.deepEqual((await (await fetch(B.base + "/v1/changes")).json()).changes.map(c => c.id), ["old-tool!1"], "still there");
  assert.equal(JSON.parse(readFileSync(path.join(B.state, "changes.json"), "utf8")).filters.maxAgeDays, 365, "the refused filters write changed nothing");
});

test("bridge change filters gate (review R1): with a decision listener, a tailnet app's JSON patch is 200; Origin 403; text/plain 415; this Mac with Origin 403; reset only from this Mac; no listener: tailnet 403; 30 a minute; 8 KB", async t => {
  const B = await changesBridge(t, {BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort(), BRIDGE_WHOIS: ""});
  await cpost(B, {id: "old-tool!1", title: "x", state: "open", repo: "old-tool", updated: NEWT()});
  const rows = async () => (await (await fetch(B.base + "/v1/changes")).json()).changes.length;
  for (const [h, code, why] of [[{...TAILNET_H, origin: "https://example.org"}, 403, "a page"], [{...TAILNET_H, "sec-fetch-site": "cross-site"}, 403, "a page"],
    [{...TAILNET_H, "content-type": "text/plain"}, 415, "a simple request"], [{...JH, origin: "http://127.0.0.1:" + B.port}, 403, "a page on this Mac"]]) {
    assert.equal((await fpost(B, {ignoreAdd: ["old-tool"]}, h)).status, code, why);
  }
  assert.equal(await rows(), 1, "nothing swept by any refused request");
  assert.equal((await fpost(B, {reset: true}, TAILNET_H)).status, 403, "reset is the CLI's");
  assert.equal((await fetch(B.base + "/v1/changes", {method: "POST", headers: TAILNET_H, body: JSON.stringify({id: "a!1", title: "a", state: "open"})})).status, 403, "the row writes stay this-Mac only");
  const ok = await fpost(B, {ignoreAdd: ["old-tool"]}, TAILNET_H);
  assert.equal(ok.status, 200); assert.equal(await rows(), 0);
  assert.equal((await fpost(B, {reset: true})).status, 200, "reset from this Mac");
  assert.equal((await fpost(B, {ignoreAdd: ["x".repeat(9000)]})).status, 413);
  let last = 0; for (let i = 0; i < 30; i++) last = (await fpost(B, {maxAgeDays: 100 + i})).status;
  assert.equal(last, 429, "30 a minute in all (the requests above count)");
  const N = await changesBridge(t);
  assert.equal((await fpost(N, {ignoreAdd: ["old-tool"]}, TAILNET_H)).status, 403, "no decision listener: this Mac only");
  assert.equal((await fpost(N, {ignoreAdd: ["old-tool"]})).status, 200);
});

// Privacy (#1998): an ignored repo's name (S1) is in changes.json and GET /v1/changes only; a word (S2) on every text field
// of a row in an ignored repo sent by a batch is nowhere at all: no file, no route, no log line, no CLI output, no push.
test("bridge change filters privacy: the ignored name only where the filters live; a filtered row's text nowhere", async t => {
  const seen = [], h2 = http2.createServer();
  h2.on("stream", (stream, headers) => { let body = ""; stream.on("data", c => { body += c; }); stream.on("end", () => { seen.push({headers, body}); stream.respond({":status": 200}); stream.end(""); }); });
  await new Promise(r => h2.listen(0, "127.0.0.1", r)); t.after(() => h2.close());
  const apnsDir = tempDir(t, "nr-filters-apns-");
  const {privateKey} = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"});
  writeFileSync(path.join(apnsDir, "AuthKey_KEY1234567.p8"), privateKey.export({type: "pkcs8", format: "pem"}));
  writeFileSync(path.join(apnsDir, "config.json"), JSON.stringify({keyId: "KEY1234567", teamId: "TEAM123456"}));
  const B = await changesBridge(t, {BRIDGE_APNS_DIR: apnsDir, BRIDGE_APNS_TEST_HOST: "http://127.0.0.1:" + h2.address().port, BRIDGE_AGENTS_SWEEP_MS: "150"});
  assert.equal((await fetch(B.base + "/v1/apns/register", {method: "POST", headers: {"x-nr-app": "chat"}, body: JSON.stringify({app: "chat", bundleId: "com.example.chat", token: "ab".repeat(32), env: "development"})})).status, 200);
  const S1 = "ZZIGNORED", S2 = "ZZFILTERED";
  await cpost(B, {id: "keep!1", title: "a row so the panel exists", state: "open", repo: "keep", updated: NEWT()});
  assert.equal((await changesCli(B.port, "--change-filters", "--ignore-add", "repo-" + S1)).code, 0);
  const row = k => ({id: "repo-" + S1 + "!" + k, title: "Title " + S2, state: "open", url: "https://forge.example/" + S2 + "/" + k, repo: "repo-" + S1, source: "src-" + S2, target: "tgt-" + S2,
    author: "author-" + S2, pipeline: "failed", role: "review", comments: {open: 1, total: 1, latest: [{author: "a-" + S2, text: "text " + S2, where: "file-" + S2 + ":1"}]}});
  const dir = tempDir(t, "nr-filters-sync-");
  writeFileSync(path.join(dir, "rows.json"), JSON.stringify({changes: [row(1), row(2), {...row(3), state: "bad-" + S2}], skipped: {repo: 4}}));
  const sync = await changesCli(B.port, "--change-sync-file", path.join(dir, "rows.json"));
  assert.equal(sync.code, 0, sync.out); assert.ok(!sync.out.includes(S2), "the CLI's answer: counts only"); assert.match(sync.out, /0 of 3 changes written, 3 not stored/);
  rmSync(path.join(dir, "rows.json"));
  await sleep(500);
  assert.deepEqual((await (await fetch(B.base + "/v1/changes")).json()).hidden, {repo: 7});
  const walk = d => readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  for (const p of ["/v1/changes", "/v1/changes?since=0", "/v1/todos", "/v1/todos/graph", "/v1/agents", "/v1/status", "/v1/terminal?since=0", "/v1/inbox?since=0", "/v1/jobs", "/health"]) {
    const body = await (await fetch(B.base + p)).text();
    assert.ok(!body.includes(S2), p + " holds the filtered row's text");
    if (p.startsWith("/v1/changes")) assert.ok(body.includes(S1), p + " serves the ignore list"); else assert.ok(!body.includes(S1), p + " holds the ignored name");
  }
  for (const f of [...walk(B.jobs), ...walk(apnsDir)]) {
    const txt = readFileSync(f).toString("utf8");
    assert.ok(!txt.includes(S2), f + " holds the filtered row's text");
    if (path.basename(f) !== "changes.json") assert.ok(!txt.includes(S1), f + " holds the ignored name");
  }
  assert.ok(!B.out.includes(S2) && !B.out.includes(S1), "the server's output holds neither");
  assert.equal(seen.length, 0, "no push");
});
