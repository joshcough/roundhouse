// tests/tool-call-stream.test.mjs — a tool call's text is passed on while it is written (delta.tool_call_piece, and `growing`
// in GET /v1/jobs/:id), beside the closing `tool_calls`, which stays as it was; and a request may say how hard to think
// (`effort`). A fake `claude` and a fake model server play the replies; no AI, own port, own state.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import {chmodSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {jobRead} from "../board/src/Bridge/AppRelay.js";

const ARGS = '{"items":[{"name":"Guard \\"one\\" {[","rows":[".11.","1..1"]},{"name":"Ink é 🐙","rows":["2222"]}]}';
const call = (args = ARGS, name = "drafts") => `{"tool_call":{"name":"${name}","arguments":${args}}}`;
const ev = event => ({type: "stream_event", event});
const START = ev({type: "message_start", message: {role: "assistant", content: []}});
const say = text => ev({type: "content_block_delta", index: 0, delta: {type: "text_delta", text}});
const letters = (text, n = 5) => { const a = Array.from(text), out = []; for (let i = 0; i < a.length; i += n) out.push(say(a.slice(i, i + n).join(""))); return out; };
const stop = reason => [ev({type: "message_delta", delta: {stop_reason: reason}}), ev({type: "message_stop"})];
const RESULT = {type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0};

async function rig(t) {
  const dir = tempDir(t, "nr-grow-"), f = n => path.join(dir, n);
  // plays `one`, waits for the file `go`, plays `two`
  writeFileSync(f("claude"), `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ncat >/dev/null\nprintf '%s\\n' "$@" > "${f("argv")}"\ncat "${f("one")}"\nwhile [ ! -e "${f("go")}" ]; do sleep 0.05; done\ncat "${f("two")}"\n`);
  chmodSync(f("claude"), 0o755);
  let upstream = [], asked = null;
  const srv = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({data: [{id: "fake-7b"}]})); }
    let b = ""; for await (const d of req) b += d; asked = JSON.parse(b);
    res.writeHead(200, {"content-type": "text/event-stream"}); res.end(upstream.map(l => "data: " + (typeof l === "string" ? l : JSON.stringify(l)) + "\n\n").join(""));
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  stopFirst(t, () => { srv.close(); });
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", f("jobs"), "--upstream", "fake=http://127.0.0.1:" + srv.address().port], env: {CLAUDE_BIN: f("claude")}});
  const B = "http://127.0.0.1:" + port; let n = 0;
  const job = async (id, init) => (await fetch(B + "/v1/jobs/" + id, init)).json();
  async function post(id, body) {
    return fetch(B + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": id, "x-nr-job": id},
      body: JSON.stringify({model: "claude-code", stream: true, messages: [{role: "user", content: "an octopus"}], ...body}), signal: AbortSignal.timeout(20000)});
  }
  // the reply's events as they come: until(test) reads on until test(events) holds; rest() reads to the end
  async function open(id, body) {
    const r = await post(id, body), reader = r.body.getReader(), dec = new TextDecoder(), events = [];
    assert.equal(r.status, 200);
    let buf = "";
    const until = async ok => {
      while (!ok(events)) {
        const {done, value} = await reader.read(); if (done) break;
        buf += dec.decode(value, {stream: true}); const lines = buf.split("\n"); buf = lines.pop();
        for (const l of lines) if (l.startsWith("data: ")) events.push(l === "data: [DONE]" ? "done" : JSON.parse(l.slice(6)));
      }
      return events;
    };
    return {id, until, rest: () => until(e => e.at(-1) === "done")};
  }
  const lines = l => l.map(x => JSON.stringify(x) + "\n").join("");
  return {
    post, open, job, argv: () => readFileSync(f("argv"), "utf8").split("\n"), asked: () => asked, id: () => "grow_" + ++n,
    claude: (one, two = null) => { writeFileSync(f("one"), lines(one)); writeFileSync(f("two"), lines(two || [])); if (two) rmSync(f("go"), {force: true}); else writeFileSync(f("go"), ""); },
    go: () => writeFileSync(f("go"), ""), server: l => { upstream = l; },
    async play(one, body) { this.claude(one); const s = await this.open(this.id(), body); const events = await s.rest(); return {events, id: s.id, job: await job(s.id)}; },
  };
}
const deltas = events => events.filter(e => e.choices).map(e => e.choices[0].delta);
const pieces = events => deltas(events).map(d => d.tool_call_piece).filter(Boolean);
const joined = (events, index = 0) => pieces(events).filter(p => p.index === index).map(p => p.arguments).join("");
const error = events => (events.find(e => e.error) || {error: {}}).error.message;
// What a client from before the pieces reads: these fields, and nothing from an event that has none of them.
const oldView = events => events.map(e => {
  if (!e.choices) return e;
  const {delta: d, finish_reason} = e.choices[0], o = {};
  for (const k of ["content", "reasoning_content", "tool_calls"]) if (d[k] != null) o[k] = d[k];
  if (finish_reason) o.finish_reason = finish_reason;
  return o;
}).filter(e => typeof e === "string" || Object.keys(e).length);
const closing = (id, args = ARGS) => ({tool_calls: [{index: 0, id: "call_" + id, type: "function", function: {name: "drafts", arguments: args}}], finish_reason: "tool_calls"});

test("claude: the call's text comes while it is written, and the job has it too", async t => {
  const b = await rig(t), all = letters(call()), half = Math.floor(all.length / 2);
  b.claude([START, ...all.slice(0, half)], [...all.slice(half), ...stop("end_turn"), RESULT]);
  const s = await b.open(b.id());
  const written = call().slice(call().indexOf('{"items"'), all.slice(0, half).map(e => e.event.delta.text).join("").length);
  const early = await s.until(e => joined(e).length >= written.length); // Claude waits: the call is not closed
  assert.ok(pieces(early).length > 3); assert.equal(joined(early), written);
  assert.deepEqual(oldView(early), [], "an older client sees nothing yet, as before");
  const running = await b.job(s.id);
  assert.deepEqual(running.growing, [{index: 0, id: "call_" + s.id, name: "drafts", arguments: written}]);
  assert.deepEqual(jobRead(JSON.stringify(running)), {status: "running", text: "", note: "", error: "error", content: null, calls: [], growing: running.growing}, "the relay's reader has it too");
  b.go();
  const events = await s.rest();
  assert.equal(joined(events), ARGS);
  assert.ok(pieces(events).every(p => p.index === 0 && p.id === "call_" + s.id && p.name === "drafts"));
  assert.deepEqual(oldView(events), [closing(s.id), "done"], "the closing call, byte for byte, is all an older client sees");
  const after = await b.job(s.id);
  assert.deepEqual(Object.keys(after), ["id", "model", "status", "text", "notes", "error", "result", "started", "ended"]);
  assert.deepEqual([after.text, after.notes, after.error, after.result.tool_calls[0].function.arguments], ["", [], null, ARGS]);
  // the same job asked for again: the whole reply once more, pieces included
  assert.deepEqual(deltas(await (await b.open(s.id)).rest()), deltas(events));
});

test("claude: other ways to write a call: the closing one is as it always was", async t => {
  const b = await rig(t);
  const spaced = ARGS.replaceAll(":", ": ");
  for (const [name, text, args, before] of [
    ["after a sentence", "Drawing.\n" + call(), ARGS, "Drawing.\n"],
    ["in a fence", "```json\n" + call() + "\n```", ARGS, ""],
    ["junk after it", call() + "\n</invoke>", ARGS, ""],
    ["two calls: the first one counts", call() + "\n" + call('{"items":[]}'), ARGS, ""],
    ["with spaces", ' { "tool_call": { "name": "drafts", "arguments": ' + spaced + "} }", spaced, ""],
    ["arguments first: no pieces", `{"tool_call":{"arguments":${ARGS},"name":"drafts"}}`, "", ""],
    ["one bracket short", call().slice(0, -1), ARGS, ""],
  ]) {
    const r = await b.play([START, ...letters(text), ...stop("end_turn"), RESULT]);
    assert.equal(joined(r.events), args, name);
    const old = oldView(r.events), words = old.filter(e => e.content).map(e => e.content).join("");
    assert.equal(words, before, name);
    assert.deepEqual(old.filter(e => !e.content), [closing(r.id), "done"], name);
  }
  for (const text of ['{"not": "a call"}', "Just words {\"tool_call\"}."]) {
    const r = await b.play([START, ...letters(text), ...stop("end_turn"), RESULT]);
    assert.deepEqual(pieces(r.events), [], text); assert.equal(r.job.result.content, text);
  }
});

test("claude: a call cut off in the middle, or stopped, ends as an error after its pieces", async t => {
  const b = await rig(t), half = call().slice(0, 60);
  const r = await b.play([START, ...letters(half), ...stop("max_tokens"), RESULT]);
  assert.equal(joined(r.events), half.slice(half.indexOf('{"items"')));
  assert.match(error(r.events), /^The reply was cut off/);
  assert.deepEqual(oldView(r.events), [{error: {message: r.job.error}}, "done"]);
  assert.equal(r.job.status, "error"); assert.equal(r.job.growing, undefined, "an ended job shows no half call");
  // a dropped message, then another: nothing more comes once the call is known to be broken
  const d = await b.play([START, ...letters(half), START, ...letters(call()), ...stop("end_turn"), RESULT]);
  assert.equal(joined(d.events), half.slice(half.indexOf('{"items"'))); assert.match(error(d.events), /^The reply was cut off/);

  b.claude([START, ...letters(half)], []);
  const s = await b.open(b.id());
  await s.until(e => pieces(e).length > 1);
  await b.job(s.id, {method: "DELETE"});
  b.go(); // the script's own `sleep` holds the pipe until it ends
  assert.deepEqual(oldView(await s.rest()), [{error: {message: "stopped"}}, "done"]);
  assert.equal((await b.job(s.id)).growing, undefined);
});

test("a model server's calls: two in one answer, each with its own pieces", async t => {
  const b = await rig(t);
  const part = (index, args, more = {}) => ({choices: [{index: 0, delta: {tool_calls: [{index, ...more, function: {...(more.id ? {name: "f" + index} : {}), arguments: args}}]}, finish_reason: null}]});
  const end = finish => ({choices: [{index: 0, delta: {}, finish_reason: finish}]});
  const all = [part(0, '{"a":', {id: "c0", type: "function"}), part(0, "1}"), part(1, '{"b":', {id: "c1", type: "function"}), part(1, "2}")];
  b.server([...all, end("tool_calls"), "[DONE]"]);
  const id = b.id(), events = await (await b.open(id, {model: "fake-7b", effort: "low"})).rest();
  assert.deepEqual([joined(events, 0), joined(events, 1)], ['{"a":1}', '{"b":2}']);
  assert.deepEqual(pieces(events).map(p => [p.index, p.id, p.name]), [[0, "c0", "f0"], [0, "c0", "f0"], [1, "c1", "f1"], [1, "c1", "f1"]]);
  assert.deepEqual(oldView(events), [...all.map(p => ({tool_calls: p.choices[0].delta.tool_calls})), {finish_reason: "tool_calls"}, "done"]);
  assert.deepEqual((await b.job(id)).result.tool_calls.map(c => c.function.arguments), ['{"a":1}', '{"b":2}']);
  assert.equal("effort" in b.asked(), false, "a model server is not sent Claude's field");
  b.server([all[0], end("length"), "[DONE]"]);
  const cut = await (await b.open(b.id(), {model: "fake-7b"})).rest();
  assert.equal(joined(cut), '{"a":'); assert.equal(oldView(cut).length, 2); assert.match(error(cut), /^The reply was cut off/);
});

test("effort: low, medium or high reach claude; none is the command of before; anything else is refused", async t => {
  const b = await rig(t), words = [START, say("Hi."), ...stop("end_turn"), RESULT];
  const plainArgs = a => a.map((x, i) => (["--session-id", "--append-system-prompt"].includes(a[i - 1]) ? "…" : x));
  await b.play(words); const plain = plainArgs(b.argv());
  assert.equal(plain.includes("--effort"), false);
  const at = plain.indexOf("--model") + 2;
  for (const effort of ["low", "medium", "high"]) {
    await b.play(words, {effort});
    assert.deepEqual(plainArgs(b.argv()), [...plain.slice(0, at), "--effort", effort, ...plain.slice(at)]);
  }
  for (const effort of ["max", "", 1, ["low"], "low --x"]) {
    const id = b.id(), r = await b.post(id, {effort});
    assert.equal(r.status, 400); assert.equal((await r.json()).error.message, "effort is low, medium or high");
    assert.ok((await b.job(id)).error, "nothing was started");
  }
});
