// tests/termboard.test.mjs — the terminal board (bridge/termboard.mjs; web board plan batch 3, step 16): read-only GETs
// as a program on this Mac (no key, no browser headers), under --web none and with --token, --once for scripts, the
// live redraw. A throwaway bridge per test (its own port and state dir, --no-claude), seeded by board/tools/seed.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {boardLines, fit, fetchBoard, ROUTES} from "../bridge/termboard.mjs";
import {seed} from "../board/tools/seed.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const TB = new URL("../bridge/termboard.mjs", import.meta.url).pathname;
const FIX = n => JSON.parse(readFileSync(new URL(`../board/test/fixtures/${n}.json`, import.meta.url), "utf8"));
const plain = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

async function bridge(t, args) {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-termboard-"));
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", ...(args || [])],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TOKEN: ""}, stdio: ["ignore", "pipe", "pipe"]});
  t.after(() => { child.kill("SIGKILL"); rmSync(dir, {recursive: true, force: true, maxRetries: 10}); });
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  return {port, dir, out: () => out};
}
// run a CLI to its end: {code, out, err}
function cli(args, env, ms = 15000) {
  return new Promise(resolve => {
    const c = spawn(process.execPath, args, {env: {...process.env, BRIDGE_TOKEN: "", ...(env || {})}, stdio: ["ignore", "pipe", "pipe"]});
    let out = "", err = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
    const k = setTimeout(() => c.kill("SIGKILL"), ms);
    c.on("exit", code => { clearTimeout(k); resolve({code, out, err}); });
  });
}
function get(port, p, headers) {
  return new Promise((resolve, reject) => {
    http.get({host: "127.0.0.1", port, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {})}}, res => { let text = ""; res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text})); }).on("error", reject);
  });
}
const stateFile = (b, n) => { try { return readFileSync(path.join(b.dir, "jobs", "state", n), "utf8"); } catch { return ""; } };

test("boardLines (pure, the board's own fixtures): status line, question count, agents by group, ready to-dos by kind with blocked counts, MRs that need a look first", () => {
  const d = {status: {...FIX("status"), cards: [{id: "q1"}, {id: "q2"}], asks: [{id: "p1"}]}, agents: FIX("agents"), todos: FIX("todos"), changes: FIX("changes")};
  const lines = boardLines(d, {where: "127.0.0.1:8787", now: 1796802005000, at: 1796802005000});
  const text = lines.join("\n");
  assert.match(lines[0], /^ROUNDHOUSE board · 127\.0\.0\.1:8787 · Claude offline$/, "no status line (it is gone)");
  assert.match(lines[1], /^2 questions for you · 1 card waiting in the app · checked \d\d:\d\d:\d\d$/);
  assert.match(text, /AGENTS {2}2 live · 2 finished/);
  assert.match(text, /Working\n {4}● Piano store build \(opus\) {2}Working · signing the build/);
  assert.match(text, /Not started \/ paused\n {4}○ Tuner icons \(sonnet\) {2}Not started: waiting its turn/);
  assert.match(text, /last finished: /);
  assert.ok(!/\{when\}|\{last/.test(text), "time tokens are filled");
  assert.match(text, /TO DO {2}\d+ ready · \d+ blocked/);
  assert.match(text, /For you: 4 ready · 1 blocked\n {4}#12 Submit it for review tonight\? Options: tonight \| tomorrow morning \(recommended\)\n {4}#11 Which icon for the Piano store listing\?\n(.*\n)*? {4}#1 Create the Piano app record in App Store Connect · unblocks #2/); // #12 the seed's note question (question-expiry), #11 its question card; #9 the seed's bare row (#1999)
  assert.match(text, /Blocked:\n(.*\n)* {4}#4 Test the Piano build on your iPad · waits on #3/);
  assert.match(text, /MRS {2}6 open \(4 yours, 1 to review, 1 watched\) · 2 need a look\n {2}! !41 Rate limiter · pipeline running · comments 2\/5 · approvals 1\/2 \(comments\)\n {2}! !42 .*\n {4}!43 Rate limiter: docs · pipeline passed\n {4}!3 Kept despite the filters\n/); // !43: the MR graph's third row (#2026); !3: the seed's pinned, filtered row (#1998)
  assert.match(text, /\n {2}Review\n {6}#7 Parse dates in the user's zone · pipeline passed\n {2}Watching\n {6}#5 Bump the runner image/);
  assert.ok(!/\x1b/.test(text), "no colour unless asked");
  assert.match(boardLines(d, {color: true}).join("\n"), /\x1b\[1;36mAGENTS\x1b\[0m/);
});

test("boardLines: an empty bridge says so in each section; a review / watch row goes under its own header; fit cuts to the width and height", () => {
  const text = boardLines({status: {aiState: "live"}, agents: {agents: [], finished: 0}, todos: {todos: []}, changes: {changes: [{id: "a!1", ref: "!1", title: "Theirs", state: "open", role: "review", look: []}]}}).join("\n");
  assert.match(text, /Claude live/); assert.match(text, /no questions/); assert.match(text, /no agents running/); assert.match(text, /nothing to do/);
  assert.match(text, /MRS {2}1 open \(1 to review\) · 0 need a look\n {2}Review\n {6}!1 Theirs/);
  const f = fit(["x".repeat(300), "\x1b[2m" + "y".repeat(300) + "\x1b[0m", "a", "b", "c"], 40, 4);
  assert.equal(f.length, 4); assert.equal(plain(f[0]).length, 40); assert.equal(plain(f[1]).length, 40); assert.match(plain(f[3]), /2 more lines/);
});

test("--once under --web none (the work lock): one plain snapshot from a seeded bridge, exit 0, both entries (the shim's --board and termboard.mjs); no key, nothing written, nothing marked live", async t => {
  const b = await bridge(t, ["--web", "none"]);
  seed(b.port);
  const before = {terminal: stateFile(b, "terminal.json"), inbox: stateFile(b, "inbox.json"), todos: stateFile(b, "todos.json"), status: JSON.parse((await get(b.port, "/v1/status")).text)};
  const logAt = b.out().length;
  const r1 = await cli([RUN, "--board", "--once", "--port", String(b.port)]);
  assert.equal(r1.code, 0, r1.err + r1.out);
  const r2 = await cli([TB, "--once", "--port", String(b.port)]);
  assert.equal(r2.code, 0, r2.err);
  for (const r of [r1, r2]) {
    assert.ok(!/\x1b/.test(r.out), "plain text for scripts");
    assert.match(r.out, new RegExp(`^ROUNDHOUSE board · 127\\.0\\.0\\.1:${b.port} · Claude offline`));
    assert.match(r.out, /1 question for you/);
    assert.match(r.out, /● Piano store build \(opus\)/);
    assert.match(r.out, /#1 Create the Piano app record in App Store Connect · unblocks #2/);
    assert.match(r.out, /#4 Test the Piano build on your iPad · waits on #3/);
    assert.match(r.out, /! !41 Rate limiter/);
  }
  assert.equal(r1.out.split("\n").slice(2).join("\n").replace(/checked \S+/, ""), r2.out.split("\n").slice(2).join("\n").replace(/checked \S+/, ""), "both entries draw the same board");
  const after = {terminal: stateFile(b, "terminal.json"), inbox: stateFile(b, "inbox.json"), todos: stateFile(b, "todos.json"), status: JSON.parse((await get(b.port, "/v1/status")).text)};
  assert.equal(after.terminal, before.terminal, "no terminal row, no delivery mark");
  assert.equal(after.inbox, before.inbox, "no note, no read mark");
  assert.equal(after.todos, before.todos);
  for (const k of ["terminalLive", "deskLive", "aiLive", "aiState", "aiSeenAt"]) assert.deepEqual(after.status[k], before.status[k], k);
  const log = b.out().slice(logAt);
  assert.ok(!/refused|403|401/.test(log), "the lock refused nothing: " + log);
});

test("the lock is as before: unkeyed GETs with no browser headers are 200 under --web none; with a browser's headers they are still 403; the board key is not needed or sent", async t => {
  const b = await bridge(t, ["--web", "none"]);
  for (const p of ROUTES) {
    assert.equal((await get(b.port, p)).status, 200, p + " from a program on this Mac");
    assert.equal((await get(b.port, p, {"sec-fetch-site": "cross-site"})).status, 403, p + " from a web page");
    assert.equal((await get(b.port, p, {origin: "http://evil.example"})).status, 403, p + " with an Origin");
    assert.equal((await get(b.port, p, {"sec-fetch-site": "same-origin"})).status, 403, p + " same-origin without the key: still the lock");
  }
  // what the terminal board actually sends: GETs only, none of the browser's headers, no key
  const seen = [];
  const srv = http.createServer((req, res) => { seen.push({method: req.method, url: req.url, h: req.headers}); res.setHeader("content-type", "application/json"); res.end(req.url === "/v1/agents" ? '{"agents":[]}' : req.url === "/v1/todos" ? '{"todos":[]}' : req.url === "/v1/changes" ? '{"changes":[]}' : "{}"); });
  await new Promise(r => srv.listen(0, "127.0.0.1", r)); t.after(() => srv.close());
  const r = await cli([TB, "--once", "--port", String(srv.address().port)]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(seen.map(x => x.method + " " + x.url).sort(), ROUTES.map(p => "GET " + p).sort());
  for (const x of seen) for (const h of ["x-board-key", "origin", "sec-fetch-site", "referer", "authorization", "x-nr-device", "x-nr-app"]) assert.equal(x.h[h], undefined, x.url + " " + h);
});

test("--token: without the bearer --once exits 1 and says to set BRIDGE_TOKEN; BRIDGE_TOKEN from the env (or --token) reads the board", async t => {
  const b = await bridge(t, ["--web", "none", "--token", "s3cret-tok"]);
  const no = await cli([TB, "--once", "--port", String(b.port)]);
  assert.equal(no.code, 1); assert.match(no.err, /wants its token: set BRIDGE_TOKEN/); assert.equal(no.out, "");
  const wrong = await cli([TB, "--once", "--port", String(b.port)], {BRIDGE_TOKEN: "nope"});
  assert.equal(wrong.code, 1);
  const env = await cli([TB, "--once", "--port", String(b.port)], {BRIDGE_TOKEN: "s3cret-tok"});
  assert.equal(env.code, 0, env.err); assert.match(env.out, /^ROUNDHOUSE board/);
  const shim = await cli([RUN, "--board", "--once", "--port", String(b.port)], {BRIDGE_TOKEN: "s3cret-tok"});
  assert.equal(shim.code, 0, shim.err + shim.out);
  const flag = await cli([TB, "--once", "--port", String(b.port), "--token", "s3cret-tok"]);
  assert.equal(flag.code, 0, flag.err);
});

test("--once with no bridge on the port: exit 1 with a plain reason", async () => {
  const r = await cli([TB, "--once", "--port", "9"]);
  assert.equal(r.code, 1); assert.match(r.err, /not answering/);
});

test("live: redraws in place every 3 s (cursor home, each line cleared), picks up a new to-do, and leaves the screen as it was on SIGTERM", async t => {
  const b = await bridge(t, ["--web", "none"]);
  const c = spawn(process.execPath, [TB, "--port", String(b.port)], {env: {...process.env, BRIDGE_TOKEN: ""}, stdio: ["ignore", "pipe", "pipe"]});
  t.after(() => c.kill("SIGKILL"));
  let out = ""; c.stdout.on("data", d => { out += d; });
  for (let i = 0; i < 50 && !/nothing to do/.test(out); i++) await sleep(100);
  assert.match(out, /^\x1b\[\?1049h\x1b\[\?25l/, "the alternate screen, cursor hidden");
  assert.match(out, /nothing to do/);
  await cli([RUN, "--todo-add", "Plug in the iPad", "--detail", "why + steps", "--port", String(b.port)]);
  for (let i = 0; i < 50 && !/Plug in the iPad/.test(out); i++) await sleep(100);
  assert.match(out, /#1 Plug in the iPad/, "the next redraw has the new row");
  assert.ok(out.split("\x1b[H").length - 1 >= 2, "at least two frames, each from the top");
  assert.match(out, /\x1b\[K\n/, "each line clears the rest of the old one");
  const code = await new Promise(r => { c.on("exit", r); c.kill("SIGTERM"); });
  assert.equal(code, 0);
  assert.match(out, /\x1b\[\?25h\x1b\[\?1049l$/, "cursor back, the old screen back");
});
