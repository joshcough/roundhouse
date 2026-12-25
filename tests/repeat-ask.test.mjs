// tests/repeat-ask.test.mjs — to-do #2448: he sent the same install ask three times from his phone and the AI misread it
// each time. The bridge marks a chat message that repeats one from the last day (bridge/repeat.mjs, stored as repeatOf by
// terminalAdd), the watcher prints REPEAT under it, and an install ask from an iPhone or iPad gets a DEVICE line.
// Made-up message text only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {normalizeText, sameAsk, repeatsOf, tapRow, installAsk, deviceLine, REPEAT_WINDOW_MS} from "../bridge/repeat.mjs";
import {formatRows} from "../tools/ear-core.mjs";

const NOW = 1_800_000_000_000;
const row = (id, text, ago = 60_000, extra = {}) => ({id, t: NOW - ago, text, ...extra});

test("normalizeText drops case, punctuation and extra spaces", () => {
  assert.equal(normalizeText("  Put the BLUE kite,  on the shelf!! "), "put the blue kite on the shelf");
  assert.equal(normalizeText("Don't stop."), "dont stop");
});

test("sameAsk: same text after normalizing, or high token overlap; never under 3 words", () => {
  assert.ok(sameAsk("Paint the fence green.", "paint the fence green"));
  assert.ok(sameAsk("please paint the garden fence green today", "please paint the garden fence green today now"), "8 of 9 tokens");
  assert.ok(!sameAsk("paint the fence green", "paint the shed blue"));
  assert.ok(!sameAsk("ok", "ok"), "one word");
  assert.ok(!sameAsk("yes please", "Yes, please!"), "two words");
});

test("story #512: two screenshots from one place are no repeated ask, with no note or with different ones; the same note still is", () => {
  const shot = (note, n) => `${note}\n(shot from: To do, Needs you, graph; project Acme; 1366 by 1024, text Huge)\n(screenshot: /home/x/shots/2026-12-24T10-02-11-${n}Z.jpg)`;
  assert.ok(!sameAsk(shot("(screenshot only)", 123), shot("(screenshot only)", 124)));
  assert.ok(!sameAsk(shot("this chip is cut", 123), shot("why is it red", 124)));
  const again = t => `${t}\n(shot from: Work, Now; 390 by 844)\n(screenshot: /s/a.jpg)`;
  assert.ok(sameAsk(again("paint the fence green"), again("Paint the fence green!")));
});

test("repeatsOf finds his earlier rows from the last 24 h, oldest first, and skips bridge rows", () => {
  const rows = [
    row(10, "Paint the fence green", REPEAT_WINDOW_MS + 1000), // too old
    row(20, "paint the fence green!", 3 * 3600_000),
    row(25, "Paint the fence green", 3600_000, {kind: "agent"}), // a bridge row, never his words
    row(30, "something else entirely here", 1800_000),
    row(40, "PAINT the fence, green.", 600_000),
  ];
  assert.deepEqual(repeatsOf("Paint the fence green", rows, NOW), [20, 40]);
  assert.deepEqual(repeatsOf("a brand new ask today", rows, NOW), []);
});

test("repeatsOf: a board tap (step tick, option pick, sent back) never repeats and never counts as the earlier ask (to-do #2476)", () => {
  const step = n => ({replyTo: {kind: "todo", id: 9, snippet: "Check the kite", step: {n, of: n, text: "Done"}}});
  const tick = "ticked (the last step: the to-do is done)";
  const rows = [row(11, tick, 600_000, step(1)), row(12, 'ticked: "Done" (the last step: the to-do is done)', 300_000, step(2))];
  assert.ok(tapRow(rows[0]) && !tapRow(row(1, "x")) && !tapRow({replyTo: {kind: "todo", id: 9}}), "a reply on a row with no step is his words");
  assert.deepEqual(repeatsOf(tick, rows, NOW), [], "the earlier tick is skipped");
  assert.deepEqual(repeatsOf('ticked: "Done" (the last step: the to-do is done)', rows, NOW), []);
  const lines = formatRows([{id: 70, app: "chat", text: tick, repeatOf: [11], ...step(1)}]);
  assert.ok(!lines.some(l => l.startsWith("REPEAT")), "a tap stored with repeatOf before the fix prints no REPEAT: " + lines.join("\n"));
  // a real repeated ask still gets one, a typed reply on a to-do row included
  const asks = [...rows, row(13, "Paint the fence green", 200_000), row(14, "paint the fence green", 100_000, {replyTo: {kind: "todo", id: 9, snippet: "Check the kite"}})];
  assert.deepEqual(repeatsOf("Paint the fence green!", asks, NOW), [13, 14]);
});

test("repeatsOf: short texts never repeat", () => {
  const rows = [row(1, "ok"), row(2, "ok"), row(3, "yes please"), row(4, "yes please")];
  assert.deepEqual(repeatsOf("ok", rows, NOW), []);
  assert.deepEqual(repeatsOf("Yes please.", rows, NOW), []);
});

test("formatRows prints REPEAT at column 0 right under the message, with the earlier numbers", () => {
  const lines = formatRows([{id: 50, app: "chat", text: "Paint the fence green", repeatOf: [20, 40], origin: {road: "app", label: "Web"}}]);
  assert.match(lines[0], /^TERMINAL MSG #50 \[chat · Web\]: Paint the fence green$/);
  assert.equal(lines[1], "REPEAT of #20, #40: your answer to it did not land; read it again for what he means, and use the device tag.");
});

test("no REPEAT line on a row with no repeatOf", () => {
  const lines = formatRows([{id: 51, app: "chat", text: "ok"}]);
  assert.ok(!lines.some(l => l.startsWith("REPEAT")), lines.join("\n"));
});

test("installAsk: install-type words with no app named; a listed app name turns it off", () => {
  assert.ok(installAsk("Install the latest app on my phone"));
  assert.ok(installAsk("can you put the new app on here"));
  assert.ok(installAsk("reinstall it please"));
  assert.ok(!installAsk("paint the fence green"));
  assert.ok(!installAsk("install Kite Flyer please", {BRIDGE_APP_NAMES: "Kite Flyer, Other"}));
  assert.ok(installAsk("install the app please", {BRIDGE_APP_NAMES: "Kite Flyer"}));
});

test("DEVICE line on an install ask from an iPhone or iPad, never from the Mac or the web", () => {
  const msg = label => ({id: 60, app: "chat", text: "Install the latest app", origin: {road: "relay", label}});
  assert.equal(deviceLine(msg("iPhone"), {}), 'DEVICE: sent from iPhone; "the app" means Roundhouse on that device.');
  assert.equal(deviceLine(msg("iPad"), {}), 'DEVICE: sent from iPad; "the app" means Roundhouse on that device.');
  assert.equal(deviceLine(msg("Mac app"), {}), "");
  assert.equal(deviceLine(msg("Web"), {}), "");
  assert.equal(deviceLine({...msg("iPhone"), text: "paint the fence green"}, {}), "", "not an install ask");
  const lines = formatRows([{...msg("iPhone"), repeatOf: [41, 52]}]);
  assert.match(lines[0], /^TERMINAL MSG #60 \[chat · iPhone\]: /);
  assert.equal(lines[1], "REPEAT of #41, #52: your answer to it did not land; read it again for what he means, and use the device tag.");
  assert.equal(lines[2], 'DEVICE: sent from iPhone; "the app" means Roundhouse on that device.');
});

test("the bridge stores repeatOf on a repeated chat message and serves it to the watcher", async t => {
  const dir = tempDir(t, "nr-repeat-ask-");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}});
  const B = "http://127.0.0.1:" + port;
  const post = text => fetch(B + "/v1/terminal", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text, app: "chat"})}).then(r => r.json());
  const a = await post("Paint the fence green please");
  const s1 = await post("ok");
  const b = await post("paint the fence, green please.");
  const s2 = await post("ok");
  const c = await post("Paint the fence green please!");
  assert.equal(a.repeatOf, undefined, "the first one is no repeat");
  assert.deepEqual(b.repeatOf, [a.id]);
  assert.deepEqual(c.repeatOf, [a.id, b.id]);
  assert.equal(s1.repeatOf, undefined); assert.equal(s2.repeatOf, undefined, "a short text never repeats");
  const served = (await fetch(B + "/v1/terminal?since=0&app=chat").then(r => r.json())).msgs.find(m => m.id === c.id);
  assert.deepEqual(served.repeatOf, [a.id, b.id]);
  const lines = formatRows([served]);
  assert.equal(lines[1], `REPEAT of #${a.id}, #${b.id}: your answer to it did not land; read it again for what he means, and use the device tag.`);
});
