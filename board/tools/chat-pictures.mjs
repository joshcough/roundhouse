// board/tools/chat-pictures.mjs (story #592): Chat's Pictures with 500 made-up pictures over 40 days of chat. Starts a
// THROWAWAY bridge (its own port and temp state dir; never 8787 or 8788), its archive written before it starts, and walks
// the view in headless Chrome under a finger at 1376 x 975 (text Extra large) and 375 x 812:
//   two taps at most to the pictures; day headings, newest first; Mine / Claude's; a search that reaches the oldest ones;
//   only pictures near the screen are fetched; nothing moves while they load; a tap opens one full screen with next and
//   previous; Show in chat lands on a message weeks back; Back to pictures is at the same place; a file that is gone and a
//   bridge that does not answer say so.
//   node board/tools/chat-pictures.mjs [port=24592] [out dir=chat-pictures-shots] [--serve] [--empty]
// Exit 1 on a failure. --serve: the seeded bridge alone, for a reviewer to walk (--empty: with no picture in it).
import {spawn} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24592), out = path.resolve(args[1] || "chat-pictures-shots"), empty = process.argv.includes("--empty");
if (port === 8787 || port === 8788) { console.error("chat-pictures.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-pictures-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(0));

// ---- made-up pictures: a scene of flat colours, a chart, a page of small figures, a phone's screen
const crc = b => (zlib.crc32 ? zlib.crc32(b) : 0) >>> 0;
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const hue = (h, l = 0.55) => { const f = n => { const k = (n + h * 12) % 12; return Math.round(255 * (l - 0.6 * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); }; return [f(0), f(8), f(4)]; };
function picture(kind, n, w, h) {
  const px = Buffer.alloc(w * h * 3), rnd = (i => () => (i = (i * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)(n * 7919 + 1);
  const rect = (x, y, ww, hh, c) => { for (let j = Math.max(0, y | 0); j < Math.min(h, y + hh); j++) for (let i = Math.max(0, x | 0); i < Math.min(w, x + ww); i++) { const o = (j * w + i) * 3; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; } };
  const a = hue(rnd()), b = hue(rnd(), 0.3), c = hue(rnd(), 0.75);
  if (kind === "figures") {
    rect(0, 0, w, h, [0x30, 0x88, 0x50]);
    const s = 5;
    for (let gy = 14; gy + 16 * s < h; gy += 20 * s) for (let gx = 14; gx + 12 * s < w; gx += 15 * s) {
      const skin = [0xf0, 0xc0, 0x90], coat = hue(rnd()), hair = hue(rnd(), 0.35);
      rect(gx + 3 * s, gy, 6 * s, 3 * s, hair); rect(gx + 3 * s, gy + 3 * s, 6 * s, 4 * s, skin); rect(gx + 4 * s, gy + 4 * s, s, 2 * s, [20, 20, 40]); rect(gx + 7 * s, gy + 4 * s, s, 2 * s, [20, 20, 40]);
      rect(gx + 2 * s, gy + 7 * s, 8 * s, 5 * s, coat); rect(gx + 3 * s, gy + 12 * s, 2 * s, 3 * s, [40, 40, 70]); rect(gx + 7 * s, gy + 12 * s, 2 * s, 3 * s, [40, 40, 70]);
    }
  } else if (kind === "chart") {
    rect(0, 0, w, h, [0x16, 0x1c, 0x30]);
    for (let i = 0; i < 9; i++) { const v = (0.2 + rnd() * 0.7) * h; rect(w * (0.05 + i * 0.1), h * 0.94 - v, w * 0.07, v, a); }
    rect(w * 0.03, h * 0.94, w * 0.94, 4, [0xe8, 0xea, 0xf4]);
  } else if (kind === "phone") {
    rect(0, 0, w, h, [0x0d, 0x11, 0x20]); rect(0, 0, w, h * 0.09, b);
    for (let i = 0; i < 9; i++) { const mine = rnd() > 0.5, ww = w * (0.35 + rnd() * 0.4); rect(mine ? w - ww - 20 : 20, h * (0.13 + i * 0.09), ww, h * 0.065, mine ? [0x5b, 0x78, 0xe8] : [0x24, 0x2c, 0x48]); }
  } else {
    rect(0, 0, w, h, a); rect(0, h * 0.62, w, h, b);
    for (let i = 0; i < 7; i++) rect(w * rnd(), h * (0.3 + rnd() * 0.3), w * 0.12, h * 0.4, i % 2 ? c : b);
    rect(w * 0.75, h * 0.1, w * 0.12, w * 0.12, [0xff, 0xe0, 0x90]);
  }
  for (let i = 0; i < px.length; i += 3) { const z = (rnd() * 10) | 0; px[i] = Math.min(255, px[i] + z); px[i + 1] = Math.min(255, px[i + 1] + z); px[i + 2] = Math.min(255, px[i + 2] + z); } // a photo's weight: not one flat run
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) px.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, {level: 1})), chunk("IEND", Buffer.alloc(0))]);
}

// ---- 40 days of chat: 100 messages a day, 500 pictures, the last day a few days of nothing before today
const TOPICS = ["the harbour at night", "the new title screen", "the chart of this week", "the settings page on the phone", "a map of the old town", "the garden scene", "the menu with bigger letters", "how the list looks now"];
export const PICTURES = 500;
function seed() {
  const state = path.join(dir, "jobs", "state"), now = Date.now(), DAY = 86400000;
  for (const d of ["shots", "images", "archive"]) fs.mkdirSync(path.join(state, d), {recursive: true});
  const kinds = ["scene", "chart", "phone", "scene"], msgs = [], notes = [];
  const files = kinds.flatMap((k, i) => [0, 1, 2, 3, 4, 5].map(n => picture(k, n * 4 + i, ...(k === "phone" ? [390, 844] : k === "chart" ? [900, 500] : [800, 600])))), figures = picture("figures", 3, 900, 1200);
  let p = 0, mid = 0, nid = 0;
  const total = 4000, every = total / PICTURES;
  for (let i = 0; i < total; i++) {
    const t = Math.round(now - (total - i) * (40 * DAY / total) - 60000), pic = !empty && i % every === every - 1, mine = pic ? p % 5 < 2 : i % 3 === 0, topic = TOPICS[(i * 7) % TOPICS.length];
    if (mine) {
      const m = {id: ++mid, t, receivedAt: t, app: "chat", acked: t, deliveredAt: t, readAt: t, answered: t, device: "board", text: pic ? "Here is " + topic : `Can you look at ${topic}? (${i})`, shot: null};
      if (pic) {
        const name = new Date(t).toISOString().replace(/[:.]/g, "-") + ".png", sheet = p === 435;
        fs.writeFileSync(path.join(state, "shots", name), sheet ? figures : files[p % files.length]);
        m.text = (sheet ? "This is the sheet of little figures I mean" : p % 10 === 0 ? "(screenshot only)" : m.text) + `\n(screenshot: ${path.join(state, "shots", name)})`; p++;
      }
      msgs.push(m);
    } else {
      const n = {id: ++nid, t, app: "chat", from: "terminal", text: pic ? `**Done:** ${topic}, before and after.` : `Note about ${topic}. It is on its way; nothing waits on you. (${i})`};
      if (pic) {
        const id = "img_" + String(p).padStart(8, "0");
        if (p !== 497) fs.writeFileSync(path.join(state, "images", id + ".png"), files[p % files.length]); // one file is gone
        n.images = [{id, w: 800, h: 600}]; p++;
      }
      notes.push(n);
    }
  }
  const put = (name, key, rows) => {
    fs.writeFileSync(path.join(state, name + ".json"), JSON.stringify({last: rows.length, [key]: rows.slice(-200)}));
    const byMonth = {}; for (const r of rows.slice(0, -200)) (byMonth[new Date(r.t).toISOString().slice(0, 7)] ||= []).push(JSON.stringify(r));
    for (const [m, l] of Object.entries(byMonth)) fs.writeFileSync(path.join(state, "archive", `${name}-${m}.jsonl`), l.join("\n") + "\n");
  };
  put("terminal", "msgs", msgs); put("inbox", "notes", notes);
}
const startBridge = () => new Promise((ok, bad) => {
  const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
  const on = d => { text = (text + d).slice(-4000); if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
  c.stdout.on("data", on); c.stderr.on("data", on);
  c.on("exit", code => { clearTimeout(t); bad(new Error("bridge exited " + code + ": " + text.slice(-400))); });
});

const fails = [], check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) fails.push(what); };

async function main() {
  seed();
  child = await startBridge();
  const url = `http://127.0.0.1:${port}/board/#/chat`;
  if (process.argv.includes("--serve")) { console.log(`board: ${url}`); await new Promise(() => {}); }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(), ev = s => b.evalJs(s);
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(s.data, "base64")); };
  const waitFor = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return Date.now() - t0 || 1; await sleep(30); } return 0; };
  const id = t => `document.querySelector('[data-testid="${t}"]')`;
  const tap = async el => { // a finger where the element is, on screen and on top
    const r = await ev(`(() => { const e = ${el}; if (!e) return null; const q = e.getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2, over = document.elementFromPoint(x, y); return {x, y, h: q.height, w: q.width, ok: !!over && (e === over || e.contains(over))}; })()`);
    if (!r || !r.ok) { check(false, "a tap reaches " + el + " " + JSON.stringify(r)); return r; }
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: r.x, y: r.y}]}); await sleep(30); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
    return r;
  };
  const vis = t => `[...document.querySelectorAll('[data-testid$="${t}"]')].find(e => e.getClientRects().length)`;
  const type = async s => { await ev(`(${id("ai.chat.pictures.search")}.focus(), true)`); await b.send("Input.insertText", {text: s}); };
  const status = () => ev(`${id("ai.chat.pictures.status")}.textContent`);
  const tiles = `document.querySelectorAll('.pic-tile')`;
  const seenLoaded = `(() => { const l = document.getElementById("pics-log").getBoundingClientRect(), v = [...${tiles}].filter(t => { const q = t.getBoundingClientRect(); return q.bottom > l.top && q.top < l.bottom; }); return v.length > 3 && v.every(t => t.classList.contains("gone") || (t.querySelector("img") && t.querySelector("img").complete && t.querySelector("img").naturalWidth > 0)); })()`;
  try {
    for (const [w, h, size, name] of [[1376, 975, "extraLarge", "ipad"], [375, 812, "default", "iphone"]]) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: true});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
      await b.send("Page.navigate", {url: "about:blank"});
      await b.send("Storage.clearDataForOrigin", {origin: `http://127.0.0.1:${port}`, storageTypes: "all"});
      await b.send("Page.navigate", {url}); await sleep(500);
      await ev(`(localStorage.setItem("board.textSize", "${size}"), true)`);
      await b.send("Page.reload"); await sleep(300);
      check(await waitFor(`!!${id("ai.chat.log")} && ${id("ai.chat.log")}.querySelectorAll(".bubble").length > 20`), `${name}: the chat is drawn`);
      await sleep(700); await shot(name + "-chat");
      const seg = await tap(vis("chat.pictures"));
      check(seg && seg.h >= 44, `${name}: Pictures is one tap away, ${seg && Math.round(seg.h)} px tall`);
      check(await ev(`document.documentElement.scrollWidth <= innerWidth`), `${name}: nothing is wider than the screen`);
      const first = await waitFor(seenLoaded); check(first, `${name}: the first screen of pictures is there after ${first} ms`);
      check(/^500 pictures$/.test(await status()), `${name}: it says how many: "${await status()}"`);
      check(await ev(`document.querySelector(".pics-date").textContent === "Today" || document.querySelector(".pics-date").textContent === "Yesterday"`), `${name}: day headings, newest first`);
      const fetched = await ev(`document.querySelectorAll('.pic-tile img').length`), drawn = await ev(`${tiles}.length`);
      check(fetched < drawn, `${name}: ${fetched} of ${drawn} drawn tiles have their picture`);
      await sleep(400); await shot(name + "-grid");
      // a long fling: 12 screens down, frame by frame; no tile moves but by the scroll
      await ev(`(() => { const l = document.getElementById("pics-log"); window.__m = {worst: 0, long: 0}; let last = performance.now(), n = 0; const step = () => { const t = performance.now(); window.__m.long = Math.max(window.__m.long, t - last); last = t; const m = [...${tiles}].find(x => x.getBoundingClientRect().top > l.getBoundingClientRect().top), a = m.getBoundingClientRect().top, s = l.scrollTop; if (n++ < 160) { requestAnimationFrame(() => { const d = Math.abs((m.getBoundingClientRect().top - a) + (l.scrollTop - s)); window.__m.worst = Math.max(window.__m.worst, d); l.scrollTop += 70; step(); }); } else window.__m.done = true; }; step(); return true; })()`);
      await waitFor(`window.__m.done`, 30000);
      const m = await ev(`window.__m`); check(m.worst <= 1, `${name}: nothing moved while pictures landed (${m.worst.toFixed(1)} px), longest frame ${Math.round(m.long)} ms`);
      const mid = await waitFor(seenLoaded); check(mid, `${name}: where the fling ended the pictures are there after ${mid} ms`);
      // one from there, full screen, and back
      const place = () => ev(`(() => { const l = document.getElementById("pics-log"); const t = [...${tiles}].find(x => x.getBoundingClientRect().top > l.getBoundingClientRect().top + 44); return {uid: t.dataset.pic, top: Math.round(t.getBoundingClientRect().top)}; })()`);
      const at = await place();
      await tap(`document.querySelector('[data-pic="${at.uid}"]')`);
      check(await waitFor(`!!${id("board.picViewer.img")} && ${id("board.picViewer.img")}.naturalWidth > 0`), `${name}: a tap opens it full screen`);
      await sleep(300); await shot(name + "-viewer");
      const tag = await ev(`${id("board.picViewer.count")}.textContent`);
      await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "ArrowRight", code: "ArrowRight"}); await b.send("Input.dispatchKeyEvent", {type: "keyUp", key: "ArrowRight", code: "ArrowRight"});
      await sleep(500); const tag2 = await ev(`${id("board.picViewer.count")}.textContent`);
      check(parseInt(tag2) === parseInt(tag) + 1 && / of 500$/.test(tag2), `${name}: next: "${tag}", then "${tag2}"`);
      const t0 = Date.now(); await tap(id("board.picViewer.showInChat"));
      check(await waitFor(`!!${id("ai.chat.log")} && !${id("board.picViewer")}`, 30000), `${name}: Show in chat opens the chat after ${Date.now() - t0} ms`);
      await sleep(900);
      const there = await ev(`(() => { const e = document.querySelector(".landed") || null, l = ${id("ai.chat.log")}.getBoundingClientRect(); if (!e) return null; const q = e.getBoundingClientRect(); return {text: e.textContent.slice(0, 80), on: q.bottom > l.top && q.top < l.bottom}; })()`);
      check(there && there.on, `${name}: on its message: ${JSON.stringify(there)}, ${await ev(`document.querySelectorAll(".bubble").length`)} messages drawn`);
      check(await waitFor(`(() => { const n = [...document.querySelectorAll(".bubble .pic img")]; return n.some(i => { const q = i.getBoundingClientRect(); return q.bottom > 0 && q.top < innerHeight && i.naturalWidth > 0; }); })()`), `${name}: with its picture`);
      await shot(name + "-in-chat");
      await tap(id("ai.chat.pictures.back")); await waitFor(seenLoaded); await sleep(300);
      const again = await place(); check(again.uid === at.uid && Math.abs(again.top - at.top) <= 2, `${name}: back at the same place (${JSON.stringify(at)} ${JSON.stringify(again)})`);
      // narrowed and searched
      await tap(id("ai.chat.pictures.who.mine")); await sleep(300); check(/^200 pictures$/.test(await status()), `${name}: Mine: "${await status()}"`);
      await tap(id("ai.chat.pictures.who.theirs")); await sleep(300); check(/^300 pictures$/.test(await status()), `${name}: Claude's: "${await status()}"`);
      await tap(id("ai.chat.pictures.who.all")); await type("little FIGURES");
      const f = await waitFor(`${id("ai.chat.pictures.status")}.textContent === "1 picture"`); check(f, `${name}: the search looked through all of them in ${f} ms: "${await status()}"`);
      await waitFor(`!!document.querySelector(".pic-tile img")`); await sleep(400); await shot(name + "-found");
      await tap(`document.querySelector(".pic-tile")`); await sleep(700); await shot(name + "-found-viewer"); await tap(id("board.picViewer.close")); await sleep(200);
      await tap(id("ai.chat.pictures.clear")); await type("zebra"); await sleep(400); check(/No picture with/.test(await ev(`${id("ai.chat.pictures.empty")}?.textContent || ""`)), `${name}: nothing found says so`); await shot(name + "-nothing");
      await tap(id("ai.chat.pictures.clear")); await sleep(300);
      const gone = `document.querySelector(".pic-tile.gone")`; check(await ev(`!!${gone} && ${gone}.textContent === "This picture is gone"`), `${name}: a picture whose file is gone says so`);
      await tap(gone); await sleep(500); check(/This picture is gone/.test(await ev(`document.querySelector(".pic-viewer-slide.cur").textContent`)), `${name}: and full screen too`); await shot(name + "-gone"); await tap(id("board.picViewer.close"));
    }
    // the bridge not answering: opened fresh with its list cut off, then it comes back by itself
    await b.send("Page.reload"); await waitFor(`!!${id("ai.chat.log")} && ${id("ai.chat.log")}.querySelectorAll(".bubble").length > 20`);
    await b.send("Network.enable"); await b.send("Network.setBlockedURLs", {urls: ["*board/pictures*"]});
    await tap(vis("chat.pictures")); check(await waitFor(`/not answering/.test(${id("ai.chat.pictures.error")}?.textContent || "")`), "the bridge not answering says so"); await shot("iphone-offline");
    await b.send("Network.setBlockedURLs", {urls: []}); check(await waitFor(`${tiles}.length > 0`, 20000), "and the pictures come by themselves once it answers");
  } finally { await b.close(); }
  console.log(fails.length ? `${fails.length} failed` : "all ok");
  process.exitCode = fails.length ? 1 : 0;
}
main().then(() => process.exit(), e => { console.error(e); process.exit(1); });
