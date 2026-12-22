// board/tools/pic-viewer.mjs (to-do #2299): a chat picture full screen, and Save. Starts a THROWAWAY bridge (its own port
// and temp state; never 8787 or 8788), seeds a chat with a picture from Claude and one he sends, and walks it in headless
// Chrome at 390 and 320 px touch and 1280 px desktop:
//   a tap opens the viewer over the chat and nothing behind it moves (every bubble's box and the log's scroll, open and
//   closed again); Close and Save are 44 px under a finger and inside the screen; a double tap zooms in and out; a swipe
//   down closes it (touch); Escape closes it and the focus goes back to the picture (desktop); Save downloads the picture's
//   own bytes under its own name and type (desktop; a phone browser gets the share sheet, the app its own: specs).
//   node board/tools/pic-viewer.mjs [port=24641] [out dir=pic-viewer-shots] [--serve]
// Exit 1 on a failure. --serve: the seeded bridge alone, for a reviewer to walk.
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {pngOf} from "./seed.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24641);
const out = path.resolve(args[1] || "pic-viewer-shots");
if (port === 8787 || port === 8788) { console.error("pic-viewer.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-picview-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });

function startBridge() {
  return new Promise((ok, bad) => {
    const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
    let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
    const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
    c.stdout.on("data", on); c.stderr.on("data", on);
    c.on("exit", code => { clearTimeout(t); if (!/jobs:/.test(text)) bad(new Error("bridge exited " + code + ": " + text.slice(-400))); });
  });
}
const cli = (...a) => { const r = spawnSync(process.execPath, [RUN, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); };

const fails = [];
const check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) fails.push(what); };

async function main() {
  child = await startBridge();
  const pics = path.join(dir, "pics"); fs.mkdirSync(pics, {recursive: true});
  const claudePic = path.join(pics, "chart.png"); fs.writeFileSync(claudePic, pngOf(1200, 800));
  for (let i = 1; i <= 8; i++) cli("--say", `Note ${i}: the build is signed and the store record waits on you.`, "--app", "chat");
  cli("--say", "Note 9: here is the chart you asked for.", "--app", "chat", "--image", claudePic);
  cli("--say", "Note 10: and the last line under it.", "--app", "chat");
  const url = `http://127.0.0.1:${port}/board/#/chat`;
  if (process.argv.includes("--serve")) { console.log(`board: ${url}`); await new Promise(() => {}); }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const ev = s => b.evalJs(s);
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from(s.data, "base64")); console.log("     " + f); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 100; i++) { if (await ev(expr).catch(() => false)) return true; await sleep(100); } return false; };
  // every bubble's box and the log's scroll: what must not move while the viewer is up
  const steady = `JSON.stringify((() => { const l = document.querySelector('[data-testid="ai.chat.log"]'); return {top: Math.round(l.scrollTop), boxes: [...l.querySelectorAll(".bubble")].map(x => { const r = x.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; })}; })())`;
  const rect = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return {x: r.left, y: r.top, w: r.width, h: r.height, cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2)}; })()`);
  const scale = () => ev(`(() => { const i = document.querySelector('[data-testid="board.picViewer.img"]'); if (!i) return 0; const m = /scale\\(([\\d.]+)\\)/.exec(i.style.transform || ""); return m ? +m[1] : 1; })()`);
  const tap = async (x, y) => { await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x, y}]}); await sleep(40); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); };
  const click = async (x, y, n = 1) => { for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", {type, x, y, button: "left", clickCount: n}); };
  const sendPicture = async () => {
    const mine = path.join(pics, "mine.png"); fs.writeFileSync(mine, pngOf(640, 480));
    const doc = await b.send("DOM.getDocument", {depth: -1});
    const q = await b.send("DOM.querySelector", {nodeId: doc.root.nodeId, selector: '[data-testid="ai.chat.attach"] input[type="file"]'});
    await b.send("DOM.setFileInputFiles", {nodeId: q.nodeId, files: [mine]});
    await sleep(800);
    await ev(`(() => { const c = document.querySelector('[data-testid="ai.chat.composer"]'); c.focus(); return true; })()`);
    await b.send("Input.insertText", {text: "Note 11: my own picture."});
    await ev(`(document.querySelector('[data-testid="ai.chat.send"]').click(), true)`);
    await ev(`(document.activeElement && document.activeElement.blur(), true)`); // the keyboard down, as when he reads
    return waitFor(`[...document.querySelectorAll('[data-testid^="ai.chat.msg."][data-testid$=".pics"] button.pic img')].some(i => i.complete && i.naturalWidth > 0)`, 20000);
  };
  const downloads = path.join(dir, "downloads"); fs.mkdirSync(downloads, {recursive: true});
  try {
    await b.send("Browser.setDownloadBehavior", {behavior: "allow", downloadPath: downloads}).catch(() => b.send("Page.setDownloadBehavior", {behavior: "allow", downloadPath: downloads}));
    let sent = false;
    for (const [w, h, touch] of [[390, 844, true], [320, 568, true], [1280, 800, false]]) {
      const tag = `${w}${touch ? "-touch" : ""}`;
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: touch ? 2 : 1, mobile: touch});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
      await b.send("Emulation.setEmitTouchEventsForMouse", {enabled: false});
      await b.send("Page.navigate", {url: "about:blank"});
      await b.send("Storage.clearDataForOrigin", {origin: `http://127.0.0.1:${port}`, storageTypes: "all"});
      await b.send("Page.navigate", {url});
      await waitFor(`(() => { const t = document.querySelector('[data-testid="board.tab.chat"]'); if (t && !t.classList.contains("sel")) t.click(); return !!document.querySelector('[data-testid="ai.chat.log"] .bubble'); })()`);
      if (!sent) { check(await sendPicture(), `${tag}: his own picture is in the chat`); sent = true; }
      check(await waitFor(`[...document.querySelectorAll('[data-testid^="ai.chat.images."] button.pic img')].some(i => i.complete && i.naturalWidth > 0)`, 20000), `${tag}: Claude's picture drew`);
      await sleep(600);
      for (const [who, sel] of [["claude", '[data-testid^="ai.chat.images."] button.pic'], ["mine", '[data-testid^="ai.chat.msg."][data-testid$=".pics"] button.pic']]) {
        const pic = await rect(sel);
        if (!pic) { check(false, `${tag} ${who}: picture on screen`); continue; }
        // bring it into view without touching the log's place afterwards
        { const lb = await rect('[data-testid="ai.chat.log"]');
          if (touch) await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: lb.x + 6, y: lb.cy}]});
        await ev(`(() => { const l = document.querySelector('[data-testid="ai.chat.log"]'), e = document.querySelector(${JSON.stringify(sel)}); const lr = l.getBoundingClientRect(), r = e.getBoundingClientRect(); l.scrollTop += (r.top + r.height / 2) - (lr.top + lr.height / 2); l.dispatchEvent(new Event("scroll")); return true; })()`); 
          await sleep(60);
          if (touch) await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
          await sleep(600); }
        const p0 = await rect(sel), lr = await rect('[data-testid="ai.chat.log"]');
        const p = {...p0, cy: Math.round((Math.max(p0.y, lr.y) + Math.min(p0.y + p0.h, lr.y + lr.h)) / 2)}; // its visible middle
        const before = await ev(steady);
        if (touch) await tap(p.cx, p.cy); else await click(p.cx, p.cy);
        const opened = await waitFor(`!!document.querySelector('[data-testid="board.picViewer.img"]')`, 3000);
        check(opened, `${tag} ${who}: a tap opens the viewer with the picture`);
        await sleep(300);
        check(await ev(steady) === before, `${tag} ${who}: nothing in the chat moved under the viewer`);
        const close = await rect('[data-testid="board.picViewer.close"]'), save = await rect('[data-testid="board.picViewer.save"]');
        check(!!close && close.h >= (touch ? 44 : 36) && close.w >= 44 && close.x >= 0 && close.x + close.w <= w, `${tag} ${who}: Close ${close ? Math.round(close.w) + "x" + Math.round(close.h) : "missing"} inside the screen`);
        check(!!save && save.h >= (touch ? 44 : 36) && save.x + save.w <= w + 0.5, `${tag} ${who}: Save ${save ? Math.round(save.w) + "x" + Math.round(save.h) : "missing"} inside the screen`);
        check(await ev(`document.activeElement && document.activeElement.id === "pic-viewer-close"`), `${tag} ${who}: the focus is on Close`);
        await shot(`${tag}-${who}-open`);
        const img = await rect('[data-testid="board.picViewer.img"]');
        if (touch) { await tap(img.cx, img.cy); await sleep(80); await tap(img.cx, img.cy); } else await click(img.cx, img.cy, 1).then(() => sleep(80)).then(() => click(img.cx, img.cy, 2));
        await sleep(400);
        check(await scale() > 2, `${tag} ${who}: a double tap zooms in (scale ${await scale()})`);
        if (touch) {
          await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: img.cx, y: img.cy}]});
          for (let d = 30; d <= 600; d += 30) { await b.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [{x: img.cx, y: img.cy - d}]}); await sleep(16); }
          await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(200);
          const edge = await ev(`(() => { const i = document.querySelector('[data-testid="board.picViewer.img"]').getBoundingClientRect(), s = document.querySelector('[data-testid="board.picViewer.stage"]').getBoundingClientRect(); return i.height <= s.height + 1 ? Math.abs((i.top + i.bottom) / 2 - (s.top + s.bottom) / 2) < 6 : i.bottom >= s.bottom - 1; })()`);
          check(edge, `${tag} ${who}: a pan stops at the picture's edge (no black past it)`);
          await sleep(400);
        }
        if (who === "claude") await shot(`${tag}-${who}-zoomed`);
        if (touch) { await tap(img.cx, img.cy); await sleep(80); await tap(img.cx, img.cy); } else await click(img.cx, img.cy, 1).then(() => sleep(80)).then(() => click(img.cx, img.cy, 2));
        await sleep(400);
        check(await scale() === 1, `${tag} ${who}: a second double tap zooms back out`);
        if (touch) {
          await sleep(400);
          await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: img.cx, y: img.cy}]});
          for (let dy = 20; dy <= 220; dy += 20) { await b.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [{x: img.cx, y: img.cy + dy}]}); await sleep(16); }
          await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
          check(await waitFor(`!document.querySelector('[data-testid="board.picViewer"]')`, 2000), `${tag} ${who}: a swipe down closes it`);
        } else {
          await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27});
          await b.send("Input.dispatchKeyEvent", {type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27});
          check(await waitFor(`!document.querySelector('[data-testid="board.picViewer"]')`, 2000), `${tag} ${who}: Escape closes it`);
          check(await ev(`!!(document.activeElement && document.activeElement.matches(${JSON.stringify(sel)}))`), `${tag} ${who}: the focus is back on the picture`);
        }
        await sleep(300);
        check(await ev(steady) === before, `${tag} ${who}: closed, the chat is where it was`);
        // Close (the 44 px button) closes it too
        await ev(`document.querySelector(${JSON.stringify(sel)}).click()`); await sleep(300);
        const c2 = await rect('[data-testid="board.picViewer.close"]');
        if (touch) await tap(c2.cx, c2.cy); else await click(c2.cx, c2.cy);
        check(await waitFor(`!document.querySelector('[data-testid="board.picViewer"]')`, 2000), `${tag} ${who}: Close closes it`);
        if (!touch) {
          // Save on the desktop: the picture's own bytes, its own name and type, in the downloads
          const want = who === "claude" ? fs.readFileSync(claudePic) : null;
          await ev(`document.querySelector(${JSON.stringify(sel)}).click()`); await sleep(300);
          const before2 = new Set(fs.readdirSync(downloads));
          const imgAt = JSON.stringify(await rect('[data-testid="board.picViewer.img"]'));
          await ev(`document.querySelector('[data-testid="board.picViewer.save"]').click()`);
          let got = null;
          for (let i = 0; i < 50 && !got; i++) { await sleep(100); got = fs.readdirSync(downloads).find(f => !before2.has(f) && !f.endsWith(".crdownload")) || null; }
          check(!!got && got.endsWith(".png"), `${tag} ${who}: Save downloads ${got} (a .png)`);
          if (got && who === "claude") check(/^img_[a-z0-9]+\.png$/.test(got) && fs.readFileSync(path.join(downloads, got)).equals(want), `${tag} ${who}: the download is the picture's own bytes under its own name`);
          if (got && who === "mine") check(/^\d{4}-\d{2}-\d{2}T[\d-]+Z(-\d+)?\.png$/.test(got) && fs.readFileSync(path.join(downloads, got)).subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47])), `${tag} ${who}: the download is his picture's file under the bridge's name`);
          check(await waitFor(`(document.querySelector('[data-testid="board.picViewer.note"]') || {}).textContent === "Sent to your downloads."`, 3000), `${tag} ${who}: the viewer says where it went`);
          check(JSON.stringify(await rect('[data-testid="board.picViewer.img"]')) === imgAt, `${tag} ${who}: the note after Save moves the picture not at all`);
          await shot(`${tag}-${who}-saved`);
          await ev(`document.querySelector('[data-testid="board.picViewer.close"]').click()`); await sleep(200);
        }
      }
    }
  } finally { await b.close(); }
  console.log(fails.length ? `${fails.length} failed` : "all passed");
  process.exit(fails.length ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
