// tests/relay-parity.test.mjs — every bridge path the board's page fetches works on the iPad (to-do #321), and every
// bridge call the app's own Swift code makes works through the phone relay too (to-do #305, below). The app's board reaches the bridge only through its route list (APP_BOARD_ROUTES and the id
// routes, the same list the phone relay's rpcCheck allows), so a path the board fetches must be on it, or be named in
// APP_BOARD_MAC_ONLY with why. A new fetch in the board's source fails here until one of the two is chosen.
import test from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync, statSync} from "node:fs";
import path from "node:path";
import {appBoardRouteOk, APP_BOARD_MAC_ONLY, appNativeRelayRouteOk, APP_NATIVE_RELAY_ROUTES, APP_NATIVE_DIRECT_ONLY} from "../bridge/board.mjs";
import {rpcCheck, rpcLongAnswerOk, rpcPartsFor, RPC_DICTATION_TYPE, RPC_WRITE_PART_MAX} from "../bridge/phonerelay.mjs";

const SRC = new URL("../board/src", import.meta.url).pathname;
// A literal that ends where an id is added ("../v1/todos/" <> show id <> "/action"): the whole path it builds, with a
// sample id in the route's own syntax. A new one fails until it is added here.
const SAMPLES = {
  "/v1/todos/": "/v1/todos/12/action",
  "/v1/asks/": "/v1/asks/abcdefgh12",
  "/v1/agents/": "/v1/agents/w-1/wrong",
  "/v1/images/": "/v1/images/img_abc123",
  "/v1/shots/": "/v1/shots/2026-12-13T23-39-24-945Z.jpg",
  "/v1/watchers/": "/v1/watchers/ci",
  "/v1/processes/": "/v1/processes/1798258722459000-123/stop",
  "/v1/addons/": "/v1/addons/echo/install",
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
    const body = m => m !== "POST" ? {} : full === "/v1/shot" ? {parts: 1, size: 10, sha: "A".repeat(43), type: "image/png"} : full === "/v1/file" ? {parts: 1, size: 10, sha: "A".repeat(43), type: "application/octet-stream"} : {body: "{}"};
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

// ---- to-do #305: the app's own Swift calls. Every "/v1/..." the Swift code (the BridgeChat package and the app) calls
// on a bridge URL must go through the relay when the app is on it (the board's routes or APP_NATIVE_RELAY_ROUTES, and
// rpcCheck lets it through), or be named in APP_NATIVE_DIRECT_ONLY with why. They go through the relay by construction:
// every BridgeClient exchange asks NativeRelay first (BridgeClient.relayed), and only the files below may open a URLSession.
const ROOT = new URL("..", import.meta.url).pathname;
const SWIFT_DIRS = ["swift/Sources/BridgeChat", "swift/Sources/BridgeChatDictation", "app/App/Sources"].map(d => path.join(ROOT, d));
// A path with an id in it ("\(id)" or `"/v1/agents/" + id + "/action"`, the id written {}), as a sample the route takes.
const SWIFT_SAMPLES = {
  "/v1/agents/{}/action": "/v1/agents/w-1/action",
  "/v1/asks/{}": "/v1/asks/abcdefgh12",
  "/v1/images/{}": "/v1/images/img_abc123",
  "/v1/shots/{}": "/v1/shots/2026-12-13T23-39-24-945Z.jpg",
  "/v1/jobs/{}": "/v1/jobs/1",
  "/v1/sessions/{}": "/v1/sessions/s1",
  "/v1/sessions/{}/compact": "/v1/sessions/s1/compact",
  "/v1/todos/{}/action": "/v1/todos/12/action",
  "/v1/transcribe/{}/sent": "/v1/transcribe/20261214-101010-ab12/sent",
};
// Files that may open a URLSession themselves (anything else goes through BridgeClient, so through NativeRelay), with why.
const URLSESSION_OK = {
  "swift/Sources/BridgeChat/Transport.swift": "BridgeClient's transport: BridgeClient.exchange asks NativeRelay before it",
  "swift/Sources/BridgeChat/BridgeRoutes.swift": "bytes(): a picture's GET, after BridgeClient.relayed",
  "swift/Sources/BridgeChat/BoardRelay.swift": "the board page's calls, with their own relay road (BoardRelay.ViaRelay)",
  "swift/Sources/BridgeChat/BridgeRoad.swift": "the automatic road's probe: GET /v1/status to the address itself, to learn whether it answers (to-do #477)",
  "swift/Sources/BridgeChat/DirectRediscovery.swift": "the Mac's new addresses (told over the relay) probed directly with GET /v1/status, to find which one answers on this network (to-do #1954)",
  "swift/Sources/BridgeChat/PhoneRelay.swift": "the relay itself (ntfy's API on the relay server, never the bridge)",
  "app/App/Sources/MacRun.swift": "a DEBUG proof tool on the Mac, posting a screenshot to the Mac's own bridge",
};
// Files that answer the bridge's routes instead of calling them: no call to carry.
const NOT_CALLERS = {
  "swift/Sources/BridgeChat/StubBridge.swift": "the stand-in bridge itself (UI tests, and the app's demo mode on loopback): it serves these paths",
};
// The ways Swift code opens a connection: a URLSession, or PrivateWeb's (swift/Sources/Accounts/PrivateWeb.swift: its
// shared session, and the configuration a session is made from).
const OPENS = /\bURLSession\b|\bPrivateWeb\s*\.\s*(?:session|configuration)\b/;
// code only: a comment that names one, on its own line or after code, opens none
const swiftCode = text => text.split("\n").map(l => l.replace(/(^|\s)\/\/.*$/, "")).join("\n");
const interp = /\\\((?:[^()]|\([^()]*\))*\)/g;
function swiftSources(dir) {
  return readdirSync(dir).flatMap(f => { const p = path.join(dir, f); return statSync(p).isDirectory() ? swiftSources(p) : f.endsWith(".swift") ? [p] : []; });
}
// Every bridge path the Swift code names, as {template, file}: a "/v1/..." literal (not a raw #"..."# pattern, not a
// hasPrefix test), joined with the literals it is added to on its line, the query dropped.
function swiftCalls() {
  const out = new Map();
  for (const f of SWIFT_DIRS.flatMap(swiftSources)) {
    const rel = path.relative(ROOT, f);
    if (Object.prototype.hasOwnProperty.call(NOT_CALLERS, rel)) continue;
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (/^\s*\/\//.test(line)) continue;
      const code = line.replace(/\s\/\/.*$/, "");
      for (const m of code.matchAll(/(?<![#\w])"(\/v1\/[^"]*)"/g)) {
        if (/(hasPrefix|hasSuffix|contains)\(\s*$/.test(code.slice(0, m.index))) continue;
        let t = m[1].replace(interp, "{}"), rest = code.slice(m.index + m[0].length), k;
        // `+ expr` is an id ({}), `+ "literal"` more of the path
        while ((k = /^\s*\+\s*(?:"([^"]*)"|([A-Za-z_][\w.]*(?:\([^()]*\))?))/.exec(rest))) { t += k[1] != null ? k[1].replace(interp, "{}") : "{}"; rest = rest.slice(k[0].length); }
        t = t.split("?")[0].replace(/([^/])\{\}$/, "$1"); // a query added at the end ("/v1/board/notices" + query)
        if (!out.has(t)) out.set(t, rel);
      }
      for (const m of code.matchAll(/appendingPathComponent\("(v1\/[^"]*)"\)/g)) if (!out.has("/" + m[1])) out.set("/" + m[1], rel);
    }
  }
  return out;
}
const RID = "A".repeat(22);
function relayable(full) {
  const body = m => m !== "POST" ? {} : full === "/v1/shot" ? {parts: 1, size: 10, sha: "A".repeat(43), type: "image/png"}
    : full === "/v1/file" ? {parts: 1, size: 10, sha: "A".repeat(43), type: "application/octet-stream"}
    : full === "/v1/transcribe" ? {parts: rpcPartsFor(5000), size: 5000, sha: "A".repeat(43), type: RPC_DICTATION_TYPE} : {body: "{}"};
  return ["GET", "POST", "DELETE"].some(m => (appBoardRouteOk(m, full) || appNativeRelayRouteOk(m, full)) && !rpcCheck({rid: RID, method: m, path: full, app: "chat", ...body(m)}).error);
}

test("every bridge call the app's Swift code makes goes through the relay, or is named direct-only with why (to-do #305)", () => {
  const calls = swiftCalls();
  assert.ok(calls.size >= 30, "the Swift calls were found (" + calls.size + ")");
  for (const t of ["/v1/status", "/v1/apns/register", "/v1/transcribe", "/v1/jobs", "/v1/transcribe/{}/sent", "/v1/asks/{}", "/v1/agents/{}/action"]) assert.ok(calls.has(t), "found " + t);
  const bad = [];
  for (const [t, file] of calls) {
    const full = t.includes("{}") ? SWIFT_SAMPLES[t] : t;
    if (!full) { bad.push(`${t} (${file}): a path built from an id: add a sample to SWIFT_SAMPLES`); continue; }
    const ok = relayable(full), direct = Object.prototype.hasOwnProperty.call(APP_NATIVE_DIRECT_ONLY, full);
    if (ok && direct) bad.push(`${full}: goes through the relay, yet named direct-only: drop it from APP_NATIVE_DIRECT_ONLY`);
    if (!ok && !direct) bad.push(`${full} (${file}): the app calls it, the relay cannot carry it: add it to APP_NATIVE_RELAY_ROUTES (bridge/board.mjs and NativeRelay.swift), or to APP_NATIVE_DIRECT_ONLY with why`);
  }
  assert.deepEqual(bad, []);
});

test("the direct-only list: each entry has a reason and is still called by the Swift code (no stale entries)", () => {
  const used = new Set([...swiftCalls().keys()].map(t => t.includes("{}") ? SWIFT_SAMPLES[t] : t));
  for (const [p, why] of Object.entries(APP_NATIVE_DIRECT_ONLY)) {
    assert.ok(typeof why === "string" && why.length > 20, p + ": say why");
    assert.ok(used.has(p), p + ": the app no longer calls it: drop it");
    assert.ok(!relayable(p), p + ": it goes through the relay: drop it");
  }
});

test("the Swift calls cannot skip the relay: BridgeClient asks NativeRelay first, and only named files open a URLSession", () => {
  const client = readFileSync(path.join(ROOT, "swift/Sources/BridgeChat/BridgeClient.swift"), "utf8");
  assert.match(client.slice(client.indexOf("func exchange(")), /^[^\n]*\n\s*if let a = try await relayed\(req\)/, "exchange's first line asks the relay");
  const routes = readFileSync(path.join(ROOT, "swift/Sources/BridgeChat/BridgeRoutes.swift"), "utf8");
  const code = swiftCode(routes), from = code.indexOf("func bytes("), bytes = code.slice(from, code.indexOf("\n    }", from));
  const asks = bytes.indexOf("try await relayed(req)"), opens = bytes.search(OPENS);
  assert.ok(from > 0 && opens > 0, "bytes() opens its own session: the way it does is one OPENS knows");
  assert.ok(asks > 0 && asks < opens, "bytes() asks the relay before it opens a session");
  assert.doesNotMatch(code.slice(0, from) + code.slice(from + bytes.length), OPENS, "nothing else in BridgeRoutes opens one");
  const app = readFileSync(path.join(ROOT, "app/App/Sources/RoundhouseChatApp.swift"), "utf8");
  assert.match(app, /RelayBoard\.installNative\(\)/, "the app installs NativeRelay at launch");
  const bad = [];
  for (const f of SWIFT_DIRS.flatMap(swiftSources)) {
    const rel = path.relative(ROOT, f);
    if (OPENS.test(swiftCode(readFileSync(f, "utf8"))) && !URLSESSION_OK[rel]) bad.push(rel + ": opens a URLSession or PrivateWeb's: go through BridgeClient (NativeRelay), or name it in URLSESSION_OK with why");
  }
  assert.deepEqual(bad, []);
  for (const f of Object.keys(URLSESSION_OK)) assert.ok(statSync(path.join(ROOT, f)).isFile(), f);
});

test("the native relay routes: bridge/board.mjs and its parity table (tests/fixtures/parity/app-native-routes.json, shared with swift NativeRelayTests)", () => {
  const T = JSON.parse(readFileSync(new URL("./fixtures/parity/app-native-routes.json", import.meta.url), "utf8"));
  for (const [m, p, ok] of T.routes) {
    assert.equal(appNativeRelayRouteOk(m, p), ok, m + " " + p);
    if (!ok) assert.ok(!appBoardRouteOk(m, p), "not a board route either: " + m + " " + p);
  }
  for (const r of APP_NATIVE_RELAY_ROUTES) assert.ok(T.routes.some(([m, p, ok]) => ok && m + " " + p === r), "every native route has a row: " + r);
  const swift = readFileSync(path.join(ROOT, "swift/Sources/BridgeChat/NativeRelay.swift"), "utf8");
  for (const r of APP_NATIVE_RELAY_ROUTES) assert.ok(swift.includes(JSON.stringify(r)), "NativeRelay.routes holds " + r);
  // the relay's own checks: a dictation clip only in pieces, only to /v1/transcribe; a picture never to it
  const head = (p, type, size = 5000) => rpcCheck({rid: RID, method: "POST", path: p, app: "chat", parts: rpcPartsFor(size), size, sha: "A".repeat(43), type});
  assert.ok(!head("/v1/transcribe", RPC_DICTATION_TYPE).error);
  assert.ok(head("/v1/transcribe", "image/png").error);
  assert.ok(head("/v1/transcribe", "application/json").error);
  assert.ok(head("/v1/shot", RPC_DICTATION_TYPE).error);
  assert.ok(head("/v1/terminal", RPC_DICTATION_TYPE).error);
  assert.ok(head("/v1/transcribe", RPC_DICTATION_TYPE, 1024 * 1024 + 1).error, "at most 1 MB");
  assert.match(rpcCheck({rid: RID, method: "POST", path: "/v1/transcribe", app: "chat", body: "{}"}).error, /in pieces/);
  assert.ok(!rpcCheck({rid: RID, method: "POST", path: "/v1/apns/register", app: "chat", body: JSON.stringify({app: "chat", token: "ab"})}).error);
  assert.ok(!rpcCheck({rid: RID, method: "POST", path: "/v1/transcribe/20261214-101010-ab12/sent", app: "chat", body: "{}"}).error);
  assert.ok(!rpcCheck({rid: RID, method: "POST", path: "/v1/app-key", app: "chat", body: "{}"}).error, "a paired app's own key for the direct road (to-do #3653)");
  assert.ok(rpcCheck({rid: RID, method: "GET", path: "/v1/app-key/proof", app: "chat"}).error, "the proof is asked at the address itself");
  // to-do #369: Stop on a chat job (DELETE, no body) and a chat's usage line (GET); Clear and compact stay direct-only
  assert.ok(!rpcCheck({rid: RID, method: "DELETE", path: "/v1/jobs/nr-1734-abc_d.r1", app: "chat"}).error);
  assert.match(rpcCheck({rid: RID, method: "DELETE", path: "/v1/jobs/1", app: "chat", body: "{}"}).error, /no body/);
  assert.ok(!rpcCheck({rid: RID, method: "GET", path: "/v1/sessions/Song:%20Waltz.mid?turns=1", app: "chat"}).error);
  for (const [m, p] of [["DELETE", "/v1/sessions/s1"], ["POST", "/v1/sessions/s1/compact"], ["DELETE", "/v1/todos/12/action"], ["DELETE", "/v1/status"], ["PUT", "/v1/jobs/1"], ["GET", "/v1/sessions/.."], ["GET", "/v1/sessions/%2e%2e"]])
    assert.ok(rpcCheck({rid: RID, method: m, path: p, app: "chat", ...(m === "POST" ? {body: "{}"} : {})}).error, m + " " + p);
  // to-do #443: Write part, the same auth as direct; a start's JSON in pieces up to RPC_WRITE_PART_MAX, never more
  const PART = "/v1/parts/20261204-141502-a1b2";
  for (const [m, p] of [["GET", "/v1/parts"], ["GET", PART + "?wait=10"], ["DELETE", PART], ["POST", PART + "/kept"]])
    assert.ok(!rpcCheck({rid: RID, method: m, path: p, app: "music", ...(m === "POST" ? {body: '{"take":1}'} : {})}).error, m + " " + p);
  const partHead = size => ({rid: RID, method: "POST", path: PART, app: "music", parts: rpcPartsFor(size), size, sha: "A".repeat(43), type: "application/json"});
  assert.equal(rpcCheck(partHead(RPC_WRITE_PART_MAX)).long.size, RPC_WRITE_PART_MAX);
  assert.match(rpcCheck(partHead(RPC_WRITE_PART_MAX + 1)).error, /too long/);
  assert.match(rpcCheck({...partHead(100 * 1024), path: PART + "/kept"}).error, /too long/, "only a start is long");
  assert.match(rpcCheck({rid: RID, method: "DELETE", path: PART, app: "music", body: "{}"}).error, /no body/);
});
