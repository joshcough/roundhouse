// tests/board-pictures.test.mjs: every picture of the chat (story #592, bridge/pictures.mjs, GET /v1/board/pictures): his
// and the AI's, newest first, from the live files and the archive, paged; a file that is gone is said; the small picture
// (?thumb=2); the board's own page only. Every word and picture here is made up.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {PICTURES_TEXT_MAX, pictureRows, picturesPage, shotNames, shotWordsOf} from "../bridge/pictures.mjs";
import {APP_BOARD_ROUTES, BOARD_ROUTES, appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {createArchive} from "../bridge/history.mjs";
import {pngOf} from "../board/tools/seed.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import * as httpx from "./helpers/http-request.mjs";
import http from "node:http";
import {tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const shot = n => `2026-01-0${n}T10-00-00-000Z.png`;
const line = n => `\n(screenshot: /state/shots/${shot(n)})`;

test("pictures: a message's own pictures by name, once each; its words without the picture, file and place lines", () => {
  assert.deepEqual(shotNames("two" + line(1) + line(2) + line(1)), [shot(1), shot(2)]);
  assert.deepEqual(shotNames("words", "/state/shots/" + shot(3)), [shot(3)], "an older app's shot beside the words");
  assert.deepEqual(shotNames("odd\n(screenshot: /etc/passwd)\n(screenshot: /x/../a.png)"), [], "only names the bridge makes");
  assert.equal(shotWordsOf("(screenshot only)" + line(1)), "");
  assert.equal(shotWordsOf("**look** here\n(shot from: Work, Now; 390 by 844)" + line(1) + "\n(file: /state/files/a.txt, a.txt, 2 KB)"), "look here");
});

test("pictures: both sides, newest first, archive too, one app's; hand-offs, unsent rows and routine notes are out", t => {
  const dir = tempDir(t, "nr-pictures-");
  fs.writeFileSync(path.join(dir, "terminal-2026-01.jsonl"), JSON.stringify({id: 1, t: 100, app: "chat", acked: 1, text: "old one" + line(1)}) + "\n");
  fs.writeFileSync(path.join(dir, "inbox-2026-01.jsonl"), JSON.stringify({id: 1, t: 200, app: "chat", text: "a chart", images: [{id: "img_aaaaaa", w: 9, h: 5}, {id: "img_bbbbbb", w: 0, h: 0}]}) + "\n");
  const term = {msgs: [{id: 2, t: 300, app: "chat", acked: 1, device: "phone", text: "[Chat] new one" + line(2)}, {id: 3, t: 310, app: "chat", acked: 1, fwd: "chat", text: line(3)}, {id: 4, t: 320, app: "chat", text: "x" + line(3)}, {id: 5, t: 330, app: "chat", acked: 1, text: "no picture"}, {id: 6, t: 340, app: "guitar", acked: 1, text: "x" + line(3)}]};
  const inbox = {notes: [{id: 2, t: 400, app: "chat", routine: true, text: "x", images: [{id: "img_cccccc"}]}, {id: 3, t: 410, app: "chat", text: "none"}]};
  const rows = pictureRows(createArchive(dir), term, inbox, "chat");
  assert.deepEqual(rows.map(r => [r.kind, r.id, r.from, r.text, r.ids.map(i => i.id)]), [
    ["msg", 2, "you", "new one", [shot(2)]], ["note", 1, "terminal", "a chart", ["img_aaaaaa", "img_bbbbbb"]], ["msg", 1, "you", "old one", [shot(1)]]]);
  const p = picturesPage(rows, {look: id => id === shot(2) ? null : {w: 4, h: 3}});
  assert.deepEqual(p.totals, {mine: 2, theirs: 2}); assert.equal(p.more, false);
  assert.deepEqual(p.messages.map(m => m.pictures), [[{id: shot(2), w: 0, h: 0, gone: true}], [{id: "img_aaaaaa", w: 9, h: 5}, {id: "img_bbbbbb", w: 4, h: 3}], [{id: shot(1), w: 4, h: 3}]]);
  assert.ok(!JSON.stringify(p).includes("/state/"), "no path of the Mac is served");
});

test("pictures: pages meet with nothing lost or doubled, also where two messages share a millisecond; long words end a page", () => {
  const rows = [9, 8, 7, 7, 7, 6, 5].map((t, i) => ({kind: "note", id: 20 - i, t, from: "terminal", text: "w", ids: [{id: "img_" + "abcdefg"[i].repeat(6)}]}));
  const got = []; let before = 0, more = true, pages = 0;
  while (more) { const p = picturesPage(rows, {before, limit: 3}); got.push(...p.messages.map(m => m.id)); more = p.more; before = p.messages.at(-1).t; pages++; }
  assert.deepEqual(got, rows.map(r => r.id)); assert.equal(pages, 2);
  assert.deepEqual(picturesPage([], {}), {messages: [], more: false, totals: {mine: 0, theirs: 0}});
  const big = [3, 2, 1].map(t => ({kind: "note", id: t, t, from: "", text: "x".repeat(PICTURES_TEXT_MAX), ids: []}));
  assert.equal(picturesPage(big, {}).messages.length, 1);
});

test("pictures: the route is on the Mac's board and the app's (so the relay's), exact path, GET only", () => {
  assert.ok(BOARD_ROUTES.has("GET /v1/board/pictures") && APP_BOARD_ROUTES.has("GET /v1/board/pictures"));
  for (const [m, p] of [["POST", "/v1/board/pictures"], ["GET", "/v1/board/pictures/"], ["GET", "/v1/board/pictures/x"]]) assert.ok(!boardRouteOk(m, p) && !appBoardRouteOk(m, p), m + " " + p);
});

test("on a bridge: a picture each way is listed with its size, the small one is small, a deleted file is gone; never without the board's key", async t => {
  const dir = tempDir(t, "nr-pictures-bridge-");
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}});
  const call = (method, p, headers = {}, body) => new Promise((ok, bad) => { const r = (httpx.request || http.request)({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...headers}}, res => { const c = []; res.on("data", d => c.push(d)); res.on("end", () => { const buf = Buffer.concat(c); let json = null; try { json = JSON.parse(buf); } catch { /* a picture */ } ok({status: res.statusCode, buf, json, type: res.headers["content-type"]}); }); }); r.on("error", bad); r.end(body); });
  const key = (/name="board-key" content="([^"]*)"/.exec((await call("GET", "/board/")).buf.toString()) || [])[1];
  const h = {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + port};
  const up = await call("POST", "/v1/images", {"content-type": "application/octet-stream"}, pngOf(640, 480)); assert.equal(up.status, 200);
  await call("POST", "/v1/inbox", {"content-type": "application/json"}, JSON.stringify({text: "**the harbour**", app: "chat", images: [up.json.id]}));
  const mine = await call("POST", "/v1/shot", {...h, "content-type": "image/png"}, pngOf(320, 200)); assert.equal(mine.status, 200, mine.buf.toString());
  await call("POST", "/v1/terminal", {...h, "content-type": "application/json"}, JSON.stringify({text: "my sketch\n(screenshot: " + mine.json.path + ")"}));
  assert.equal((await call("GET", "/v1/board/pictures")).status, 403);
  const list = await call("GET", "/v1/board/pictures", h); assert.equal(list.status, 200);
  const name = path.basename(mine.json.path);
  assert.deepEqual(list.json.messages.map(m => [m.kind, m.text, m.pictures]).sort(), [["msg", "my sketch", [{id: name, w: 320, h: 200}]], ["note", "the harbour", [{id: up.json.id, w: 640, h: 480}]]]);
  assert.deepEqual((await call("GET", "/v1/board/pictures?limit=1", h)).json.more, true);
  const store = path.join(dir, "jobs", "state", "images", up.json.id + ".png");
  const big = Buffer.concat([fs.readFileSync(store), Buffer.alloc(200000)]); fs.writeFileSync(store, big); // heavier than a tile may be
  const tile = await call("GET", "/v1/images/" + up.json.id + "?thumb=2", h); assert.equal(tile.status, 200);
  if (process.platform === "darwin") { assert.equal(tile.type, "image/jpeg"); assert.ok(tile.buf.length < 60000, "small: " + tile.buf.length); }
  fs.rmSync(store);
  assert.equal((await call("GET", "/v1/board/pictures", h)).json.messages.find(m => m.kind === "note").pictures[0].gone, true);
});
