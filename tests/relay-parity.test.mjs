// tests/relay-parity.test.mjs — every bridge path the board's page fetches works on the iPad (to-do #321; the seed of
// to-do #305's parity test). The app's board reaches the bridge only through its route list (APP_BOARD_ROUTES and the id
// routes, the same list the phone relay's rpcCheck allows), so a path the board fetches must be on it, or be named in
// APP_BOARD_MAC_ONLY with why. A new fetch in the board's source fails here until one of the two is chosen.
import test from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync, statSync} from "node:fs";
import path from "node:path";
import {appBoardRouteOk, APP_BOARD_MAC_ONLY} from "../bridge/board.mjs";
import {rpcCheck, rpcLongAnswerOk} from "../bridge/phonerelay.mjs";

const SRC = new URL("../board/src", import.meta.url).pathname;
// A literal that ends where an id is added ("../v1/todos/" <> show id <> "/action"): the whole path it builds, with a
// sample id in the route's own syntax. A new one fails until it is added here.
const SAMPLES = {
  "/v1/todos/": "/v1/todos/12/action",
  "/v1/asks/": "/v1/asks/abcdefgh12",
  "/v1/agents/": "/v1/agents/w-1/wrong",
  "/v1/images/": "/v1/images/img_abc123",
  "/v1/shots/": "/v1/shots/2026-12-13T23-39-24-945Z.jpg",
};
function sources(dir) {
  return readdirSync(dir).flatMap(f => { const p = path.join(dir, f); return statSync(p).isDirectory() ? sources(p) : /\.(purs|js)$/.test(f) ? [p] : []; });
}
// Every "../v1/<something>" in the board's source, as the bridge path it reaches (query dropped).
function fetched() {
  const out = new Map();
  for (const f of sources(SRC)) for (const m of readFileSync(f, "utf8").matchAll(/"\.\.(\/v1\/[^"?]+)[^"]*"/g)) {
    const p = m[1];
    if (!out.has(p)) out.set(p, path.relative(SRC, f));
  }
  return out;
}

test("every path the board fetches is reachable through the relay, or named Mac-only with why", () => {
  const paths = fetched();
  assert.ok(paths.size >= 15, "the board's fetches were found (" + paths.size + ")");
  const bad = [];
  for (const [p, file] of paths) {
    const full = p.endsWith("/") ? SAMPLES[p] : p;
    if (!full) { bad.push(`${p} (${file}): a path built from an id: add a sample to SAMPLES`); continue; }
    // a send: a short JSON body, or a picture as a long request's head (its pieces follow)
    const body = m => m !== "POST" ? {} : full === "/v1/shot" ? {parts: 1, size: 10, sha: "A".repeat(43), type: "image/png"} : {body: "{}"};
    const reachable = ["GET", "POST"].some(m => appBoardRouteOk(m, full) && !rpcCheck({rid: "A".repeat(22), method: m, path: full, app: "chat", ...body(m)}).error);
    const macOnly = Object.prototype.hasOwnProperty.call(APP_BOARD_MAC_ONLY, full);
    if (reachable && macOnly) bad.push(`${full}: reachable through the relay, yet named Mac-only: drop it from APP_BOARD_MAC_ONLY`);
    if (!reachable && !macOnly) bad.push(`${full} (${file}): the board fetches it, the app's board cannot (through the relay or not): add it to APP_BOARD_ROUTES, or to APP_BOARD_MAC_ONLY with why`);
  }
  assert.deepEqual(bad, []);
});

test("the Mac-only list: each entry has a reason and is still fetched by the board (no stale entries)", () => {
  const used = new Set([...fetched().keys()].map(p => p.endsWith("/") ? SAMPLES[p] : p));
  for (const [p, why] of Object.entries(APP_BOARD_MAC_ONLY)) {
    assert.ok(typeof why === "string" && why.length > 20, p + ": say why");
    assert.ok(used.has(p), p + ": the board no longer fetches it: drop it");
  }
});

test("the pictures the board shows may come back as long answers (to-do #321); nothing else may", () => {
  for (const p of [SAMPLES["/v1/images/"], SAMPLES["/v1/shots/"]]) assert.ok(rpcLongAnswerOk("GET", p), p);
  for (const p of fetched().keys()) if (!p.endsWith("/")) assert.equal(rpcLongAnswerOk("GET", p), false, p);
});
