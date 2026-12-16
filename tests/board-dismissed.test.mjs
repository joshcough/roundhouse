// tests/board-dismissed.test.mjs — the board's dismissed Just finished rows (to-do #1039, bridge/dismissed.mjs): saved per
// bridge, a day's worth kept, the route on both boards' lists (the app's too). Who may change it: tests/actor.test.mjs
// "dismiss-finished".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {DISMISSED_FILE, DISMISSED_KEEP_MS, DISMISSED_MAX, dismissedAdd, dismissedChange, dismissedLoad} from "../bridge/dismissed.mjs";
import {APP_BOARD_ROUTES, BOARD_ROUTES, appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {tempDir} from "./helpers/temp.mjs";

test("dismissed: none until saved; each id once; entries older than a day are dropped; a bad file is none", t => {
  const dir = tempDir(t, "nr-dismissed-");
  assert.deepEqual(dismissedLoad(dir, 1000), []);
  assert.deepEqual(dismissedAdd(dir, "a", 1000), ["a"]);
  assert.deepEqual(dismissedAdd(dir, "b", 2000), ["a", "b"]);
  assert.deepEqual(dismissedAdd(dir, "a", 3000), ["b", "a"]);
  assert.equal(fs.statSync(path.join(dir, DISMISSED_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(dismissedLoad(dir, 2000 + DISMISSED_KEEP_MS), ["a"], "b is a day old");
  assert.deepEqual(dismissedAdd(dir, "c", 3000 + DISMISSED_KEEP_MS), ["c"], "a is a day old too");
  fs.writeFileSync(path.join(dir, DISMISSED_FILE), "{not json");
  assert.deepEqual(dismissedLoad(dir), []);
});

test("dismissed: at most DISMISSED_MAX are kept, the oldest go first", t => {
  const dir = tempDir(t, "nr-dismissed-");
  for (let i = 0; i < DISMISSED_MAX + 3; i++) dismissedAdd(dir, "r" + i, 1000 + i);
  const got = dismissedLoad(dir, 5000);
  assert.equal(got.length, DISMISSED_MAX);
  assert.equal(got[0], "r3");
});

test("dismissed: a change is {id}; anything else is a 400", () => {
  assert.equal(dismissedChange({id: "agent-1"}), "agent-1");
  for (const bad of [null, [], {}, {id: 3}, {id: ""}, {id: "x".repeat(201)}, {id: "a\nb"}]) assert.throws(() => dismissedChange(bad), e => e.code === 400, JSON.stringify(bad));
});

test("dismissed: POST /v1/board/dismissed is on the Mac's board and the app's board, exact path only; no GET", () => {
  assert.ok(BOARD_ROUTES.has("POST /v1/board/dismissed") && APP_BOARD_ROUTES.has("POST /v1/board/dismissed"));
  assert.ok(boardRouteOk("POST", "/v1/board/dismissed") && appBoardRouteOk("POST", "/v1/board/dismissed"));
  for (const [m, p] of [["GET", "/v1/board/dismissed"], ["POST", "/v1/board/dismissed/"], ["POST", "/v1/board/dismissed/a"]]) assert.ok(!boardRouteOk(m, p) && !appBoardRouteOk(m, p), m + " " + p);
});
