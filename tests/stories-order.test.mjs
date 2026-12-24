// tests/stories-order.test.mjs — story #399: his drag on the Plan's Up next (POST /v1/stories/order). The move goes into
// the stored snapshot at once, so the boards and the coordinator's next pick (GET /v1/queue-ready, the Stop hook's
// "ready stories" line) follow it; it waits in stories-talk.json until the Stories watcher has written it to the order
// issue (stories.mjs rankStory, the same write as `stories.mjs rank`), and every sync before that gets it again.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {storiesSync, storiesView, storiesTalkLoad, storiesMoveParse, storiesMoveAdd, storiesMoves, storiesMovesApply, storiesMoved, STORY_MOVE_KEEP_MS} from "../bridge/stories-store.mjs";
import {BOARD_ROUTES, APP_BOARD_ROUTES, APP_BOARD_MAC_ONLY, boardRouteOk, appBoardRouteOk} from "../bridge/board.mjs";
import {allows} from "../bridge/actor.mjs";
import {queueReadyStories} from "../bridge/queue.mjs";
import {makeGh} from "../tools/stories.mjs";
import {FAKE, issue} from "./helpers/fake-gh-stories.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {pairedApp} from "./helpers/app-key.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const st = (ref, o = {}) => ({ref, title: "Story " + ref, url: "https://github.com/" + ref.replace("#", "/issues/"), open: true, trusted: true, rank: null, createdAt: "2026-12-01T00:00:00Z", why: "Because.", criteria: [{id: "AC1", text: "It works", done: false}], blockedBy: [], blocks: [], prs: [], ...o});
const post = stories => ({repos: [{repo: "o/a"}], order: {ref: "o/a#1", url: "https://github.com/o/a/issues/1"}, stories, errors: []});
const fresh = () => ({last: 0, repos: [], stories: [], errors: []});
const talk0 = () => ({since: 0, seen: [], replies: [], moves: [], moveNext: 1});
const refs = box => storiesView(box, null).stories.filter(s => s.open).map(s => s.ref);
const NOW = Date.parse("2026-12-21T12:00:00Z");

test("a move: {ref, top} or {ref, before | after: ref}, one place only, never next to itself", () => {
  assert.deepEqual(storiesMoveParse({ref: "o/a#4", top: true}), {ref: "o/a#4", place: {top: true}});
  assert.deepEqual(storiesMoveParse({ref: "o/a#4", before: "o/a#2"}), {ref: "o/a#4", place: {before: "o/a#2"}});
  assert.deepEqual(storiesMoveParse({ref: " o/a#4 ", after: "o/a#2"}), {ref: "o/a#4", place: {after: "o/a#2"}});
  for (const bad of [null, [], {}, {ref: "nope", top: true}, {ref: "o/a#4"}, {ref: "o/a#4", top: true, after: "o/a#2"}, {ref: "o/a#4", top: "yes"}, {ref: "o/a#4", before: "x"}, {ref: "o/a#4", after: "o/a#4"}])
    assert.throws(() => storiesMoveParse(bad), e => e.code === 400, JSON.stringify(bad));
});

test("a move goes into the snapshot at once (ranks renumbered), and the queue's ready stories follow it", () => {
  const box = fresh(), talk = talk0();
  storiesSync(box, post([st("o/a#2", {rank: 1}), st("o/a#3", {rank: 2}), st("o/a#4", {rank: 3}), st("o/a#5"), st("o/a#9", {open: false, reason: "completed", closedAt: "2026-12-10T00:00:00Z"})]), NOW);
  const last = box.last;
  const m = storiesMoveAdd(box, talk, storiesMoveParse({ref: "o/a#4", top: true}), NOW);
  assert.deepEqual(m, {id: 1, ref: "o/a#4", place: {top: true}, at: NOW});
  assert.deepEqual(refs(box), ["o/a#4", "o/a#2", "o/a#3", "o/a#5"]);
  assert.deepEqual(box.stories.filter(s => s.open).map(s => s.rank), [1, 2, 3, null]);
  assert.ok(box.last > last, "the boards' ?since sees the change");
  assert.deepEqual(queueReadyStories(storiesView(box, null).stories).map(s => s.ref), ["o/a#4", "o/a#2", "o/a#3", "o/a#5"], "the coordinator's next pick is the new top");
  // an unranked story moved after a ranked one is ranked there
  storiesMoveAdd(box, talk, storiesMoveParse({ref: "o/a#5", after: "o/a#4"}), NOW);
  assert.deepEqual(refs(box), ["o/a#4", "o/a#5", "o/a#2", "o/a#3"]);
  storiesMoveAdd(box, talk, storiesMoveParse({ref: "o/a#4", before: "o/a#3"}), NOW);
  assert.deepEqual(refs(box), ["o/a#5", "o/a#2", "o/a#4", "o/a#3"]);
  assert.deepEqual(storiesMoves(talk, NOW), [{id: 2, ref: "o/a#5", after: "o/a#4"}, {id: 3, ref: "o/a#4", before: "o/a#3"}], "a later move of a story replaces its earlier one");
  // refused: a closed story or none (404), an anchor that is not ranked (409), no list yet (404)
  assert.throws(() => storiesMoveAdd(box, talk, {ref: "o/a#9", place: {top: true}}, NOW), e => e.code === 404);
  assert.throws(() => storiesMoveAdd(box, talk, {ref: "o/a#77", place: {top: true}}, NOW), e => e.code === 404);
  storiesSync(box, post([st("o/a#2", {rank: 1}), st("o/a#3"), st("o/a#4")]), NOW);
  assert.throws(() => storiesMoveAdd(box, talk0(), {ref: "o/a#4", place: {before: "o/a#3"}}, NOW), e => e.code === 409);
  assert.throws(() => storiesMoveAdd(null, talk0(), {ref: "o/a#4", place: {top: true}}, NOW), e => e.code === 404);
});

test("until the watcher says it wrote them, each sync gets his moves again; then the issue's order is the truth; a day-old one is dropped", () => {
  const box = fresh(), talk = talk0();
  const snap = post([st("o/a#2", {rank: 1}), st("o/a#3", {rank: 2}), st("o/a#4", {rank: 3})]);
  storiesSync(box, snap, NOW, talk);
  storiesMoveAdd(box, talk, {ref: "o/a#4", place: {top: true}}, NOW);
  assert.equal(storiesSync(box, snap, NOW + 1000, talk), false, "the old order read again: no change, the move stays");
  assert.deepEqual(refs(box), ["o/a#4", "o/a#2", "o/a#3"]);
  assert.equal(storiesMoved(talk, [1]), 1);
  assert.deepEqual(storiesMoves(talk, NOW), []);
  storiesSync(box, post([st("o/a#4", {rank: 1}), st("o/a#2", {rank: 2}), st("o/a#3", {rank: 3})]), NOW + 2000, talk);
  assert.deepEqual(refs(box), ["o/a#4", "o/a#2", "o/a#3"], "the written order, as the issue has it");
  storiesMoveAdd(box, talk, {ref: "o/a#3", place: {top: true}}, NOW);
  assert.equal(storiesMovesApply(box, talk, NOW + STORY_MOVE_KEEP_MS + 1), 0, "a day later it is given up");
  assert.deepEqual(storiesMoves(talk, NOW + STORY_MOVE_KEEP_MS + 1), []);
});

test("the route is on the Mac's keyed board and the app's board (to-do #2494), his tap only", () => {
  assert.ok(BOARD_ROUTES.has("POST /v1/stories/order") && boardRouteOk("POST", "/v1/stories/order"));
  assert.ok(APP_BOARD_ROUTES.has("POST /v1/stories/order") && appBoardRouteOk("POST", "/v1/stories/order"));
  assert.ok(!APP_BOARD_MAC_ONLY["/v1/stories/order"]);
  for (const [m, p] of [["GET", "/v1/stories/order"], ["POST", "/v1/stories/order/"], ["POST", "/v1/stories/orders"]]) assert.ok(!boardRouteOk(m, p) && !appBoardRouteOk(m, p), m + " " + p);
  assert.deepEqual(["person", "claude", "unknown"].map(a => allows("story-order", a)), [true, false, false]);
});

// ---------------------------------------------------------------- a real bridge, its watcher on a fake forge
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const POLL = new URL("../tools/stories-poll.mjs", import.meta.url).pathname;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = http.request({host: "127.0.0.1", port, method, path: p, agent: false, headers: {host: "127.0.0.1:" + port, ...(data != null ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {}), ...(headers || {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
function forge(t, state) {
  const dir = tempDir(t, "rh-stories-order-"), file = path.join(dir, "forge.json");
  fs.writeFileSync(file, JSON.stringify(state));
  const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
  const command = `"${process.execPath}" "${FAKE}" "${file}"`;
  return {command, gh: makeGh(command), state: read, issue: (repo, n) => read().issues.find(i => i.repo === repo && i.number === n)};
}
async function bridge(t, f) {
  const dir = tempDir(t, "rh-stories-order-bridge-"), tools = path.join(dir, "tools"), port = testPort();
  fs.mkdirSync(tools, {recursive: true});
  const bridgeCmd = `"${process.execPath}" "${RUN}" --port ${port}`;
  fs.writeFileSync(path.join(tools, "stories-poll.mjs"), `import {spawnSync} from "node:child_process";\nconst r = spawnSync(process.execPath, [${JSON.stringify(POLL)}, ...process.argv.slice(2), "--gh", ${JSON.stringify(f.command)}, "--bridge", ${JSON.stringify(bridgeCmd)}], {stdio: "inherit", env: {...process.env, NR_TEST_PROFILE: "{}", BRIDGE_TOKEN: ""}});\nprocess.exit(r.status == null ? 1 : r.status);\n`);
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_TOKEN: "", BRIDGE_WATCHERS_TOOLS: tools + "/", BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh")}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const until = async (what, fn, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail("timed out waiting for " + what + "\n" + out); await sleep(100); } };
  const passes = async () => (await raw(port, "GET", "/v1/watchers/stories")).json.passes || [];
  const runPass = async () => { const asked = Date.now(); const r = await raw(port, "POST", "/v1/watchers/stories/run", {}, {}); assert.equal(r.status, 200, r.text); await until("a pass started after the ask", async () => (await passes()).some(p => p.startedAt >= asked)); };
  return {port, state: path.join(dir, "jobs", "state"), out: () => out, until, runPass};
}

test("bridge: his drag reorders the plan and the Stop hook's ready stories at once; the watcher writes it to the order issue", async t => {
  const f = forge(t, {repos: {"o/a": {private: true, labels: ["story", "story-order"]}}, log: [], issues: [
    issue("o/a", 1, {title: "Story order", labels: ["story-order"], body: "1. o/a#2\n1. o/a#3\n1. o/a#4\n"}), issue("o/a", 2, {title: "Two"}), issue("o/a", 3, {title: "Three"}), issue("o/a", 4, {title: "Four"})]});
  const B = await bridge(t, f);
  assert.equal((await raw(B.port, "POST", "/v1/watchers/stories", {}, {on: true, repos: ["o/a"], order: "o/a"})).status, 200);
  await B.until("the first snapshot", async () => (await raw(B.port, "GET", "/v1/stories")).json.stories?.length === 3);
  const picks = async () => { const q = await raw(B.port, "GET", "/v1/queue-ready", {"content-type": "application/json"}); assert.equal(q.status, 200, q.text); return q.json; };
  assert.deepEqual((await picks()).stories.map(s => s.ref), ["o/a#2", "o/a#3", "o/a#4"]);
  // Claude's side (a local program with no key) may not drag: it ranks with stories.mjs rank
  const cli = await raw(B.port, "POST", "/v1/stories/order", {}, {ref: "o/a#4", top: true});
  assert.deepEqual([cli.status, cli.json.error.code], [403, "person-proof"]);
  // to-do #2494: the app's board: unpaired or with a forged key refused, nothing moved; a paired phone's move goes through
  const app = {"x-nr-board": "app", "x-nr-app": "chat", "x-nr-device": "iphone-1"}, paired = {...app, ...pairedApp(B.state, {device: "iphone-1"})};
  for (const h of [app, {...paired, "x-nr-app-key": "x".repeat(43)}, {...paired, "x-nr-device": "ipad-2"}]) {
    const no = await raw(B.port, "POST", "/v1/stories/order", h, {ref: "o/a#4", top: true});
    assert.deepEqual([no.status, no.json.error.code], [403, "person-proof"]);
  }
  assert.deepEqual((await picks()).stories.map(s => s.ref), ["o/a#2", "o/a#3", "o/a#4"], "a refusal moves nothing");
  const phone = await raw(B.port, "POST", "/v1/stories/order", paired, {ref: "o/a#4", before: "o/a#3"});
  assert.equal(phone.status, 200, phone.text);
  assert.deepEqual((await picks()).stories.map(s => s.ref), ["o/a#2", "o/a#4", "o/a#3"], "the paired phone's move is the new order");
  const key = (/name="board-key" content="([^"]*)"/.exec((await raw(B.port, "GET", "/board/")).text) || [])[1];
  const keyed = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  assert.equal((await raw(B.port, "POST", "/v1/stories/order", keyed, {ref: "o/a#4", before: "o/a#99"})).status, 409, "an anchor not in the order");
  const r = await raw(B.port, "POST", "/v1/stories/order", keyed, {ref: "o/a#4", top: true});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.stories.map(s => [s.ref, s.rank]), [["o/a#4", 1], ["o/a#2", 2], ["o/a#3", 3]], "the answer is the list in the new order");
  assert.equal(r.json.next, "o/a#4");
  // to-do #2480: the Plan tab draws Up next from `work` (the work order): it follows the move in the answer, and on a reload
  const workNext = j => (j.work?.next || []).filter(x => x.kind === "story").map(x => x.ref);
  assert.deepEqual(workNext(r.json), ["o/a#4", "o/a#2", "o/a#3"], "the answer's Up next is in the new order");
  assert.deepEqual(workNext((await raw(B.port, "GET", "/v1/stories")).json), ["o/a#4", "o/a#2", "o/a#3"], "a reload reads the new order");
  // the coordinator's next pick follows the saved order (GET /v1/queue-ready: the Stop hook's "ready stories")
  const q = await picks();
  assert.deepEqual(q.stories.map(s => s.ref), ["o/a#4", "o/a#2", "o/a#3"]);
  assert.match(q.text, /ready stories: o\/a#4 Four; o\/a#2 Two; o\/a#3 Three/);
  assert.equal(f.issue("o/a", 1).body, "1. o/a#2\n1. o/a#3\n1. o/a#4\n", "the bridge never writes the issue itself");
  // the watcher's pass writes it to the order issue, then tells the bridge; the order stays
  await B.runPass();
  await B.until("the move written", async () => /^1\. o\/a#4\n1\. o\/a#2\n1\. o\/a#3/.test(f.issue("o/a", 1).body));
  await B.until("the bridge told", async () => storiesTalkLoad(path.join(B.state, "stories-talk.json")).moves.length === 0);
  await B.runPass();
  assert.deepEqual((await raw(B.port, "GET", "/v1/stories")).json.stories.map(s => s.ref), ["o/a#4", "o/a#2", "o/a#3"]);
  assert.deepEqual((await picks()).stories.map(s => s.ref), ["o/a#4", "o/a#2", "o/a#3"]);
  assert.deepEqual(workNext((await raw(B.port, "GET", "/v1/stories")).json), ["o/a#4", "o/a#2", "o/a#3"], "Up next after the watcher wrote it");
});
