// tests/chat-read.test.mjs — the app icon's badge is his unread chat notes (to-do #2424, bridge/chatread.mjs): the read
// mark per app (only ever forward), the change's shape, and the count the board makes (ChatHelpers unseen). The route
// and the pushes: tests/apns.test.mjs "bridge #2424"; who may mark it read: tests/actor.test.mjs "chat-seen".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {CHAT_READ_FILE, chatReadChange, chatReadLoad, chatReadSave, chatUnread, iconLine, iconSaid, readLine, toldTrace} from "../bridge/chatread.mjs";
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

test("the trace (#3668): how the app came up, what the icon read back, and the notifications that carry a number", () => {
  const at = Date.parse("2026-12-28T01:30:04.720Z");
  const line = q => iconLine({at, app: "chat", who: "iPhone", unread: 4, ...iconSaid(new URLSearchParams(q))});
  // #3829: whether unregistering with Apple took, and whether an unknown Mac's number came after it
  assert.match(line("icon=15&set=3&how=wake&macs=0&reg=0&unreg=30&still=0&kept=3&notes=d15-none-o-12"),
    /registered with Apple: no, unregistered 30 min ago \(iOS said it is off\), a number from another Mac came AFTER that; own number held on the icon every minute: 3;/);
  assert.match(line("icon=3&set=3&how=wake&reg=1&unreg=30&still=1&notes=d15-none-o-42"), /with Apple: yes, unregistered 30 min ago \(iOS still said registered\), no number from another Mac since; no own number held/);
  assert.match(line("icon=3&set=3&how=open&reg=1&notes=none"), /with Apple: yes, never unregistered;/);
  assert.doesNotMatch(line("icon=3&set=3&how=open&notes=none"), /with Apple/); // an app from before it
  assert.match(line("icon=15&set=3&back=3&ago=30&how=wake&macs=1&notes=d15-3F2A-o-12,w4-none-o-0,<b>,d1-toolong-l-1"),
    /something else set it\); iOS woke the closed app; set 30 min ago, read back 3 at once; same process; same build; 1 other Mac; notifications with a number: 15 from 3F2A \(not the live Mac\) 12 min ago, 4 from none \(not the live Mac\) waiting$/);
  assert.match(line("icon=2&set=2&ago=1&how=open&fresh=1&build=1&macs=0&notes=none"), /unread now 4; he opened it; set 1 min ago, not read back; new process; new build; 0 other Macs; notifications with a number: none$/);
  assert.match(line("icon=2&set=2&how=x&back=9"), /unread now 4$/, "an app from before: the old line");
});

test("the trace (#3415): one line per move with note numbers and counts, no words; what the icon showed against what the app set", () => {
  const at = Date.UTC(2026, 0, 2, 3, 4, 5), notes = [{id: 1, t: 1000, app: "chat", text: "secret words"}, {id: 2, t: 2000, app: "chat", routine: true}, {id: 3, t: 3000, app: "chat"}, {id: 9, t: 3500, app: "guitar"}];
  assert.equal(readLine({at, app: "chat", who: "iPad", notes, was: 1000, mark: 3600}), "chat read [chat] 2026-01-02T03:04:05.000Z by iPad: note #1 -> #3, unread 1 -> 0");
  assert.match(readLine({at, app: "chat", who: "", notes, was: 0, mark: 1000}), /by unknown: note none -> #1, unread 2 -> 1$/);
  const said = q => iconSaid(new URLSearchParams(q));
  assert.deepEqual([said("icon=15&set=0"), said("icon=15"), said("icon=-1"), said("icon=x"), said("app=chat")], [{icon: 15, set: 0}, {icon: 15, set: null}, null, null, null]);
  const line = o => iconLine({at, app: "chat", who: "iPhone", unread: 0, ...o});
  assert.match(line({icon: 15, set: 0}), /iPhone: showed 15 as the app came up, the app itself last set 0, unread now 0 \(NOT the app's number/);
  assert.doesNotMatch(line({icon: 3, set: 3}), /NOT/);
  assert.match(line({icon: 15, set: null}), /last set nothing, unread now 0$/);
  const told = toldTrace(2), tell = (k, unread) => told(k, {at, app: "chat", who: "iPhone", unread});
  assert.match(tell("a", 15), /iPhone: told 15 unread$/);
  assert.equal(tell("a", 15), "", "the same number is not said again");
  assert.match(tell("a", 0), /told 0 unread \(was 15\)$/);
});
