// tests/pacing.test.mjs — the pacing rules (to-do #1952, bridge/pacing.mjs): workers when on pace, workers when ahead of
// pace and the weekly use that pauses new work, stored per bridge in <state>/pacing.json and changed from the usage
// chip's popover. Unsaved: the coordinator's count for both and a pause at 95%. The queue's use of them is in
// tests/queue-ready.test.mjs; the popover's in board/test/Test/PlanUsageSpec.purs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {readPacing, writePacing, pacingChange, pacingLimit, autoCount, PACING_FILE, PAUSE_DEFAULT, PAUSE_NEVER, PIN_MAX_MS} from "../bridge/pacing.mjs";
import {queuePauseOf} from "../bridge/queue.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {addonsBridge} from "./helpers/addons-bridge.mjs";
import {pairedApp} from "./helpers/app-key.mjs";

test("storage: unsaved with a coordinator pause line = Auto (max = its workers line); unsaved without = off (the work bridge, #2162); a PR #498 file reads as Auto", t => {
  const dir = tempDir(t, "rh-pacing-");
  assert.deepEqual(readPacing(dir, 1, PAUSE_DEFAULT), {mode: "auto", max: 1, onPace: 1, ahead: 1, pauseAt: 95, pin: null, saved: false}, "home-style config: Auto, max 1, pause 95");
  assert.deepEqual(readPacing(dir, 3), {mode: "off", max: 3, onPace: 3, ahead: 3, pauseAt: PAUSE_NEVER, pin: null, saved: false}, "no config line: off, 3 as before and never paused (the work bridge, #2162)");
  assert.equal(readPacing(dir, 3, 20).pauseAt, PAUSE_NEVER, "a pause line out of range: never");
  assert.equal(readPacing(dir, 3, 20).mode, "off");
  writePacing(dir, {mode: "manual", max: 4, onPace: 2, ahead: 1, pauseAt: 90, extra: "x", pin: {count: 3, until: 9e12}});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, PACING_FILE), "utf8")), {mode: "manual", max: 4, onPace: 2, ahead: 1, pauseAt: 90}, "a pin is kept only in pin mode");
  assert.deepEqual(readPacing(dir, 3), {mode: "manual", max: 4, onPace: 2, ahead: 1, pauseAt: 90, pin: null, saved: true}, "saved: the coordinator's count no longer counts");
  fs.writeFileSync(path.join(dir, PACING_FILE), JSON.stringify({onPace: 1, ahead: 1, pauseAt: 95}));
  assert.deepEqual(readPacing(dir, 1), {mode: "auto", max: 1, onPace: 1, ahead: 1, pauseAt: 95, pin: null, saved: true}, "home's PR #498 file (1, 1, 95): Auto, max the coordinator's 1");
  fs.writeFileSync(path.join(dir, PACING_FILE), JSON.stringify({mode: "x", max: 40, onPace: 40, ahead: 5, pauseAt: "x"}));
  assert.deepEqual(readPacing(dir, 2, 90), {mode: "auto", max: 2, onPace: 2, ahead: 5, pauseAt: 90, pin: null, saved: true}, "a bad value: its default; the others kept");
  fs.writeFileSync(path.join(dir, PACING_FILE), JSON.stringify({mode: "pin", max: 3, pauseAt: 95}));
  assert.equal(readPacing(dir, 1).mode, "auto", "pin mode with no pin: Auto");
  writePacing(dir, {mode: "pin", max: 3, onPace: 1, ahead: 1, pauseAt: 95, pin: {count: 2, until: 9e12}});
  assert.deepEqual(readPacing(dir, 1).pin, {count: 2, until: 9e12});
  fs.writeFileSync(path.join(dir, PACING_FILE), "{not json");
  assert.equal(readPacing(dir, 1).saved, false);
});

test("coordinator.md's `- pause new work at: 95%` under ## Limits; none (or elsewhere): null", () => {
  assert.equal(queuePauseOf("# c\n\n## Limits\n\n- workers: 1\n- pause new work at: 95%\n"), 95);
  assert.equal(queuePauseOf("## Limits\n- Pause new work at: 90\n"), 90);
  assert.equal(queuePauseOf("## Limits\n- workers: 3\n"), null);
  assert.equal(queuePauseOf("## Other\n- pause new work at: 95%\n"), null);
});

test("a change: whole numbers in range, only the known keys; one value never moves another", () => {
  const cur = {mode: "manual", max: 3, onPace: 2, ahead: 2, pauseAt: 95, pin: null}, base = {mode: "manual", max: 3, pin: null};
  assert.deepEqual(pacingChange(cur, {onPace: 3}).pacing, {...base, onPace: 3, ahead: 2, pauseAt: 95});
  assert.deepEqual(pacingChange(cur, {onPace: 1}).pacing, {...base, onPace: 1, ahead: 2, pauseAt: 95});
  assert.deepEqual(pacingChange(cur, {ahead: 0}).pacing, {...base, onPace: 2, ahead: 0, pauseAt: 95});
  assert.deepEqual(pacingChange(cur, {pauseAt: 100}).pacing, {...base, onPace: 2, ahead: 2, pauseAt: 100});
  assert.deepEqual(pacingChange(cur, {ahead: 3}).pacing, {...base, onPace: 2, ahead: 3, pauseAt: 95});
  assert.deepEqual(pacingChange(cur, {max: 5}).pacing, {...base, max: 5, onPace: 2, ahead: 2, pauseAt: 95});
  assert.equal(pacingChange(cur, {max: 0}).status, 400);
  assert.equal(pacingChange(cur, {max: 10}).status, 400);
  assert.equal(pacingChange(cur, {ahead: 10}).status, 400);
  assert.equal(pacingChange(cur, {onPace: 0}).status, 400);
  assert.equal(pacingChange(cur, {onPace: 1.5}).status, 400);
  assert.equal(pacingChange(cur, {pauseAt: 40}).status, 400);
  assert.equal(pacingChange(cur, {workers: 2}).status, 400);
  assert.equal(pacingChange(cur, {}).status, 400);
});

test("the pause takes every number the board's buttons can reach (to-do #3734)", () => {
  const cur = {mode: "auto", max: 3, onPace: 1, ahead: 1, pauseAt: 95, pin: null};
  for (const pauseAt of [50, 55, 70, 75, 85, 90, 91, 95, 96, 97, 98, 99, 100]) assert.equal(pacingChange(cur, {pauseAt}).pacing?.pauseAt, pauseAt, String(pauseAt));
});

test("override (story #505): mode auto or manual; a pin sets pin mode until a time still ahead, at most a week; auto or manual ends it; an off bridge needs a mode first", () => {
  const now = 1e12, H = 3600e3;
  const cur = {mode: "auto", max: 3, onPace: 1, ahead: 1, pauseAt: 95, pin: null};
  assert.equal(pacingChange(cur, {mode: "manual"}).pacing.mode, "manual");
  const pinned = pacingChange(cur, {pin: {count: 2, until: now + 4 * H}}, now).pacing;
  assert.deepEqual({mode: pinned.mode, pin: pinned.pin, max: pinned.max}, {mode: "pin", pin: {count: 2, until: now + 4 * H}, max: 3});
  assert.equal(pacingChange(cur, {pin: {count: 0, until: now + H}}, now).pacing.pin.count, 0, "0: no new workers until then");
  assert.deepEqual(pacingChange(pinned, {mode: "auto"}, now).pacing, {...cur}, "back to Auto: the pin goes");
  assert.equal(pacingChange(pinned, {pauseAt: 90}, now).pacing.mode, "pin", "a pause change keeps the pin");
  assert.equal(pacingChange(cur, {pin: {count: 2, until: now - 1}}, now).status, 400, "a time gone");
  assert.equal(pacingChange(cur, {pin: {count: 2, until: now + PIN_MAX_MS + H}}, now).status, 400, "over a week");
  assert.equal(pacingChange(cur, {pin: {count: 10, until: now + H}}, now).status, 400);
  assert.equal(pacingChange(cur, {pin: {count: 2}}, now).status, 400);
  assert.equal(pacingChange(cur, {mode: "pin"}, now).status, 400, "pin mode comes with a pin");
  assert.equal(pacingChange(cur, {mode: "off"}, now).status, 400, "off is only ever unsaved");
  assert.equal(pacingChange(cur, {mode: "auto", pin: {count: 1, until: now + H}}, now).status, 400);
  const off = {mode: "off", max: 3, onPace: 3, ahead: 3, pauseAt: 100, pin: null};
  assert.equal(pacingChange(off, {max: 2}, now).status, 400, "a count alone never opts a bridge in");
  assert.equal(pacingChange(off, {mode: "auto"}, now).pacing.mode, "auto");
  assert.equal(pacingChange(off, {pin: {count: 1, until: now + H}}, now).pacing.mode, "pin");
});

test("autoCount (story #505): under pace up to max, on pace about half, over pace down to 1; a used-up week 0; week start and end; no reading: max", () => {
  assert.equal(autoCount({max: 3, usedNow: 38, evenNow: 52}).count, 2, "the brief's example: 38% used, 52% gone -> 2 of 3");
  assert.equal(autoCount({max: 4, usedNow: 20, evenNow: 60}).count, 4, "well under pace: max");
  assert.equal(autoCount({max: 4, usedNow: 50, evenNow: 50}).count, 2, "on pace: half");
  assert.equal(autoCount({max: 4, usedNow: 50, evenNow: 50}).headroom, 0.5);
  assert.equal(autoCount({max: 4, usedNow: 80, evenNow: 50}).count, 1, "over pace: 1");
  assert.equal(autoCount({max: 9, usedNow: 94, evenNow: 40}).count, 1, "far over pace: still 1 (the pause % stops work, Auto never does alone)");
  assert.equal(autoCount({max: 3, usedNow: 100, evenNow: 40}).count, 0, "used up: 0");
  assert.equal(autoCount({max: 4, usedNow: 0, evenNow: 0}).count, 2, "week start, nothing used: on pace, half");
  assert.equal(autoCount({max: 4, usedNow: 3, evenNow: 1}).count, 2, "week start, a little ahead: still about half");
  assert.equal(autoCount({max: 4, usedNow: 70, evenNow: 99.95}).count, 4, "the week's last minutes with use left: spend it");
  assert.equal(autoCount({max: 4, usedNow: 70, evenNow: 100}).count, 4, "time all gone: no division by zero");
  assert.equal(autoCount({max: 4, usedNow: 92, evenNow: 90}).count, 2, "week end on pace: half");
  assert.deepEqual(autoCount({max: 3, usedNow: null, evenNow: null}), {count: 3, raw: null, headroom: null}, "no reading: max");
  for (let used = 0; used <= 99; used += 3) for (let gone = 0; gone <= 100; gone += 7) {
    const c = autoCount({max: 5, usedNow: used, evenNow: gone}).count;
    assert.ok(c >= 1 && c <= 5, `${used}/${gone} -> ${c}`);
  }
  assert.equal(autoCount({max: 1, usedNow: 80, evenNow: 30}).count, 1, "home's max 1: always 1 until the pause");
});

test("autoCount hysteresis (story #505): near a boundary the last count holds; well past it, the count moves", () => {
  // max 4, gone 50%: raw = 4 × (1 - u) / 0.5 / 2 = 4 × (1 - u). Boundary between 2 and 3 at raw 2.5 (u = 37.5%).
  assert.equal(autoCount({max: 4, usedNow: 37, evenNow: 50}).count, 3, "raw 2.52, no prev: 3");
  assert.equal(autoCount({max: 4, usedNow: 37, evenNow: 50, prev: 2}).count, 2, "raw 2.52 from 2: holds 2");
  assert.equal(autoCount({max: 4, usedNow: 38, evenNow: 50, prev: 3}).count, 3, "raw 2.48 from 3: holds 3");
  assert.equal(autoCount({max: 4, usedNow: 33, evenNow: 50, prev: 2}).count, 3, "raw 2.68 from 2: past the margin, 3");
  assert.equal(autoCount({max: 4, usedNow: 42, evenNow: 50, prev: 3}).count, 2, "raw 2.32 from 3: past the margin, 2");
  assert.equal(autoCount({max: 4, usedNow: 10, evenNow: 50, prev: 2}).count, 4, "a big move: straight to it");
  assert.equal(autoCount({max: 2, usedNow: 37, evenNow: 50, prev: 3}).count, 1, "a prev over a lowered max is ignored");
  // a run of readings wobbling across the boundary: one change, not a flap
  let prev = null; const seen = [];
  for (const u of [36, 37.4, 37.6, 37.3, 37.8, 37.2, 37.9, 38.2, 37.5]) { prev = autoCount({max: 4, usedNow: u, evenNow: 50, prev}).count; seen.push(prev); }
  assert.deepEqual([...new Set(seen)], [3], "it wobbles about 37.5% and holds 3");
});

test("the count now: paused at or over the pause in every mode; manual: the ahead count when ahead, else the on-pace count; Never (100) never pauses", () => {
  const r = {mode: "manual", onPace: 3, ahead: 1, pauseAt: 95};
  assert.deepEqual(pacingLimit(r, {status: "on track", usedNow: 50}), {limit: 3, rule: "on pace", mode: "manual"});
  assert.deepEqual(pacingLimit(r, {status: "behind", usedNow: 10}), {limit: 3, rule: "on pace", mode: "manual"});
  assert.deepEqual(pacingLimit(r, {status: "ahead", usedNow: 80}), {limit: 1, rule: "ahead", mode: "manual"});
  assert.deepEqual(pacingLimit(r, {status: "ahead", usedNow: 95}), {limit: 0, rule: "paused", mode: "manual"});
  assert.deepEqual(pacingLimit(r, {status: "none", usedNow: null}), {limit: 3, rule: "on pace", mode: "manual"}, "no weekly reading: on pace");
  assert.deepEqual(pacingLimit({...r, pauseAt: 100}, {status: "spent", usedNow: 100}), {limit: 3, rule: "on pace", mode: "manual"});
});

test("the count now by mode (story #505): auto follows the week; a pin holds until its time, then auto; off is never limited; the pause applies to all opted-in modes", () => {
  const now = 1e12, H = 3600e3, week = {status: "on track", usedNow: 38, evenNow: 52};
  const auto = {mode: "auto", max: 3, onPace: 1, ahead: 1, pauseAt: 95, pin: null};
  assert.deepEqual({...pacingLimit(auto, week, {now}), raw: undefined}, {limit: 2, rule: "auto", mode: "auto", raw: undefined});
  assert.equal(pacingLimit(auto, {status: "behind", usedNow: 10, evenNow: 60}, {now}).limit, 3, "under pace: max");
  assert.equal(pacingLimit(auto, {status: "ahead", usedNow: 80, evenNow: 40}, {now}).limit, 1, "over pace: 1");
  assert.equal(pacingLimit({...auto, max: 4}, {status: "on track", usedNow: 37.6, evenNow: 50}, {now, prev: 3}).limit, 3, "the queue's last count holds near a boundary");
  assert.deepEqual(pacingLimit(auto, {status: "ahead", usedNow: 96, evenNow: 80}, {now}), {limit: 0, rule: "paused", mode: "auto"});
  const pin = {...auto, mode: "pin", pin: {count: 0, until: now + H}};
  assert.deepEqual(pacingLimit(pin, week, {now}), {limit: 0, rule: "pin", mode: "pin", until: now + H}, "pinned at 0 until then");
  assert.equal(pacingLimit({...pin, pin: {count: 5, until: now + H}}, week, {now}).limit, 5, "a pin may go over max");
  assert.equal(pacingLimit(pin, week, {now: now + H}).rule, "auto", "the pin's time comes: Auto again");
  assert.equal(pacingLimit(pin, week, {now: now + H}).mode, "auto");
  assert.equal(pacingLimit(pin, {status: "ahead", usedNow: 96, evenNow: 80}, {now}).rule, "paused", "the pause applies under a pin too");
  const off = {mode: "off", max: 3, onPace: 3, ahead: 3, pauseAt: PAUSE_NEVER, pin: null};
  for (const w of [week, {status: "ahead", usedNow: 99, evenNow: 10}, {status: "spent", usedNow: 100, evenNow: 50}, {status: "none", usedNow: null}])
    assert.deepEqual(pacingLimit(off, w, {now}), {limit: 3, rule: "off", mode: "off"}, "the work bridge (#2162): never limited");
});

test("bridge: per bridge in its state folder; GET /v1/pacing; changed from the board, never a web page", async t => {
  const b = await addonsBridge(t, {env: {CLAUDE_CONFIG_DIR: "", BRIDGE_COORDINATOR_FILE: ""}});
  let v = (await b.local("GET", "/v1/pacing")).json;
  assert.equal(v.saved, false); assert.equal(v.pauseAt, PAUSE_NEVER, "no config: never paused"); assert.equal(v.rule, "off"); assert.equal(v.mode, "off");
  const page = await b.req("POST", "/v1/pacing", {"content-type": "application/json", origin: "http://example.com", "sec-fetch-site": "cross-site"}, {onPace: 2});
  assert.equal(page.status, 403, "a web page may not");
  const unpaired = await b.app("POST", "/v1/pacing", {mode: "manual"});
  assert.deepEqual([unpaired.status, unpaired.json.error.code], [403, "person-proof"], "the app's board, never paired: refused");
  const appBoard = {"x-nr-board": "app", "content-type": "application/json"};
  assert.equal((await b.req("POST", "/v1/pacing", {...appBoard, ...pairedApp(b.state), "x-nr-app-key": "x".repeat(43)}, {mode: "manual"})).status, 403, "a forged key: refused");
  assert.equal((await b.local("GET", "/v1/pacing")).json.mode, "off", "nothing saved by a refusal");
  assert.equal((await b.keyed("POST", "/v1/pacing", {onPace: 2, cookie: "x"})).status, 400);
  assert.equal((await b.keyed("POST", "/v1/pacing", {onPace: 2})).status, 400, "off: a mode first");
  let r = await b.keyed("POST", "/v1/pacing", {mode: "manual"});
  assert.equal(r.status, 200, r.text);
  r = await b.keyed("POST", "/v1/pacing", {onPace: 2});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual({mode: r.json.mode, onPace: r.json.onPace, saved: r.json.saved, limit: r.json.limit}, {mode: "manual", onPace: 2, saved: true, limit: 2});
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(b.state, PACING_FILE), "utf8"))).sort(), ["ahead", "max", "mode", "onPace", "pauseAt"]);
  v = (await b.local("GET", "/v1/pacing")).json;
  assert.equal(v.onPace, 2);
  r = await b.keyed("POST", "/v1/pacing", {mode: "auto"});
  assert.deepEqual({mode: r.json.mode, rule: r.json.rule, limit: r.json.limit}, {mode: "auto", rule: "auto", limit: 3}, "Auto with no weekly reading: max (the coordinator's 3)");
  const until = Date.now() + 3600e3;
  r = await b.keyed("POST", "/v1/pacing", {pin: {count: 1, until}});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual({mode: r.json.mode, rule: r.json.rule, limit: r.json.limit, pin: r.json.pin}, {mode: "pin", rule: "pin", limit: 1, pin: {count: 1, until}});
  const q = (await b.local("GET", "/v1/queue-ready")).json;
  assert.equal(q.limit, 1, "the Stop hook's count follows the pin");
  r = await b.keyed("POST", "/v1/pacing", {mode: "auto"});
  assert.equal(r.json.pin, undefined, "back to Auto: no pin");
});

test("to-do #2489: a paired device's board (his phone or iPad, away from the Mac) changes the pacing; the change holds", async t => {
  const b = await addonsBridge(t, {env: {CLAUDE_CONFIG_DIR: "", BRIDGE_COORDINATOR_FILE: ""}});
  const paired = {"x-nr-board": "app", "content-type": "application/json", ...pairedApp(b.state, {device: "iphone-1"})};
  let r = await b.req("POST", "/v1/pacing", paired, {mode: "manual"});
  assert.equal(r.status, 200, r.text);
  r = await b.req("POST", "/v1/pacing", paired, {onPace: 2});
  assert.deepEqual({mode: r.json.mode, onPace: r.json.onPace, limit: r.json.limit}, {mode: "manual", onPace: 2, limit: 2});
  assert.equal((await b.local("GET", "/v1/queue-ready")).json.limit, 2, "the coordinator's count follows the phone's change");
  const until = Date.now() + 4 * 3600e3;
  r = await b.req("POST", "/v1/pacing", paired, {pin: {count: 2, until}});
  assert.deepEqual({mode: r.json.mode, limit: r.json.limit}, {mode: "pin", limit: 2}, "Pin from the phone");
  r = await b.req("POST", "/v1/pacing", paired, {mode: "auto"});
  assert.equal(r.json.mode, "auto", "Auto from the phone");
  assert.match(b.out(), /pacing: auto.*\(from the app board\)/);
  const other = await b.req("POST", "/v1/pacing", {...paired, "x-nr-device": "ipad-2"}, {mode: "manual"});
  assert.equal(other.status, 403, "another device with that key: refused");
});
