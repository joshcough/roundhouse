// tests/board-history.test.mjs — story #213: chat history past the bridge's last 200. The bridge's side
// (bridge/history.mjs: GET /v1/board/thread?before=<t> pages on into archive/terminal-YYYY-MM.jsonl and
// inbox-YYYY-MM.jsonl) and the device's (board/src/Utils/History.js: every row a device was served, kept in its own
// storage, bounded, merged without duplicates, paged back offline).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import path from "node:path";
import {createArchive, threadPage} from "../bridge/history.mjs";
import {startBridgeProc, stopProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {createHistory, memoryRows, historyKeyOf, ROWS_MAX, BYTES_MAX, sizeLine} from "../board/src/Utils/History.js";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const msg = (id, t, app = "chat") => ({id, t, app, text: "m" + id, acked: t + 1, receivedAt: t});
const note = (id, t, app = "chat") => ({id, t, app, from: "terminal", text: "n" + id});
const writeArchive = (dir, name, month, rows) => { fs.mkdirSync(dir, {recursive: true}); fs.appendFileSync(path.join(dir, name + "-" + month + ".jsonl"), rows.map(r => JSON.stringify(r)).join("\n") + "\n"); };
const keys = rows => rows.map(r => r.kind + ":" + r.id);

// ---------------------------------------------------------------- the bridge: older pages from the archive
test("archive: months newest first; a file is read again only when it changes; a damaged line is skipped", t => {
  const dir = path.join(tempDir(t, "nr-hist-"), "archive");
  assert.deepEqual(createArchive(dir).months(), [], "no archive dir: no months");
  writeArchive(dir, "terminal", "2026-10", [msg(1, 10)]);
  writeArchive(dir, "inbox", "2026-11", [note(1, 20)]);
  fs.writeFileSync(path.join(dir, "inbox-2026-12.jsonl"), JSON.stringify(note(2, 30)) + "\n{not json\n");
  fs.writeFileSync(path.join(dir, "other-2026-12.jsonl"), "x\n");
  const a = createArchive(dir);
  assert.deepEqual(a.months(), ["2026-12", "2026-11", "2026-10"]);
  assert.deepEqual(a.rows("inbox", "2026-12").map(r => r.id), [2]);
  assert.deepEqual(a.rows("terminal", "2026-12"), [], "a month with no file of that name");
  writeArchive(dir, "inbox", "2026-12", [note(3, 40)]);
  assert.deepEqual(a.rows("inbox", "2026-12").map(r => r.id), [2, 3], "a file that grew is read again");
  assert.equal(a.has(), true);
});

test("threadPage: the live rows first, then the archive a month at a time, newest first; once per row; more only while rows are left", t => {
  const dir = path.join(tempDir(t, "nr-hist-"), "archive");
  // 300 rows in the archive over three months (his messages and notes, and another app's that never show), 4 live
  let id = 0;
  const arch = {terminal: {}, inbox: {}};
  for (const month of ["2026-10", "2026-11", "2026-12"]) for (let i = 0; i < 100; i++) {
    id++; const tm = id * 10;
    (i % 2 ? (arch.inbox[month] ||= []) : (arch.terminal[month] ||= [])).push(i % 2 ? note(id, tm) : msg(id, tm));
    if (i % 10 === 0) (arch.inbox[month] ||= []).push(note(10000 + id, tm + 1, "guitar"));
  }
  for (const n of ["terminal", "inbox"]) for (const [m, rows] of Object.entries(arch[n])) writeArchive(dir, n, m, rows);
  const live = {msgs: [msg(301, 3010), msg(303, 3030)]}, inbox = {notes: [note(302, 3020), note(304, 3040)]};
  const a = createArchive(dir);
  const all = [];
  let before = 3050, pages = 0, r;
  do {
    r = threadPage(a, live, inbox, "chat", {before, limit: 50});
    all.unshift(...r.rows); pages++;
    if (r.rows.length) before = r.rows[0].t;
  } while (r.more && pages < 20);
  assert.equal(r.more, false, "the last page says there is nothing older");
  assert.equal(all.length, 304, "every row of this app, live and archived");
  assert.equal(new Set(keys(all)).size, 304, "each once");
  assert.ok(all.every((x, i) => i === 0 || all[i - 1].t < x.t), "in time order");
  assert.equal(pages, 7, "304 rows in pages of 50");
  // a row in the archive and the live file (never expected) is served once, the live one
  writeArchive(dir, "inbox", "2026-12", [{...note(302, 3020), text: "stale copy"}]);
  const p = threadPage(createArchive(dir), live, inbox, "chat", {before: 3050, limit: 500});
  assert.equal(p.rows.filter(x => x.kind === "note" && x.id === 302).length, 1);
  assert.equal(p.rows.find(x => x.kind === "note" && x.id === 302).text, "n302");
});

test("threadPage: no archive is the live page as before", () => {
  const r = threadPage(null, {msgs: [msg(1, 10)]}, {notes: [note(1, 20)]}, "chat", {before: 30});
  assert.deepEqual(keys(r.rows), ["msg:1", "note:1"]); assert.equal(r.more, false);
});

function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, agent: false, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not json */ } resolve({status: res.statusCode, text, json}); });
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}

test("on a bridge: 260 notes, the live 200 and the archived 60; a new device pages back to the first with ?before", async t => {
  const dir = tempDir(t, "nr-hist-bridge-");
  const {port, child} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}});
  t.after(() => stopProc(child));
  for (let i = 1; i <= 260; i++) assert.equal((await raw(port, "POST", "/v1/inbox", {"content-type": "application/json"}, {text: "note " + i, app: "chat"})).status, 200);
  const archived = fs.readFileSync(path.join(dir, "jobs", "state", "archive", "inbox-" + new Date().toISOString().slice(0, 7) + ".jsonl"), "utf8").trim().split("\n");
  assert.equal(archived.length, 60, "the bridge keeps 200 live; the rest went to the archive");
  const key = (/name="board-key" content="([^"]*)"/.exec((await raw(port, "GET", "/board/")).text) || [])[1];
  const get = p => raw(port, "GET", p, {"x-board-key": key, "sec-fetch-site": "same-origin"});
  const first = (await get("/v1/board/thread?limit=100")).json;
  assert.equal(first.rows.length, 100); assert.equal(first.more, true);
  const seen = [...first.rows];
  let r = first;
  for (let i = 0; i < 10 && r.more; i++) {
    r = (await get("/v1/board/thread?limit=100&before=" + (seen[0].t + 1))).json;
    // notes posted within one ms share a time: the board asks before its oldest row's time + 1 and drops what it has
    seen.unshift(...r.rows.filter(x => !seen.some(y => y.id === x.id)));
  }
  assert.equal(r.more, false);
  const texts = new Set(seen.map(x => x.text));
  assert.equal(texts.size, 260, "every note, archived ones too");
  assert.ok(texts.has("note 1") && texts.has("note 260"));
});

// ---------------------------------------------------------------- the device: what it keeps
const row = (kind, id, t, text = kind + id) => ({kind, id, t, text, ...(kind === "note" ? {from: "terminal"} : {})});

test("history: keeps every row it is given, once by kind and id (a newer copy wins), and pages back newest first", async () => {
  const store = memoryRows();
  const h = createHistory({store, bridge: "app:p1"});
  await h.add([row("msg", 1, 10), row("note", 1, 20), row("note", 2, 30)]);
  await h.add([row("note", 2, 30, "edited"), row("msg", 3, 40)]);
  assert.deepEqual((await h.stats()).count, 4);
  const newest = await h.older(Infinity, 2);
  assert.deepEqual(keys(newest.rows), ["note:2", "msg:3"]); assert.equal(newest.more, true);
  assert.equal(newest.rows[0].text, "edited");
  const rest = await h.older(30, 10);
  assert.deepEqual(keys(rest.rows), ["msg:1", "note:1"]); assert.equal(rest.more, false);
  // another bridge's rows are its own
  const other = createHistory({store, bridge: "app:p2"});
  assert.deepEqual((await other.older(Infinity, 10)).rows, []);
  assert.equal((await other.stats()).count, 4, "the Settings line counts the device's whole history");
});

test("history: bounded by rows and bytes, the oldest go first", async () => {
  const store = memoryRows();
  const h = createHistory({store, bridge: "this:x", rowsMax: 5, bytesMax: 1e9});
  await h.add(Array.from({length: 8}, (_, i) => row("note", i + 1, (i + 1) * 10)));
  assert.equal((await h.stats()).count, 5);
  assert.deepEqual(keys((await h.older(Infinity, 10)).rows), ["note:4", "note:5", "note:6", "note:7", "note:8"]);
  const b = createHistory({store: memoryRows(), bridge: "this:x", rowsMax: 1000, bytesMax: 2000});
  await b.add(Array.from({length: 30}, (_, i) => row("note", i + 1, i + 1, "x".repeat(200))));
  const s = await b.stats();
  assert.ok(s.bytes <= 2000, "bytes " + s.bytes); assert.ok(s.count < 30 && s.count > 0);
  assert.deepEqual(keys((await b.older(Infinity, 1)).rows), ["note:30"], "the newest stay");
  assert.equal(ROWS_MAX, 20000); assert.equal(BYTES_MAX, 50 * 1024 * 1024);
});

test("history: a row unchanged since it was written is not written again (the window comes every poll)", async () => {
  const store = memoryRows();
  let puts = 0; const put = store.put; store.put = async (...a) => { puts++; return put(...a); };
  const h = createHistory({store, bridge: "this:x"});
  const win = [row("msg", 1, 10), row("note", 1, 20)];
  await h.add(win); await h.add(win); await h.add(JSON.parse(JSON.stringify(win)));
  assert.equal(puts, 2, "one write per row, the first time only");
  await h.add([{...win[0], readAt: 99}]);
  assert.equal(puts, 3, "a tick changes the row: written again");
});

test("history: a new copy of the same rows after a reopen merges in with no duplicates; offline it pages from the device", async () => {
  const store = memoryRows();
  const first = createHistory({store, bridge: "app:p1"});
  await first.add(Array.from({length: 250}, (_, i) => row(i % 2 ? "note" : "msg", i + 1, (i + 1) * 10)));
  const again = createHistory({store, bridge: "app:p1"}); // the app reopened
  await again.add(Array.from({length: 60}, (_, i) => row(i % 2 ? "note" : "msg", 200 + i + 1, (200 + i + 1) * 10)));
  assert.equal((await again.stats()).count, 260);
  const got = [];
  let before = Infinity, p;
  do { p = await again.older(before, 100); got.unshift(...p.rows); if (p.rows.length) before = p.rows[0].t; } while (p.more);
  assert.equal(got.length, 260); assert.equal(new Set(keys(got)).size, 260);
});

test("history: its key is the profile's, so pairing again or a new address keeps it; forget drops one bridge's rows", async () => {
  assert.equal(historyKeyOf("app:p1|relay|http://a|1"), "app:p1");
  assert.equal(historyKeyOf("app:p1|direct|http://b|0"), "app:p1");
  assert.equal(historyKeyOf("link:abc"), "link:abc"); assert.equal(historyKeyOf("this:127.0.0.1:8788"), "this:127.0.0.1:8788");
  assert.equal(historyKeyOf(null), null);
  const store = memoryRows();
  const a = createHistory({store, bridge: "app:p1"}), b = createHistory({store, bridge: "app:p2"});
  await a.add([row("msg", 1, 1)]); await b.add([row("msg", 1, 1), row("note", 2, 2)]);
  await a.prune("app:", ["app:p2"]);
  assert.equal((await a.stats()).count, 2, "p1 is gone, p2 stays");
  assert.deepEqual((await a.older(Infinity, 10)).rows, []);
});

test("history: storage that fails is never an error (the chat works as before)", async () => {
  const bad = {get: async () => { throw new Error("x"); }, put: async () => { throw new Error("x"); }, del: async () => { throw new Error("x"); }, page: async () => { throw new Error("x"); }, meta: async () => { throw new Error("x"); }, oldest: async () => { throw new Error("x"); }, forBridge: async () => { throw new Error("x"); }};
  const h = createHistory({store: bad, bridge: "this:x"});
  await h.add([row("msg", 1, 1)]);
  assert.deepEqual(await h.older(Infinity, 5), {rows: [], more: false});
  assert.deepEqual(await h.stats(), {count: 0, bytes: 0});
  const none = createHistory({store: null, bridge: null});
  await none.add([row("msg", 1, 1)]);
  assert.deepEqual(await none.older(Infinity, 5), {rows: [], more: false});
});

test("history: the Settings line says how much is kept and the bound", () => {
  assert.equal(sizeLine({count: 0, bytes: 0}), "No messages kept yet. Keeps up to 20,000 messages or 50 MB; after that the oldest are removed.");
  assert.equal(sizeLine({count: 1, bytes: 900}), "1 message kept (0.9 KB). Keeps up to 20,000 messages or 50 MB; after that the oldest are removed.");
  assert.equal(sizeLine({count: 12345, bytes: 8.25 * 1024 * 1024}), "12,345 messages kept (8.3 MB). Keeps up to 20,000 messages or 50 MB; after that the oldest are removed.");
});
