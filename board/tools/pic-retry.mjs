// board/tools/pic-retry.mjs (to-do #3784): a picture that did not load loads by itself once it can. Starts a THROWAWAY
// bridge (its own port and temp state dir; never 8787 or 8788) with made-up pictures and walks the chat in a headless
// browser under a finger at 1194 x 834 and 375 x 812:
//   the connection lost while the pictures load: "Loading picture", and they come by themselves once it is back; a few
//   tries, slower each time, never two for one picture at a time, then "Tap to load it again"; a tap, the app coming to
//   the front, the network coming back and the picture scrolled into view each load it; a file that is gone is asked for
//   once; the box keeps the picture's shape, so nothing moves; the full-screen viewer and the Pictures tab say the same.
//   node board/tools/pic-retry.mjs [port=24784] [out dir=pic-retry-shots] [--quick]
// --quick: only the first step (the bug itself). Exit 1 on a failure.
import {spawn} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {pngOf} from "./seed.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24784), out = path.resolve(args[1] || "pic-retry-shots"), quick = process.argv.includes("--quick");
if (port === 8787 || port === 8788) { console.error("pic-retry.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-pic-retry-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(0));

const PICS = {img_tall000: [750, 1620], img_wide000: [1200, 500], img_small00: [96, 64], img_gone000: [800, 600], img_smgone0: [96, 64]};
const SHOT = "2026-12-20T10-00-00-000Z.png"; // his own: its size is not known before it loads
function seed() {
  const state = path.join(dir, "jobs", "state"), now = Date.now();
  for (const d of ["images", "shots"]) fs.mkdirSync(path.join(state, d), {recursive: true});
  for (const [id, [w, h]] of Object.entries(PICS)) if (!/gone/.test(id)) fs.writeFileSync(path.join(state, "images", id + ".png"), pngOf(w, h));
  fs.writeFileSync(path.join(state, "shots", SHOT), pngOf(640, 480));
  const im = id => ({id, w: PICS[id][0], h: PICS[id][1]});
  const say = (id, text, ids = []) => ({id, t: now - (60 - id) * 60000, app: "chat", from: "terminal", text, ...(ids.length ? {images: ids.map(im)} : {})});
  const notes = [];
  for (let i = 1; i <= 24; i++) notes.push(say(i, `Note ${i} about the garden scene. It is on its way; nothing waits on you.`));
  notes.push(say(25, "The new title screen on the phone, and the chart of this week.", ["img_tall000", "img_wide000"]));
  notes.push(say(26, "A small one, and one whose file is gone.", ["img_small00", "img_smgone0", "img_gone000"]));
  const msg = {id: 1, t: now - 34 * 60000 - 500, receivedAt: now, app: "chat", acked: now, deliveredAt: now, readAt: now, answered: now, device: "board", text: `Here is mine\n(screenshot: ${path.join(state, "shots", SHOT)})`, shot: null};
  fs.writeFileSync(path.join(state, "inbox.json"), JSON.stringify({last: notes.length, notes}));
  fs.writeFileSync(path.join(state, "terminal.json"), JSON.stringify({last: 1, msgs: [msg]}));
}
const startBridge = () => new Promise((ok, bad) => {
  const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
  const on = d => { text = (text + d).slice(-4000); if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
  c.stdout.on("data", on); c.stderr.on("data", on);
  c.on("exit", code => { clearTimeout(t); bad(new Error("bridge exited " + code + ": " + text.slice(-400))); });
});
const fails = [], check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) fails.push(what); return ok; };

async function main() {
  seed();
  child = await startBridge();
  const origin = `http://127.0.0.1:${port}`, url = origin + "/board/#/chat";
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(), ev = s => b.evalJs(s);
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(s.data, "base64")); };
  const waitFor = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return Date.now() - t0 || 1; await sleep(50); } return 0; };
  const id = t => `document.querySelector('[data-testid="${t}"]')`, pic = p => id("ai.image." + p);
  const tap = async el => {
    const r = await ev(`(() => { const e = ${el}; if (!e) return null; const q = e.getBoundingClientRect(); return {x: q.left + q.width / 2, y: q.top + q.height / 2, w: q.width, h: q.height}; })()`);
    if (!r) { check(false, "a tap reaches " + el); return null; }
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: r.x, y: r.y}]}); await sleep(30); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
    return r;
  };
  // every picture asked for: when, how many of one at a time, how many at a time overall
  const asked = {}, flying = new Map(); let most = 0, double = 0, read = 0;
  const picOf = u => (/\/v1\/(?:images|shots)\/([^?]+)/.exec(u) || [])[1];
  const count = () => {
    for (; read < b.events.length; read++) {
      const {method, params: p} = b.events[read];
      if (method === "Network.requestWillBeSent" && p.request.method === "GET") {
        const k = picOf(p.request.url); if (!k) continue;
        if ([...flying.values()].includes(k)) double++;
        flying.set(p.requestId, k); (asked[k] ||= []).push(p.timestamp); most = Math.max(most, flying.size);
      } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") flying.delete(p.requestId);
    }
  };
  const reset = () => { count(); for (const k of Object.keys(asked)) delete asked[k]; most = double = 0; };
  const cut = on => b.send("Network.setBlockedURLs", {urls: on ? ["*/v1/images/*", "*/v1/shots/*"] : []});
  const words = p => ev(`(${pic(p)} || {}).textContent || ""`), here = p => `!!${pic(p)} && !!${pic(p)}.querySelector("img") && ${pic(p)}.querySelector("img").naturalWidth > 0`;
  const box = p => ev(`(() => { const q = ${pic(p)}.getBoundingClientRect(); return [Math.round(q.width), Math.round(q.height)].join("x"); })()`);
  const all = ["img_tall000", "img_wide000", "img_small00", SHOT], allHere = all.map(here).map(x => `(${x})`).join(" && ");
  const online = () => ev(`(window.dispatchEvent(new Event("online")), true)`);
  // his own scroll (a wheel turn: the log follows its end until he moves it), the picture in the middle of the list
  const toView = async p => { for (let i = 0; i < 40; i++) {
    const r = await ev(`(() => { const l = ${id("ai.chat.log")}.getBoundingClientRect(), q = ${pic(p)}.getBoundingClientRect(); return {x: l.left + l.width / 2, y: l.top + l.height / 2, d: (q.top + q.height / 2) - (l.top + l.height / 2), st: ${id("ai.chat.log")}.scrollTop}; })()`);
    if (Math.abs(r.d) < 60) return true;
    await b.send("Input.dispatchMouseEvent", {type: "mouseWheel", x: r.x, y: r.y, deltaX: 0, deltaY: Math.max(-400, Math.min(400, r.d))}); await sleep(120);
  } return false; };
  const stopped = p => `${pic(p)}.classList.contains("pic-again")`;
  try {
    await b.send("Network.enable");
    for (const [w, h, name] of quick ? [[1194, 834, "ipad"]] : [[1194, 834, "ipad"], [375, 812, "iphone"]]) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: true});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
      const open = async () => {
        await b.send("Page.navigate", {url: "about:blank"});
        await b.send("Storage.clearDataForOrigin", {origin, storageTypes: "indexeddb"});
        await cut(true); reset();
        await b.send("Page.navigate", {url});
        return waitFor(`!!${pic("img_small00")}`);
      };
      check(await open(), `${name}: the chat is drawn, the pictures cut off`);
      await sleep(1200);
      check(/^Loading picture/.test(await words("img_tall000")), `${name}: a picture that failed is still being loaded: "${await words("img_tall000")}"`);
      const before = await box("img_tall000"); await shot(name + "-loading");
      await cut(false);
      const back = await waitFor(allHere, 12000);
      check(back, `${name}: the connection is back and every picture came by itself after ${back} ms ("${await words("img_tall000")}")`);
      check(await box("img_tall000") === before, `${name}: its box is the picture's own (${before} then ${await box("img_tall000")})`);
      await shot(name + "-back");
      if (quick || !back) continue;
      // the file that is gone: asked for once
      await waitFor(`/gone/.test(${pic("img_gone000")}.textContent)`, 8000);
      check(await words("img_gone000") === "This picture is gone", `${name}: a file that is gone says so: "${await words("img_gone000")}"`);
      await shot(name + "-gone");
      reset(); await online(); await sleep(3500); count();
      check(!asked.img_gone000, `${name}: and is not asked for again`);

      // cut off for good: a few tries, slower each time, then the box to tap
      check(await open(), `${name}: opened again, cut off`);
      const gaveUp = await waitFor(all.map(stopped).join(" && "), 90000); count();
      check(gaveUp, `${name}: after ${Math.round(gaveUp / 1000)} s it stops trying`);
      const t = asked.img_tall000 || [], gaps = t.slice(1).map((x, i) => x - t[i]);
      check(t.length >= 4 && t.length <= 6 && gaps.every((g, i) => i === 0 || g > gaps[i - 1]), `${name}: ${t.length} tries, ${gaps.map(g => g.toFixed(1)).join(", ")} s apart`);
      check(most <= 2 && double === 0, `${name}: at most ${most} requests at a time, never two for one picture (${double})`);
      for (const p of ["img_tall000", "img_wide000", SHOT]) check(await words(p) === "Tap to load it again", `${name}: ${p}: "${await words(p)}"`);
      check(/Tap to load it again/.test(await ev(`${pic("img_small00")}.getAttribute("aria-label")`)), `${name}: a picture too small for the words says it to a screen reader`);
      check(await box("img_tall000") === before, `${name}: the box to tap has the picture's own shape too`);
      const bare = await ev(`(() => { const out = []; for (const e of document.querySelectorAll(".pic.pic-again:not(.tiny)")) { const q = e.getBoundingClientRect(), t = e.querySelector(".pic-word"); if (t && t.getClientRects().length && (t.scrollWidth > t.clientWidth + 1 || t.getBoundingClientRect().height > q.height)) out.push(e.dataset.testid); } return out; })()`);
      check(bare.length === 0, `${name}: the words fit their boxes ${bare}`);
      check(await toView("img_tall000"), `${name}: scrolled to the tall one`); await sleep(400);
      await shot(name + "-tap"); await toView("img_small00"); await sleep(300); await shot(name + "-tap-small"); await toView("img_tall000"); await sleep(300);
      reset(); await cut(false); await sleep(1500); count();
      check(Object.keys(asked).length === 0, `${name}: it is quiet until something happens`);
      await tap(pic("img_tall000"));
      check(await waitFor(here("img_tall000"), 4000), `${name}: a tap loads it`);
      check(!(await ev(here("img_wide000"))) && !(await ev(`!!${id("board.picViewer")}`)), `${name}: only that one, and nothing opens`);
      // full screen beside it: the same words, and its own tap
      await cut(true); await tap(pic("img_tall000")); await sleep(500);
      await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "ArrowRight", code: "ArrowRight"}); await b.send("Input.dispatchKeyEvent", {type: "keyUp", key: "ArrowRight", code: "ArrowRight"});
      const again = `document.querySelector(".pic-viewer-slide.cur .pic-again")`;
      check(await waitFor(`!!${again} && ${again}.textContent === "Tap to load it again"`, 8000), `${name}: full screen it says the same`); await sleep(400); await shot(name + "-viewer");
      await cut(false); const vt = await tap(again); check(vt && vt.h >= 44, `${name}: ${vt && Math.round(vt.w)}x${vt && Math.round(vt.h)} to tap full screen`);
      check(await waitFor(`!!document.querySelector(".pic-viewer-slide.cur img") && document.querySelector(".pic-viewer-slide.cur img").naturalWidth > 0`, 4000), `${name}: and a tap loads it there`);
      await tap(id("board.picViewer.close")); await sleep(300);
      // the app comes to the front: at once
      check(!(await ev(here("img_small00"))), `${name}: the others still wait`); reset();
      await ev(`(document.dispatchEvent(new Event("visibilitychange")), true)`);
      const front = await waitFor(allHere, 4000); check(front, `${name}: the app to the front: the rest are here after ${front} ms`); count();
      check(most <= 2 && double === 0 && Object.values(asked).every(t => t.length === 1), `${name}: each asked for once, ${most} at a time`);

      // scrolled away and back
      await open(); await waitFor(`${stopped("img_wide000")} && ${stopped("img_tall000")}`, 90000);
      for (let i = 0; i < 8; i++) { await b.send("Input.dispatchMouseEvent", {type: "mouseWheel", x: w - 100, y: h / 2, deltaX: 0, deltaY: -500}); await sleep(120); }
      await sleep(5000); check(!(await ev(here("img_wide000"))), `${name}: scrolled away it waits`); await cut(false);
      await toView("img_wide000");
      const seen = await waitFor(here("img_wide000"), 14000); check(seen, `${name}: scrolled into view it loads after ${seen} ms`);

      // the Pictures tab
      await open(); await sleep(1200); // the bars above settle
      await tap(`[...document.querySelectorAll('[data-testid$="chat.pictures"]')].find(e => e.getClientRects().length)`);
      const tiles = `[...document.querySelectorAll(".pic-tile")]`;
      check(await waitFor(`${tiles}.length === 6 && /Loading picture/.test(${tiles}[3].textContent)`, 8000), `${name}: the Pictures tab: a tile that failed is still loading`);
      check(await waitFor(`${tiles}.every(t => /Tap to load|gone/.test(t.textContent))`, 90000), `${name}: then "${await ev(`${tiles}.map(t => t.textContent).join(" | ")`)}"`);
      await shot(name + "-grid");
      await cut(false); await online();
      check(await waitFor(`${tiles}.filter(t => t.querySelector("img")).length === 4`, 6000), `${name}: the network is back: the tiles are here`);
      check(await waitFor(`${tiles}.some(t => t.textContent === "This picture is gone")`, 4000), `${name}: the gone one says so there too`);
    }
  } finally { await b.close(); }
  console.log(fails.length ? `${fails.length} failed` : "all passed");
  process.exitCode = fails.length ? 1 : 0;
}
main().then(() => process.exit(), e => { console.error(e); process.exit(1); });
