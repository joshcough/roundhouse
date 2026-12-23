// tests/pacing.test.mjs — the pacing rules (to-do #1952, bridge/pacing.mjs): workers when on pace, workers when ahead of
// pace and the weekly use that pauses new work, stored per bridge in <state>/pacing.json and changed from the usage
// chip's popover. Unsaved: the coordinator's count for both and a pause at 95%. The queue's use of them is in
// tests/queue-ready.test.mjs; the popover's in board/test/Test/PlanUsageSpec.purs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {readPacing, writePacing, pacingChange, pacingLimit, PACING_FILE, PAUSE_DEFAULT} from "../bridge/pacing.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {addonsBridge} from "./helpers/addons-bridge.mjs";

test("storage: unsaved = the coordinator's count for both and a pause at 95%; the file holds the three numbers and nothing else", t => {
  const dir = tempDir(t, "rh-pacing-");
  assert.deepEqual(readPacing(dir, 1), {onPace: 1, ahead: 1, pauseAt: PAUSE_DEFAULT, saved: false}, "today's home bridge: 1, 1, 95");
  assert.deepEqual(readPacing(dir, 3), {onPace: 3, ahead: 3, pauseAt: 95, saved: false}, "no change for a bridge whose coordinator allows 3");
  writePacing(dir, {onPace: 2, ahead: 1, pauseAt: 90, extra: "x"});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, PACING_FILE), "utf8")), {onPace: 2, ahead: 1, pauseAt: 90});
  assert.deepEqual(readPacing(dir, 3), {onPace: 2, ahead: 1, pauseAt: 90, saved: true}, "saved: the coordinator's count no longer counts");
  fs.writeFileSync(path.join(dir, PACING_FILE), JSON.stringify({onPace: 40, ahead: 5, pauseAt: "x"}));
  assert.deepEqual(readPacing(dir, 2), {onPace: 2, ahead: 5, pauseAt: 95, saved: true}, "a bad value: its default; the others kept");
  fs.writeFileSync(path.join(dir, PACING_FILE), "{not json");
  assert.equal(readPacing(dir, 1).saved, false);
});

test("a change: whole numbers in range, only the three keys; one value never moves another", () => {
  const cur = {onPace: 2, ahead: 2, pauseAt: 95};
  assert.deepEqual(pacingChange(cur, {onPace: 3}).pacing, {onPace: 3, ahead: 2, pauseAt: 95});
  assert.deepEqual(pacingChange(cur, {onPace: 1}).pacing, {onPace: 1, ahead: 2, pauseAt: 95});
  assert.deepEqual(pacingChange(cur, {ahead: 0}).pacing, {onPace: 2, ahead: 0, pauseAt: 95});
  assert.deepEqual(pacingChange(cur, {pauseAt: 100}).pacing, {onPace: 2, ahead: 2, pauseAt: 100});
  assert.deepEqual(pacingChange(cur, {ahead: 3}).pacing, {onPace: 2, ahead: 3, pauseAt: 95});
  assert.equal(pacingChange(cur, {ahead: 10}).status, 400);
  assert.equal(pacingChange(cur, {onPace: 0}).status, 400);
  assert.equal(pacingChange(cur, {onPace: 1.5}).status, 400);
  assert.equal(pacingChange(cur, {pauseAt: 40}).status, 400);
  assert.equal(pacingChange(cur, {workers: 2}).status, 400);
  assert.equal(pacingChange(cur, {}).status, 400);
});

test("the count now: paused at or over the pause, the ahead count when ahead, else the on-pace count; Never (100) never pauses", () => {
  const r = {onPace: 3, ahead: 1, pauseAt: 95};
  assert.deepEqual(pacingLimit(r, {status: "on track", usedNow: 50}), {limit: 3, rule: "on pace"});
  assert.deepEqual(pacingLimit(r, {status: "behind", usedNow: 10}), {limit: 3, rule: "on pace"});
  assert.deepEqual(pacingLimit(r, {status: "ahead", usedNow: 80}), {limit: 1, rule: "ahead"});
  assert.deepEqual(pacingLimit(r, {status: "ahead", usedNow: 95}), {limit: 0, rule: "paused"});
  assert.deepEqual(pacingLimit(r, {status: "none", usedNow: null}), {limit: 3, rule: "on pace"}, "no weekly reading: on pace");
  assert.deepEqual(pacingLimit({...r, pauseAt: 100}, {status: "spent", usedNow: 100}), {limit: 3, rule: "on pace"});
});

test("bridge: per bridge in its state folder; GET /v1/pacing; changed from the board, never a web page", async t => {
  const b = await addonsBridge(t, {env: {CLAUDE_CONFIG_DIR: "", BRIDGE_COORDINATOR_FILE: ""}});
  let v = (await b.local("GET", "/v1/pacing")).json;
  assert.equal(v.saved, false); assert.equal(v.pauseAt, 95); assert.equal(v.rule, "on pace");
  const page = await b.req("POST", "/v1/pacing", {"content-type": "application/json", origin: "http://example.com", "sec-fetch-site": "cross-site"}, {onPace: 2});
  assert.equal(page.status, 403, "a web page may not");
  assert.equal((await b.app("POST", "/v1/pacing", {onPace: 2})).status >= 400, true, "the app's board shows them read-only");
  assert.equal((await b.keyed("POST", "/v1/pacing", {onPace: 2, cookie: "x"})).status, 400);
  const r = await b.keyed("POST", "/v1/pacing", {onPace: 2});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual({onPace: r.json.onPace, saved: r.json.saved, limit: r.json.limit}, {onPace: 2, saved: true, limit: 2});
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(b.state, PACING_FILE), "utf8"))).sort(), ["ahead", "onPace", "pauseAt"]);
  v = (await b.local("GET", "/v1/pacing")).json;
  assert.equal(v.onPace, 2);
});
