// tests/board-transcript.test.mjs — Save transcript (story #152, bridge/transcript.mjs): GET /v1/board/transcript answers
// the board's conversation as Markdown (his messages and the AI's notes, archive and live), only what came after the
// cursor the device sends, without context blocks or the bridge's automatic notes; his own tap only (tests/actor.test.mjs
// "transcript" walks every caller).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import path from "node:path";
import {TRANSCRIPT_ROWS_MAX, cursorOf, cursorParse, noteWho, transcriptPage as page, transcriptRows, tzParse} from "../bridge/transcript.mjs";
import {hardBreaks, transcriptMarkdown} from "../views/transcript.mjs";
// the older shape (Markdown made by the bridge, for a board that does not ask for ?rows=1) unless a test says otherwise
const transcriptPage = (rows, after, o = {}) => page(rows, after, {markdown: true, ...o});
import {createArchive} from "../bridge/history.mjs";
import {APP_BOARD_ROUTES, BOARD_ROUTES, appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const MIN = 60000, T0 = Date.UTC(2026, 11, 16, 9, 0);

const term = {msgs: [
  {id: 1, t: T0, app: "chat", text: "<context>song: x\nsecret context</context>\n[Piano] play it again", acked: T0},
  {id: 2, t: T0 + 2 * MIN, app: "chat", text: "not acked yet"},
  {id: 3, t: T0 + 3 * MIN, app: "chat", text: "a hand-off", acked: 1, fwd: true},
  {id: 4, t: T0 + 4 * MIN, app: "guitar", text: "another app", acked: 1},
  {id: 5, t: T0 + 5 * MIN, app: "chat", text: "worker-1", kind: "reaction", react: {agent: "w1", work: "agent", emoji: "?"}},
  {id: 6, t: T0 + 24 * 60 * MIN, app: "chat", text: "next day", acked: 1},
]};
const inbox = {notes: [
  {id: 1, t: T0 + MIN, app: "chat", from: "terminal", text: "Playing it again."},
  {id: 2, t: T0 + MIN + 1, app: "chat", from: "terminal", text: "Got it", auto: true},
  {id: 3, t: T0 + MIN + 2, app: "chat", from: "terminal", text: "STATUS: idle", routine: true},
  {id: 4, t: T0 + 6 * MIN, app: "chat", from: "helper", text: "", images: ["img_abcdef"]},
]};

test("transcript rows: his acked words without the context block, the AI's notes; no automatic notes, hand-offs, other apps or ❓ rows", () => {
  const rows = transcriptRows(null, term, inbox, "chat");
  assert.deepEqual(rows.map(r => [r.kind, r.id, r.who]), [["msg", 1, "You"], ["note", 1, "Claude"], ["note", 4, "helper"], ["msg", 6, "You"]]);
  assert.equal(rows[0].text, "play it again");
  const md = transcriptMarkdown(rows, {tz: 0, now: T0 + 25 * 60 * MIN});
  assert.ok(!/secret context|<context>|Got it|STATUS|hand-off|another app|worker-1/.test(md), md);
  assert.match(md, /^# Chat transcript\n\nSaved 2026-12-17 10:00 \(times are UTC\+00:00\)\. 4 messages, 2026-12-16 09:00 to 2026-12-17 09:00\.\n/);
  assert.match(transcriptMarkdown(rows, {tz: -330, now: T0, continued: true}), /^# Chat transcript \(continued\)\n\nSaved 2026-12-16 03:30 \(times are UTC-05:30\)\..*Goes on from this device's last save\./);
  assert.match(md, /## 2026-12-16\n\n\*\*You\*\* · 09:00\n\nplay it again\n\n\*\*Claude\*\* · 09:01\n\nPlaying it again\.\n/);
  assert.match(md, /\*\*helper\*\* · 09:06\n\n\n\n_\(1 picture not included\)_/);
  assert.match(md, /## 2026-12-17\n\n\*\*You\*\* · 09:00\n\nnext day\n/);
  assert.match(transcriptMarkdown(rows, {tz: 480, now: T0}), /\*\*You\*\* · 17:00/, "times in the device's zone");
});

test("transcript: a message's single line breaks stay breaks in a Markdown viewer, never inside a code fence", () => {
  assert.equal(hardBreaks("one\ntwo\n\nthree"), "one  \ntwo\n\nthree");
  assert.equal(hardBreaks("see:\n```\na\nb\n```\nend"), "see:\n```\na\nb\n```\nend");
  assert.equal(hardBreaks("kept  \nas is"), "kept  \nas is");
});

test("transcript rows: the archive's months and the live files, a row in both once (the live copy)", t => {
  const dir = tempDir(t, "nr-transcript-arch-");
  fs.writeFileSync(path.join(dir, "terminal-2026-11.jsonl"), JSON.stringify({id: 1, t: 10, app: "chat", text: "oldest", acked: 1}) + "\n");
  fs.writeFileSync(path.join(dir, "inbox-2026-12.jsonl"), JSON.stringify({id: 7, t: 20, app: "chat", text: "archived note"}) + "\n" + JSON.stringify({id: 8, t: 30, app: "chat", text: "old copy"}) + "\n");
  const rows = transcriptRows(createArchive(dir), {msgs: [{id: 2, t: 40, app: "chat", text: "live", acked: 1}]}, {notes: [{id: 8, t: 30, app: "chat", text: "live copy"}]}, "chat");
  assert.deepEqual(rows.map(r => r.text), ["oldest", "archived note", "live copy", "live"]);
});

test("transcript page: only what came after the cursor; the cursor of the last row; nothing new is empty; caps say more", () => {
  const rows = transcriptRows(null, term, inbox, "chat");
  const all = transcriptPage(rows, null, {now: T0});
  assert.equal(all.count, 4); assert.equal(all.last, cursorOf(rows[3])); assert.equal(all.more, false);
  assert.ok(!all.markdown.includes("Goes on from"));
  const next = transcriptPage(rows, cursorParse(cursorOf(rows[1])), {now: T0});
  assert.deepEqual([next.count, next.first, next.until], [2, rows[2].t, rows[3].t]);
  assert.ok(!next.markdown.includes("Playing it again") && !next.markdown.includes("play it again"), "the first save's rows are not in the second");
  assert.ok(next.markdown.includes("Goes on from this device's last save"));
  assert.deepEqual(transcriptPage(rows, cursorParse(all.last)), {markdown: "", count: 0, last: null, more: false, first: null, until: null});
  const capped = transcriptPage(rows, null, {rowsMax: 3});
  assert.deepEqual([capped.count, capped.more, capped.last], [3, true, cursorOf(rows[2])]);
  const big = transcriptPage([{kind: "msg", id: 1, t: 1, who: "You", text: "x".repeat(10)}, {kind: "msg", id: 2, t: 2, who: "You", text: "y".repeat(10)}], null, {bytesMax: 15});
  assert.deepEqual([big.count, big.more], [1, true]);
  assert.ok(TRANSCRIPT_ROWS_MAX >= 1000);
});

test("transcript page: the rows shape has no Markdown, and the board's file from those rows is the file the bridge makes for an older board", () => {
  const rows = transcriptRows(null, term, inbox, "chat");
  const old = transcriptPage(rows, null, {now: T0, tz: 120}), fresh = page(rows, null, {now: T0, tz: 120});
  assert.equal(fresh.markdown, undefined);
  assert.deepEqual(fresh.rows, rows);
  assert.deepEqual([fresh.count, fresh.last, fresh.more, fresh.first, fresh.until], [old.count, old.last, old.more, old.first, old.until]);
  assert.equal(transcriptMarkdown(fresh.rows, {tz: 120, now: T0}), old.markdown, "one function makes the file");
  assert.deepEqual(page(rows, cursorParse(old.last)), {rows: [], count: 0, last: null, more: false, first: null, until: null});
});

test("transcript: a cursor and a zone are checked; anything else is a 400; noteWho names the AI as the board does", () => {
  assert.equal(cursorParse(""), null); assert.equal(cursorParse(null), null);
  assert.deepEqual(cursorParse("123:note:4"), {t: 123, kind: "note", id: 4});
  for (const bad of ["x", "1:todo:2", "1:msg:", "-1:msg:2", "1:msg:2:3"]) assert.throws(() => cursorParse(bad), e => e.code === 400, bad);
  assert.equal(tzParse("-300"), -300); assert.equal(typeof tzParse(null), "number");
  for (const bad of ["1.5", "900", "abc"]) assert.throws(() => tzParse(bad), e => e.code === 400, bad);
  assert.deepEqual(["terminal", "claude", "", null, "helper"].map(noteWho), ["Claude", "Claude", "Claude", "Claude", "helper"]);
});

test("transcript: GET /v1/board/transcript is on the Mac's board and the app's board, that exact path only", () => {
  assert.ok(BOARD_ROUTES.has("GET /v1/board/transcript") && APP_BOARD_ROUTES.has("GET /v1/board/transcript"));
  for (const [m, p] of [["POST", "/v1/board/transcript"], ["GET", "/v1/board/transcript/"], ["GET", "/v1/board/transcripts"]]) assert.ok(!boardRouteOk(m, p) && !appBoardRouteOk(m, p), m + " " + p);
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

test("on a bridge: the board saves the conversation, then only what is new; the CLI and a page without the key are refused", async t => {
  const dir = tempDir(t, "nr-transcript-bridge-");
  const arch = path.join(dir, "jobs", "state", "archive");
  fs.mkdirSync(arch, {recursive: true});
  fs.writeFileSync(path.join(arch, "inbox-2026-01.jsonl"), JSON.stringify({id: 1, t: Date.UTC(2026, 0, 2, 3, 4), app: "chat", from: "terminal", text: "from the archive"}) + "\n");
  // the live file goes on from the archive's ids; an automatic note (a canned ack) is one of them
  fs.writeFileSync(path.join(dir, "jobs", "state", "inbox.json"), JSON.stringify({last: 10, notes: [{id: 10, t: Date.now() - 1000, app: "chat", from: "terminal", text: "canned", auto: true}]}));
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}});
  const key = (/name="board-key" content="([^"]*)"/.exec((await raw(port, "GET", "/board/")).text) || [])[1];
  const keyed = (m, p, body) => raw(port, m, p, {"x-board-key": key, "sec-fetch-site": "same-origin", ...(m === "POST" ? {origin: "http://127.0.0.1:" + port, "content-type": "application/json"} : {})}, body);
  const local = (m, p, body) => raw(port, m, p, {"content-type": "application/json"}, body);
  await keyed("POST", "/v1/terminal", {text: "first words"});
  await local("POST", "/v1/inbox", {text: "first answer", app: "chat"});

  const one = await keyed("GET", "/v1/board/transcript?tz=0");
  assert.equal(one.status, 200, one.text);
  assert.ok(one.json.markdown.includes("from the archive") && one.json.markdown.includes("first words") && one.json.markdown.includes("first answer"), one.json.markdown);
  assert.ok(!one.json.markdown.includes("canned"), "an automatic note is left out");
  assert.ok(one.json.last);

  const asRows = await keyed("GET", "/v1/board/transcript?rows=1");
  assert.equal(asRows.status, 200, asRows.text);
  assert.equal(asRows.json.markdown, undefined, "rows=1: no Markdown from the bridge");
  assert.deepEqual(asRows.json.rows.map(r => r.text), ["from the archive", "first words", "first answer"]);
  assert.equal(asRows.json.last, one.json.last);
  assert.equal(transcriptMarkdown(asRows.json.rows, {tz: 0, now: 0}).includes("first answer"), true);

  await keyed("POST", "/v1/terminal", {text: "second words"});
  await local("POST", "/v1/inbox", {text: "second answer", app: "chat"});
  const two = await keyed("GET", "/v1/board/transcript?tz=0&after=" + encodeURIComponent(one.json.last));
  assert.equal(two.status, 200, two.text);
  assert.equal(two.json.count, 2);
  assert.ok(two.json.markdown.includes("second words") && two.json.markdown.includes("second answer"));
  assert.ok(!/first words|first answer|from the archive/.test(two.json.markdown), "only what came after the first save");
  const none = await keyed("GET", "/v1/board/transcript?after=" + encodeURIComponent(two.json.last));
  assert.deepEqual([none.json.count, none.json.markdown, none.json.last], [0, "", null]);

  assert.equal((await keyed("GET", "/v1/board/transcript?after=bogus")).status, 400);
  const cli = await local("GET", "/v1/board/transcript");
  assert.deepEqual([cli.status, cli.json.error.code], [403, "person-proof"], "never the CLI");
  assert.equal((await raw(port, "GET", "/v1/board/transcript", {"x-board-key": "x".repeat(43), "sec-fetch-site": "same-origin"})).status, 403, "never a page without the key");
});

// ---------------------------------------------------------------- the board's side (board/src/Utils/Transcript.js)
const T = await import("../board/src/Utils/Transcript.js");
const memStore = () => { const m = new Map(); return {getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => { m.set(k, String(v)); }, m}; };

test("device mark: its bridge key is Utils/History.js's", async () => {
  const H = await import("../board/src/Utils/History.js");
  for (const k of ["app:p1|relay|https://x|1", "this:127.0.0.1:1", "", null, 3]) assert.equal(T.historyKeyOf(k), H.historyKeyOf(k), String(k));
});

test("device mark: none until a save; per bridge (pairing again keeps it); a damaged one is none", () => {
  const st = memStore();
  assert.deepEqual(T.markOf("app:p1|relay|https://x|1", st), {after: "", at: 0, count: 0});
  T.markSet("app:p1|relay|https://x|1", {after: "100:note:4", at: 5000, count: 3}, st);
  assert.deepEqual(T.markOf("app:p1|direct|http://y|2", st), {after: "100:note:4", at: 5000, count: 3}, "the same profile, paired again");
  assert.deepEqual(T.markOf("app:p2|relay|https://x|1", st).after, "", "another bridge has its own");
  assert.deepEqual(T.markOf("", st).after, "", "a page with no key: its own mark");
  st.setItem(T.PREFIX + "app:p3", "{not json");
  assert.equal(T.markOf("app:p3", st).at, 0);
  assert.doesNotThrow(() => T.markSet("app:p1", {after: "1:msg:1", at: 1}, {setItem: () => { throw new Error("full"); }}));
});

test("device mark line and file name", () => {
  const now = new Date(2026, 11, 17, 15, 4).getTime();
  assert.equal(T.markLine({after: "", at: 0}, now), "Not saved from this device yet: the first save holds the whole conversation.");
  assert.match(T.markLine({after: "x", at: new Date(2026, 11, 17, 9, 5).getTime()}, now), /^Last saved from this device today at 9:05\sAM\.$/);
  assert.match(T.markLine({after: "x", at: new Date(2026, 11, 2, 21, 0).getTime()}, now), /^Last saved from this device Dec 2 at 9:00\sPM\./);
  assert.match(T.markLine({after: "x", at: new Date(2025, 0, 2, 21, 0).getTime()}, now), /Jan 2, 2025 at/);
  assert.equal(T.fileName(now), "roundhouse-chat-2026-12-17-150400.md");
});

test("handing the file over: the app's sheet first, then the browser's share, else a download; a closed share is cancelled", async () => {
  const calls = [];
  const env = over => ({native: null, share: null, download: (n, t) => { calls.push(["download", n, t]); return "downloaded"; }, ...over});
  assert.equal(await T.handOver("a.md", "x", env({native: async () => "shared", share: async () => { throw new Error("not this"); }})), "shared");
  assert.equal(await T.handOver("a.md", "x", env({native: async () => "cancelled"})), "cancelled");
  assert.equal(await T.handOver("a.md", "x", env({share: async () => "shared"})), "shared");
  assert.equal(await T.handOver("a.md", "x", env({share: async () => { throw Object.assign(new Error("closed"), {name: "AbortError"}); }})), "cancelled");
  assert.equal(await T.handOver("a.md", "x", env({share: async () => { throw Object.assign(new Error("no gesture"), {name: "NotAllowedError"}); }})), "downloaded", "a refused share downloads instead");
  assert.equal(await T.handOver("a.md", "x", env({share: async () => "unsupported"})), "downloaded");
  assert.equal(await T.handOver("b.md", "y", env()), "downloaded");
  assert.deepEqual(calls.at(-1), ["download", "b.md", "y"]);
  assert.equal(await T.handOver("b.md", "y", {native: null, share: null, download: () => { throw new Error("no document"); }}), "failed");
});

test("the board's file from the served rows: the shared builder, odd rows left out, continued marked", () => {
  const rows = [{kind: "msg", id: 1, t: Date.UTC(2026, 11, 17, 15, 4), who: "You", text: "hello\nthere"}, {kind: "note", id: 2, t: Date.UTC(2026, 11, 17, 15, 5), who: "Claude", text: "hi", pics: 2}, {kind: "x"}, null, {kind: "msg", id: 3, t: "soon", who: "You", text: "no"}];
  const md = T.markdownOf(rows, 0, Date.UTC(2026, 11, 17, 16, 0), false);
  assert.equal(md, transcriptMarkdown(rows.slice(0, 2), {tz: 0, now: Date.UTC(2026, 11, 17, 16, 0)}));
  assert.ok(md.startsWith("# Chat transcript\n") && md.includes("2 messages") && md.includes("hello  \nthere") && md.includes("_(2 pictures not included)_"));
  assert.ok(T.markdownOf(rows, 0, 0, true).startsWith("# Chat transcript (continued)"));
  assert.ok(T.markdownOf("nope", 0, 0, false).includes("0 messages"));
});
