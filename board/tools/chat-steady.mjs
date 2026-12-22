// board/tools/chat-steady.mjs (to-do #2271): how far the chat moves under his eyes. Starts a THROWAWAY bridge (its own
// port and temp state dir; never 8787 or 8788), seeds 36 notes (five with pictures), and opens the board in headless
// Chrome as a phone (touch, 390x844 and 320x568). The bridge's answers come at slow-3G speed (a 2 s round trip plus
// 50 KB/s); the page's own files come at once, as from the app's bundle. Pictures are held 5 s more, so they land late.
// Safari and the app's WKWebView have no CSS scroll anchoring, so the run turns Chrome's off (overflow-anchor: none on
// everything): what is measured is the board's own keeping of the place.
// Each frame a recorder in the page notes:
//   at the bottom: the gap between the newest bubble's foot and the log's foot ("glue": it should never change), and
//     the path of the bubble that was newest at first paint (it should only move when a newer one comes: "follow")
//   scrolled back: the top of the bubble he was reading (it should never move: "drift"), and whether the pill shows
// Scenarios: cold open (nothing kept), cold open (kept), scrolled back while pictures and history land, resume
// (visibilitychange), a new note while scrolled back, a bridge restart (Reconnecting, then a refetch), a new note at the
// bottom, and a picture he sends at the bottom.
//   node board/tools/chat-steady.mjs [port=24631] [out dir=steady-shots] [--check] [--width=390|320] [--debug]
//   node board/tools/chat-steady.mjs [port] --serve   (the seeded bridge alone, to walk by hand)
// --check: exit 1 unless every number is 0 (drift and glue; 1 px is a device pixel of rounding at 2x) and the pill showed for the note that came while back.
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {pngOf} from "./seed.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const strict = process.argv.includes("--check");
const debug = process.argv.includes("--debug"); // each frame also notes the log's top, height, scrollTop and scrollHeight
const onlyW = (process.argv.find(a => a.startsWith("--width=")) || "").slice(8);
const port = +(args[0] || 24631);
const out = path.resolve(args[1] || "steady-shots");
if (port === 8787 || port === 8788) { console.error("chat-steady.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-steady-"));
let child = null;

function startBridge() {
  return new Promise((ok, bad) => {
    const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
    let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
    const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
    c.stdout.on("data", on); c.stderr.on("data", on);
    c.on("exit", code => { clearTimeout(t); if (!/jobs:/.test(text)) bad(new Error("bridge exited " + code + ": " + text.slice(-400))); });
  });
}
async function stopBridge() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise(r => child.once("exit", r));
  child.kill(); await Promise.race([gone, sleep(4000)]);
  if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await gone; }
}
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
const cli = (...a) => { const r = spawnSync(process.execPath, [RUN, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); };

const WORDS = "The build is signed and the store record waits on you; nothing else is blocked, and the next step starts once it lands.";
function seedNotes() {
  const pics = path.join(dir, "pics"); fs.mkdirSync(pics, {recursive: true});
  const sizes = {6: [600, 400], 12: [300, 900], 18: [1200, 300], 24: [160, 96], 30: [800, 800]};
  for (let i = 1; i <= 36; i++) {
    const text = `Note ${i}: ` + WORDS.slice(0, 30 + (i * 37) % (WORDS.length - 30));
    const a = ["--say", text, "--app", "chat"];
    if (sizes[i]) { const f = path.join(pics, `p${i}.png`); fs.writeFileSync(f, pngOf(...sizes[i])); a.push("--image", f); }
    cli(...a);
  }
}

// The recorder: one rAF loop from the page's first frame. __steady.mode is set by the run ("bottom" or "back").
const RECORDER = `(() => {
  const S = window.__steady = {mode: "bottom", key: null, frames: [], first: null, pill: false, t0: performance.now()};
  const num = b => { const m = /Note (\\d+):/.exec(b.textContent || ""); return m ? +m[1] : null; };
  // sampled just after each frame is painted (a task posted from the frame's rAF runs after its layout, ResizeObserver
  // callbacks and paint): what he saw. A task that ran between that paint and the sample (an answer drawn, a picture
  // decoded) would show a layout not painted yet, which the board puts right before the next paint: such a sample is
  // skipped (dirty), and the next frame's is taken.
  let dirty = false;
  new MutationObserver(() => { dirty = true; }).observe(document, {subtree: true, childList: true, attributes: true, characterData: true});
  document.addEventListener("load", () => { dirty = true; }, true);
  // A size change (a picture decoded) lays out at once but is put right by the board's ResizeObserver before it is
  // painted: the recorder has its own, made after the board's (so it runs after it, on the state about to be painted),
  // and a post-paint sample that finds a size its observer has not seen yet is skipped too.
  const frame = () => { dirty = false; setTimeout(() => { if (!dirty) tick(true); requestAnimationFrame(frame); }, 0); };
  const sizes = log => { const n = log.querySelector(":scope > .chatlog-notes"); return Math.round(log.clientHeight) + "/" + Math.round(n ? n.getBoundingClientRect().height : 0); };
  const tick = (posted) => {
    try {
      const log = document.querySelector('[data-testid="ai.chat.log"]');
      if (log && log.__pin && S.roLog !== log) {
        S.roLog = log; S.seen = null;
        const ro = new ResizeObserver(() => { S.seen = sizes(log); tick(false); });
        ro.observe(log); const n = log.querySelector(":scope > .chatlog-notes"); if (n) ro.observe(n);
      }
      if (posted && log && S.roLog === log && S.seen !== null && sizes(log) !== S.seen) return;
      const bs = log ? [...log.querySelectorAll(".bubble:not(.typing)")] : [];
      if (log && bs.length && S.mode) {
        const lr = log.getBoundingClientRect(), t = Math.round(performance.now() - S.t0);
        if (S.first === null) S.first = t;
        let f;
        if (S.mode === "bottom") {
          const nb = bs[bs.length - 1];
          if (S.key === null) S.key = num(nb);
          const k = bs.find(b => num(b) === S.key);
          f = {gap: Math.round((lr.bottom - nb.getBoundingClientRect().bottom) * 10) / 10, top: k ? Math.round(k.getBoundingClientRect().top * 10) / 10 : null, newest: num(nb) || ("" + nb.className)};
        } else {
          const k = bs.find(b => num(b) === S.key);
          f = {top: k ? Math.round(k.getBoundingClientRect().top * 10) / 10 : null};
        }
        f.follow = log.dataset.follow;
        if (S.debug) { f.lt = Math.round(lr.top); f.lh = Math.round(lr.height); f.st = Math.round(log.scrollTop); f.sh = log.scrollHeight; }
        f.pill = !!document.querySelector('[data-testid="ai.chat.new"]');
        if (f.pill) S.pill = true;
        const sig = JSON.stringify(f);
        if (sig !== S.sig) { S.sig = sig; f.t = t; S.frames.push(f); }
      }
    } catch (e) { S.err = String(e); }
  };
  requestAnimationFrame(frame);
  if (${JSON.stringify(debug)}) { // every write of a chat log's scrollTop, with where it came from
    const d = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    S.writes = [];
    for (const k of ["pointerdown", "pointerup", "touchstart", "touchend", "keydown", "wheel", "focusin"]) document.addEventListener(k, e => { S.writes.push({t: Math.round(performance.now() - S.t0), event: k, type: e.pointerType || "", target: (e.target && e.target.tagName) || ""}); }, true);
    document.addEventListener("scroll", e => { const l = e.target; if (l && l.classList && l.classList.contains("chatlog")) S.writes.push({t: Math.round(performance.now() - S.t0), event: "scroll", st: Math.round(l.scrollTop)}); }, true);
    Object.defineProperty(Element.prototype, "scrollTop", {configurable: true, get() { return d.get.call(this); }, set(v) {
      if (!(this.classList && this.classList.contains("chatlog"))) { d.set.call(this, v); return; }
      const before = d.get.call(this); d.set.call(this, v);
      S.writes.push({t: Math.round(performance.now() - S.t0), before: Math.round(before), asked: Math.round(v), now: Math.round(d.get.call(this)), at: (new Error().stack || "").split("\\n").slice(2, 6).map(x => x.trim().slice(0, 80)).join(" < ")});
      if (S.writes.length > 400) S.writes.shift();
    }});
  }
  // WebKit has no scroll anchoring: off here too, so the board's own keeping is what shows
  const off = () => { const s = document.createElement("style"); s.textContent = "*{overflow-anchor:none !important}"; (document.head || document.documentElement).appendChild(s); };
  if (${JSON.stringify(!process.argv.includes("--anchoring"))}) { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", off); else off(); }
})()`;

// The numbers of one recording. bottom: glue = how far the newest bubble's foot left its place at the log's foot (its
// final gap), in px, over all frames after first paint; path = the sum of the first-newest bubble's moves. back: drift =
// the largest distance of his bubble from where it was when he stopped; path the same sum.
function numbers(rec, mode) {
  const fr = rec.frames.filter(f => f.top !== null || mode === "bottom");
  const moves = (k) => { let p = 0, n = 0; for (let i = 1; i < fr.length; i++) { const a = fr[i - 1][k], b = fr[i][k]; if (a !== null && b !== null && a !== undefined && b !== undefined && Math.abs(b - a) > 0.5) { p += Math.abs(b - a); n++; } } return {p: Math.round(p), n}; };
  if (mode === "bottom") {
    const end = fr.length ? fr[fr.length - 1].gap : 0;
    const glue = fr.reduce((m, f) => Math.max(m, Math.abs(f.gap - end)), 0);
    const tp = moves("top");
    return {firstPaintMs: rec.first, frames: fr.length, glue: Math.round(glue), gapMoves: moves("gap").n, path: tp.p, moves: tp.n, newest: fr.length ? fr[fr.length - 1].newest : null, pill: rec.pill};
  }
  const base = fr.length ? fr[0].top : 0;
  const drift = fr.reduce((m, f) => f.top === null ? m : Math.max(m, Math.abs(f.top - base)), 0);
  const tp = moves("top");
  return {frames: fr.length, drift: Math.round(drift), path: tp.p, moves: tp.n, lost: fr.some(f => f.top === null), pill: rec.pill};
}

async function main() {
  child = await startBridge();
  seedNotes();
  if (process.argv.includes("--serve")) { // the seeded bridge alone, for a person (or a reviewer) to walk; Ctrl-C stops it
    console.log(`board: http://127.0.0.1:${port}/board/#/chat  (a new note: node ${RUN} --say "..." --app chat --port ${port})`);
    await new Promise(() => {});
  }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const results = [];
  let holdImages = 5000, slow = true;
  // the bridge's answers at slow-3G speed; pictures later still
  const pump = (async () => {
    let seen = 0;
    for (;;) {
      for (; seen < b.events.length; seen++) {
        const e = b.events[seen];
        if (e.method !== "Fetch.requestPaused") continue;
        const p = e.params;
        (async () => {
          let len = 0;
          try { const body = await b.send("Fetch.getResponseBody", {requestId: p.requestId}); len = body.base64Encoded ? Math.floor(body.body.length * 3 / 4) : Buffer.byteLength(body.body); } catch {}
          const wait = slow ? 2000 + len / 50 + (/\/v1\/(images|shots)\//.test(p.request.url) ? holdImages : 0) : 0;
          await sleep(wait);
          try { await b.send("Fetch.continueRequest", {requestId: p.requestId}); } catch {}
        })();
      }
      if (b.closed) return;
      await sleep(20);
    }
  })();
  const url = `http://127.0.0.1:${port}/board/#/chat`;
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from(s.data, "base64")); return f; };
  const ev = s => b.evalJs(s);
  const record = async (mode, key = null) => ev(`(() => { const S = window.__steady; S.mode = ${JSON.stringify(mode)}; S.key = ${JSON.stringify(key)}; S.frames = []; S.sig = ""; S.first = null; S.debug = ${debug}; S.pill = false; S.t0 = performance.now(); return true; })()`);
  const take = () => ev(`JSON.parse(JSON.stringify(window.__steady))`);
  // the Chat tab on a phone (the board opens on the last tab; a cleared device on Work)
  const chatTab = async () => { for (let i = 0; i < 100; i++) { if (await ev(`(() => { const t = document.querySelector('[data-testid="board.tab.chat"]'); if (!t) return false; if (!t.classList.contains("sel")) t.click(); return true; })()`).catch(() => false)) return; await sleep(20); } };
  const open = async () => { await b.send("Page.navigate", {url: "about:blank"}); await b.send("Page.navigate", {url}); await chatTab(); };
  const painted = async (ms = 60000) => { for (let i = 0; i < ms / 100; i++) { if (await ev(`document.querySelectorAll('[data-testid="ai.chat.log"] .bubble').length > 0`).catch(() => false)) return true; await sleep(100); } return false; };
  // his scroll: the log moved so note k's top sits 120 px under the log's top (the scroll event the board hears)
  // his finger on the log while it moves (down, the log scrolled, up: no fling after), so the board hears that he scrolled (to-do #2271: only
  // his own scroll takes the chat off its end)
  const finger = async fn => {
    const box = await ev(`(() => { const r = document.querySelector('[data-testid="ai.chat.log"]').getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)}; })()`);
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: box.x, y: box.y}]});
    const r = await fn();
    await sleep(60);
    await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
    return r;
  };
  const scrollBackNow = k => ev(`(() => { const l = document.querySelector('[data-testid="ai.chat.log"]'); const n = [...l.querySelectorAll(".bubble")].find(x => (x.textContent || "").includes("Note ${k}:")); if (!n) return false; l.scrollTop += n.getBoundingClientRect().top - l.getBoundingClientRect().top - 120; l.dispatchEvent(new Event("scroll")); return true; })()`);
  const scrollBack = k => finger(() => scrollBackNow(k));
  // his drag may fling on: wait until the log holds still (300 ms), then put note k back where he reads it
  const settleBack = async k => { let last = -1; for (let i = 0, still = 0; i < 100 && still < 6; i++) { const t = await ev(`Math.round(document.querySelector('[data-testid="ai.chat.log"]').scrollTop)`); still = t === last ? still + 1 : 0; last = t; await sleep(50); } await scrollBackNow(k); };
  const vis = state => ev(`(() => { window.__vis = ${JSON.stringify(state)}; if (!window.__visHooked) { window.__visHooked = true; Object.defineProperty(document, "visibilityState", {configurable: true, get: () => window.__vis || "visible"}); Object.defineProperty(document, "hidden", {configurable: true, get: () => window.__vis === "hidden"}); } document.dispatchEvent(new Event("visibilitychange")); return true; })()`);
  const run = async (w, name, mode, fn, key = null, settle = 14000) => {
    await fn();
    if (mode === "back") await record(mode, key);
    await sleep(settle);
    const rec = await take();
    const n = numbers(rec, mode);
    n.shot = await shot(`${w}-${name}`);
    if (rec.err) n.err = rec.err;
    results.push({width: w, scenario: name, mode, ...n, trace: rec.frames.slice(0, 60), writes: (rec.writes || []).slice(-60)});
    console.log(`${w} ${name.padEnd(14)} ${JSON.stringify(n)}`);
    return rec;
  };
  let next = 37;
  try {
    await b.send("Fetch.enable", {patterns: [{urlPattern: "*/v1/*", requestStage: "Response"}]});
    await b.send("Page.addScriptToEvaluateOnNewDocument", {source: RECORDER});
    await b.send("Page.setBypassCSP", {enabled: true}); // the recorder's one style rule (overflow-anchor), nothing else
    for (const [w, h] of [[390, 844], [320, 568]].filter(([x]) => !onlyW || String(x) === onlyW)) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: true});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
      // 1. cold open, nothing kept on this device
      await b.send("Page.navigate", {url: "about:blank"});
      await b.send("Storage.clearDataForOrigin", {origin: `http://127.0.0.1:${port}`, storageTypes: "all"});
      await run(w, "cold-first", "bottom", async () => { await b.send("Page.navigate", {url}); await chatTab(); }, null, 22000); // the recorder starts in "bottom" mode with the page
      // 2. cold open again: what the board kept is drawn first, then the bridge's answer
      await run(w, "cold-kept", "bottom", open); // the recorder starts in "bottom" mode with the page
      // 3. open, and at first paint he scrolls back to note 20 while pictures (note 18's above him) and the first round land
      await run(w, "back-load", "back", async () => { await open(); await painted(); await sleep(150); await scrollBack(20); await settleBack(20); await sleep(30); }, 20, 16000);
      // 4. the app leaves the screen and comes back (visibilitychange: one round at once)
      await run(w, "back-resume", "back", async () => { await vis("hidden"); await sleep(1500); await vis("visible"); }, 20);
      // 5. a new note while he is back: nothing moves, the pill says so
      await run(w, "back-new", "back", async () => { cli("--say", `Note ${next++}: a new one while he reads back.`, "--app", "chat"); }, 20, 35000); // the next round on a slow link can take a while
      // 6. the bridge restarts (Reconnecting… in the header), then the board reads it all again
      await run(w, "back-restart", "back", async () => { await stopBridge(); await sleep(3000); child = await startBridge(); }, 20, 18000);
      // 7. at the bottom, a new note: the newest stays at the foot (the intended follow)
      await ev(`(() => { const p = document.querySelector('[data-testid="ai.chat.new"]'); if (p) p.click(); else { const l = document.querySelector('[data-testid="ai.chat.log"]'); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); } return true; })()`);
      await sleep(1500);
      await run(w, "bottom-new", "bottom", async () => { await record("bottom"); cli("--say", `Note ${next++}: a new one at the bottom, with a picture.`, "--image", path.join(dir, "pics", "p6.png"), "--app", "chat"); });
      // 8. at the bottom he sends a picture: the bubble, then its picture, land with the newest kept at the foot
      const pic = path.join(dir, "pics", "send.png"); fs.writeFileSync(pic, pngOf(900, 600));
      await run(w, "send-picture", "bottom", async () => {
        const doc = await b.send("DOM.getDocument", {depth: -1});
        const q = await b.send("DOM.querySelector", {nodeId: doc.root.nodeId, selector: '[data-testid="ai.chat.attach"] input[type="file"]'});
        await b.send("DOM.setFileInputFiles", {nodeId: q.nodeId, files: [pic]});
        await sleep(800);
        await record("bottom");
        await ev(`(() => { const c = document.querySelector('[data-testid="ai.chat.composer"]'); c.focus(); return true; })()`);
        await b.send("Input.insertText", {text: `Note ${next++}: here is the picture.`});
        await ev(`(document.querySelector('[data-testid="ai.chat.send"]').click(), true)`);
      }, null, 22000);
    }
  } finally {
    b.closed = true;
    await b.close();
    await stopBridge();
  }
  const file = path.join(out, "numbers.json");
  fs.writeFileSync(file, JSON.stringify(results, null, 1));
  console.log("numbers: " + file);
  if (strict) {
    const bad = results.filter(r => (r.mode === "back" && (r.drift > 1 || r.lost || (r.scenario === "back-new" && !r.pill))) || (r.mode === "bottom" && r.glue > 1));
    for (const r of bad) console.log(`FAILED ${r.width} ${r.scenario}`);
    process.exit(bad.length ? 1 : 0);
  }
}
await main();
process.exit(0);
