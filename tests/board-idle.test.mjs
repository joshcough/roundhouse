// tests/board-idle.test.mjs — to-do #3954 (the phone got hot): a board nobody touches rests. On a full, made-up board
// (board/tools/battery.mjs) in headless Chromium: it draws only when its clock takes a step or something changed, paints
// only what moved, sets no fast timers and asks the bridge one round every 3 s; off the screen it asks nothing at all. Counts, not
// times, so a busy machine changes nothing. Skipped where there is no headless browser and while bridge/board is older than
// board/ (main's CI rebuilds it after the merge).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {browser, measure, openScreen, prepare, withBoard} from "../board/tools/battery.mjs";
import {launch} from "../board/tools/shots.mjs";
import {sourceHash} from "../board/tools/stamp.mjs";
import {testPort} from "./helpers/port.mjs";

const why = !browser().some(b => fs.existsSync(b)) ? "no headless browser here"
  : fs.readFileSync(new URL("../bridge/board/SOURCE", import.meta.url), "utf8").trim() !== sourceHash() ? "bridge/board is older than board/: main's CI rebuilds it after the merge" : false;
const SECS = 20, ROUNDS = 60 / 3 + 3; // a minute's rounds, and the part of one at each end

test("an idle board draws, paints, polls and wakes no more than it has to; off the screen it is silent", {skip: why, timeout: 180000}, async () => {
  await withBoard(testPort(), async w => {
    const b = await launch(browser(), 20000, process.platform === "linux" ? ["--no-sandbox"] : []);
    try {
      await prepare(b);
      for (const screen of ["chat", "work"]) {
        await openScreen(b, w.port, screen, {slow: 1});
        const r = await measure(b, SECS), at = `${screen}: ${JSON.stringify(r)}`;
        assert.ok(r.draws > 0, `the draws are counted (${at})`);
        assert.ok(r.draws <= 15, `drawn at most every 10 s, and for what changed: ${r.draws} a minute (${at})`);
        assert.ok(r.paints <= 30, `painted only when an age ("20m") moves on, never every second: ${r.paints} a minute (${at})`);
        assert.ok(r.dom <= 60, `the page stays as it is: ${r.dom} changes a minute (${at})`);
        assert.ok(r.timers <= 75, `one clock a second and little else: ${r.timers} timers a minute (${at})`);
        assert.equal(r.frames, 0, `no frame loop (${at})`);
        assert.equal(r.animations, 0, `nothing moves (${at})`);
        for (const p of ["/v1/agents", "/v1/todos", "/v1/status", "/v1/board/thread"]) assert.ok((r.paths[p] || 0) * 60 / SECS <= ROUNDS, `${p}: at most every 3 s (${at})`);
      }
      // a change on the bridge still comes at once
      await w.report("a new line");
      const t0 = Date.now(), asked = b.events.length;
      while (!b.events.slice(asked).some(e => e.method === "Network.responseReceived" && /\/v1\/agents/.test(e.params.response.url)) && Date.now() - t0 < 8000) await new Promise(r => setTimeout(r, 50));
      assert.ok(Date.now() - t0 < 5000, "the board asked within a round");
      await b.evalJs("__hide(true)"); await new Promise(r => setTimeout(r, 4000));
      const off = await measure(b, SECS);
      assert.deepEqual(off.paths, {}, "off the screen nothing is asked for");
      assert.ok((off.drawn.board || 0) <= 1, `nor drawn, but for the clock's one step a minute (${JSON.stringify(off)})`);
      b.events.length = 0; await b.evalJs("__hide(false)"); await new Promise(r => setTimeout(r, 2500));
      assert.ok(b.events.some(e => e.method === "Network.requestWillBeSent" && /\/v1\/board\/thread/.test(e.params.request.url)), "back on the screen it asks at once");
    } finally { await b.close(); }
  });
});
