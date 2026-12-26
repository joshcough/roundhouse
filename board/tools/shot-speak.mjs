// board/tools/shot-speak.mjs (to-do #3292): Speak in the screenshot window, in headless Chrome against a THROWAWAY bridge
// (board/tools/dev.mjs; never 8787 or 8788). The page runs its app half: board.js is served with the app's scheme read as
// http:, and the app's two handlers are stood in for (nrBridge: fetches; nrNative: a dictation that answers as BoardDictation does).
// The words land in the window and never in the message box; Send while listening takes every word; closing asks before
// words go; a second screenshot starts clean; the message box's own dictation is as it was; a browser has no Speak.
//   node board/tools/shot-speak.mjs [port=24555] [out dir=shot-speak-shots]
// Exit 1 on a failure.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {launch} from "./shots.mjs";

const port = +(process.argv[2] || 24555), out = path.resolve(process.argv[3] || "shot-speak-shots");
if (port === 8787 || port === 8788) { console.error("shot-speak.mjs never runs on a live bridge's port"); process.exit(1); }
fs.mkdirSync(out, {recursive: true});
const get = u => new Promise((ok, no) => http.get(u, r => { let t = ""; r.setEncoding("utf8"); r.on("data", d => { t += d; }); r.on("end", () => ok(t)); }).on("error", no));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const run = Date.now().toString(36); // the messages of an earlier run on the same bridge are not this one's
let failed = 0, stage = null, key = "";
const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
const b = await launch();
const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e}) ?? "null"`));
const q = id => `document.querySelector('[data-testid="${id}"]')`;
const until = async (e, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await b.evalJs(`!!(${e})`)) return true; return false; };
const png = async name => fs.writeFileSync(path.join(out, name + ".png"), Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64"));
const press = async id => {
  const r = await js(`(() => { const e = ${q(id)}; if (!e) return null; const x = e.getBoundingClientRect(); return {x: x.left + x.width / 2, y: x.top + x.height / 2}; })()`);
  if (!r) return false;
  await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [r]}); await sleep(30); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(80);
  return true;
};
// the app: `heard` is what it hears; after a stop it settles for 300 ms and gives `last` (the words it corrected at the end)
const app = `(() => {
  const picture = {mime: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="};
  const A = globalThis.app = {posted: [], base: "", shown: "", on: false, last: null, slow: 0, picture};
  const emit = d => window.dispatchEvent(new CustomEvent("nr-native", {detail: d}));
  const dict = d => emit({kind: "dictation", listening: A.on, starting: false, refining: false, note: "", ...d});
  const box = t => { const was = A.shown; A.shown = A.base + (A.base && t ? " " : "") + t; return {was, text: A.shown}; };
  A.hear = t => dict(box(t)); A.dict = dict;
  A.late = (was, text) => dict({was, text});
  window.nrNativeShell = true; window.nrDeviceKind = "iPad"; document.documentElement?.classList.add("nr-app");
  window.nrNativeFeatures = Object.freeze({dictation: true, attach: true, share: true, sharePicture: true, capture: true, handsFree: false});
  const b64 = buf => { let s = ""; for (const x of new Uint8Array(buf)) s += String.fromCharCode(x); return btoa(s); };
  const nrBridge = {async postMessage(m) {
    const body = !m.body ? undefined : m.bodyBase64 ? Uint8Array.from(atob(m.body), c => c.charCodeAt(0)) : m.body;
    const r = await fetch(".." + m.path, {method: m.method, body, headers: {"x-board-key": KEY, ...(m.bodyType ? {"content-type": m.bodyType} : {})}});
    return m.want === "bytes" && r.status === 200 ? {status: 200, type: r.headers.get("content-type") || "", body: b64(await r.arrayBuffer()), base64: true} : {status: r.status, type: r.headers.get("content-type") || "", body: await r.text(), base64: false};
  }};
  const nrNative = {postMessage(m) {
    A.posted.push(m);
    if (m.op === "capture") setTimeout(() => emit({kind: "capture", picture: A.picture}), 30);
    if (m.op !== "dictation") return;
    if (m.action === "start") {
      if (A.on) { if (A.base === A.shown) A.base = A.shown = m.draft; return; }
      if (A.denied) { setTimeout(() => dict({note: A.denied}), 20); return; }
      A.base = A.shown = m.draft; A.last = null; dict({starting: true}); setTimeout(() => { A.on = true; dict({}); }, 120 + A.slow);
    }
    if (m.action === "stop") { A.on = false; dict({refining: true}); A.t = setTimeout(() => dict({...(A.last === null ? {} : box(A.last))}), 300 + A.slow); }
    if (m.action === "cancel") { clearTimeout(A.t); A.on = false; dict({}); }
  }};
  globalThis.webkit = {messageHandlers: {nrBridge, nrNative}};
})();`;
let asApp = true;
const paused = async p => { // the page's board.js, read as in the app; everything else as it is
  const src = await get(p.request.url);
  await b.send("Fetch.fulfillRequest", {requestId: p.requestId, responseCode: 200, responseHeaders: [{name: "content-type", value: "text/javascript"}], body: Buffer.from(asApp ? src.replaceAll('"nr-board:"', '"http:"') : src).toString("base64")});
};
await b.send("Fetch.enable", {patterns: [{urlPattern: "*/board/board.js*"}]});
let read = 0; const watch = setInterval(() => { for (; read < b.events.length; read++) if (b.events[read].method === "Fetch.requestPaused") paused(b.events[read].params).catch(() => {}); }, 20);
const open = async ({w, h, size = "default", native = true}) => {
  await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: true});
  await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
  await b.send("Emulation.setEmulatedMedia", {features: [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}]});
  asApp = native;
  key = (await get(`http://127.0.0.1:${port}/board/`)).match(/board-key" content="([^"]+)/)[1];
  if (stage) await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: stage});
  stage = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `try { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(size)}); } catch {}\n${native ? app.replace("KEY", JSON.stringify(key)) : ""}`})).identifier;
  await b.send("Page.navigate", {url: `http://127.0.0.1:${port}/board/`}); await until(`document.querySelector(".tabs .tab")`); await sleep(1500);
  await b.evalJs(`(() => { const t = document.querySelector(".tabs .tab-chat"); if (t && !t.matches(".on, .sel")) t.click(); })()`); await sleep(400);
};
const note = () => js(`${q("board.capture.note")}?.value ?? null`);
const draft = () => js(`localStorage.getItem("board.draft") || ""`);
const word = () => js(`${q("board.capture.speak")}?.innerText.trim() ?? null`);
const sheet = () => js(`!!${q("board.captureSheet")}`);
const dict = () => js(`app.posted.filter(m => m.op === "dictation").map(m => m.action + (m.send ? "+send" : "") + (m.draft ? ":" + m.draft : ""))`);
const clear = () => b.evalJs(`app.posted.length = 0`);
const shoot = async () => { await press("board.capture"); return until(q("board.captureSheet")); };
const listen = async () => { await press("board.capture.speak"); return until(`${q("board.capture.speak")}?.innerText.trim() === "Stop"`); };
const rows = async () => {
  return JSON.parse(await b.evalJs(`fetch("../v1/board/thread", {headers: {"x-board-key": ${JSON.stringify(key)}}}).then(r => r.text())`)).rows ?? [];
};
const messages = async words => { for (let i = 0; i < 60; i++) { const m = (await rows()).filter(r => (r.text || "").includes(words)); if (m.length) return m; await sleep(150); } return []; };

try {
  for (const v of [{w: 1376, h: 919, size: "extraLarge", name: "ipad"}, {w: 820, h: 1180, name: "820"}, {w: 402, h: 874, name: "phone"}, {w: 402, h: 874, size: "huge", name: "phone-huge"}]) {
    const T = v.name;
    await open(v);
    say(await shoot(), `${T}: Screenshot opens the window`);
    const g = await js(`(() => { const r = id => { const x = document.querySelector('[data-testid="' + id + '"]').getBoundingClientRect(); return {x: x.left, r: x.right, y: x.top, b: x.bottom, w: x.width, h: x.height}; }; return {c: r("board.capture.cancel"), s: r("board.capture.speak"), e: r("board.capture.send"), n: r("board.capture.note"), vh: innerHeight, vw: innerWidth}; })()`);
    say(g.s.h >= 44 && g.s.w >= 88 && g.c.r <= g.s.x && g.s.r <= g.e.x && g.e.r <= g.vw && g.s.b <= g.vh && g.n.b <= g.s.y, `${T}: Speak is big, between Cancel and Send, on the screen`, g);
    say(await word() === "Speak" && (await dict()).length === 0, `${T}: nothing listens before a tap`, await dict());
    await sleep(300); await png(`${T}-1-window`);
    await press("board.capture.speak");
    say(await until(`${q("board.capture.speak")}.innerText.trim() === "Stop"`), `${T}: one tap: it listens`, await word());
    say(await js(`${q("board.capture.note")}.readOnly && ${q("board.capture.note")}.placeholder === "Listening… speak now" && nrStopSeen()`), `${T}: the note is the app's, and the page's Stop is seen (no second one under it)`);
    say(await js(`!${q("ai.chat.speak")} || ${q("ai.chat.speak")}.innerText.trim() === "Speak"`), `${T}: the message box's Speak is at rest`);
    await b.evalJs(`app.hear("the chip")`); await sleep(120);
    say(await note() === "the chip" && await draft() === "" && await js(`(document.getElementById("composer")?.value ?? "") === ""`), `${T}: live words land in the window, not in the box`, [await note(), await draft()]);
    const long = Array(14).fill("the chip is cut off at the right").join(" ");
    await b.evalJs(`app.hear(${JSON.stringify(long)})`); await sleep(250);
    const s = await js(`(() => { const n = ${q("board.capture.note")}, x = ${q("board.capture.send")}.getBoundingClientRect(), p = ${q("board.capture.picture")}.getBoundingClientRect(); return {end: n.scrollHeight - n.clientHeight - n.scrollTop, h: n.clientHeight, send: x.bottom <= innerHeight, y: x.top, pic: p.height}; })()`);
    say(s.end < 3 && s.h > 60 && s.send && Math.abs(s.y - g.e.y) < 1 && s.pic >= 40, `${T}: a long note: its newest words in view, the picture still there, and Send has not moved`, s);
    await png(`${T}-2-listening`);
    await b.evalJs(`app.last = ${JSON.stringify(long + " and the last word " + T + run)}`); await clear();
    await press("board.capture.send");
    say(JSON.stringify(await dict()) === `["stop+send"]` && await sheet(), `${T}: Send while listening stops the microphone and waits for the last words`, await dict());
    say(await until(`!${q("board.captureSheet")}`, 3000), `${T}: then the window goes`);
    const m = await messages("and the last word " + T + run);
    say(m.length === 1 && m[0].text.startsWith(long + " and the last word " + T + run) && (m[0].text.match(/\(screenshot: /g) || []).length === 1, `${T}: one message: every word, and the picture`, m.map(x => x.text?.slice(-200)));
    say(await draft() === "", `${T}: the message box is empty`);
  }

  await open({w: 820, h: 1180});
  // stop, type, speak again
  await shoot(); await listen(); await b.evalJs(`app.hear("one")`); await sleep(100); await press("board.capture.speak");
  say(await until(`${q("board.capture.speak")}.innerText.trim() === "Speak" && !${q("board.capture.dictation.note")}`), "Stop: the words stay, Speak again");
  await b.evalJs(`(() => { const n = ${q("board.capture.note")}; n.value = "one two"; n.dispatchEvent(new Event("input", {bubbles: true})); })()`); await clear(); await listen(); await b.evalJs(`app.hear("three")`); await sleep(100);
  say(await note() === "one two three" && (await dict())[0] === "start:one two", "typed, then spoken: the words come after his", [await note(), await dict()]);
  // close while listening: asked, nothing lost
  await clear(); await b.evalJs(`app.last = "three four"`); await press("board.capture.cancel");
  say(await js(`!!${q("board.capture.leaving")} && document.activeElement.id === "capture-keep"`) && JSON.stringify(await dict()) === `["stop"]`, "Cancel while listening: the microphone goes off, and it asks", await dict());
  await sleep(500); say(await note() === "one two three four", "the last words still come in", await note());
  await png("leaving");
  await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27}); await sleep(150);
  say(await sheet() && !await js(`!!${q("board.capture.leaving")}`) && await note() === "one two three four", "Escape on the question keeps them");
  await press("board.capture.cancel"); await press("board.capture.keep"); say(await sheet() && await note() === "one two three four", "Keep it: the window as it was");
  await listen(); await press("board.capture.cancel"); await press("board.capture.throw"); await sleep(100);
  say(!await sheet() && (await dict()).pop() === "cancel", "Throw it away: the window and the microphone are gone", await dict());
  await b.evalJs(`app.late("", "a late word")`); await sleep(150); say(await draft() === "" , "a word that comes after that lands nowhere", await draft());
  // a second screenshot
  await clear(); say(await shoot() && await note() === "" && await word() === "Speak", "a second screenshot starts clean", await note());
  await b.evalJs(`app.late("", "a late word")`); await sleep(100); say(await note() === "", "and takes no word of the first", await note());
  await listen(); await clear(); await press("board.capture.backdrop"); // its middle is under the window: nothing
  await b.evalJs(`${q("board.capture.backdrop")}.click()`); await sleep(150);
  say(!await sheet() && JSON.stringify(await dict()) === `["cancel"]`, "closed with no words: no question, and nothing listens on", await dict());
  // Send twice: a double tap does not cut the words; he closes while it waits
  await shoot(); await listen(); await b.evalJs(`app.hear("wait for it"); app.last = "wait for it all ${run}"; app.slow = 900`); await sleep(100); await clear(); await press("board.capture.send"); await press("board.capture.send");
  say(JSON.stringify(await dict()) === `["stop+send"]` && await sheet() && await js(`${q("board.capture.speak")}.disabled`), "a double tap on Send still waits", await dict());
  await press("board.capture.cancel"); await sleep(1500); say(await sheet() && await note() === "wait for it all " + run, "Cancel while Send waits: not sent, asked", await note());
  await press("board.capture.keep"); await b.evalJs(`app.slow = 0`); await press("board.capture.send"); say((await messages("wait for it all " + run)).length === 1, "kept, then sent once");
  // refused
  await until(`!${q("board.capture")}.disabled`); await b.evalJs(`app.denied = "Speech recognition is off. Turn it on in Settings."`); await shoot(); await press("board.capture.speak");
  say(await until(`${q("board.capture.dictation.note")}?.innerText === "Speech recognition is off. Turn it on in Settings."`) && await word() === "Speak", "a refusal is said in the window, in the app's words"); await png("refused");
  await press("board.capture.cancel"); say(!await js(`!!${q("ai.chat.dictation.note")}`), "and not over the message box afterwards"); await b.evalJs(`app.denied = null`);
  // the message box's own
  await clear(); await press("ai.chat.speak"); say(await until(`${q("ai.chat.speak")}.innerText.trim() === "Stop"`) && JSON.stringify(await dict()) === `["start"]`, "the message box's Speak as before", await dict());
  await press("board.capture"); say(await until(`document.querySelectorAll(".shot-tray .shot").length === 1`) && !await sheet() && JSON.stringify(await dict()) === `["start"]`, "it listens and has heard nothing: the screenshot joins that message, and it listens on", await dict());
  await b.evalJs(`app.hear("in the box")`); await sleep(120); say(await draft() === "in the box", "its words land in the box", await draft());
  await b.evalJs(`app.last = "in the box too ${run}"`); await press("ai.chat.send"); const m = await messages("in the box too " + run); say(m.length === 1 && /\(screenshot: /.test(m[0].text) && await draft() === "", "Send while listening: one message with both", m.map(x => x.text));

  await open({w: 820, h: 1180, native: false}); await shoot(); await sleep(200);
  say(await sheet() && await word() === null, "a browser: the window, and no Speak");
  const bad = b.events.filter(e => e.method === "Runtime.exceptionThrown"); say(bad.length === 0, "no error in the page", bad.slice(0, 2));
} finally { clearInterval(watch); await b.close(); }
console.log(failed ? `${failed} FAILED` : "all ok");
process.exit(failed ? 1 : 0);
