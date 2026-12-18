// tests/board-kept.test.mjs — to-do #766: a reopened board keeps what it had and asks only for what changed.
// The bridge's side (bridge/delta.mjs: GET /v1/todos, /v1/agents, /v1/board/thread and /v1/changes with ?cur=<cursor>
// answer unchanged, a delta, or the whole list with `stale` when the cursor cannot be answered from) and the board's
// (board/src/Utils/Kept.js: what it keeps per bridge, and an answer folded into it), against a throwaway bridge.
// The last test measures it: a first open, then a reopen after one small change, in bytes.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import path from "node:path";
import {readFileSync, existsSync} from "node:fs";
import {createDeltas, LISTS, CUR_RE} from "../bridge/delta.mjs";
import {createKept, memoryStore, fold, LISTS as BOARD_LISTS, shellKeys, bridgeKey, appKeyOf} from "../board/src/Utils/Kept.js";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir, stopProc} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const whole = a => { const {cur, stale, ...rest} = a; return rest; };

test("the bridge's lists and the board's are the same lists, with the same keys", () => {
  assert.deepEqual(Object.keys(BOARD_LISTS), Object.keys(LISTS));
  for (const [name, spec] of Object.entries(LISTS)) {
    assert.equal(BOARD_LISTS[name].list, spec.list); assert.equal(BOARD_LISTS[name].place, spec.place);
    for (const row of [{id: 7, kind: "msg"}, {id: "a:b", kind: "note"}]) assert.equal(BOARD_LISTS[name].keyOf(row), spec.keyOf(row));
  }
});

test("a log: unchanged, a delta of the rows that moved, the rows that left, the order only when it cannot be told", () => {
  let t = 1000;
  const D = createDeltas({now: () => t});
  let list = {last: 1, counts: {a: 1}, changes: [{id: 1, title: "one"}, {id: 2, title: "two"}, {id: 3, title: "three"}]};
  const ask = cur => D.answer("changes", "", cur, () => JSON.parse(JSON.stringify(list)));
  const first = ask("");
  assert.match(first.cur, CUR_RE);
  assert.equal(first.stale, undefined, "a board with no cursor is not told its cursor is stale");
  assert.deepEqual(whole(first), list);
  assert.deepEqual(ask(first.cur), {unchanged: true, cur: first.cur});
  // one row's text moves, one leaves, one is new at the end
  t = 2000;
  list = {last: 2, counts: {a: 2}, changes: [{id: 1, title: "one"}, {id: 3, title: "THREE"}, {id: 4, title: "four"}]};
  const d = ask(first.cur);
  assert.equal(d.delta, true); assert.equal(d.from, first.cur);
  assert.deepEqual(d.changes, [{id: 3, title: "THREE"}, {id: 4, title: "four"}]);
  assert.deepEqual(d.gone, ["2"]);
  assert.equal(d.order, undefined, "rows kept in place and new ones at the end need no order");
  assert.deepEqual({last: d.last, counts: d.counts}, {last: 2, counts: {a: 2}}, "the head comes whole");
  const kept1 = fold("changes", first, d);
  assert.deepEqual(kept1.full, {...list, cur: d.cur});
  // only the head moves: a delta with no rows
  t = 3000; list = {...list, counts: {a: 3}};
  const h = ask(d.cur);
  assert.deepEqual([h.delta, h.changes, h.gone, h.counts], [true, [], [], {a: 3}]);
  // a new row at the top: the order is sent; a board two steps behind gets one delta for both
  t = 4000; list = {...list, changes: [{id: 5, title: "five"}, ...list.changes]};
  const o = ask(h.cur);
  assert.deepEqual(o.order, ["5", "1", "3", "4"]);
  const far = ask(first.cur);
  assert.deepEqual(fold("changes", first, far).full, {...list, cur: far.cur}, "from the first cursor: the same list");
  assert.deepEqual(fold("changes", kept1.full, ask(d.cur)).full, {...list, cur: far.cur});
  // a row that left and came back is never left at its old place
  t = 5000; list = {...list, changes: list.changes.filter(r => r.id !== 1)}; ask("");
  t = 6000; list = {...list, changes: [...list.changes, {id: 1, title: "one"}]};
  const back = ask(first.cur);
  assert.deepEqual(fold("changes", first, back).full.changes.map(r => r.id), [5, 3, 4, 1]);
  // a delta that is not from the kept cursor is refused by the board
  assert.equal(fold("changes", {...first, cur: "aaaaaaaa-1"}, back).kind, "broken");
  assert.equal(fold("changes", null, back).kind, "broken");
});

test("a cursor the bridge cannot answer from gets everything, marked stale: another bridge's, a newer one, one cut off, a damaged one", () => {
  let t = 1000;
  const list = n => ({last: n, changes: Array.from({length: 3}, (_, i) => ({id: i + 1, n: i < n ? n : 0}))});
  const A = createDeltas({now: () => t, goneMax: 2}), B = createDeltas({now: () => t});
  const a = A.answer("changes", "", "", () => list(1)), b = B.answer("changes", "", "", () => list(1));
  assert.notEqual(a.cur.split("-")[0], b.cur.split("-")[0], "each log has its own id");
  for (const cur of [b.cur, a.cur.split("-")[0] + "-" + 99999, "junk", "aaaaaaaa-12"]) {
    const r = A.answer("changes", "", cur, () => list(1));
    assert.equal(r.stale, true, cur); assert.equal(r.delta, undefined); assert.equal(r.changes.length, 3); assert.equal(r.cur, a.cur);
  }
  // rows that left are remembered up to a limit: a cursor from before the ones forgotten is stale
  let cur = a.cur, rows = [{id: 1}, {id: 2}, {id: 3}, {id: 4}, {id: 5}];
  const C = createDeltas({now: () => t, goneMax: 2});
  const c0 = C.answer("changes", "", "", () => ({changes: rows}));
  for (const drop of [1, 2, 3]) { t += 1000; rows = rows.filter(r => r.id !== drop); cur = C.answer("changes", "", c0.cur, () => ({changes: rows})); }
  assert.equal(cur.stale, true, "three left, two remembered: the first cursor cannot be answered");
  assert.deepEqual(cur.changes, [{id: 4}, {id: 5}]);
  // two rows with one key: no cursor at all (the board asks for the whole list each time)
  assert.equal(createDeltas().answer("changes", "", "", () => ({changes: [{id: 1}, {id: 1}]})).cur, undefined);
});

test("a row's place (a to-do's ord) is its index: a new row at the top is one row and the order, and the board numbers the rows again", () => {
  let t = 1000;
  const mk = ids => ({last: ids.length, todos: ids.map((id, ord) => ({id, title: "row " + id, ord}))});
  const D = createDeltas({now: () => t});
  const first = D.answer("todos", "", "", () => mk([1, 2, 3]));
  t = 2000;
  const d = D.answer("todos", "", first.cur, () => mk([9, 1, 2, 3]));
  assert.deepEqual(d.todos.map(r => r.id), [9], "the three rows below moved down and are not sent again");
  assert.deepEqual(d.order, ["9", "1", "2", "3"]);
  assert.deepEqual(fold("todos", first, d).full, {...mk([9, 1, 2, 3]), cur: d.cur});
  assert.equal(createDeltas().answer("todos", "", "", () => ({todos: [{id: 1, ord: 4}]})).cur, undefined, "a place that is not the index: no cursor");
});

test("a log saved and read back (a bridge restart): an old cursor still gets a delta; one handed out after the save is stale", () => {
  let t = 1000;
  let list = {changes: [{id: 1, x: 1}, {id: 2, x: 1}]};
  const D = createDeltas({now: () => t});
  const c1 = D.answer("changes", "", "", () => list).cur;
  assert.equal(D.dirty(), true);
  const file = JSON.parse(JSON.stringify(D.dump()));
  assert.equal(D.dirty(), false);
  assert.ok(!JSON.stringify(file).includes('"x"'), "the file holds keys, hashes and numbers, no rows");
  t = 2000; list = {changes: [{id: 1, x: 1}, {id: 2, x: 2}]};
  const c2 = D.answer("changes", "", c1, () => list).cur; // never saved
  t = 3000;
  const E = createDeltas({now: () => t, saved: file});
  const d = E.answer("changes", "", c1, () => list);
  assert.equal(d.delta, true); assert.deepEqual(d.changes, [{id: 2, x: 2}]);
  assert.equal(E.answer("changes", "", c2, () => list).stale, true, "handed out after the last save");
  assert.equal(E.answer("changes", "", d.cur, () => list).unchanged, true);
  t = 4000; // and after one more restart the cursor from the gap is still stale
  assert.equal(createDeltas({now: () => t, saved: JSON.parse(JSON.stringify(E.dump()))}).answer("changes", "", c2, () => list).stale, true);
  assert.equal(createDeltas({saved: {v: 1, logs: {"todos|": {epoch: "bad"}}}}).answer("changes", "", c1, () => list).stale, true, "a damaged file: start over");
});

test("the board's store: per bridge, read back at the next open, capped, cleared and pruned", async () => {
  const store = memoryStore(), timers = [];
  const kept = bridge => createKept({store, bridge, setTimer: f => { timers.push(f); return timers.length; }, entryMax: 200, bridgesMax: 2});
  const a = kept("this:127.0.0.1:1"), b = kept("link:p2");
  assert.deepEqual(await a.open(), {});
  a.keep("todos", {cur: "aaaaaaaa-1", todos: [{id: 1}]}); a.keep("watchers", {watchers: []});
  b.keep("todos", {cur: "bbbbbbbb-1", todos: [{id: 2}]});
  a.keep("agents", {agents: [{id: "x"}]}); // no cursor (an older bridge): a list is never kept without one
  assert.equal(a.cursor("todos"), "aaaaaaaa-1"); assert.equal(a.cursor("agents"), "");
  await a.flush(); await b.flush();
  // the next open, per bridge
  const a2 = kept("this:127.0.0.1:1"), b2 = kept("link:p2");
  assert.deepEqual(await a2.open(), {todos: {cur: "aaaaaaaa-1", todos: [{id: 1}]}, watchers: {watchers: []}});
  assert.deepEqual(await b2.open(), {todos: {cur: "bbbbbbbb-1", todos: [{id: 2}]}});
  assert.equal(a2.cursor("todos"), "aaaaaaaa-1");
  // nothing secret-shaped is added: a record is the bridge key, the list's name, a time and the answer's text
  for (const r of await store.all()) assert.deepEqual(Object.keys(r).sort(), ["at", "bridge", "id", "name", "text"]);
  // a list longer than the cap is not kept
  a2.keep("todos", {cur: "aaaaaaaa-2", todos: Array.from({length: 40}, (_, i) => ({id: i, title: "a long row"}))});
  await a2.flush();
  assert.equal((await kept("this:127.0.0.1:1").open()).todos, undefined);
  // at most two bridges: opening a third drops the one used longest ago
  const c = kept("link:p3"); await c.open(); c.keep("todos", {cur: "cccccccc-1", todos: []}); await c.flush();
  await kept("link:p3").open();
  assert.equal(new Set((await store.all()).map(r => r.bridge)).size, 2);
  // clear: this bridge's only; prune: profiles that are gone
  await c.clear();
  assert.ok(!(await store.all()).some(r => r.bridge === "link:p3"));
  await kept("link:p9").prune("link:", ["link:p9"]);
  assert.ok(!(await store.all()).some(r => r.bridge.startsWith("link:")), "a deleted profile's rows are gone");
  // no store, or no bridge key: nothing is kept and nothing throws
  const none = createKept({store: null, bridge: null});
  assert.deepEqual(await none.open(), {}); none.keep("todos", {cur: "aaaaaaaa-1", todos: []}); await none.flush(); await none.clear();
});

test("which bridge a page shows: the page's own, a browser's paired profile, the app's profile (asked of its shell)", async () => {
  assert.equal(await bridgeKey({location: {protocol: "http:", host: "127.0.0.1:8788"}}), "this:127.0.0.1:8788");
  assert.equal(await bridgeKey({location: {protocol: "http:", host: "127.0.0.1:8788"}, nrLink: {bridge: {}, active: {id: "p7"}}}), "link:p7");
  const detail = {kind: "shell", active: "U2", profiles: [{id: "U1", kind: "direct", url: "http://mac:1", paired: false}, {id: "U2", kind: "relay", url: "", paired: true}]};
  const listeners = new Set();
  const app = answer => ({location: {protocol: "nr-board:"}, addEventListener: (_, f) => listeners.add(f), removeEventListener: (_, f) => listeners.delete(f),
    webkit: {messageHandlers: {nrBridge: {}, nrNative: {postMessage: m => { assert.deepEqual(m, {v: 1, op: "shell", action: "hello"}); if (answer) setTimeout(() => { for (const f of [...listeners]) f({detail}); }, 1); }}}}});
  assert.equal(await bridgeKey(app(true)), "app:U2|relay||1");
  assert.equal(await bridgeKey(app(false), 20), null, "an app that does not say: nothing is kept");
  assert.equal(listeners.size, 0);
  assert.deepEqual(shellKeys(detail, true), {prefix: "app:", keys: [appKeyOf(detail.profiles[0]), "app:U2|relay||1"], active: "app:U2|relay||1"});
  assert.deepEqual(shellKeys({...detail, profiles: [{id: "this"}, {id: "p7"}], active: "p7"}, false), {prefix: "link:", keys: ["link:p7"], active: "link:p7"});
  assert.equal(shellKeys({kind: "road"}, true), null);
});

// ---- a real bridge
function raw(port, p, headers) {
  return new Promise((resolve, reject) => {
    const r = httpx.request({host: "127.0.0.1", port, method: "GET", path: p, agent: false, headers: {host: "127.0.0.1:" + port, ...headers}}, res => {
      const bufs = []; res.on("data", d => bufs.push(d)); res.on("end", () => { const buf = Buffer.concat(bufs); resolve({status: res.statusCode, bytes: buf.length, text: buf.toString()}); });
    });
    r.on("error", reject); r.end();
  });
}
async function bridge(t, dir) {
  const p = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}});
  const base = "http://127.0.0.1:" + p.port;
  const key = (/name="board-key" content="([^"]*)"/.exec((await raw(p.port, "/board/", {})).text) || [])[1];
  const post = async (pth, body, keyed) => { const r = await fetch(base + pth, {method: "POST", headers: {"content-type": "application/json", ...(keyed ? {"x-board-key": key, "sec-fetch-site": "same-origin", origin: base} : {})}, body: JSON.stringify(body)}); assert.ok(r.ok, pth + " " + r.status + " " + await r.clone().text()); return r.json(); };
  return {...p, base, post, get: pth => raw(p.port, pth, {"x-board-key": key, "sec-fetch-site": "same-origin"})};
}
const PATHS = {agents: "/v1/agents", todos: "/v1/todos", thread: "/v1/board/thread", changes: "/v1/changes"};
// One open of the board: what it kept is read, each list is asked for with its cursor and folded in. Answers the
// bytes per list and what the board now shows.
async function openBoard(B, store, bridgeKeyText = "this:test") {
  const K = createKept({store, bridge: bridgeKeyText, setTimer: f => { setImmediate(f); return 1; }});
  const drawnAtOnce = await K.open(), bytes = {}, kinds = {}, shown = {};
  for (const [name, p] of Object.entries(PATHS)) {
    const r = await B.get(p + "?cur=" + K.cursor(name));
    assert.equal(r.status, 200, p + " " + r.text.slice(0, 200));
    const a = JSON.parse(r.text), f = K.fold(name, a);
    bytes[name] = r.bytes; kinds[name] = a.unchanged ? "unchanged" : a.delta ? "delta" : a.stale ? "stale" : "whole";
    if (f.kind === "whole") K.keep(name, f.full);
    shown[name] = K.get(name);
  }
  await new Promise(r => setImmediate(r)); await K.flush();
  return {drawnAtOnce, bytes, kinds, shown, total: Object.values(bytes).reduce((a, b) => a + b, 0)};
}
const seed = async (B, n) => {
  for (let i = 0; i < n; i++) await B.post("/v1/todos", {title: "Row " + i + " of the list", detail: "What this is about, in a few plain sentences that take some room. ".repeat(6), kind: i % 3 ? "for-claude" : "for-you"});
  for (let i = 0; i < Math.ceil(n / 4); i++) await B.post("/v1/agents", {id: "w" + i, event: "start", label: "Worker " + i + " does a job with a plain label", cwd: "/tmp/w" + i});
  for (let i = 0; i < Math.min(20, Math.ceil(n / 4)); i++) await B.post("/v1/terminal", {text: "Message " + i + ": " + "some words he typed into the chat box. ".repeat(4)}, true);
  await B.post("/v1/changes", {changes: Array.from({length: Math.ceil(n / 6)}, (_, i) => ({id: "repo!" + i, title: "Change " + i + " with a title", state: "open", url: "https://x.test/" + i, repo: "repo", ref: "!" + i}))});
};

test("a real bridge: the first open loads everything; a reopen draws what was kept at once and gets only the rows that changed; ?since answers as before", async t => {
  const B = await bridge(t, tempDir(t, "rh-kept-")), store = memoryStore();
  await seed(B, 24);
  const first = await openBoard(B, store);
  assert.deepEqual(first.drawnAtOnce, {});
  assert.deepEqual(first.kinds, {agents: "whole", todos: "whole", thread: "whole", changes: "whole"});
  // closed, then opened again with nothing new: everything is on screen before any request, and every answer is "unchanged"
  const again = await openBoard(B, store);
  assert.deepEqual(Object.keys(again.drawnAtOnce).sort(), ["agents", "changes", "thread", "todos"]);
  assert.deepEqual(again.drawnAtOnce.todos.todos.map(r => r.id), first.shown.todos.todos.map(r => r.id));
  assert.equal(again.drawnAtOnce.thread.rows.filter(r => r.kind === "msg").length, 6);
  assert.deepEqual(again.kinds, {agents: "unchanged", todos: "unchanged", thread: "unchanged", changes: "unchanged"});
  // while it is closed: one new to-do, one ticked, one message, one worker's step
  const added = await B.post("/v1/todos", {title: "A new row", detail: "x", kind: "for-you"});
  await B.post("/v1/todos/" + first.shown.todos.todos[3].id + "/action", {action: "done"}, true);
  await B.post("/v1/terminal", {text: "one more message"}, true);
  await B.post("/v1/agents", {id: "w1", event: "done", state: "done", result: "finished the job"});
  const re = await openBoard(B, store);
  assert.deepEqual(re.kinds, {agents: "delta", todos: "delta", thread: "delta", changes: "unchanged"});
  // what the board now shows is exactly what a board with nothing kept is served
  for (const [name, p] of Object.entries(PATHS)) {
    const fresh = JSON.parse((await B.get(p + "?cur=")).text);
    assert.deepEqual(whole(re.shown[name]), whole(fresh), name + ": kept + delta = the whole list");
    assert.equal(re.shown[name].cur, fresh.cur);
  }
  assert.ok(re.shown.todos.todos.some(r => r.id === added.todo.id));
  assert.ok(re.shown.thread.rows.some(r => r.kind === "msg" && r.text === "one more message"));
  assert.ok(re.total < first.total / 4, `a reopen after a small change is small: ${re.total} of ${first.total} bytes`);
  // the thread's unchanged answer still names the build (the reload bar) and its rev
  const same = JSON.parse((await B.get("/v1/board/thread?cur=" + re.shown.thread.cur)).text);
  assert.deepEqual(Object.keys(same).sort(), ["build", "cur", "rev", "unchanged"]);
  // an older board (no cur) is answered as before
  const old = JSON.parse((await B.get("/v1/todos")).text);
  assert.equal(old.cur, undefined); assert.equal(old.todos.length, 25);
  const oldSame = JSON.parse((await B.get("/v1/todos?since=" + old.last)).text);
  assert.deepEqual([oldSame.unchanged, oldSame.last, oldSame.cur], [true, old.last, undefined]);
  assert.equal(JSON.parse((await B.get("/v1/agents?since=0")).text).cur, undefined);
  assert.equal(JSON.parse((await B.get("/v1/board/thread?since=" + same.rev)).text).unchanged, true);
});

test("a real bridge: a cursor from another bridge gets everything (stale); one bridge's rows are never drawn for another", async t => {
  const A = await bridge(t, tempDir(t, "rh-kept-a-")), Z = await bridge(t, tempDir(t, "rh-kept-z-")), store = memoryStore();
  await seed(A, 6); await seed(Z, 3);
  const a = await openBoard(A, store, "this:a");
  // the other bridge, its own key: nothing of A's is drawn
  const z = await openBoard(Z, store, "link:z");
  assert.deepEqual(z.drawnAtOnce, {});
  assert.equal(z.shown.todos.todos.length, 3);
  assert.equal((await openBoard(A, store, "this:a")).drawnAtOnce.todos.todos.length, 6);
  // A's cursors sent to Z (a profile paired again with another Mac under the same key): everything, marked stale, and
  // the board holds Z's rows only
  const mixed = await openBoard(Z, store, "this:a");
  assert.equal(mixed.drawnAtOnce.todos.cur, a.shown.todos.cur);
  assert.deepEqual(mixed.kinds, {agents: "stale", todos: "stale", thread: "stale", changes: "stale"});
  assert.deepEqual(whole(mixed.shown.todos), whole(z.shown.todos));
  assert.deepEqual(mixed.shown.thread.rows, z.shown.thread.rows);
});

test("a real bridge restarted: the cursors still answer (the log is saved when it stops), and with the file gone they are stale", async t => {
  const dir = tempDir(t, "rh-kept-r-"), store = memoryStore(), file = path.join(dir, "jobs", "state", "board-deltas.json");
  let B = await bridge(t, dir);
  await seed(B, 8);
  const first = await openBoard(B, store);
  B.child.ref(); B.child.kill("SIGTERM"); await new Promise(r => B.child.once("exit", r));
  assert.ok(existsSync(file), "saved on the way out");
  assert.ok(!readFileSync(file, "utf8").includes("Row 1 of the list"), "no row text in the file");
  B = await bridge(t, dir);
  await B.post("/v1/todos", {title: "Added after the restart", detail: "x", kind: "for-you"});
  const re = await openBoard(B, store);
  assert.equal(re.kinds.todos, "delta"); assert.equal(re.kinds.thread, "unchanged");
  assert.equal(re.shown.todos.todos.length, 9);
  assert.ok(re.bytes.todos < first.bytes.todos / 3);
});

test("measured: a first open against a reopen after one small change (a big list)", async t => {
  const B = await bridge(t, tempDir(t, "rh-kept-m-")), store = memoryStore();
  await seed(B, 120);
  const first = await openBoard(B, store);
  await B.post("/v1/todos", {title: "One new row", detail: "x", kind: "for-you"});
  await B.post("/v1/terminal", {text: "one more message"}, true);
  const re = await openBoard(B, store);
  const line = o => Object.entries(o.bytes).map(([k, v]) => k + " " + v).join(", ") + " = " + o.total + " bytes";
  t.diagnostic("first open: " + line(first));
  t.diagnostic("reopen after one new to-do and one message: " + line(re));
  assert.ok(first.total > 100 * 1024, "the seed is a big list: " + first.total);
  assert.ok(re.total < 8 * 1024, "a few KB, not hundreds: " + re.total);
});
