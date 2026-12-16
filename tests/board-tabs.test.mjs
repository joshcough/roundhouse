// tests/board-tabs.test.mjs — the board's hidden tabs (to-do #1007, bridge/tabs.mjs): saved per bridge, any lane may be
// hidden but never the last one the board would show (Plan does not count where the code host cannot fill it), and the
// route is on both boards' lists (the app's too, so the iPad can hide Jira). Who may change it: tests/actor.test.mjs "tabs".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {TAB_SLUGS, TABS_FILE, tabsChange, tabsLoad, tabsSave} from "../bridge/tabs.mjs";
import {APP_BOARD_ROUTES, BOARD_ROUTES, appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {tempDir} from "./helpers/temp.mjs";

test("tabs: none until saved; saved in the board's order with each once; a bad file or an unknown slug is left out", t => {
  const dir = tempDir(t, "nr-tabs-");
  assert.deepEqual(tabsLoad(dir), []);
  tabsSave(dir, ["jira"]);
  assert.deepEqual(tabsLoad(dir), ["jira"]);
  assert.equal(fs.statSync(path.join(dir, TABS_FILE)).mode & 0o777, 0o600);
  fs.writeFileSync(path.join(dir, TABS_FILE), JSON.stringify({hidden: ["jira", "nope", 3, "chat", "jira"]}));
  assert.deepEqual(tabsLoad(dir), ["chat", "jira"]);
  fs.writeFileSync(path.join(dir, TABS_FILE), "{not json");
  assert.deepEqual(tabsLoad(dir), []);
});

test("tabs: a change is the whole list; an unknown tab is a 400; hiding the last tab the board shows is a 409", () => {
  assert.deepEqual(tabsChange({hidden: ["jira", "chat", "jira"]}), ["chat", "jira"]);
  assert.deepEqual(tabsChange({hidden: []}), []);
  for (const bad of [null, [], {}, {hidden: "jira"}, {hidden: ["nope"]}, {hidden: [1]}]) assert.throws(() => tabsChange(bad), e => e.code === 400, JSON.stringify(bad));
  assert.throws(() => tabsChange({hidden: TAB_SLUGS}), e => e.code === 409);
  // all but Plan: fine where Plan shows, refused where the host cannot fill it (Plan is not drawn there)
  const allButPlan = TAB_SLUGS.filter(s => s !== "plan");
  assert.deepEqual(tabsChange({hidden: allButPlan}, {plan: true}), allButPlan);
  assert.throws(() => tabsChange({hidden: allButPlan}, {plan: false}), e => e.code === 409 && /at least one tab stays/.test(e.message));
});

test("tabs: POST /v1/board/tabs is on the Mac's board and the app's board, exact path only; no GET (it rides on GET /v1/watchers)", () => {
  assert.ok(BOARD_ROUTES.has("POST /v1/board/tabs") && APP_BOARD_ROUTES.has("POST /v1/board/tabs"));
  assert.ok(boardRouteOk("POST", "/v1/board/tabs") && appBoardRouteOk("POST", "/v1/board/tabs"));
  for (const [m, p] of [["GET", "/v1/board/tabs"], ["POST", "/v1/board/tabs/"], ["POST", "/v1/board/tabs/jira"]]) assert.ok(!boardRouteOk(m, p) && !appBoardRouteOk(m, p), m + " " + p);
});
