// tests/board-stars.test.mjs — starred chat messages (story #212, bridge/stars.mjs): one tap stars any message of the
// board's thread (his or Claude's), the same tap takes it off; the stars are kept on the bridge (every board sees them,
// a restart keeps them); the Starred list is newest first with each message's time. Who may star: tests/actor.test.mjs "star".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import path from "node:path";
import {STARS_FILE, STARS_MAX, plainWords, starChange, starKeys, starSet, starsLoad, starsView} from "../bridge/stars.mjs";
import {APP_BOARD_ROUTES, BOARD_ROUTES, appBoardRouteOk, boardRouteOk, boardThread} from "../bridge/board.mjs";
import {startBridgeProc, stopProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;

test("stars: none until saved; on and off; each message once (a second star keeps its first time); a bad file is none; mode 600", t => {
  const dir = tempDir(t, "nr-stars-");
  assert.deepEqual(starsLoad(dir), []);
  starSet(dir, {kind: "note", id: 3, on: true}, {app: "chat", t: 100, from: "terminal", text: "a summary"}, 1000);
  starSet(dir, {kind: "msg", id: 3, on: true}, {app: "chat", t: 200, from: "you", text: "my link"}, 2000);
  starSet(dir, {kind: "note", id: 3, on: true}, {app: "chat", t: 100, from: "terminal", text: "a summary"}, 3000);
  assert.deepEqual(starsLoad(dir).map(s => [s.kind, s.id, s.at]), [["msg", 3, 2000], ["note", 3, 1000]], "msg #3 and note #3 are two stars");
  assert.equal(fs.statSync(path.join(dir, STARS_FILE)).mode & 0o777, 0o600);
  starSet(dir, {kind: "msg", id: 3, on: false}, null, 4000);
  assert.deepEqual(starsLoad(dir).map(s => s.kind + s.id), ["note3"]);
  assert.deepEqual([...starKeys(starsLoad(dir), "chat")], ["note:3"]); assert.equal(starKeys(starsLoad(dir), "guitar").size, 0);
  fs.writeFileSync(path.join(dir, STARS_FILE), "{not json");
  assert.deepEqual(starsLoad(dir), []);
});

test("stars: at most STARS_MAX, the oldest starred goes first", t => {
  const dir = tempDir(t, "nr-stars-");
  const list = [];
  for (let i = 1; i <= STARS_MAX + 2; i++) list.push({kind: "note", id: i, app: "chat", t: i, at: i, from: "terminal", text: ""});
  fs.writeFileSync(path.join(dir, STARS_FILE), JSON.stringify({stars: list.slice(0, STARS_MAX)}));
  const got = starSet(dir, {kind: "note", id: STARS_MAX + 1, on: true}, {app: "chat", t: 1}, 9);
  assert.equal(got.length, STARS_MAX); assert.equal(got[0].id, 2);
});

test("stars: a change is {kind: msg|note, id, on}; anything else is a 400", () => {
  assert.deepEqual(starChange({kind: "note", id: 4, on: true, app: "guitar"}), {kind: "note", id: 4, on: true});
  for (const bad of [null, [], {}, {kind: "todo", id: 1, on: true}, {kind: "msg", id: "1", on: true}, {kind: "msg", id: 0, on: true}, {kind: "msg", id: 1.5, on: true}, {kind: "msg", id: 1}, {kind: "msg", id: 1, on: "yes"}])
    assert.throws(() => starChange(bad), e => e.code === 400, JSON.stringify(bad));
});

test("stars: the list is one app's, newest message first, its time and first words; the live words win; a dropped message keeps its kept words", () => {
  const list = [
    {kind: "note", id: 1, app: "chat", t: 100, at: 900, from: "terminal", text: "old note"},
    {kind: "msg", id: 2, app: "chat", t: 300, at: 800, from: "you", text: "kept words"},
    {kind: "note", id: 5, app: "guitar", t: 999, at: 1, from: "terminal", text: "other app"},
    {kind: "note", id: 3, app: "chat", t: 200, at: 700, from: "terminal", text: "x".repeat(400)},
  ];
  const live = (kind, id) => kind === "msg" && id === 2 ? null : {text: kind === "note" && id === 1 ? "old note,\n  edited" : "y".repeat(400)};
  const v = starsView(list, "chat", live);
  assert.deepEqual(v.map(s => [s.kind, s.id, s.t]), [["msg", 2, 300], ["note", 3, 200], ["note", 1, 100]]);
  assert.equal(v[0].text, "kept words"); assert.equal(v[0].gone, true);
  assert.equal(v[2].text, "old note, edited"); assert.ok(!v[2].gone);
  assert.equal(v[1].text.length, 280); assert.ok(v[1].text.endsWith("…"));
});

test("stars: a list line is plain words: Markdown's marks off, one line", () => {
  assert.equal(plainWords("**Build 41** is signed:\n- uploaded to `TestFlight`\n\n[release notes](https://x.org/n) <b>ok</b>"), "Build 41 is signed: uploaded to TestFlight release notes ok");
  assert.equal(plainWords("# Plan\n> quoted\n* item"), "Plan quoted item");
});

test("stars: thread rows carry starred: true for the starred keys only, and a star changes rev", () => {
  const term = {msgs: [{id: 1, t: 10, app: "chat", text: "mine", acked: 11, receivedAt: 10}]};
  const inbox = {notes: [{id: 1, t: 20, app: "chat", text: "theirs"}, {id: 2, t: 30, app: "chat", text: "other"}]};
  const plain = boardThread(term, inbox, "chat");
  assert.ok(plain.rows.every(r => !("starred" in r)));
  const th = boardThread(term, inbox, "chat", {stars: new Set(["msg:1", "note:2"])});
  assert.deepEqual(th.rows.map(r => [r.kind, r.id, !!r.starred]), [["msg", 1, true], ["note", 1, false], ["note", 2, true]]);
  assert.notEqual(th.rev, plain.rev);
});

test("stars: POST /v1/board/star and GET /v1/board/stars are on the Mac's board and the app's board, exact paths only", () => {
  for (const r of ["POST /v1/board/star", "GET /v1/board/stars"]) {
    assert.ok(BOARD_ROUTES.has(r) && APP_BOARD_ROUTES.has(r), r);
    assert.ok(boardRouteOk(...r.split(" ")) && appBoardRouteOk(...r.split(" ")), r);
  }
  for (const [m, p] of [["GET", "/v1/board/star"], ["POST", "/v1/board/stars"], ["POST", "/v1/board/star/"], ["POST", "/v1/board/star/3"], ["DELETE", "/v1/board/star"]]) assert.ok(!boardRouteOk(m, p) && !appBoardRouteOk(m, p), m + " " + p);
});

// ---------------------------------------------------------------- on a throwaway bridge
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, agent: false, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not json */ } resolve({status: res.statusCode, text, json}); });
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t, dir) {
  const {port, child} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}});
  const b = {port, child, origin: "http://127.0.0.1:" + port};
  b.req = (m, p, h, body) => raw(port, m, p, h, body);
  b.local = (m, p, body) => raw(port, m, p, {"content-type": "application/json"}, body);
  b.keyed = async (m, p, body) => {
    if (!b.key) b.key = (/name="board-key" content="([^"]*)"/.exec((await raw(port, "GET", "/board/")).text) || [])[1];
    return raw(port, m, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", ...(m === "POST" ? {origin: b.origin, "content-type": "application/json"} : {})}, body);
  };
  return b;
}

test("on a bridge: the board stars his message and Claude's note, unstars with the same call, sees them on the thread and the list; a restart keeps them", async t => {
  const dir = tempDir(t, "nr-stars-bridge-");
  let b = await bridge(t, dir);
  await b.keyed("POST", "/v1/terminal", {text: "here is the link https://example.org"});
  await b.local("POST", "/v1/inbox", {text: "Summary: it shipped", app: "chat"});
  await b.local("POST", "/v1/inbox", {text: "an aside", app: "chat"});
  await b.local("POST", "/v1/inbox", {text: "another app's note", app: "guitar"});
  const rows = (await b.keyed("GET", "/v1/board/thread")).json.rows;
  const mine = rows.find(r => r.kind === "msg"), summary = rows.find(r => r.text === "Summary: it shipped"), aside = rows.find(r => r.text === "an aside");
  for (const [kind, id] of [["msg", mine.id], ["note", summary.id], ["note", aside.id]]) {
    const r = await b.keyed("POST", "/v1/board/star", {kind, id, on: true});
    assert.equal(r.status, 200, r.text); assert.deepEqual(r.json, {ok: true, kind, id, on: true});
  }
  assert.equal((await b.keyed("POST", "/v1/board/star", {kind: "note", id: aside.id, on: false})).status, 200, "the same tap again takes it off");
  const guitarNote = JSON.parse(fs.readFileSync(path.join(dir, "jobs", "state", "inbox.json"), "utf8")).notes.find(n => n.app === "guitar");
  assert.equal((await b.keyed("POST", "/v1/board/star", {kind: "note", id: guitarNote.id, on: true})).status, 404, "only a message of the board's own thread");
  assert.equal((await b.keyed("POST", "/v1/board/star", {kind: "note", id: 99999, on: true})).status, 404);
  assert.equal((await b.keyed("POST", "/v1/board/star", {kind: "note", id: 1})).status, 400);
  assert.equal((await b.local("POST", "/v1/board/star", {kind: "note", id: summary.id, on: false})).status, 403, "never the CLI");
  assert.equal((await b.req("GET", "/v1/board/stars")).status, 403, "the list is the board's own page's");

  const seen = async () => {
    const th = (await b.keyed("GET", "/v1/board/thread")).json.rows.filter(r => r.starred).map(r => r.kind + ":" + r.id);
    const list = (await b.keyed("GET", "/v1/board/stars")).json.stars;
    return {th, list};
  };
  const before = await seen();
  assert.deepEqual(before.th.sort(), ["msg:" + mine.id, "note:" + summary.id].sort());
  assert.deepEqual(before.list.map(s => [s.kind, s.id, s.from]), [["note", summary.id, "terminal"], ["msg", mine.id, "you"]], "newest message first");
  assert.equal(before.list[0].t, summary.t); assert.equal(before.list[0].text, "Summary: it shipped");

  await stopProc(b.child);
  b = await bridge(t, dir);
  assert.deepEqual(await seen(), before, "a restart keeps every star");
});
