// tests/board-device-kind.test.mjs: to-do #3047. The board's app-behind notice asked for an install "on Mac app" from an
// iPhone: every app sets window.nrNativeShell, and the page took that for the Mac. The app now says what the device is.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {deviceKind} from "../board/src/Utils/Meta.js";
import {boardMessage} from "../bridge/board.mjs";
import {tapRow, repeatsOf, deviceLine} from "../bridge/repeat.mjs";
import {formatRows} from "../tools/ear-core.mjs";

const on = (win, protocol) => {
  const had = {window: globalThis.window, location: globalThis.location};
  Object.assign(globalThis, {window: win, location: {protocol}});
  try { return deviceKind(); } finally { Object.assign(globalThis, had); }
};

test("deviceKind: what the app says; the shell flag alone means the Mac only on the bridge's own page", () => {
  for (const k of ["iPhone", "iPad", "Mac"]) assert.equal(on({nrNativeShell: true, nrDeviceKind: k}, "nr-board:"), k);
  assert.equal(on({nrNativeShell: true}, "nr-board:"), "", "the app's page, kind not said: never a guess");
  assert.equal(on({nrNativeShell: true}, "http:"), "Mac", "an older Mac app showing the bridge's page");
  assert.equal(on({}, "http:"), "", "a browser");
  assert.equal(on({nrNativeShell: true, nrDeviceKind: "Fridge"}, "nr-board:"), "");
});

test("a message a button sent is marked, is no repeat, and is not called dictated", () => {
  const send = b => boardMessage("application/json", JSON.stringify(b));
  assert.equal(send({text: "Install", tap: true}).tap, true);
  assert.equal(send({text: "Install", tap: "yes"}).tap, undefined);
  const row = {id: 60, app: "chat", t: Date.now() - 1000, text: "Install the latest Roundhouse on my iPhone", tap: true, origin: {road: "app", label: "iPhone"}};
  assert.ok(tapRow(row));
  assert.deepEqual(repeatsOf(row.text, [row]), []);
  assert.equal(deviceLine(row, {}), "", "it names the app and the device itself");
  assert.deepEqual(formatRows([row]), ["TERMINAL MSG #60 [chat · iPhone] (sent by a button on the board): Install the latest Roundhouse on my iPhone"]);
  assert.ok(formatRows([row, {id: 61, app: "chat", text: "and this"}]).some(l => l.startsWith("DICTATED")), "his own words beside it still are");
});

test("the bridge keeps the mark, and the same tap twice is no repeated ask", async t => {
  const dir = tempDir(t, "nr-tap-");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}});
  const B = "http://127.0.0.1:" + port;
  const post = b => fetch(B + "/v1/terminal", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({app: "chat", ...b})}).then(r => r.json());
  const text = "Install the latest Roundhouse on my iPhone";
  const a = await post({text, tap: true}), b = await post({text, tap: true}), c = await post({text: "hello there my friend"});
  assert.deepEqual([a.tap, b.tap, c.tap], [true, true, undefined]);
  assert.equal(b.repeatOf, undefined);
});
