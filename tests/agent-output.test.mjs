// tests/agent-output.test.mjs — Show output on an agent's Work row (story #306, bridge/agent-output.mjs): the redactor
// (AC3), the transcript tail's items (AC2: messages and tool names with short summaries, never a tool's result), and
// GET /v1/agents/<id>/output on a throwaway bridge (AC1: the row says it can be read, nothing is read before; AC3: the
// board, the app's board list and the relay lists carry it; AC4: an unreadable one says so plainly). Every transcript
// and secret here is made up; secrets are built at run time so no scanner mistakes them for real ones.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {mkdirSync, writeFileSync} from "node:fs";
import path from "node:path";
import {redactOutput, outputItems, toolSummary, agentOutput, OUTPUT_FAIL, OUTPUT_READ_BYTES} from "../bridge/agent-output.mjs";
import {appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {routeOk as linkRouteOk} from "../board/src/Bridge/Link.js";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const fake = (prefix, n, ch = "Q1w") => prefix + ch.repeat(Math.ceil(n / ch.length)).slice(0, n); // a made-up token of a known shape

test("AC3 redactor: keys, tokens, passwords, Authorization and long hex or base64 runs are masked; plain words and paths stay", () => {
  const cases = {
    openai: "key is " + fake("sk-", 40),
    anthropic: "use " + fake("sk-ant-", 30),
    github: "token " + fake("gh" + "p_", 36),
    slack: "slack " + fake("xo" + "xb-", 24, "12a"),
    aws: "id " + "AK" + "IA" + "ABCDEFGHIJ234567",
    bearer: "curl -H 'Bearer " + fake("", 30, "aZ9") + "'",
    authHeader: "Authorization: Basic " + fake("", 20, "dXN"),
    envKey: "OPENAI_API_KEY=" + fake("", 12, "abc1"),
    envToken: "export TOKEN=hunter2xyz",
    envPassword: "PASSWORD='letmein99'",
    jsonSecret: '{"client_secret": "' + fake("", 16, "s3") + '"}',
    hex: "digest " + "0123456789abcdef".repeat(3),
    base64: "blob " + fake("", 48, "Ab3+"),
  };
  for (const [name, text] of Object.entries(cases)) {
    const out = redactOutput(text);
    assert.match(out, /\[redacted\]/, name + ": " + out);
    for (const word of text.split(/[\s'"{}:=]+/).filter(w => w.length >= 16)) assert.ok(!out.includes(word), name + " leaked " + word);
  }
  for (const plain of ["Edited the login form and ran the tests: 42 pass", "~/dev/app/src/components/LoginForm.purs", "see commit abc1234", "the key: use the second one"]) assert.equal(redactOutput(plain), plain);
});

const line = o => JSON.stringify(o);
const said = (text, at = "2026-12-18T10:00:00.000Z") => line({type: "assistant", timestamp: at, message: {role: "assistant", content: [{type: "text", text}]}});
const used = (name, input) => line({type: "assistant", timestamp: "2026-12-18T10:01:00.000Z", message: {role: "assistant", content: [{type: "tool_use", id: "t1", name, input}]}});
const result = text => line({type: "user", message: {role: "user", content: [{type: "tool_result", tool_use_id: "t1", content: text}]}});

test("AC2 items: the agent's words (200 characters) and tools by name with a short summary; never a tool's result or its thinking; the last 8", () => {
  const text = [
    said("I will read the form first."),
    line({type: "assistant", message: {content: [{type: "thinking", thinking: "SECRET THOUGHTS"}]}}),
    used("Read", {file_path: "/tmp/made-up/src/Form.purs"}),
    result("FILE CONTENTS THAT MUST NOT SHOW"),
    used("Bash", {command: "API_TOKEN=abc123456 npm test\nsecond line"}),
    result("COMMAND OUTPUT THAT MUST NOT SHOW"),
    used("Grep", {pattern: "loginForm", path: "/tmp/made-up/src"}),
    used("TodoWrite", {todos: [{content: "x"}]}),
    said("x".repeat(500)),
  ].join("\n");
  const r = outputItems(text);
  assert.deepEqual(r.items.map(i => i.kind + ":" + (i.tool || "")), ["text:", "tool:Read", "tool:Bash", "tool:Grep", "tool:TodoWrite", "text:"]);
  assert.equal(r.items[0].text, "I will read the form first.");
  assert.equal(r.items[0].at, Date.parse("2026-12-18T10:00:00.000Z"));
  assert.equal(r.items[1].text, "/tmp/made-up/src/Form.purs");
  assert.equal(r.items[2].text, "API_TOKEN=••• npm test …", "the first line, masked");
  assert.equal(r.items[3].text, "loginForm in /tmp/made-up/src");
  assert.equal(r.items[4].text, "");
  assert.equal(r.items[5].text.length, 200);
  const all = JSON.stringify(r.items);
  for (const never of ["FILE CONTENTS", "COMMAND OUTPUT", "SECRET THOUGHTS", "second line", "abc123456"]) assert.ok(!all.includes(never), never);
  const many = Array.from({length: 12}, (_, i) => said("message " + i)).join("\n");
  assert.deepEqual(outputItems(many).items.map(i => i.text), Array.from({length: 8}, (_, i) => "message " + (i + 4)));
  assert.equal(toolSummary("WebFetch", {url: "https://example.com/a/b?token=zzz"}), "https://example.com/a/b");
  assert.equal(toolSummary("Agent", {description: "Review the form"}), "Review the form");
});

test("AC4 the tail: a cut first line is dropped, a line that is not JSON skipped; all garbage or no file is null", t => {
  const r = outputItems('ant", "content": [{"type": "text", "text": "half a line"}]}}\n' + said("whole") + "\nnot json at all\n" + said("last"), true);
  assert.deepEqual(r.items.map(i => i.text), ["whole", "last"]);
  const dir = tempDir(t, "rh-output-");
  const junk = path.join(dir, "junk.jsonl"); writeFileSync(junk, "\u0000\u0001 binary junk\nmore junk {\n");
  assert.equal(agentOutput(junk), null);
  assert.equal(agentOutput(path.join(dir, "missing.jsonl")), null);
  assert.equal(agentOutput(""), null);
  const big = path.join(dir, "big.jsonl"); // longer than the read: only the tail, whole lines only
  writeFileSync(big, Array.from({length: 2000}, (_, i) => said("old message " + i + " " + "y".repeat(60))).join("\n") + "\n" + said("the newest"));
  const out = agentOutput(big);
  assert.equal(out.items.at(-1).text, "the newest");
  assert.ok(out.items.every(i => i.text.startsWith("old message") || i.text === "the newest"));
  assert.ok(OUTPUT_READ_BYTES === 64 * 1024);
});

test("AC3 routes: GET /v1/agents/<id>/output is on the board's list, the app's board list and the board's own relay check; nothing else on that path", () => {
  for (const ok of [["GET", "/v1/agents/a1b2c3/output"], ["GET", "/v1/agents/agent-a1.b:2/output"]]) {
    assert.ok(boardRouteOk(...ok) && appBoardRouteOk(...ok) && linkRouteOk(...ok), ok.join(" "));
  }
  for (const bad of [["POST", "/v1/agents/a1/output"], ["GET", "/v1/agents/a/b/output"], ["GET", "/v1/agents/a1/output/x"]]) {
    assert.ok(!boardRouteOk(...bad) && !appBoardRouteOk(...bad) && !linkRouteOk(...bad), bad.join(" "));
  }
  assert.ok(!linkRouteOk("GET", "/v1/agents/../output") && !linkRouteOk("GET", "/v1/agents/./output"));
});

function raw(port, method, p, headers) {
  return new Promise((resolve, reject) => {
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); r.end();
  });
}

test("AC1/AC2/AC4 the bridge: a row says it can be read; the route reads its transcript only when asked; a missing or garbage one says so plainly", async t => {
  const claude = tempDir(t, "rh-output-claude-"), dir = tempDir(t, "rh-output-");
  const sub = path.join(claude, "projects", "-made-up-project", "sess-1", "subagents"); mkdirSync(sub, {recursive: true});
  writeFileSync(path.join(sub, "agent-a1b2.jsonl"), [said("Starting on the form."), used("Edit", {file_path: "/tmp/made-up/Form.purs"}), result("NEVER SHOWN"), said("Token is " + fake("gh" + "p_", 36))].join("\n") + "\n");
  writeFileSync(path.join(sub, "agent-junk1.jsonl"), "garbage\nmore garbage\n");
  const now = Date.now();
  const row = (id, over) => ({id, auto: true, label: "Work " + id, model: "opus", state: "running", startedAt: now, lastAt: now, stateAt: now, rev: 5, ...over});
  mkdirSync(path.join(dir, "jobs", "state"), {recursive: true});
  writeFileSync(path.join(dir, "jobs", "state", "agents.json"), JSON.stringify({last: 10, agents: [row("a1b2", {session: "sess-1"}), row("junk1", {session: "sess-1"}), row("gone1", {session: "sess-1"}), row("hand1", {})]}));
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_CLAUDE_DIRS: claude, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}});
  const list = (await raw(port, "GET", "/v1/agents")).json.agents;
  const view = id => list.find(a => a.id === id);
  assert.equal(view("a1b2").output, true, "a Claude agent with a session can be read");
  assert.equal(view("hand1").output, undefined, "a hand-made row with no session has no Show output");
  assert.equal(view("a1b2").session, undefined, "the session id stays on the Mac");
  assert.ok(!JSON.stringify(list).includes("Starting on the form"), "GET /v1/agents never carries the output: only the tap reads it");

  const r = await raw(port, "GET", "/v1/agents/a1b2/output");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.items.map(i => i.kind + ":" + (i.tool || "") + i.text), ["text:Starting on the form.", "tool:Edit/tmp/made-up/Form.purs", "text:Token is [redacted]"]);
  assert.ok(!r.text.includes("NEVER SHOWN"));
  assert.ok(r.json.readAt > 0);
  const key = (/name="board-key" content="([^"]*)"/.exec((await raw(port, "GET", "/board/")).text) || [])[1];
  const keyed = await raw(port, "GET", "/v1/agents/a1b2/output", {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + port});
  assert.equal(keyed.status, 200, "the board's own page reads it: " + keyed.text);

  for (const id of ["junk1", "gone1", "hand1", "nobody"]) {
    const f = await raw(port, "GET", "/v1/agents/" + id + "/output");
    assert.equal(f.status, 404, id);
    assert.ok(f.json.error.message.startsWith(OUTPUT_FAIL), id + ": " + f.text);
  }
  assert.equal((await raw(port, "POST", "/v1/agents/a1b2/output")).status === 200, false, "read only");
});
