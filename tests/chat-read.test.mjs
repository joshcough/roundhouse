// tests/chat-read.test.mjs — the app icon's badge is his unread chat notes (to-do #2424, bridge/chatread.mjs): the read
// mark per app (only ever forward), the change's shape, and the count the board makes (ChatHelpers unseen). The route
// and the pushes: tests/apns.test.mjs "bridge #2424"; who may mark it read: tests/actor.test.mjs "chat-seen".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {CHAT_READ_FILE, chatReadChange, chatReadLoad, chatReadSave, chatUnread} from "../bridge/chatread.mjs";
import {APP_BOARD_ROUTES, BOARD_ROUTES, appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {tempDir} from "./helpers/temp.mjs";

test("chat read: 0 until saved; per app; only ever forward; mode 600; a bad file is nothing read", t => {
  const dir = tempDir(t, "nr-chatread-");
  assert.equal(chatReadLoad(dir, "chat"), 0);
  assert.equal(chatReadSave(dir, "chat", 5000), 5000);
  assert.equal(chatReadSave(dir, "chat", 3000), 5000, "a device that saw less does not move it back");
  assert.equal(chatReadSave(dir, "guitar", 100), 100);
  assert.deepEqual([chatReadLoad(dir, "chat"), chatReadLoad(dir, "guitar")], [5000, 100]);
  assert.equal(fs.statSync(path.join(dir, CHAT_READ_FILE)).mode & 0o777, 0o600);
  fs.writeFileSync(path.join(dir, CHAT_READ_FILE), "{not json");
  assert.equal(chatReadLoad(dir, "chat"), 0);
});

test("chat read: a change is {t}, a time not in the future; anything else is a 400", () => {
  assert.equal(chatReadChange({t: 1234}, 9999), 1234);
  assert.equal(chatReadChange({t: 20000}, 9999), 9999, "a fast clock is held to now");
  for (const bad of [null, [], {}, {t: "5"}, {t: -1}, {t: NaN}, {t: Infinity}]) assert.throws(() => chatReadChange(bad), e => e.code === 400, JSON.stringify(bad));
});

test("chat unread: the app's notes, not routine, newer than the mark (the board's own count)", () => {
  const notes = [
    {id: 1, t: 1000, app: "chat", text: "old"},
    {id: 2, t: 2000, app: "chat", text: "Got it (#5).", routine: true},
    {id: 3, t: 3000, app: "chat", text: "new"},
    {id: 4, t: 4000, app: "guitar", text: "another app"},
    {id: 5, t: 5000, app: "chat", text: "digest", auto: true},
  ];
  assert.equal(chatUnread(notes, "chat", 0), 4 - 1, "every real note before any read");
  assert.equal(chatUnread(notes, "chat", 1500), 2);
  assert.equal(chatUnread(notes, "chat", 5000), 0, "read up to the newest: zero");
  assert.equal(chatUnread(notes, "guitar", 0), 1);
  assert.equal(chatUnread([{t: 9, app: "Chat"}], "chat", 0, a => String(a).toLowerCase()), 1, "rows are matched by their app id");
  assert.equal(chatUnread(undefined, "chat", 0), 0);
});

test("chat read: POST /v1/board/seen is on the Mac's board and the app's board, exact path only", () => {
  assert.ok(BOARD_ROUTES.has("POST /v1/board/seen") && APP_BOARD_ROUTES.has("POST /v1/board/seen"));
  for (const [m, p] of [["GET", "/v1/board/seen"], ["POST", "/v1/board/seen/"], ["POST", "/v1/board/seen/1"]]) assert.ok(!boardRouteOk(m, p) && !appBoardRouteOk(m, p), m + " " + p);
});
