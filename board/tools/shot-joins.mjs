// board/tools/shot-joins.mjs (to-do #3266): the camera button while a message is being written, in headless Chrome against
// a THROWAWAY bridge (board/tools/dev.mjs; never 8787 or 8788). The screenshot joins the message: no sheet, the words, the
// caret, the focus and a running dictation left alone, one message with both. Another tab: a line with Undo and the way to
// Chat. An empty box or blanks: the sheet, as before. The browser draws the picture itself; the app's half is a stand-in.
//   node board/tools/shot-joins.mjs [port=24555] [out dir=shot-joins-shots]
// Exit 1 on a failure.
import fs from "node:fs";
import path from "node:path";
import {launch} from "./shots.mjs";

const port = +(process.argv[2] || 24555), out = path.resolve(process.argv[3] || "shot-joins-shots");
if (port === 8787 || port === 8788) { console.error("shot-joins.mjs never runs on a live bridge's port"); process.exit(1); }
fs.mkdirSync(out, {recursive: true});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const url = `http://127.0.0.1:${port}/board/`;
let failed = 0, stage = null, key = "", seen = 0;
const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
const b = await launch();
const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e}) ?? "null"`));
const q = id => `document.querySelector('[data-testid="${id}"]')`;
const until = async (e, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) if (await b.evalJs(`!!(${e})`)) return true; return false; };
const png = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(r.data, "base64")); };
// a real press: only that shows what it does to the focus
const press = async (id, touch) => {
  const r = await js(`(() => { const e = ${q(id)}; if (!e) return null; const x = e.getBoundingClientRect(); return {x: x.left + x.width / 2, y: x.top + x.height / 2}; })()`);
  if (!r) return false;
  if (touch) { await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [r]}); await sleep(40); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); }
  else for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", {type, ...r, button: "left", clickCount: 1});
  return true;
};
const tab = async slug => { await b.evalJs(`(() => { const t = document.querySelector(".tabs .tab-${slug}"); if (t && !t.matches(".on, .sel")) t.click(); })()`); await sleep(500); };
const open = async ({w, h, touch, size = "default", app = false}) => {
  await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch});
  await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
  await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
  if (stage) await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: stage});
  stage = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `try { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(size)}); } catch {}
    ${app ? `globalThis.posted = []; globalThis.nrNativeStandIn = {features: {capture: true, dictation: true}, postMessage(m) { globalThis.posted.push(m); }};` : ""}`})).identifier;
  await b.send("Page.navigate", {url}); await until(`document.querySelector(".tabs .tab")`); await sleep(1500);
};
const type = async t => { await b.evalJs(`document.getElementById("composer").focus()`); await b.send("Input.insertText", {text: t}); await sleep(250); };
const keys = async (k, n) => { for (let i = 0; i < n; i++) for (const t of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type: t, key: k, code: k, windowsVirtualKeyCode: k === "ArrowLeft" ? 37 : 8}); await sleep(150); };
const draft = () => js(`localStorage.getItem("board.draft") || ""`);
const tiles = () => js(`[...document.querySelectorAll(".shot-tray .shot")].map(t => t.innerText.trim())`);
const sheet = () => js(`!!${q("board.captureSheet")}`);
const tile = (n = 1) => until(`document.querySelectorAll(".shot-tray .shot").length === ${n}`);
const rows = async () => {
  for (; seen < b.events.length; seen++) { const h = b.events[seen].params?.request?.headers; if (h) key = h["x-board-key"] || h["X-Board-Key"] || key; }
  return JSON.parse(await b.evalJs(`fetch("../v1/board/thread", {headers: {"x-board-key": ${JSON.stringify(key)}}}).then(r => r.text())`)).rows ?? [];
};
await b.send("Network.enable");
const bad = () => b.events.filter(e => e.method === "Runtime.exceptionThrown");

try {
  for (const v of [{w: 1376, h: 919, touch: true, size: "extraLarge", name: "ipad"}, {w: 820, h: 1180, touch: true, name: "820"}, {w: 402, h: 874, touch: true, name: "phone"}, {w: 1280, h: 800, touch: false, name: "mouse"}]) {
    const T = v.name;
    await open(v); await tab("chat");
    // words, the caret in the middle of them
    // on a phone the tab row, and the camera in it, is away while the keyboard is up: he puts it down first
    const phone = T === "phone", words = phone ? "the chip is off" : "the chip is cut off";
    await type("the chip is off");
    if (phone) { await b.evalJs(`document.activeElement.blur()`); await until(`${q("board.capture")}.getClientRects().length`); await sleep(400); } else await keys("ArrowLeft", 3);
    await press("board.capture", v.touch);
    say(await tile() && !await sheet(), `${T}: words in the box: the screenshot is a tile, no sheet`, await tiles());
    await sleep(400);
    if (!phone) say(await js(`document.getElementById("composer").contains(document.activeElement) || document.activeElement.id === "composer"`), `${T}: the focus stays in the box`, await js("document.activeElement.className"));
    if (!phone) await b.send("Input.insertText", {text: "cut "}); await sleep(250);
    say(await draft() === words, `${T}: the caret stayed where it was`, await draft());
    say(await js(`!${q("board.shotSaid")} && ${q("board.shotHeard")}.textContent === "Added to your message" && ${q("board.capture")}.title === "Add a screenshot to your message"`), `${T}: Chat in front: no line, VoiceOver hears it`);
    say((await tiles())[0]?.match(phone ? /Chat/ : /\d lanes/), `${T}: the tile says where it is from`, await tiles());
    await png(`${T}-chat-tile`);
    // Chat not in front (another tab; where Chat is always beside it, Settings over it): the line, Undo, Open
    const chatOn = () => js(`!!document.querySelector(".p-chat")?.getClientRects().length`);
    let cam = "board.capture", btn = "capture-btn";
    const away = async () => { await tab("agents"); if (await chatOn()) { await b.evalJs(`document.querySelector('[data-testid="board.settingsBtn"]').click()`); await until(q("board.capture.settings")); await sleep(300); cam = "board.capture.settings"; btn = "capture-btn-settings"; } };
    const back = async () => { if (cam !== "board.capture") { await b.evalJs(`document.querySelector('[data-testid="board.settingsClose"]').click()`); await sleep(300); } await tab("chat"); };
    await away(); await press(cam, v.touch);
    say(await until(`${q("board.shotSaid")} && getComputedStyle(${q("board.shotSaid")}).visibility === "visible"`) && !await sheet(), `${T}: away from Chat: the line, no sheet`);
    const l = await js(`(() => { const r = e => { const x = e.getBoundingClientRect(); return {w: x.width, h: x.height, x: x.left, r: x.right}; }; return {text: ${q("board.shotSaid")}.innerText.replace(/\\s+/g, " "), undo: r(${q("board.shotSaid.undo")}), go: r(${q("board.shotSaid.go")})}; })()`);
    say(/^Added to your message Open ?Undo$/.test(l.text) && l.undo.w >= 44 && l.undo.h >= 44 && l.go.h >= 44 && l.go.x >= 0 && l.undo.r <= v.w, `${T}: its words, both parts 44 px, inside the screen`, l);
    await png(`${T}-line`);
    await press("board.shotSaid.undo", v.touch); await sleep(300);
    say(await js(`!${q("board.shotSaid")} && document.activeElement.id === "${btn}"`), `${T}: Undo: the line goes, the focus is on the camera`);
    await back(); say((await tiles()).length === 1 && await draft() === words, `${T}: Undo took off that tile alone`, await tiles());
    await away(); await press(cam, v.touch); await until(q("board.shotSaid.go")); await sleep(300);
    await press("board.shotSaid.go", v.touch); await sleep(500);
    say(await js(`document.activeElement.matches(".shot-tray .shot:last-child .shot-open")`), `${T}: and the focus is on the picture`, await js("document.activeElement.className"));
    say(await tile(2) && await js(`!!document.getElementById("composer").getClientRects().length`), `${T}: a tap on the line opens Chat`, await tiles());
    await png(`${T}-two-tiles`);
    // the keyboard: the camera keeps the focus; the line stays while the focus is in it, and goes once Chat is in front
    await away(); await b.evalJs(`document.getElementById("${btn}").focus()`);
    for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined});
    await until(q("board.shotSaid.undo")); await sleep(300);
    say(await js(`document.activeElement.id === "${btn}"`), `${T}: Enter on the camera: the focus stays on it`, await js("document.activeElement.outerHTML.slice(0, 80)"));
    if (T === "mouse") { await b.evalJs(`${q("board.shotSaid.undo")}.focus()`); await sleep(8500); say(await js(`document.activeElement === ${q("board.shotSaid.undo")}`), `${T}: the line waits while the focus is in it`); }
    await back(); await sleep(200);
    say(await js(`!${q("board.shotSaid")}`), `${T}: back in Chat by himself: the line is gone`);
    await tile(3); await b.evalJs(`document.querySelector(".shot-tray .shot:last-child .shot-remove").click()`); await tile(2);
    await b.evalJs(`${q("ai.chat.shots")}.querySelector(".shot-open").click()`);
    say(await until(q("board.picViewer.img"), 2000), `${T}: the tile opens full screen`);
    await b.evalJs(`${q("board.picViewer.close")}.click()`); await sleep(200);
    // one message
    await b.evalJs(`${q("ai.chat.send")}.click()`);
    say(await until(`localStorage.getItem("board.draft") === "" && !document.querySelector(".shot-tray") && !document.querySelector(".bubble.pending")`, 15000), `${T}: Send sends it`);
    const mine = (await rows()).filter(r => (r.text || "").startsWith(words)).pop();
    say(!!mine && (mine.text.match(/\n\(shot from: [^)]*\)\n\(screenshot: \/[^)]*\)/g) || []).length === 2, `${T}: one message: the words and the pictures, each with its place`, mine);
    await sleep(600); await png(`${T}-sent`);
    const cap = await js(`[...document.querySelectorAll(".bubble.mine")].pop().innerText`);
    say(cap.includes(words) && !cap.includes("shot from") && !cap.includes("screenshot:"), `${T}: the sent message reads as his words`, cap);
    // empty, blanks: the sheet
    if (phone) { await b.evalJs(`document.activeElement.blur()`); await sleep(500); }
    await press("board.capture", v.touch); say(await until(q("board.captureSheet")), `${T}: an empty box: the sheet, as before`); await b.evalJs(`${q("board.capture.cancel")}.click()`); await sleep(300);
    await tab("chat"); await type("   "); if (phone) { await b.evalJs(`document.activeElement.blur()`); await sleep(500); } await press("board.capture", v.touch); say(await until(q("board.captureSheet")) && true, `${T}: blanks are an empty box`); await b.evalJs(`${q("board.capture.cancel")}.click()`); await sleep(200);
  }

  // the app: its picture, the dictation, a picture alone, a full message, none taken
  await open({w: 820, h: 1180, touch: true, app: true}); await tab("chat");
  const native = d => b.evalJs(`window.dispatchEvent(new CustomEvent("nr-native", {detail: ${JSON.stringify(d)}}))`);
  const answer = async picture => {
    await until(`posted.some(m => m.op === "capture")`); await b.evalJs(`posted.length = 0`);
    const r = picture ? await b.send("Page.captureScreenshot", {format: "jpeg", quality: 60}) : null;
    await native({kind: "capture", picture: r ? {mime: "image/jpeg", base64: r.data} : null});
  };
  await native({kind: "dictation", listening: true, was: "", text: "I wanted to"}); await sleep(200);
  await press("board.capture", true); await answer(true);
  say(await tile() && !await sheet(), "app, dictating: the screenshot joins the words so far");
  say(await js(`!posted.some(m => m.op === "dictation")`), "app, dictating: the microphone is not stopped", await js("posted"));
  await native({kind: "dictation", listening: true, was: "I wanted to", text: "I wanted to show you this"}); await sleep(200);
  say(await draft() === "I wanted to show you this", "app, dictating: the next words come in as before", await draft());
  await png("app-dictating");
  await native({kind: "dictation", listening: false, was: "I wanted to show you this", text: "I wanted to show you this"});
  await js(`(${q("ai.chat.composer")}?.focus(), 1)`); await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "a", code: "KeyA", modifiers: 4, commands: ["selectAll"]}); await keys("Backspace", 1);
  say(await draft() === "", "the words are gone, the picture stays", await draft());
  await press("board.capture", true); await answer(true);
  say(await tile(2) && !await sheet(), "a picture alone in the box: the next one joins it", await tiles());
  await press("board.capture", true); await answer(false);
  say(await until(`/^Couldn't take the picture/.test(${q("board.captureLine.text")}?.innerText || "")`) && (await tiles()).length === 2 && !await sheet(), "the app took none: said in words, the message as it was");
  await b.evalJs(`(() => { const g = document.createElement("canvas"); g.width = g.height = 8; g.toBlob(bl => { const d = new DataTransfer(); for (let i = 0; i < 18; i++) d.items.add(new File([bl], i + ".png", {type: "image/png"})); document.querySelector(".composer").dispatchEvent(new DragEvent("drop", {bubbles: true, cancelable: true, dataTransfer: d})); }); })()`);
  say(await tile(20), "a full message: 20", (await tiles()).length);
  await press("board.capture", true); await answer(true); await sleep(400);
  say((await tiles()).length === 20 && !await sheet() && await js(`/already has 20/.test(${q("ai.chat.shots.note")}?.innerText || "")`), "full: said over the box, nothing added", await js(`${q("ai.chat.shots.note")}?.innerText`));
  await png("app-full");
  await b.evalJs(`document.querySelector('[data-testid="board.settingsBtn"]').click()`); await sleep(500); await press("board.capture.settings", true); await answer(true); await sleep(500);
  say(await js(`/already has 20/.test(${q("board.shotSaid")}?.innerText || "") && !${q("board.shotSaid.undo")}`), "full, Settings over Chat: the line says so", await js(`${q("board.shotSaid")}?.innerText`));
  await png("app-full-line");
  say(bad().length === 0, "no error in the page", bad().slice(0, 2));
} finally { await b.close(); }
console.log(failed ? `${failed} FAILED` : "all ok");
process.exit(failed ? 1 : 0);
