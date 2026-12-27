// tests/app-relay.test.mjs — a web app's road to its bridge through the relay (board/src/Bridge/AppRelay.js, the JS twin
// of NativeRelay.swift): its route check held to the bridge's lists and the shared parity table, relayFetch against a
// fake link (a chat turn replayed as SSE, a refused call answered here, a silent relay as a network error), and one real
// bridge paired by direct address whose model (a fake OpenAI server) answers a chat turn through the bridge's /relay.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {readFileSync, writeFileSync} from "node:fs";
import path from "node:path";
import {APP_NATIVE_RELAY_ROUTES, APP_NATIVE_RELAY_ID_ROUTES, appBoardRouteOk, appNativeRelayRouteOk} from "../bridge/board.mjs";
import {RPC_SONG_RE} from "../bridge/phonerelay.mjs";
import * as L from "../board/src/Bridge/Link.js";
import * as A from "../board/src/Bridge/AppRelay.js";
import {relayServer, bridgeOn} from "./helpers/relay-world.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const NATIVE = JSON.parse(readFileSync(new URL("./fixtures/parity/app-native-routes.json", import.meta.url), "utf8"));
const BOARD = JSON.parse(readFileSync(new URL("./fixtures/parity/app-board-routes.json", import.meta.url), "utf8"));
const CODE_ENTRY = new URL("./helpers/fake-code-entry.mjs", import.meta.url).pathname;
const FAKE_PARTS = new URL("./helpers/fake-parts.mjs", import.meta.url).pathname;
const enc = new TextEncoder();

test("routes: the native list is bridge/board.mjs's, row for row of the parity table; the board's own routes go too", () => {
  assert.deepEqual([...A.NATIVE_ROUTES].sort(), [...APP_NATIVE_RELAY_ROUTES].sort());
  assert.equal(A.NATIVE_ID_ROUTES.length, APP_NATIVE_RELAY_ID_ROUTES.length);
  for (const [m, p, ok] of NATIVE.routes) assert.equal(A.nativeRouteOk(m, p), ok, m + " " + p);
  for (const [m, p, ok] of BOARD.routes) {
    const pathname = p.split("?")[0];
    if (ok) assert.ok(L.routeOk(m, pathname), m + " " + p);
    if (ok && m === "GET") assert.equal(A.appRefusal({method: m, path: p}), null, m + " " + p);
  }
  for (const [m, p] of [["DELETE", "/v1/sessions/s1"], ["POST", "/v1/sessions/s1/compact"], ["POST", "/v1/app-key"], ["PUT", "/v1/jobs/1"]]) assert.ok(!appBoardRouteOk(m, p) && !appNativeRelayRouteOk(m, p) && A.appRefusal({method: m, path: p}), m + " " + p);
});

test("appRefusal: what never goes, and why", () => {
  const no = c => A.appRefusal({method: "GET", body: null, type: "application/json", ...c});
  assert.match(no({method: "PUT", path: "/v1/jobs/j1"}), /only reads/);
  assert.equal(no({method: "DELETE", path: "/v1/jobs/j1"}), null, "Stop on a chat job (to-do #369)");
  assert.match(no({method: "DELETE", path: "/v1/jobs/j1", body: enc.encode("{}")}), /no body/);
  assert.match(no({method: "DELETE", path: "/v1/sessions/song"}), /may not/, "Clear stays direct-only");
  assert.equal(no({path: "/v1/sessions/Song:%20Waltz.mid?turns=1"}), null, "a chat's usage line (to-do #369)");
  assert.match(no({path: "/v1/sessions/song/compact"}), /may not/);
  assert.match(no({path: "/v1/status?x=<"}), /may not/);
  assert.match(no({path: "/v1/status", body: enc.encode("{}")}), /no body/);
  assert.equal(no({path: "/v1/status?app=night"}), null);
  assert.match(no({method: "POST", path: "/v1/terminal", body: enc.encode("[1]")}), /JSON object/);
  assert.match(no({method: "POST", path: "/v1/terminal", body: enc.encode("{}"), song: "s"}), /only a chat turn/);
  assert.match(no({method: "POST", path: "/v1/asks/abcdefgh12", body: enc.encode('{"decision":"allow"}')}), /Face ID/);
  assert.match(no({method: "POST", path: "/v1/terminal", body: new Uint8Array(64 * 1024 + 1)}), /64 KB/);
  assert.equal(no({method: "POST", path: A.CHAT_PATH, body: enc.encode('{"messages":[]}'), song: "a song", job: "j-1"}), null);
  assert.match(no({method: "POST", path: A.CHAT_PATH, body: enc.encode("{}"), job: "../x"}), /bad job/);
  assert.match(no({method: "POST", path: "/v1/shot", body: enc.encode("x"), type: "text/plain"}), /PNG or a JPEG/);
  // story #277: a file is application/octet-stream, never shrunk: at most 1 MB through the relay
  assert.equal(no({method: "POST", path: "/v1/file?name=a.pdf", body: new Uint8Array(5000), type: "application/octet-stream"}), null);
  assert.match(no({method: "POST", path: "/v1/file?name=a.pdf", body: new Uint8Array(1024 * 1024 + 1), type: "application/octet-stream"}), /too big to send through the relay \(at most 1 MB\)/);
  assert.match(no({method: "POST", path: "/v1/file", body: enc.encode("x"), type: "image/png"}), /application\/octet-stream/);
  assert.match(no({method: "POST", path: "/v1/board/paths", body: enc.encode("{}")}), /may not/);
  // Write part (to-do #443): the list, a job's start / read / cancel / kept; a start's JSON up to 256 KB, never more
  const PART = "/v1/parts/20261204-141502-a1b2";
  assert.equal(no({path: "/v1/parts"}), null);
  assert.equal(no({path: PART}), null);
  assert.equal(no({path: PART + "?wait=10"}), null);
  assert.equal(no({method: "DELETE", path: PART}), null);
  assert.equal(no({method: "POST", path: PART + "/kept", body: enc.encode('{"take":1}')}), null);
  const big = enc.encode(JSON.stringify({pad: "x".repeat(200 * 1024)}));
  assert.equal(no({method: "POST", path: PART, body: big}), null, "a start longer than 64 KB goes (in pieces)");
  assert.match(no({method: "POST", path: PART, body: enc.encode(JSON.stringify({pad: "x".repeat(256 * 1024)}))}), /at most 256 KB/);
  assert.match(no({method: "POST", path: "/v1/parts/20261204-141502-a1b2/kept", body: big}), /64 KB/, "only a start is long");
  assert.match(no({method: "POST", path: "/v1/parts"}), /may not/);
  assert.match(no({method: "DELETE", path: PART, body: enc.encode("{}")}), /no body/);
  assert.match(no({path: "/v1/parts/../x"}), /may not/);
});

test("songKey: the bridge's sanitizeSongKey, and always what rpcCheck takes", () => {
  assert.equal(A.songKey("albums/x/My Song.mid#normal"), "albums/x/My Song.mid_normal");
  assert.equal(A.songKey("  é  "), "_");
  assert.equal(A.songKey(""), null);
  assert.equal(A.songKey("a".repeat(200)).length, 160);
  for (const s of ["x", "song: ü?", "a/b:c@d e.f-g"]) assert.match(A.songKey(s), RPC_SONG_RE);
});

// ---- relayFetch against a fake link: what it sent, and the job reads it answers in turn
function fakeLink(jobReads, {chatStatus = 202} = {}) {
  const sent = [];
  const answer = (status, o, type = "application/json") => ({status, type, body: enc.encode(typeof o === "string" ? o : JSON.stringify(o))});
  return {
    sent,
    async rpc(method, path, app, body, fields) {
      sent.push({method, path, app, body, fields});
      if (path === A.CHAT_PATH) return answer(chatStatus, {job: fields.job || "job_x", status: "running"});
      if (method === "DELETE") return answer(200, {ok: true});
      if (path.startsWith("/v1/jobs/")) { const r = jobReads.shift(); if (r instanceof Error) throw r; return r ? answer(200, r) : answer(404, {error: {message: "no such job"}}); }
      if (path.startsWith("/v1/status")) return answer(200, {aiState: "idle"});
      return answer(200, {});
    },
    async rpcBytes(method, path, app, bytes, type, fields) { sent.push({method, path, app, bytes: bytes.length, type, fields}); return answer(200, {}); },
  };
}
const BASE = "http://bridge.test:8788";
const events = text => text.split("\n").filter(l => l.startsWith("data: ")).map(l => l.slice(6)).map(d => d === "[DONE]" ? d : JSON.parse(d));

test("relayFetch: a read is the bridge's answer as a Response; the app comes from x-nr-app", async () => {
  const link = fakeLink([]), f = A.relayFetch(link, {base: BASE + "/", app: "my-app"});
  const r = await f(BASE + "/v1/status?app=my-app", {headers: {authorization: "Bearer t"}});
  assert.equal(r.status, 200); assert.equal((await r.json()).aiState, "idle");
  assert.deepEqual(link.sent[0], {method: "GET", path: "/v1/status?app=my-app", app: "my-app", body: null, fields: {}});
  await f(BASE + "/v1/terminal", {method: "POST", headers: {"x-nr-app": "other"}, body: JSON.stringify({text: "hi"})});
  assert.equal(link.sent[1].app, "other"); assert.equal(link.sent[1].body, '{"text":"hi"}');
  await assert.rejects(f("http://elsewhere/v1/status"), TypeError);
});

test("relayFetch: a refused call is 403 here and nothing is sent", async () => {
  const link = fakeLink([]), f = A.relayFetch(link, {base: BASE});
  for (const [u, init] of [["/v1/sessions/x", {method: "DELETE"}], ["/v1/sessions/x/compact", {method: "POST", body: "{}"}], ["/v1/stems/x", {method: "POST", body: "{}"}]]) {
    const r = await f(BASE + u, init);
    assert.equal(r.status, 403); assert.equal((await r.json()).error.code, "app-board");
  }
  assert.equal(link.sent.length, 0);
});

test("relayFetch: a chat turn is started with its song and job, then its job's reads come back as an SSE stream", async () => {
  const link = fakeLink([
    {status: "running", text: "", notes: ["Read notes"]},
    {status: "running", text: "Hel", notes: ["Read notes"]},
    {status: "done", text: "Hello", result: {content: "Hello there", tool_calls: [{id: "c1", type: "function", function: {name: "act", arguments: '{"a":1}'}}]}},
  ]);
  const f = A.relayFetch(link, {base: BASE, jobPollMs: 1});
  const r = await f(BASE + A.CHAT_PATH, {method: "POST", headers: {"content-type": "application/json", "x-nr-job": "nr-1-abc", "x-nr-song": "albums/a/b.mid#normal"}, body: JSON.stringify({model: "m", stream: true, messages: []})});
  assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "text/event-stream");
  assert.deepEqual(link.sent[0].fields, {song: "albums/a/b.mid_normal", job: "nr-1-abc"});
  const ev = events(await r.text());
  const text = ev.filter(e => e !== "[DONE]" && e.choices && e.choices[0].delta.content).map(e => e.choices[0].delta.content).join("");
  assert.equal(text, "Hello there");
  assert.ok(ev.some(e => e.choices && e.choices[0].delta.reasoning_content === "using Read notes…"), "the note, once");
  const calls = ev.find(e => e.choices && e.choices[0].delta.tool_calls).choices[0].delta.tool_calls;
  assert.deepEqual(calls, [{index: 0, id: "c1", type: "function", function: {name: "act", arguments: '{"a":1}'}}]);
  assert.equal(ev.at(-1), "[DONE]");
  assert.deepEqual(link.sent.slice(1).map(s => s.path), ["/v1/jobs/nr-1-abc", "/v1/jobs/nr-1-abc", "/v1/jobs/nr-1-abc"]);
  assert.ok(link.sent.slice(1).every(s => s.fields && !s.fields.job), "only the turn names its job");
});

test("relayFetch: a call still being written comes in pieces, as on the direct road; an older bridge's stream is as before", async () => {
  const deltas = async reads => {
    const f = A.relayFetch(fakeLink(reads), {base: BASE, jobPollMs: 1});
    return events(await (await f(BASE + A.CHAT_PATH, {method: "POST", headers: {"x-nr-job": "j"}, body: "{}"})).text()).filter(e => e.choices).map(e => e.choices[0].delta);
  };
  const run = (growing, text = "On it.") => ({status: "running", text, ...(growing ? {growing} : {})});
  const g = (index, args, name = "drafts") => ({index, id: "c" + index, name, arguments: args});
  const all = '{"n":"é🐙中"}', done = {status: "done", text: "On it.", result: {tool_calls: [0, 1].map(i => ({id: "c" + i, type: "function", function: {name: "drafts", arguments: i ? "{}" : all}}))}};
  const got = await deltas([run(null), run([g(0, "")]), run([g(0, '{"n":"é')]), run([g(0, '{"n":"é')]), run([g(0, '{"n":"é🐙'), g(1, "{")]), run([g(0, all), g(1, "{}")]), done]);
  const pieces = got.map(d => d.tool_call_piece).filter(Boolean), piece = (index, args) => ({index, id: "c" + index, name: "drafts", arguments: args});
  assert.deepEqual(pieces, [piece(0, '{"n":"é'), piece(0, "🐙"), piece(1, "{"), piece(0, '中"}'), piece(1, "}")]);
  assert.equal(got[0].content, "On it.", "the words before the call come first");
  // without the pieces: exactly what the same job gives from a bridge that does not send `growing`
  assert.deepEqual(got.filter(d => !d.tool_call_piece), await deltas([run(null), run(null), done]));
  // a list that is not one, or a call that started over, adds nothing and breaks nothing
  const odd = await deltas([run("x"), run([null, 7, {arguments: 5}, g(0, "ab")]), run([g(0, "xyz")]), done]);
  assert.deepEqual(odd.map(d => d.tool_call_piece).filter(Boolean), [piece(0, "ab")]);
  // words and a call first seen in one read: the words first, as they were written
  const both = await deltas([run([g(0, "{")]), done]);
  assert.deepEqual([both[0], both[1]], [{content: "On it."}, {tool_call_piece: piece(0, "{")}]);
});

test("relayFetch: a job that fails says so in the stream; a job the bridge lost, or a relay gone quiet, breaks the stream", async () => {
  const f1 = A.relayFetch(fakeLink([{status: "error", error: "the model server is down"}]), {base: BASE, jobPollMs: 1});
  const ev = events(await (await f1(BASE + A.CHAT_PATH, {method: "POST", body: "{}", headers: {"x-nr-job": "j1"}})).text());
  assert.equal(ev[0].error.message, "the model server is down");
  const f2 = A.relayFetch(fakeLink([]), {base: BASE, jobPollMs: 1});
  await assert.rejects((await f2(BASE + A.CHAT_PATH, {method: "POST", body: "{}", headers: {"x-nr-job": "j2"}})).text(), /no longer has/);
  const quiet = new Error("timed out");
  const f3 = A.relayFetch(fakeLink([quiet, quiet, quiet]), {base: BASE, jobPollMs: 1});
  await assert.rejects((await f3(BASE + A.CHAT_PATH, {method: "POST", body: "{}", headers: {"x-nr-job": "j3"}})).text(), /stopped answering/);
});

test("relayFetch: stream false answers the finished completion; a silent relay is a TypeError; an abort is an AbortError", async () => {
  const f = A.relayFetch(fakeLink([{status: "done", text: "ok", result: {content: "ok"}}]), {base: BASE, jobPollMs: 1});
  const j = await (await f(BASE + A.CHAT_PATH, {method: "POST", body: JSON.stringify({stream: false}), headers: {"x-nr-job": "j4"}})).json();
  assert.equal(j.choices[0].message.content, "ok");
  const dead = {rpc: async () => { throw new Error("timed out"); }, rpcBytes: async () => { throw new Error("timed out"); }};
  await assert.rejects(A.relayFetch(dead, {base: BASE})(BASE + "/v1/status"), TypeError);
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(f(BASE + "/v1/status", {signal: ctl.signal}), {name: "AbortError"});
});

test("relayFetch: Stop on a chat job and a chat's usage line go through the relay (to-do #369)", async () => {
  const link = fakeLink([]), f = A.relayFetch(link, {base: BASE, app: "my-app"});
  assert.equal((await f(BASE + "/v1/jobs/nr-1-abc", {method: "DELETE"})).status, 200);
  assert.equal((await f(BASE + "/v1/sessions/" + encodeURIComponent("albums/a/b.mid"), {cache: "no-store"})).status, 200);
  assert.deepEqual(link.sent, [
    {method: "DELETE", path: "/v1/jobs/nr-1-abc", app: "my-app", body: null, fields: {}},
    {method: "GET", path: "/v1/sessions/albums%2Fa%2Fb.mid", app: "my-app", body: null, fields: {}},
  ]);
});

test("relayFetch: bytes go in pieces with their type (a picture)", async () => {
  const link = fakeLink([]), f = A.relayFetch(link, {base: BASE});
  const r = await f(BASE + "/v1/shot", {method: "POST", headers: {"content-type": "image/png"}, body: new Uint8Array(5000)});
  assert.equal(r.status, 200);
  assert.deepEqual(link.sent[0], {method: "POST", path: "/v1/shot", app: "chat", bytes: 5000, type: "image/png", fields: {}});
});

// ---- a real bridge, paired by direct address; its model is a fake OpenAI server
async function fakeModel(t) {
  const asked = [];
  const srv = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") { res.writeHead(200, {"content-type": "application/json"}); return res.end(JSON.stringify({data: [{id: "fake-model"}]})); }
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    asked.push(body);
    res.writeHead(200, {"content-type": "text/event-stream"});
    if (body.messages.at(-1).content === "slow") { res.write("data: " + JSON.stringify({choices: [{delta: {content: "thinking"}}]}) + "\n\n"); const t = setTimeout(() => res.end("data: [DONE]\n\n"), 20000); res.on("close", () => clearTimeout(t)); return; }
    for (const w of ["Hello ", "from ", "the Mac"]) res.write("data: " + JSON.stringify({choices: [{delta: {content: w}}]}) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  return {url: "http://127.0.0.1:" + srv.address().port, asked};
}

test("a real bridge: paired by address, a chat turn goes through its /relay and the model's words come back as a stream", async t => {
  const model = await fakeModel(t), relay = await relayServer(t);
  const dir = tempDir(t, "rh-apprelay-");
  const codeFile = path.join(dir, "code.txt");
  const b = bridgeOn(t, {dir, relayUrl: relay.url, env: {BRIDGE_UPSTREAMS: "fake=" + model.url, BRIDGE_MAC_CONFIRM_RUNNER: CODE_ENTRY, FAKE_CODE_FILE: codeFile, FAKE_CONFIRM_LOG: path.join(dir, "dialogs.jsonl"), BRIDGE_PHONE_POLL_MS: "100"}});
  // the bridge is stopped (and gone) before its folder goes: its pollers write there (helpers/bridge-proc.mjs stopProc)
  stopFirst(t, () => b.stop());
  await b.start();
  const origin = "http://127.0.0.1:" + b.port;
  const key = (/name="board-key" content="([^"]*)"/.exec((await b.get("/board/")).text) || [])[1];
  const pairing = JSON.parse((await b.post("/v1/phone/pair", {}, {"x-board-key": key, "sec-fetch-site": "same-origin", origin})).text).text;
  relay.refuse = () => true; // nothing of this goes through the relay: only the bridge's own /relay
  const p = await L.pair({text: pairing, name: "Web app", via: {kind: "direct", address: origin}, onCode: code => writeFileSync(codeFile, code)});
  const link = L.createLink(p);
  t.after(() => link.stop());
  const f = A.relayFetch(link, {base: "http://unreachable.invalid:1", app: "my-app", jobPollMs: 200});
  const models = await (await f("http://unreachable.invalid:1/v1/models")).json();
  assert.ok(models.data.some(m => m.id === "fake-model"));
  const r = await f("http://unreachable.invalid:1" + A.CHAT_PATH, {method: "POST", headers: {"content-type": "application/json", "x-nr-job": "web-1", "x-nr-song": "a song"},
    body: JSON.stringify({model: "fake-model", stream: true, messages: [{role: "user", content: "hi"}]})});
  const text = events(await r.text()).filter(e => e !== "[DONE]" && e.choices && e.choices[0].delta.content).map(e => e.choices[0].delta.content).join("");
  assert.equal(text, "Hello from the Mac");
  assert.equal(model.asked.length, 1); assert.equal(model.asked[0].messages.at(-1).content, "hi");
  const job = JSON.parse((await b.get("/v1/jobs/web-1")).text);
  assert.equal(job.status, "done");
  // a chat's usage line (to-do #369): the bridge's own session row, through the relay
  const usage = await f("http://unreachable.invalid:1/v1/sessions/" + encodeURIComponent("a song"), {cache: "no-store"});
  assert.equal(usage.status, 200);
  assert.equal(typeof (await usage.json()).turns, "number");
  // Stop (to-do #369): a running turn ends on the Mac too
  const slow = await f("http://unreachable.invalid:1" + A.CHAT_PATH, {method: "POST", headers: {"content-type": "application/json", "x-nr-job": "web-2"},
    body: JSON.stringify({model: "fake-model", stream: true, messages: [{role: "user", content: "slow"}]})});
  assert.equal(JSON.parse((await b.get("/v1/jobs/web-2")).text).status, "running");
  const stop = await f("http://unreachable.invalid:1/v1/jobs/web-2", {method: "DELETE"});
  assert.equal(stop.status, 200);
  assert.deepEqual(await stop.json(), {ok: true});
  let after; for (let i = 0; i < 50; i++) { after = JSON.parse((await b.get("/v1/jobs/web-2")).text); if (after.status !== "running") break; await new Promise(r => setTimeout(r, 100)); }
  assert.equal(after.status, "error"); assert.match(JSON.stringify(after.error), /stopped/);
  assert.match(JSON.stringify(events(await slow.text())), /stopped/, "the caller's stream ends with the Mac's own word");
  const refused = await f("http://unreachable.invalid:1/v1/sessions/a", {method: "DELETE"});
  assert.equal(refused.status, 403);
});

test("a real bridge: Write part through its /relay (to-do #443) — the list, a long start in pieces, progress, takes, kept, cancel", async t => {
  const relay = await relayServer(t);
  const dir = tempDir(t, "rh-apprelay-parts-");
  const codeFile = path.join(dir, "code.txt");
  const b = bridgeOn(t, {dir, relayUrl: relay.url, env: {BRIDGE_MAC_CONFIRM_RUNNER: CODE_ENTRY, FAKE_CODE_FILE: codeFile, FAKE_CONFIRM_LOG: path.join(dir, "dialogs.jsonl"), BRIDGE_PHONE_POLL_MS: "100",
    BRIDGE_PARTS_DIR: path.join(dir, "parts"), BRIDGE_PARTS_PY: "node", BRIDGE_PARTS_SCRIPT: FAKE_PARTS, BRIDGE_PARTS_NO_TASKPOLICY: "1"}});
  // the bridge and its hung job are stopped before the folder goes: they write there (helpers/temp.mjs)
  stopFirst(t, async () => {
    await b.stop();
    for (const id of ["20261204-141502-hang"]) { try { const j = JSON.parse(readFileSync(path.join(dir, "parts", id, "job.json"), "utf8")); if (j.pgid) process.kill(-j.pgid, "SIGKILL"); } catch { /* gone */ } }
  });
  await b.start();
  const origin = "http://127.0.0.1:" + b.port;
  const key = (/name="board-key" content="([^"]*)"/.exec((await b.get("/board/")).text) || [])[1];
  const pairing = JSON.parse((await b.post("/v1/phone/pair", {}, {"x-board-key": key, "sec-fetch-site": "same-origin", origin})).text).text;
  relay.refuse = () => true; // only the bridge's own /relay
  const p = await L.pair({text: pairing, name: "Web app", via: {kind: "direct", address: origin}, onCode: code => writeFileSync(codeFile, code)});
  const link = L.createLink(p);
  t.after(() => link.stop());
  const BASE = "http://unreachable.invalid:1", H = {"x-nr-app": "music"};
  const f = A.relayFetch(link, {base: BASE, app: "music"});
  const list = await f(BASE + "/v1/parts", {headers: H, cache: "no-store"});
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), {installed: true, claude: false, writers: ["amt", "claude-sonnet", "claude-opus", "claude-fable"], can: ["drums", "loudness", "settings", "decides", "feedback", "vary"], running: []});
  // a start longer than one message (and than the board's 64 KB): the other parts' notes, in pieces
  const notes = Array.from({length: 3990}, (_, i) => [+(10 + i * 0.0213).toFixed(3), 0.125, 60 + (i % 12)]);
  const req = {writer: "amt", takes: 2, seed: 0, name: "triangle, bars 5 through 8", song: "Test", system: "nes", span: {start: 2, end: 6, bars: 4}, barStarts: [0, 1, 2, 3, 4, 5, 6],
    target: {index: 1, lo: 40, hi: 80}, tracks: [{name: "pulse1", chip: "pulse", voice: "square", notes}, {name: "triangle", chip: "triangle", voice: "triangle", notes: [[0, 0.5, 45]]}]};
  const bodyText = JSON.stringify(req);
  assert.ok(bodyText.length > 64 * 1024, String(bodyText.length));
  const ID = "20261204-141502-a1b2";
  const start = await f(BASE + "/v1/parts/" + ID, {method: "POST", headers: {...H, "content-type": "application/json"}, body: bodyText});
  assert.equal(start.status, 200);
  assert.deepEqual(await start.json(), {id: ID, status: "running"});
  let j; for (let i = 0; i < 300; i++) { j = await (await f(BASE + "/v1/parts/" + ID + "?wait=5", {headers: H, cache: "no-store"})).json(); if (j.status !== "running") break; await new Promise(r => setTimeout(r, 100)); }
  assert.equal(j.status, "done", JSON.stringify(j).slice(0, 300)); assert.equal(j.app, "music"); assert.equal(j.done.length, 2); assert.equal(j.done[0].notes.length, 8);
  const stored = JSON.parse(readFileSync(path.join(dir, "parts", ID, "request.json"), "utf8"));
  assert.equal(stored.tracks[0].notes.length, 3990, "the long start arrived whole");
  const kept = await f(BASE + "/v1/parts/" + ID + "/kept", {method: "POST", headers: {...H, "content-type": "application/json"}, body: JSON.stringify({take: 2})});
  assert.deepEqual(await kept.json(), {ok: true, id: ID, take: 2});
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "parts", ID, "job.json"), "utf8")).done.map(x => x.kept), [false, true]);
  // cancel through the relay: DELETE, no body
  const HANG = "20261204-141502-hang";
  assert.equal((await f(BASE + "/v1/parts/" + HANG, {method: "POST", headers: {...H, "content-type": "application/json"}, body: JSON.stringify({...req, name: "hang part", tracks: req.tracks.map(x => ({...x, notes: x.notes.slice(0, 5)}))})})).status, 200);
  const del = await f(BASE + "/v1/parts/" + HANG, {method: "DELETE", headers: H});
  assert.equal(del.status, 200); assert.equal((await del.json()).ok, true);
  let h; for (let i = 0; i < 100; i++) { h = JSON.parse((await b.get("/v1/parts/" + HANG, H)).text); if (h.status !== "running") break; await new Promise(r => setTimeout(r, 100)); }
  assert.equal(h.status, "cancelled");
  // the same routes answer the same on the direct road (the token alone)
  assert.equal(JSON.parse((await b.get("/v1/parts/" + ID, H)).text).status, "done");
});
