// tests/tool-call-cut.test.mjs — a tool call that ended early never reaches an app looking whole: the reply ends as an error with
// plain words, which every client shows. A fake `claude` and a fake model server play the replies; no AI, own port, own state.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import {chmodSync, readFileSync, writeFileSync} from "node:fs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const FIXTURE = JSON.parse(read("tests/fixtures/cut-off-call.json"));
const words = name => read("swift/Sources/BridgeChat/Models.swift").match(new RegExp(`static let ${name} = "([^"]+)"`))[1];
const CUT = words("cutOffWords"), DECLINED = words("declinedWords");

const ITEMS = [{name: "Guard", rows: [".11."]}, {name: "Ink", rows: ["2222"]}];
const WHOLE = JSON.stringify({tool_call: {name: "drafts", arguments: {items: ITEMS}}});
const BETWEEN = WHOLE.slice(0, WHOLE.indexOf(',{"name":"Ink"')); // …{"name":"Guard","rows":[".11."]}  — brackets alone would close it
const IN_STRING = WHOLE.slice(0, WHOLE.indexOf("222"));
const TOOLS = [{type: "function", function: {name: "drafts", parameters: {type: "object"}}}];

const ev = event => ({type: "stream_event", event});
const start = () => ev({type: "message_start", message: {role: "assistant", content: []}});
const say = text => [text.slice(0, 7), text.slice(7)].map(t => ev({type: "content_block_delta", index: 0, delta: {type: "text_delta", text: t}}));
const stop = reason => [ev({type: "message_delta", delta: {stop_reason: reason}}), ev({type: "message_stop"})];
const result = o => ({type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, ...o});
const message = (text, reason) => [start(), ...say(text), ...(reason ? stop(reason) : [])];

async function rig(t) {
  const dir = tempDir(t, "nr-cut-"), bin = path.join(dir, "fake-claude"), reply = path.join(dir, "reply"), code = path.join(dir, "code");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\ncat "${reply}"\nexit $(cat "${code}")\n`); chmodSync(bin, 0o755);
  let upstream = []; // the raw SSE lines the fake model server sends next, then it closes
  const srv = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({data: [{id: "fake-7b"}]})); }
    for await (const d of req) void d;
    res.writeHead(200, {"content-type": "text/event-stream"}); res.end(upstream.map(l => "data: " + (typeof l === "string" ? l : JSON.stringify(l)) + "\n\n").join(""));
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  stopFirst(t, () => { srv.close(); });
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--upstream", "fake=http://127.0.0.1:" + srv.address().port], env: {CLAUDE_BIN: bin}});
  const B = "http://127.0.0.1:" + port; let n = 0;
  async function ask(model, stream = true) {
    const id = "cut_" + ++n;
    const r = await fetch(B + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": "s" + n, "x-nr-job": id},
      body: JSON.stringify({model, stream, tools: TOOLS, messages: [{role: "user", content: "an octopus"}]}), signal: AbortSignal.timeout(20000)});
    const text = await r.text();
    if (!stream) return {status: r.status, body: JSON.parse(text)};
    assert.ok(text.endsWith("data: [DONE]\n\n"), "the reply ends, never hangs: " + text.slice(-200));
    const events = text.split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
    const deltas = events.filter(e => e.choices).map(e => e.choices[0].delta);
    const job = await (await fetch(B + "/v1/jobs/" + id)).json();
    return {events, job, text: deltas.map(d => d.content || "").join(""), error: (events.find(e => e.error) || {error: {}}).error.message,
      calls: deltas.flatMap(d => d.tool_calls || [])};
  }
  return {
    claude: (lines, {exit = 0, stream = true} = {}) => { writeFileSync(reply, lines.map(l => JSON.stringify(l) + "\n").join("")); writeFileSync(code, String(exit)); return ask("claude-code", stream); },
    server: lines => { upstream = lines; return ask("fake-7b"); },
  };
}
const args = r => JSON.parse(r.calls.map(c => c.function.arguments || "").join(""));
function cutOff(r, name, said = CUT) {
  assert.deepEqual(r.calls, [], name + ": no call, not even a part");
  assert.equal(r.error, said, name);
  assert.ok(!r.text.includes("{"), name + ": no raw JSON in the chat: " + r.text);
  assert.equal(r.job.status, "error", name); assert.equal(r.job.error, said, name + ": an app that comes back for the job reads the same");
}

test("claude: a tool call that ended early is reported as cut off, never mended and handed over", async t => {
  const b = await rig(t);
  cutOff(await b.claude([...message(BETWEEN, "max_tokens"), result()]), "between two items, out of room");
  cutOff(await b.claude([...message(IN_STRING, "max_tokens"), result()]), "inside a string, out of room");
  cutOff(await b.claude([...message(BETWEEN), result()]), "between two items, the stream just stopped");
  cutOff(await b.claude([...message(IN_STRING), result()]), "inside a string, the stream just stopped");
  cutOff(await b.claude(message(BETWEEN), {exit: 1}), "the process ended");
  cutOff(await b.claude([...message('{"tool_c', "max_tokens"), result()]), "cut in its first word");
  cutOff(await b.claude([...message("Drawing.\n" + BETWEEN, "max_tokens"), result()]), "after a sentence");
  cutOff(await b.claude([...message(BETWEEN), ...message(WHOLE, "end_turn"), result()]), "a dropped message, then another");
  cutOff(await b.claude([...message(BETWEEN, "max_tokens"), ...message(WHOLE.slice(BETWEEN.length), "end_turn"), result()]), "cut, then carried on");
  cutOff(await b.claude([result({result: BETWEEN, stop_reason: "max_tokens"})]), "nothing streamed, out of room");
  cutOff(await b.claude([result({result: BETWEEN})]), "nothing streamed, no reason given");
  cutOff(await b.claude([...message(BETWEEN, "refusal"), result()]), "declined half way", DECLINED);
  const plain = await b.claude([...message(BETWEEN, "max_tokens"), result()], {stream: false});
  assert.equal(plain.status, 500); assert.equal(plain.body.error.message, CUT);
});

test("claude: the cut-off reply is the one the Swift package is tested with", async t => {
  const b = await rig(t);
  const r = await b.claude([...message("Drawing.\n" + BETWEEN, "max_tokens"), result()]);
  const text = r.events.filter(e => e.choices), first = {...text[0], choices: [{...text[0].choices[0], delta: {content: r.text}}]}; // however it was split
  delete first.id; delete first.created;
  assert.deepEqual([first, ...r.events.filter(e => !e.choices)], FIXTURE.events);
});

test("claude: a finished tool call still runs, a bracket short or one too many included", async t => {
  const b = await rig(t);
  for (const [name, text] of [["whole", WHOLE], ["one bracket short", WHOLE.slice(0, -1)], ["one too many", WHOLE.replace("]}}}", "}]}}}")], ["after a sentence", "Drawing.\n" + WHOLE], ["junk after it", WHOLE + "\n</invoke>"]]) {
    const r = await b.claude([...message(text, "end_turn"), result()]);
    assert.equal(r.error, undefined, name); assert.equal(r.calls.length, 1, name); assert.deepEqual(args(r), {items: ITEMS}, name);
  }
  const old = await b.claude([result({result: WHOLE})]);
  assert.deepEqual(args(old), {items: ITEMS}, "a whole call needs no stop reason");
  const words = await b.claude([...message("Here is half a sent", "max_tokens"), result()]);
  assert.equal(words.text, "Here is half a sent"); assert.equal(words.error, undefined, "words alone show as before");
});

test("a model server's tool call is held back until the server says it is whole", async t => {
  const b = await rig(t);
  const part = (a, finish = null) => ({choices: [{index: 0, delta: {tool_calls: [{index: 0, id: "c1", type: "function", function: {name: "drafts", arguments: a}}]}, finish_reason: finish}]});
  const end = finish => ({choices: [{index: 0, delta: {}, finish_reason: finish}]});
  const a = JSON.stringify({items: ITEMS}), half = a.slice(0, a.indexOf(',{"name":"Ink"'));
  cutOff(await b.server([part(half), end("length"), "[DONE]"]), "out of room");
  cutOff(await b.server([part(a, "length"), "[DONE]"]), "out of room, though what came parses");
  cutOff(await b.server([part(half)]), "the stream just stopped");
  cutOff(await b.server([part(half), end("content_filter"), "[DONE]"]), "declined", DECLINED);
  for (const [name, lines] of [["in one piece", [part(a, "tool_calls"), "[DONE]"]], ["in two", [{choices: [{index: 0, delta: {content: "Drawing."}}]}, part(half), part(a.slice(half.length)), end("tool_calls"), "[DONE]"]], ["no reason, but [DONE]", [part(a), "[DONE]"]]]) {
    const r = await b.server(lines);
    assert.equal(r.error, undefined, name); assert.deepEqual(args(r), {items: ITEMS}, name);
    assert.equal(r.job.result.tool_calls[0].function.name.startsWith("drafts"), true, name);
  }
});
