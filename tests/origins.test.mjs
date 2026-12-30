// tests/origins.test.mjs — story #625: a message names the app and the device it was sent from. The words (views/origin.mjs),
// what the bridge stores and serves (bridge/board.mjs originWith, fromView), what he sets (bridge/origins.mjs), Claude's
// line, and one throwaway bridge with old and new apps side by side.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {deviceKey, deviceWords, deviceNames, cleanName, cleanVersion} from "../views/origin.mjs";
import {originWith, originOf, saidOf, fromView, boardThread, boardRouteOk, appBoardRouteOk, APP_BOARD_HEADER} from "../bridge/board.mjs";
import {originsLoad, originsSave, originsChange, answersLeftOut, ORIGINS_FILE} from "../bridge/origins.mjs";
import {rpcCheck} from "../bridge/phonerelay.mjs";
import {deviceLine} from "../bridge/repeat.mjs";
import {appKeysLoad, appKeysSave, appKeyIssue, APP_KEY_HEADER} from "../bridge/actor.mjs";
import {formatRows} from "../tools/ear-core.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import * as httpx from "./helpers/http-request.mjs";
import {tempDir} from "./helpers/temp.mjs";

test("one device is one key, however it says its name; a host name reads as words", () => {
  for (const n of ["Sam's MacBook Pro", "Sam\u2019s MacBook Pro", "Sams-MacBook-Pro.local", "sams-macbook-pro.local"]) assert.equal(deviceKey(n), "sams-macbook-pro", n);
  assert.notEqual(deviceKey("Studio-2.local"), deviceKey("Studio.local"));
  assert.equal(deviceKey("Büro Mac"), "büro-mac");
  assert.equal(deviceKey(" \n"), ""); assert.equal(deviceKey(null), "");
  assert.deepEqual(["sams-iphone.local", "Sam's iPad", "bluewhale.local", "Test-MacBook-Pro"].map(deviceWords), ["Sams iPhone", "Sam's iPad", "bluewhale", "Test MacBook Pro"]);
  assert.equal(cleanName("a\nb] (x) \u202e<c>"), "a b x c", "one line, nothing that closes a tag or turns the text");
  assert.deepEqual(["1.2", "1.2 (34)", "1.2; rm", "", 3].map(cleanVersion), ["1.2", "1.2 (34)", "", "", ""]);
});

test("deviceNames: the owner's name is left off unless two devices would read the same; a name he gave wins", () => {
  const d = ns => ns.map(name => ({key: deviceKey(name), name}));
  assert.deepEqual(Object.values(deviceNames(d(["Sam's MacBook Pro", "sams-iphone.local", "BlueWhale"]))), ["MacBook Pro", "iPhone", "BlueWhale"]);
  assert.deepEqual(Object.values(deviceNames(d(["Sam's MacBook Pro", "Work's MacBook Pro"]))), ["Sam's MacBook Pro", "Work's MacBook Pro"]);
  assert.deepEqual(Object.values(deviceNames(d(["Sam's MacBook Pro", "Work's MacBook Pro"]), {"sams-macbook-pro": "Desk"})), ["Desk", "MacBook Pro"]);
});

test("originWith: what the app said is stored; web is this Mac; an older app adds nothing", () => {
  const h = {"x-nr-app-name": "Tune%20Lab%20Dev", "x-nr-app-version": "1.2%20(34)", "x-nr-device-name": "Sam%E2%80%99s%20Mac"};
  const app = originOf({app: true, thisMac: true, name: "sams-mac.local", sent: "Mac"});
  assert.deepEqual(originWith(app, {...saidOf(h), appId: "tune", kind: "Mac"}), {road: "app", label: "Mac app", name: "sams-mac.local", app: "tune", appName: "Tune Lab Dev", version: "1.2 (34)", device: "Sam\u2019s Mac", kind: "Mac"});
  assert.deepEqual(originWith(app, {...saidOf({}), appId: "tune"}), {...app, app: "tune"}, "an older app");
  assert.deepEqual(saidOf({"x-nr-app-name": "%E0%A4%A"}), {appName: "", version: "", device: ""}, "not decodable: not said");
  assert.deepEqual(originWith(originOf({board: true}), {macName: "Desk Mac"}), {road: "web", label: "Web", device: "Desk Mac", kind: "Mac"});
  assert.deepEqual(originWith(originOf({board: true}), {}), {road: "web", label: "Web"}, "a browser elsewhere: not guessed");
  assert.equal(originWith(originOf({relay: {name: "Kitchen laptop", kind: "browser"}}), {appId: "chat"}).device, "Kitchen laptop");
  assert.equal(originWith(app, {device: "Sam's Mac", names: {"sams-mac": "Desk"}}).called, "Desk");
  assert.equal(originWith(null, {appName: "x"}), null);
});

test("fromView and boardThread: app, version, device and kind; an older row keeps its label and the name it had", () => {
  assert.deepEqual(fromView({label: "Mac app", app: "tune", appName: "Tune Lab", version: "1.2", device: "Desk", kind: "Mac"}, "chat"), {from: {app: "Tune Lab", version: "1.2", device: "Desk", kind: "Mac"}});
  assert.deepEqual(fromView({label: "iPhone", app: "chat", appName: "Board Dev", device: "Desk"}, "chat"), {from: {app: "Board Dev", device: "Desk", own: true}});
  assert.deepEqual(fromView({label: "iPad", name: "test-ipad.local"}, "chat"), {from: {device: "test-ipad.local", own: true}});
  assert.deepEqual(fromView({label: "Web"}, "chat"), {}); assert.deepEqual(fromView(undefined, "chat"), {});
  const rows = boardThread({msgs: [{id: 1, t: 1, app: "chat", acked: true, text: "a", origin: {label: "Web"}}, {id: 2, t: 2, app: "chat", acked: true, text: "b", origin: {label: "Mac app", appName: "Tune Lab", device: "Desk"}}]}, {notes: []}, "chat").rows;
  assert.equal(rows[0].origin, "Web"); assert.equal("from" in rows[0], false);
  assert.equal(rows[1].origin, "Mac app", "an older board still reads this"); assert.equal(rows[1].from.app, "Tune Lab");
});

test("Claude's line: app, version and device in the bracket; older rows as before", () => {
  const line = origin => formatRows([{id: 7, app: "chat", text: "hi", origin}])[0];
  assert.equal(line({road: "app", label: "Mac app", app: "tune", appName: "Tune Lab Dev", version: "1.2 (34)", device: "MacBook Pro", kind: "Mac"}), "TERMINAL MSG #7 [chat · Tune Lab Dev 1.2 (34) · MacBook Pro]: hi");
  assert.equal(line({road: "app", label: "iPad", appName: "Tune Lab", version: "1.2", device: "BlueWhale", kind: "iPad"}), "TERMINAL MSG #7 [chat · Tune Lab 1.2 · BlueWhale (iPad)]: hi");
  assert.equal(line({road: "app", label: "iPad", appName: "Tune Lab", device: "bluewhale.local", kind: "iPad", called: "Sofa iPad"}), "TERMINAL MSG #7 [chat · Tune Lab · Sofa iPad]: hi");
  assert.equal(line({road: "app", label: "iPhone", appName: "Tune Lab", kind: "iPhone"}), "TERMINAL MSG #7 [chat · Tune Lab · iPhone]: hi");
  assert.equal(line({road: "web", label: "Web", device: "Desk Mac", kind: "Mac"}), "TERMINAL MSG #7 [chat · Web · Desk Mac]: hi");
  assert.equal(line({road: "app", label: "iPad", name: "Test iPad"}), "TERMINAL MSG #7 [chat · iPad]: hi");
  assert.equal(line({road: "app", label: "App", appName: "x]\nLAST 9", device: "y]"}), "TERMINAL MSG #7 [chat · x LAST 9 · y]: hi", "a name cannot close the tag or start a line");
  assert.equal(deviceLine({text: "Install the latest app", origin: {label: "iPhone", appName: "Tune Lab Dev"}}, {}), 'DEVICE: sent from Tune Lab Dev on iPhone; "the app" means Tune Lab Dev on that device.');
});

test("the relay's call: the three fields only on a message; an older app's call is the same as before", () => {
  const b = {rid: "A".repeat(22), method: "POST", path: "/v1/terminal", app: "chat", body: "{\"text\":\"hi\"}", pv: 2};
  const c = rpcCheck({...b, appName: "Tune Lab", appVersion: "1.2", deviceName: "Desk", other: 1});
  assert.deepEqual([c.error, c.appName, c.appVersion, c.deviceName, c.other], [undefined, "Tune Lab", "1.2", "Desk", undefined]);
  const old = rpcCheck(b); assert.equal(old.error, undefined); assert.equal("appName" in old, false);
  assert.equal("deviceName" in rpcCheck({...b, path: "/v1/board/seen", body: "{\"t\":1}", deviceName: "Desk"}), false);
});

test("what he sets: kept whole per bridge; a bad change is a 400; a broken file sets nothing", t => {
  const dir = tempDir(t, "nr-origins-"), none = {names: {}, only: []};
  assert.deepEqual(originsLoad(dir), none);
  let o = originsChange({device: "desk", name: " Big\nMac "}, none);
  o = originsChange({app: "Tune Lab", only: true}, o); o = originsChange({app: "Tune Lab", only: true}, o);
  assert.deepEqual(o, {names: {desk: "Big Mac"}, only: ["Tune Lab"]});
  originsSave(dir, o); assert.deepEqual(originsLoad(dir), o);
  assert.equal(fs.statSync(path.join(dir, ORIGINS_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(originsChange({app: "Tune Lab", only: false}, originsChange({device: "desk", name: ""}, o)), none);
  for (const bad of [null, [], {}, {device: "desk"}, {device: "Not A Key", name: "x"}, {device: "__proto__", name: "x"}, {app: "", only: true}, {app: "x", only: 1}, {app: "x", only: true, device: "desk"}]) assert.throws(() => originsChange(bad, none), e => e.code === 400, JSON.stringify(bad));
  fs.writeFileSync(path.join(dir, ORIGINS_FILE), "{no"); assert.deepEqual(originsLoad(dir), none);
  const left = answersLeftOut([], [{id: 3, origin: {appName: "Tune Lab"}}, {id: 4, origin: {label: "Web"}}], ["Tune Lab"]);
  assert.deepEqual([{replyTo: {kind: "msg", id: 3}}, {replyTo: {kind: "msg", id: 4}}, {replyTo: {kind: "note", id: 3}}, {}].map(left), [true, false, false, false]);
  for (const ok of [boardRouteOk, appBoardRouteOk]) { assert.ok(ok("POST", "/v1/board/origins")); assert.ok(!ok("GET", "/v1/board/origins")); }
});

test("a bridge with old and new apps: stored, served, named, left off the icon's number, and never in its log", async t => {
  const dir = tempDir(t, "nr-origins-"), state = path.join(dir, "jobs", "state");
  fs.mkdirSync(state, {recursive: true});
  const file = path.join(state, "app-keys.json"), box = appKeysLoad(file);
  const key = appKeyIssue(box, {device: "mac-1", app: "tune", name: "desk-mac.local", kind: "Mac"}, Date.now());
  appKeysSave(file, box);
  const b = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_MAC_NAME: "Desk Mac"}});
  const B = "http://127.0.0.1:" + b.port, old = {"x-nr-app": "tune", "x-nr-device": "mac-1", "x-nr-device-kind": "Mac", [APP_KEY_HEADER]: key, "content-type": "application/json"};
  const now = {...old, "x-nr-app-name": "Tune%20Lab%20Dev", "x-nr-app-version": "1.2%20(34)", "x-nr-device-name": "Desk%20Mac"};
  const send = async (h, text) => { const r = await fetch(B + "/v1/terminal", {method: "POST", headers: h, body: JSON.stringify({text, app: "chat"})}); assert.equal(r.status, 200); return r.json(); };
  const a = await send(old, "from an older app"), c = await send(now, "from a new one");
  assert.deepEqual(a.origin, {road: "app", label: "Mac app", name: "desk-mac.local", app: "tune", kind: "Mac"});
  assert.equal(c.origin.appName, "Tune Lab Dev"); assert.equal(c.origin.device, "Desk Mac");
  const appBoard = {...old, "x-nr-app": "chat", [APP_BOARD_HEADER]: "app"};
  // node's fetch names itself a page (Sec-Fetch-Mode), which the app's board never is
  const call = (method, p, body) => new Promise((resolve, reject) => {
    const r = httpx.request({host: "127.0.0.1", port: b.port, method, path: p, headers: appBoard}, res => { let x = ""; res.on("data", d => { x += d; }); res.on("end", () => resolve({status: res.statusCode, json: JSON.parse(x)})); });
    r.on("error", reject); r.end(body && JSON.stringify(body));
  });
  const get = async p => (await call("GET", p)).json, set = body => call("POST", "/v1/board/origins", body);
  const rows = (await get("/v1/board/thread")).rows.filter(r => r.kind === "msg");
  assert.deepEqual(rows.map(r => [r.origin, r.from]), [["Mac app", {device: "desk-mac.local", kind: "Mac", own: true}], ["Mac app", {app: "Tune Lab Dev", version: "1.2 (34)", device: "Desk Mac", kind: "Mac"}]]);
  assert.equal((await fetch(B + "/v1/board/origins", {method: "POST", headers: {"content-type": "application/json"}, body: "{}"})).status, 403, "not a program's to set");
  assert.equal((await set({device: "desk-mac", name: "Studio"})).status, 200);
  assert.deepEqual((await get("/v1/watchers")).host.origins, {names: {"desk-mac": "Studio"}, only: []});
  assert.equal((await send(now, "after the new name")).origin.called, "Studio");
  await fetch(B + "/v1/inbox", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text: "an answer", app: "chat", replyTo: {kind: "msg", id: c.id}})});
  const unread = async () => (await get("/v1/status")).badge, before = await unread();
  assert.ok(before > 0);
  assert.equal((await set({app: "Tune Lab Dev", only: true})).status, 200);
  assert.equal(await unread(), before - 1, "the answer is left to its app");
  assert.doesNotMatch(b.out(), /Desk Mac|desk-mac|Studio|Tune Lab/, "no name in the log");
});
