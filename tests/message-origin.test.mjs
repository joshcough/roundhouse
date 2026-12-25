// tests/message-origin.test.mjs — to-do #340: each of his chat messages records where it came from (bridge/board.mjs
// originOf) and the board's thread serves its label. Pure rules first, then one throwaway bridge (testPort()) with every
// road a message takes on this Mac: the keyed board (a browser, and the Mac app's window), the app's board, an app's
// own client, and a program with no app headers.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawn} from "node:child_process";
import {mkdirSync, readFileSync} from "node:fs";
import path from "node:path";
import {originOf, deviceLabel, boardMessage, boardThread, APP_BOARD_HEADER} from "../bridge/board.mjs";
import {appKeysLoad, appKeysSave, appKeyIssue, APP_KEY_HEADER} from "../bridge/actor.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

test("originOf: web, the Mac app's window, a relay device by kind or name, an app by its paired name or this Mac, a program on this Mac; nothing known: null", () => {
  assert.deepEqual(originOf({board: true}), {road: "web", label: "Web"});
  assert.deepEqual(originOf({board: true, shell: "mac"}), {road: "web", label: "Mac app"});
  assert.deepEqual(originOf({relay: {name: "Test iPad", kind: ""}}), {road: "relay", label: "iPad", name: "Test iPad"});
  assert.deepEqual(originOf({relay: {name: "iPhone"}}), {road: "relay", label: "iPhone", name: "iPhone"});
  assert.deepEqual(originOf({relay: {name: "Chrome on the laptop", kind: "browser"}}), {road: "relay", label: "Web", name: "Chrome on the laptop"});
  // story #250: the Android app pairs as a browser device (no approve key) under its own name
  assert.deepEqual(originOf({relay: {name: "Android phone", kind: "browser"}}), {road: "relay", label: "Android", name: "Android phone"});
  assert.deepEqual(originOf({relay: {}}), {road: "relay", label: "App"});
  assert.deepEqual(originOf({app: true, thisMac: true, name: "test"}), {road: "app", label: "Mac app", name: "test"});
  assert.deepEqual(originOf({app: true, name: "Test iPad"}), {road: "app", label: "iPad", name: "Test iPad"});
  assert.deepEqual(originOf({app: true}), {road: "app", label: "App"});
  assert.deepEqual(originOf({thisMac: true}), {road: "terminal", label: "Mac terminal"});
  assert.equal(originOf({}), null);
  // to-do #3047: the kind sent with the message, then the kind kept with the pairing, then the name
  assert.deepEqual(originOf({app: true, name: "BlueWhale", sent: "iPad"}), {road: "app", label: "iPad", name: "BlueWhale"});
  assert.deepEqual(originOf({app: true, name: "BlueWhale", kept: "iPhone"}), {road: "app", label: "iPhone", name: "BlueWhale"});
  assert.equal(originOf({app: true, name: "Old iPhone", sent: "iPad", kept: "Mac"}).label, "iPad");
  assert.equal(originOf({app: true, name: "Old iPhone", kept: "iPad"}).label, "iPad", "kept with the pairing, over the name");
  assert.equal(originOf({app: true, name: "BlueWhale", sent: "Mac"}).label, "Mac app");
  assert.equal(originOf({relay: {name: "BlueWhale"}, sent: "iPad"}).label, "iPad");
  assert.equal(originOf({relay: {name: "BlueWhale", deviceKind: "iPhone"}}).label, "iPhone");
  assert.equal(originOf({relay: {name: "A laptop", kind: "browser"}, sent: "iPad"}).label, "Web", "a browser stays Web");
  for (const sent of ["Toaster", "ipad", "constructor", "", null, ["iPad"]]) assert.equal(originOf({app: true, name: "BlueWhale", sent}).label, "App", "ignored: " + JSON.stringify(sent));
  assert.deepEqual(["iPad Pro", "IPHONE 15", "Test MacBook", "Pixel"].map(deviceLabel), ["iPad", "iPhone", "Mac app", ""]);
});

test("boardMessage keeps shell only as \"mac\"; boardThread serves origin's label and nothing on an older row", () => {
  assert.equal(boardMessage("application/json", JSON.stringify({text: "hi", shell: "mac"})).shell, "mac");
  assert.equal(boardMessage("application/json", JSON.stringify({text: "hi", shell: "other"})).shell, undefined);
  const term = {last: 2, msgs: [
    {id: 1, t: 1, app: "chat", acked: true, text: "old"},
    {id: 2, t: 2, app: "chat", acked: true, text: "new", origin: {road: "relay", label: "iPad", name: "Test iPad"}},
  ]};
  const rows = boardThread(term, {notes: []}, "chat").rows;
  assert.equal(rows[0].origin, undefined);
  assert.equal(rows[1].origin, "iPad");
});

const drop = h => { const o = {...h}; for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {...(headers || {}), ...(data ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let t = ""; res.on("data", d => { t += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(t); } catch {} resolve({status: res.statusCode, text: t, json}); });
    });
    r.on("error", reject); if (data) r.write(data); r.end();
  });
}

test("a bridge records each road: Web, Mac app (window and app's board), the app's paired name, Mac terminal, an app off this Mac", async t => {
  const dir = tempDir(t, "nr-origin-"), state = path.join(dir, "jobs", "state");
  mkdirSync(state, {recursive: true});
  const file = path.join(state, "app-keys.json"), box = appKeysLoad(file);
  const macKey = appKeyIssue(box, {device: "mac-1", app: "chat", name: "test"}, Date.now());
  const padKey = appKeyIssue(box, {device: "pad-1", app: "chat", name: "Test iPad"}, Date.now());
  const whaleKey = appKeyIssue(box, {device: "pad-2", app: "chat", name: "BlueWhale"}, Date.now()); // an iPad whose name says nothing
  const keptKey = appKeyIssue(box, {device: "pad-3", app: "chat", name: "GreyWhale", kind: "iPad"}, Date.now());
  const oldPhoneKey = appKeyIssue(box, {device: "phone-1", app: "chat", name: "RedWhale"}, Date.now());
  appKeysSave(file, box);
  const port = testPort();
  const env = {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TESTS_PEER_HEADER: "x-test-peer", NR_TEST_PROFILE: "{}", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_HOSTS: ""};
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"], {env, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const req = (m, p, h, b) => raw(port, m, p, h, b);
  const key = (/name="board-key" content="([^"]*)"/.exec((await req("GET", "/board/")).text) || [])[1];
  const keyed = {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + port, "content-type": "application/json"};
  const appB = (device, k, extra) => drop({[APP_BOARD_HEADER]: "app", "x-nr-app": "chat", "x-nr-device": device, [APP_KEY_HEADER]: k, "content-type": "application/json", ...(extra || {})});
  const sends = [
    [keyed, {text: "from a browser"}, "Web"],
    [keyed, {text: "from the Mac app's window", shell: "mac"}, "Mac app"],
    [appB("mac-1", macKey), {text: "app board on this Mac"}, "Mac app"],
    [appB("pad-1", padKey, {"x-test-peer": "100.64.0.20"}), {text: "app board on the iPad"}, "iPad"],
    [appB("pad-2", whaleKey, {"x-test-peer": "100.64.0.20", "x-nr-device-kind": "iPad"}), {text: "an iPad named BlueWhale"}, "iPad"],
    [appB("pad-2", whaleKey, {"x-test-peer": "100.64.0.20", "x-nr-device-kind": "Toaster"}), {text: "a kind the bridge does not know"}, "App"],
    [appB("pad-3", keptKey, {"x-test-peer": "100.64.0.20"}), {text: "an iPad that said so when it paired"}, "iPad"],
    [appB("phone-1", oldPhoneKey, {"x-test-peer": "100.64.0.20"}), {text: "an older app on an iPhone named RedWhale"}, "iPhone"],
    [appB("other-1", undefined, {"x-test-peer": "100.64.0.20"}), {text: "an unpaired app elsewhere"}, "App"],
    [{"content-type": "application/json"}, {text: "a program on this Mac", app: "chat"}, "Mac terminal"],
  ];
  // an app from before the kind was sent: its push registration has the Live Activity on only on an iPhone; off says nothing
  const old = (device, k) => ({"x-nr-app": "chat", "x-nr-device": device, [APP_KEY_HEADER]: k, "x-test-peer": "100.64.0.20", "content-type": "application/json"});
  for (const [device, k, on, c] of [["phone-1", oldPhoneKey, true, "a"], ["pad-2", whaleKey, false, "b"], ["pad-3", keptKey, true, "c"], ["phone-1", "x".repeat(43), true, "d"]]) {
    const r = await req("POST", "/v1/apns/register", old(device, k), {app: "chat", bundleId: "com.example.chat", token: c.repeat(64), env: "sandbox", la: {on, details: false, widget: true}});
    assert.equal(r.status, 200, r.text);
  }
  assert.deepEqual(Object.values(appKeysLoad(file).devices).map(d => [d.name, d.kind]).filter(x => x[1]), [["GreyWhale", "iPad"], ["RedWhale", "iPhone"]]);
  for (const [h, b, want] of sends) {
    const r = await req("POST", "/v1/terminal", h, b);
    assert.equal(r.status, 200, b.text + ": " + r.text);
    assert.equal(r.json.origin && r.json.origin.label, want, b.text);
  }
  const rows = JSON.parse(readFileSync(path.join(state, "terminal.json"), "utf8")).msgs;
  assert.deepEqual(rows.map(m => m.origin && m.origin.label), sends.map(s => s[2]));
  const th = await req("GET", "/v1/board/thread", {"x-board-key": key, "sec-fetch-site": "same-origin"});
  assert.equal(th.status, 200, th.text);
  assert.deepEqual(th.json.rows.filter(r => r.kind === "msg").map(r => r.origin), sends.map(s => s[2]));
});
