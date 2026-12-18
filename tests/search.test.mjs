// tests/search.test.mjs — search everything (story #326, docs/plans/2026-12-18-search.md, bridge/search.mjs): one box over
// the chat (the caller's own thread only), the to-dos, the workers and the MRs. Matching, grouping, the snippet, the
// route's access rule (AC4) and the 10,000-note timing (AC3) on a throwaway bridge.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {parseQuery, snippetOf, marksIn, searchAll, chatRows, HITS_MAX, QUERY_MAX, SNIPPET_MAX} from "../bridge/search.mjs";
import {APP_BOARD_ROUTES, BOARD_ROUTES, appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {createArchive, CACHE_ALL_FILES} from "../bridge/history.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {RETIRED_APPS} from "../tools/apps.mjs";

const RETIRED = Object.keys(RETIRED_APPS).find(k => RETIRED_APPS[k] === "chat"); // the old id that reads as chat

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const words = q => parseQuery(q).words;

// ---------------------------------------------------------------- pure
test("search: the query is trimmed, lowercased words, no repeats; under 2 letters, over 200 characters or over 8 words is a 400", () => {
  assert.deepEqual(parseQuery("  Piano   BUILD piano "), {q: "Piano   BUILD piano", words: ["piano", "build"]});
  for (const bad of ["", " ", "a", " x ", "x".repeat(QUERY_MAX + 1), "a b c d e f g h i"]) assert.equal(parseQuery(bad).error[0], 400, JSON.stringify(bad));
  assert.deepEqual(parseQuery("ab").words, ["ab"]);
  assert.deepEqual(parseQuery("a b").words, ["a", "b"], "two letters in all is enough");
});

test("search: marks are every word's places in the snippet, in order, overlapping words one run", () => {
  assert.deepEqual(marksIn("Build the piano build", ["build"]), [[0, 5], [16, 5]]);
  assert.deepEqual(marksIn("pianoforte", ["piano", "noforte"]), [[0, 10]]);
  assert.deepEqual(marksIn("abc", ["x"]), []);
});

test("search: the snippet is the whole text when short; else at most 160 characters around the first match, … where cut, white space collapsed", () => {
  assert.deepEqual(snippetOf("Ship the\n\n  piano   app", words("piano")), {text: "Ship the piano app", marks: [[9, 5]]});
  const long = "a".repeat(400) + " the needle is here " + "b".repeat(400);
  const s = snippetOf(long, words("needle"));
  assert.equal(s.text.length, SNIPPET_MAX); assert.ok(s.text.startsWith("\u2026") && s.text.endsWith("\u2026"));
  assert.equal(s.text.slice(s.marks[0][0], s.marks[0][0] + 6), "needle");
  const end = snippetOf("x".repeat(300) + " tail word", words("tail"));
  assert.ok(end.text.startsWith("\u2026") && end.text.endsWith("tail word"), "a match at the end: the end is shown, not cut");
  const start = snippetOf("head word " + "y".repeat(300), words("head"));
  assert.ok(start.text.startsWith("head word") && start.text.endsWith("\u2026"));
});

const DATA = () => ({
  chat: [
    {kind: "note", id: 1, t: 100, who: "Claude", text: "The piano build is signed"},
    {kind: "msg", id: 1, t: 200, who: "You", text: "ship the PIANO build please"},
    {kind: "note", id: 2, t: 300, who: "Claude", text: "piano only"},
  ],
  todos: [
    {id: 7, title: "Fix the piano tuner", kind: "for-you", created: 50, done: false},
    {id: 8, title: "Other", detail: "the build of the piano failed", kind: "for-claude", created: 60, done: true, doneAt: 900},
    {id: 9, title: "Steps", kind: "for-claude", created: 70, steps: ["open the piano", "run the build"], done: false},
  ],
  agents: [
    {id: "w1", label: "Piano build", state: "done", startedAt: 10, finishedAt: 500, brief: "", report: ""},
    {id: "w2", label: "Store upload", state: "running", startedAt: 20, brief: "Upload the piano build to the store", report: ""},
    {id: "w3", label: "Tidy", state: "failed", startedAt: 30, finishedAt: 40, brief: "nothing", report: "the piano build is broken"},
    {id: "j1", label: "npm run piano build", state: "done", startedAt: 5, task: {type: "bash"}},
    {id: "w1", label: "Piano build (old copy)", state: "done", startedAt: 1, finishedAt: 2},
  ],
  changes: [
    {id: "org/piano!41", title: "Piano: build on CI", repo: "org/piano", state: "open", created: 10, updated: 800},
    {id: "org/site!3", title: "Site words", repo: "org/site", state: "merged", created: 20},
  ],
});

test("search: every word somewhere in the row, case-insensitive; the snippet from the field with the most words", () => {
  const r = searchAll(DATA(), words("piano build"));
  const keys = Object.fromEntries(r.groups.map(g => [g.kind, g.hits.map(h => h.key)]));
  assert.deepEqual(keys.chat, ["msg:1", "note:1"], "note 2 has piano but not build");
  assert.deepEqual(keys.todos, ["todo:8", "todo:9"], "#7 lacks build");
  assert.deepEqual(keys.workers, ["agent:w1", "agent:w3", "agent:w2"], "a job (j1) is not a worker");
  const split = searchAll({todos: [{id: 1, title: "piano", detail: "the build", created: 1}], agents: [{id: "w9", label: "relay", brief: "the parity table", state: "done"}]}, words("piano build"));
  assert.deepEqual(split.groups.map(g => [g.kind, g.hits[0].field, g.hits[0].snippet.text]), [["todos", "title", "piano"]], "piano in the title and build in the detail: a hit (review 3); a tie: the earlier field");
  const rp = searchAll({agents: [{id: "w9", label: "relay", brief: "the parity table", state: "done"}]}, words("relay parity table"));
  assert.deepEqual(rp.groups[0].hits.map(h => [h.key, h.field]), [["agent:w9", "brief"]], "the brief holds two of the three words");
  assert.deepEqual(searchAll(DATA(), words("#8")).groups.map(g => [g.kind, g.hits.map(h => h.key + " " + h.field)]), [["todos", ["todo:8 id"]]], "a to-do by its number (review 4)");
  assert.deepEqual(keys.changes, ["change:org/piano!41"]);
});

test("search: groups in the order chat, to-dos, workers, MRs, a kind with no hits left out; newest first; the field and the snippet's marks", () => {
  const r = searchAll(DATA(), words("piano"));
  assert.deepEqual(r.groups.map(g => g.kind), ["chat", "todos", "workers", "changes"]);
  const g = kind => r.groups.find(x => x.kind === kind);
  assert.deepEqual(g("chat").hits.map(h => h.key), ["note:2", "msg:1", "note:1"], "newest first");
  assert.deepEqual(g("todos").hits.map(h => [h.key, h.field, h.sub]), [["todo:8", "detail", "Done"], ["todo:9", "steps", "For Claude"], ["todo:7", "title", "For you"]], "done time, else made time");
  assert.deepEqual(g("workers").hits.map(h => [h.key, h.field, h.sub]), [["agent:w1", "label", "Done"], ["agent:w3", "report", "Failed"], ["agent:w2", "brief", "Running"]]);
  assert.equal(g("workers").hits[0].title, "Piano build", "a row in both lists: the first (live) one");
  assert.equal(g("todos").hits[2].title, "#7 Fix the piano tuner");
  assert.equal(g("changes").hits[0].sub, "org/piano \u00b7 !41 \u00b7 open", "its number too (UI review)");
  const md = searchAll({chat: [{kind: "note", id: 1, t: 1, who: "Claude", text: "**Build 41** is `signed`: [notes](https://x.org) <b>ok</b>"}]}, words("build signed"));
  assert.equal(md.groups[0].hits[0].snippet.text, "Build 41 is signed: notes ok", "Markdown marks and tags off (UI review)");
  // code review 1: the match is on the raw text; plainWords would drop "<...>" and "__"
  const raw = searchAll({chat: [
    {kind: "note", id: 1, t: 4, who: "Claude", text: "if count < 3 then the relay is fine -> ok"},
    {kind: "note", id: 2, t: 3, who: "Claude", text: "use Map<String, Int> ok"},
    {kind: "note", id: 3, t: 2, who: "Claude", text: "see __init__ and board__key"},
  ]}, words("relay"));
  assert.deepEqual(raw.groups[0].hits.map(x => x.key), ["note:1"]);
  const gen = searchAll({chat: [{kind: "note", id: 2, t: 3, who: "Claude", text: "use Map<String, Int> ok"}]}, words("string"));
  assert.equal(gen.groups[0].hits[0].snippet.text, "use Map<String, Int> ok", "the raw text when plain words lost the match");
  assert.equal(searchAll({chat: [{kind: "note", id: 3, t: 2, who: "Claude", text: "see __init__ and board__key"}]}, words("__init__")).groups[0].total, 1);
  assert.equal(searchAll({chat: [{kind: "note", id: 3, t: 2, who: "Claude", text: "see __init__ and board__key"}]}, words("board__key")).groups[0].total, 1);
  const mrId = searchAll({changes: [{id: "github:owner/repo#12", repo: "owner/repo", number: 12, title: "Fix `relay` parity", state: "open"}]}, words("owner"));
  assert.equal(mrId.groups[0].hits[0].field, "changeId", "an MR's id is not its name");
  assert.equal(mrId.groups[0].hits[0].title, "Fix relay parity", "names drop Markdown as the snippet does");
  for (const grp of r.groups) for (const h of grp.hits) {
    assert.ok(h.snippet.marks.length > 0, h.key);
    for (const [s, n] of h.snippet.marks) assert.equal(h.snippet.text.slice(s, s + n).toLowerCase(), "piano", h.key);
  }
  assert.deepEqual(searchAll(DATA(), words("site")).groups.map(x => x.kind), ["changes"]);
  assert.deepEqual(searchAll(DATA(), words("!41")).groups[0].hits.map(h => [h.key, h.field]), [["change:org/piano!41", "ref"]], "an MR by its ref, made from the id when the row has none (review 4)");
  assert.deepEqual(searchAll({changes: [{id: "x/y#7", title: "Words", source: "feature/harbour-fix", state: "open", created: 1}]}, words("harbour")).groups[0].hits.map(h => h.field), ["branch"], "and by its branch");
  assert.deepEqual(searchAll(DATA(), words("zzz")).groups, []);
});

test("search: at most 20 hits a kind, the total counts them all", () => {
  const chat = Array.from({length: 45}, (_, i) => ({kind: "note", id: i + 1, t: i, who: "Claude", text: "same words " + i}));
  const g = searchAll({chat}, words("same")).groups[0];
  assert.equal(g.total, 45); assert.equal(g.hits.length, HITS_MAX); assert.equal(g.hits[0].key, "note:45");
});

test("search: chatRows is one app's thread, archive and live, his acked messages that are not a hand-off, every note; the live copy wins", () => {
  const archive = {months: () => ["2026-11"], rows: (name) => name === "terminal" ? [{id: 1, t: 1, app: "chat", acked: true, text: "old mine"}] : [{id: 1, t: 2, app: "chat", text: "old note"}, {id: 2, t: 3, app: "guitar", text: "guitar note"}, {id: 3, t: 4, app: "chat", text: "stale copy"}]};
  const term = {msgs: [{id: 2, t: 5, app: "chat", acked: true, text: "<context>app</context>new mine"}, {id: 3, t: 6, app: "chat", text: "not acked"}, {id: 4, t: 7, app: "chat", acked: true, fwd: "guitar", text: "handed off"}, {id: 5, t: 8, app: "chat", kind: "reaction", acked: true, text: "?"}]};
  const inbox = {notes: [{id: 3, t: 4, app: "chat", text: "live copy", from: "terminal"}, {id: 4, t: 9, app: RETIRED, text: "a retired app's id is chat", from: "helper"}, {id: 5, t: 10, app: "chat", text: "status line", routine: true}, {id: 6, t: 11, app: "chat", text: "Got it", auto: true}]};
  const rows = chatRows(archive, term, inbox, "chat").map(r => [r.kind, r.id, r.who, r.text]);
  assert.deepEqual(rows.sort(), [["msg", 1, "You", "old mine"], ["msg", 2, "You", "new mine"], ["note", 1, "Claude", "old note"], ["note", 3, "Claude", "live copy"], ["note", 4, "helper", "a retired app's id is chat"], ["note", 6, "Claude", "Got it"]].sort(), "a routine note (no bubble) is left out, an auto note stays (review 2)");
  assert.deepEqual(chatRows(archive, term, inbox, "guitar").map(r => r.text), ["guitar note"]);
});

test("search: the bridge's archive reader holds every month, so a second search over 8 months (16 files) reads no file again (review 6)", t => {
  const dir = tempDir(t, "nr-search-arch-");
  for (let m = 1; m <= 8; m++) for (const name of ["terminal", "inbox"]) fs.writeFileSync(path.join(dir, name + "-2026-" + String(m).padStart(2, "0") + ".jsonl"), JSON.stringify({id: m, t: m, app: "chat", acked: true, text: "month " + m}) + "\n");
  let reads = 0;
  const fsm = {...fs, readFileSync: (...a) => { reads++; return fs.readFileSync(...a); }};
  const all = createArchive(dir, fsm, {cap: CACHE_ALL_FILES});
  assert.equal(chatRows(all, null, null, "chat").length, 16);
  assert.equal(reads, 16);
  chatRows(all, null, null, "chat");
  assert.equal(reads, 16, "every file still parsed");
  reads = 0;
  const small = createArchive(dir, fsm);
  chatRows(small, null, null, "chat"); chatRows(small, null, null, "chat");
  assert.equal(reads, 32, "the default 12-file cache would read all 16 again on every search");
});

test("search: GET /v1/board/search is on the Mac's board and the app's board (so the relay), exact path, GET only", () => {
  assert.ok(BOARD_ROUTES.has("GET /v1/board/search") && APP_BOARD_ROUTES.has("GET /v1/board/search"));
  assert.ok(boardRouteOk("GET", "/v1/board/search") && appBoardRouteOk("GET", "/v1/board/search"));
  for (const [m, p] of [["POST", "/v1/board/search"], ["GET", "/v1/board/search/"], ["GET", "/v1/board/search/x"], ["GET", "/v1/board/searches"]]) assert.ok(!boardRouteOk(m, p) && !appBoardRouteOk(m, p), m + " " + p);
});

// ---------------------------------------------------------------- on a throwaway bridge
function raw(port, method, p, headers) {
  return new Promise((resolve, reject) => {
    const r = http.request({host: "127.0.0.1", port, method, path: p, agent: false, headers: {host: "127.0.0.1:" + port, ...(headers || {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not json */ } resolve({status: res.statusCode, text, json}); });
    });
    r.on("error", reject); r.end();
  });
}
const month = (y, m) => y + "-" + String(m).padStart(2, "0");
const jsonl = rows => rows.map(r => JSON.stringify(r)).join("\n") + "\n";
// The state a bridge starts on: n chat notes of app "chat" (all but the last 200 in archive months), his messages, a
// note of app "guitar", to-dos, workers (live and archived) and MRs.
function seedState(state, {notes = 300, todos = 20, workers = 20, changes = 10} = {}) {
  const arch = path.join(state, "archive");
  fs.mkdirSync(arch, {recursive: true});
  const base = Date.UTC(2026, 0, 1), gap = Math.floor(240 * 86400000 / notes), all = []; // the notes spread over 8 months of archive files (review 6)
  for (let i = 1; i <= notes; i++) all.push({id: i, t: base + i * gap, app: "chat", from: "terminal", text: (i === 1 ? "The oldest note: the harbour lighthouse plan. " : "") + "Note " + i + " about the build of the app, with some more words so a note is the size of a real one: the tests ran and the change merged, nothing else to say here." + (i % 1000 === 0 ? " needle thousand" : "")});
  all.push({id: notes + 1, t: base + (notes + 1) * gap, app: "guitar", from: "terminal", text: "guitar secret harbour"});
  const live = all.slice(-200), old = all.slice(0, -200);
  const byMonth = new Map();
  for (const n of old) { const d = new Date(n.t), k = month(d.getUTCFullYear(), d.getUTCMonth() + 1); if (!byMonth.has(k)) byMonth.set(k, []); byMonth.get(k).push(n); }
  for (const [k, rows] of byMonth) fs.writeFileSync(path.join(arch, "inbox-" + k + ".jsonl"), jsonl(rows));
  fs.writeFileSync(path.join(state, "inbox.json"), JSON.stringify({last: notes + 1, notes: live}));
  fs.writeFileSync(path.join(state, "terminal.json"), JSON.stringify({last: 2, msgs: [
    {id: 1, t: base + 30000, app: "chat", acked: true, text: "please check the harbour build", receivedAt: base + 30000},
    {id: 2, t: base + 40000, app: "guitar", acked: true, text: "guitar harbour message", receivedAt: base + 40000},
  ]}));
  const now = Date.now();
  fs.writeFileSync(path.join(state, "todos.json"), JSON.stringify({last: todos, next: todos, todos: Array.from({length: todos}, (_, i) => ({id: i + 1, title: "To-do " + (i + 1) + (i === 0 ? " harbour lights" : ""), detail: "Why: the build " + (i + 1) + " needs a look.", kind: i % 2 ? "for-claude" : "for-you", created: now - (todos - i) * 1000, done: false, rev: i + 1}))}));
  const agent = (i, extra) => ({id: "w" + i, label: "Worker " + i, model: "opus", state: "done", startedAt: now - 3600000 + i, finishedAt: now - 1800000 + i, stateAt: now - 1800000 + i, lastAt: now - 1800000 + i, brief: "Build step " + i + ". " + "x".repeat(800), report: "Done: build " + i + " passed.", messages: [], rev: i, ...(extra || {})});
  const half = Math.floor(workers / 2);
  fs.writeFileSync(path.join(state, "agents.json"), JSON.stringify({last: workers, agents: Array.from({length: half}, (_, i) => agent(i + 1, i === 0 ? {state: "running", finishedAt: undefined, report: "", label: "Harbour worker"} : null)), young: [agent(9999, {label: "Harbour young row", state: "running", finishedAt: undefined})]}));
  fs.writeFileSync(path.join(state, "agents-finished.jsonl"), jsonl(Array.from({length: workers - half}, (_, i) => agent(half + i + 1, i === 0 ? {report: "Finished: the harbour report is written."} : null))));
  fs.writeFileSync(path.join(state, "changes.json"), JSON.stringify({last: changes, changes: Array.from({length: changes}, (_, i) => ({id: "org/app!" + (i + 1), title: "Change " + (i + 1) + (i === 0 ? ": harbour fix" : ""), repo: "org/app", state: "open", created: now - 1000 * (changes - i), rev: i + 1}))}));
}
async function bridge(t, seed) {
  const dir = tempDir(t, "nr-search-");
  seedState(path.join(dir, "jobs", "state"), seed);
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}});
  const b = {port, dir};
  b.req = (p, h) => raw(port, "GET", p, h);
  b.keyed = async (p, extra) => {
    if (!b.key) b.key = (/name="board-key" content="([^"]*)"/.exec((await raw(port, "GET", "/board/")).text) || [])[1];
    return raw(port, "GET", p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", ...(extra || {})});
  };
  b.app = (p, app) => raw(port, "GET", p, {"x-nr-board": "app", "x-nr-app": app});
  return b;
}
const kinds = r => Object.fromEntries(r.json.groups.map(g => [g.kind, g.hits.map(h => h.key)]));

test("on a bridge: the keyed board finds a note only in the archive, his message, a to-do, a live and an archived worker and an MR; never another app's thread", async t => {
  const b = await bridge(t, {notes: 300});
  const r = await b.keyed("/v1/board/search?q=" + encodeURIComponent("Harbour"));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.app, "chat");
  const k = kinds(r);
  assert.deepEqual({...k, workers: [...k.workers].sort()}, {chat: ["note:1", "msg:1"], todos: ["todo:1"], workers: ["agent:w1", "agent:w11"], changes: ["change:org/app!1"]}, "note 1 is only in the archive");
  for (const g of r.json.groups) for (const h of g.hits) for (const [s, n] of h.snippet.marks) assert.equal(h.snippet.text.slice(s, s + n).toLowerCase(), "harbour", h.key);
  assert.ok(!r.text.includes("guitar"), "the guitar thread's note and message are not the board's");
  const ws = r.json.groups.find(g => g.kind === "workers").hits;
  assert.deepEqual(ws.map(h => h.key + " " + h.field).sort(), ["agent:w1 label", "agent:w11 report"], "a live worker's label and an archived worker's report");
  assert.equal((await b.keyed("/v1/board/search?q=x")).status, 400, "under 2 letters");
  assert.deepEqual((await b.keyed("/v1/board/search?q=nothingmatches")).json.groups, []);
});

test("on a bridge: the route needs the board (no key, a wrong key, a plain local program: 403); the app's board reads only its own app's thread", async t => {
  const b = await bridge(t, {notes: 250});
  const q = "/v1/board/search?q=harbour";
  assert.equal((await b.req(q)).status, 403, "a local program with no board header");
  assert.equal((await b.req(q, {"x-board-key": "A".repeat(43), "sec-fetch-site": "same-origin"})).status, 403, "a wrong key");
  assert.equal((await b.req(q, {"sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + b.port})).status, 403, "a page without the key");
  const guitar = await b.app(q, "guitar");
  assert.equal(guitar.status, 200, guitar.text);
  assert.equal(guitar.json.app, "guitar");
  assert.deepEqual(kinds(guitar).chat, ["note:251", "msg:2"], "the guitar app's own thread");
  assert.ok(!guitar.text.includes("lighthouse") && !guitar.text.includes("please check"), "never chat's thread");
  const chat = await b.app(q, "chat");
  assert.deepEqual(kinds(chat).chat, ["note:1", "msg:1"]);
  assert.deepEqual(kinds(await b.app(q + "&app=guitar", "chat")).chat, ["note:1", "msg:1"], "no app parameter: the header's app only");
  assert.deepEqual(kinds(await b.keyed(q + "&app=guitar")).chat, ["note:1", "msg:1"], "nor on the keyed board");
  assert.equal((await b.app(q, "all")).status, 403, "never all");
  assert.equal((await b.app(q, "front-desk")).status, 403, "never the Front Desk");
});

test("on a bridge: 10,000 notes (archive months and the live file), 500 to-dos, 500 workers and 100 MRs answer in under a second", async t => {
  const b = await bridge(t, {notes: 10000, todos: 500, workers: 500, changes: 100});
  const q = "/v1/board/search?q=" + encodeURIComponent("needle thousand");
  for (const pass of ["cold", "warm"]) {
    const t0 = performance.now();
    const r = await b.keyed(q);
    const ms = performance.now() - t0;
    assert.equal(r.status, 200, r.text);
    const chat = r.json.groups.find(g => g.kind === "chat");
    assert.equal(chat.total, 10, "notes 1000, 2000, ... 10000");
    assert.equal(chat.hits[0].key, "note:10000");
    assert.ok(ms < 1000, pass + ": " + Math.round(ms) + " ms");
  }
  const t0 = performance.now();
  const every = await b.keyed("/v1/board/search?q=build");
  const ms = performance.now() - t0;
  assert.deepEqual(every.json.groups.map(g => [g.kind, g.total, g.hits.length]), [["chat", 10001, 20], ["todos", 500, 20], ["workers", 500, 20]], "every note, his message, every to-do and worker; no MR says build");
  assert.ok(ms < 1000, "a word in every row: " + Math.round(ms) + " ms");
});
