// board/tools/own-menus.mjs (to-do #3383): the board's own drop-downs (Component.Menu, Utils/PickMenu.js) in a headless
// Chromium against a THROWAWAY bridge (board/tools/dev.mjs; never 8787 or 8788): they open under their button and stay on
// screen, off the camera; the keys, the search, a press outside, the focus; and the camera's picture, taken in one tap
// while a menu is open, has the menu in it.
//   CHROMIUM=<path> node board/tools/own-menus.mjs [port=24555] [out dir=own-menus-shots]
// KEYS_ONLY=1: only the desktop half. Exit 1 on a failure. Give it more than 12 projects (a few --todo-add --repo) to see the search.
import fs from "node:fs";
import path from "node:path";
import {launch} from "./shots.mjs";

const port = +(process.argv[2] || 24555), out = path.resolve(process.argv[3] || "own-menus-shots");
if (port === 8787 || port === 8788) { console.error("own-menus.mjs never runs on a live bridge's port"); process.exit(1); }
fs.mkdirSync(out, {recursive: true});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0, stage = null;
const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
const b = await launch(process.env.CHROMIUM ? [process.env.CHROMIUM] : undefined);
const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e}) ?? "null"`));
const q = id => `document.querySelector('[data-testid="${id}"]')`;
const until = async (e, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await b.evalJs(`!!(${e})`)) return true; return false; };
const png = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(r.data, "base64")); };
const at = e => js(`(() => { const e = ${e}; if (!e) return null; const x = e.getBoundingClientRect(); return {x: x.left + x.width / 2, y: x.top + x.height / 2}; })()`);
const pressAt = async (p, touch) => {
  if (touch) { await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [p]}); await sleep(40); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); }
  else { await b.send("Input.dispatchMouseEvent", {type: "mouseMoved", ...p}); for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", {type, ...p, button: "left", clickCount: 1}); }
  await sleep(120);
};
const press = async (e, touch) => pressAt(await at(e), touch);
const CODES = {ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Tab: 9, Home: 36, End: 35, " ": 32};
const key = async (k, n = 1, modifiers = 0) => { for (let i = 0; i < n; i++) { for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, modifiers, key: k, code: k === " " ? "Space" : k, windowsVirtualKeyCode: CODES[k] ?? k.toUpperCase().charCodeAt(0), ...(type === "keyDown" && k.length === 1 ? {text: k} : k === "Enter" && type === "keyDown" ? {text: "\r"} : {})}); await sleep(40); } };
const PANEL = `document.querySelector(".pick-panel")`, BTN = `${q("board.project")}.querySelector("button")`;
const lit = () => js(`document.querySelector(".pick-row.lit .pick-words")?.textContent ?? null`);
const spot = () => js(`(() => { const r = e => { const x = e.getBoundingClientRect(); return [x.left, x.top, x.right, x.bottom].map(Math.round); }; const c = [...document.querySelectorAll(".capture-btn")].filter(x => x.getClientRects().length).pop(); return {p: r(${PANEL}), b: r(document.querySelector(".pick-btn[aria-expanded=true]")), c: c && r(c), w: innerWidth, h: innerHeight, row: Math.min(...[...document.querySelectorAll(".pick-row")].map(x => x.offsetHeight))}; })()`);
const whole = s => s.p[0] >= 0 && s.p[1] >= 0 && s.p[2] <= s.w && s.p[3] <= s.h && s.row >= 44;
const apart = (a, c) => !c || a[2] <= c[0] || a[0] >= c[2] || a[3] <= c[1] || a[1] >= c[3];
const open = async ({w, h, touch, size}) => {
  await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch});
  await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
  await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
  if (stage) await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: stage});
  stage = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `try { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(size)}); } catch {}`})).identifier;
  await b.send("Page.navigate", {url: `http://127.0.0.1:${port}/board/`}); await until(`document.querySelector(".tabs .tab")`); await sleep(1500);
};

try {
  for (const [w, h, touch] of process.env.KEYS_ONLY ? [] : [[320, 568, true], [375, 812, true], [402, 874, true], [1032, 1376, true], [1376, 919, true], [1376, 919, false]]) for (const size of ["default", "extraLarge", "huge"]) {
    const T = `${w}${touch ? "" : "-mouse"}-${size}`;
    await open({w, h, touch, size});
    if (w < 500) { await b.evalJs(`document.querySelector(".tabs .tab-todos").click()`); await sleep(500); }
    await js(`${BTN}.scrollIntoView({inline: "nearest"})`);
    const gap = await js(`(() => { const x = ${BTN}, f = document.createRange(); f.selectNodeContents(x.querySelector(".pick-face")); return Math.round(x.querySelector("svg").getBoundingClientRect().left - x.querySelector(".pick-face").getBoundingClientRect().right); })()`);
    say(gap === 12, `${T}: 12 px between the word and the arrow`, gap);
    await press(BTN, touch); await sleep(200);
    if (!await js(`!!${PANEL}`)) { say(false, `${T}: the menu opens`); await png(T + "-closed"); continue; }
    const s = await spot();
    say(whole(s) && s.p[1] >= s.b[3] && apart(s.p, s.c), `${T}: the menu is whole, under its button, off the camera, its rows 44 px`, s);
    await png(`${T}-open`);
    // one tap on the camera: the picture has the menu in it
    await press(`document.querySelector(".tabs > .capture-btn")`, touch);
    say(await until(q("board.captureSheet")) && !await js(`!!${PANEL}`), `${T}: one tap on the camera takes the picture; the menu closes after`);
    const url = await js(`document.querySelector(".capture-pic img")?.src ?? ""`);
    const has = await b.evalJs(`(async () => { const i = new Image(); i.src = ${JSON.stringify(url)}; await i.decode(); const c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; const g = c.getContext("2d"); g.drawImage(i, 0, 0); const k = c.width / innerWidth, p = g.getImageData(Math.round(${s.p[0] + 4} * k), Math.round(${(s.p[1] + s.p[3]) / 2} * k), 1, 1).data; return {at: [...p].slice(0, 3).join(), png: c.toDataURL("image/png").split(",")[1]}; })()`);
    say(has.at === "28,35,64", `${T}: the menu is in the picture`, has.at);
    if (size === "default" || size === "huge") fs.writeFileSync(path.join(out, `${T}-camera.png`), Buffer.from(has.png, "base64"));
  }

  // the keys, on a desktop
  await open({w: 1376, h: 919, touch: false, size: "default"});
  await js(`${BTN}.focus()`); await key("ArrowDown"); await sleep(150);
  say(await js(`${BTN}.getAttribute("aria-expanded") === "true"`) && await lit() === "All projects", "arrow down opens it, on the chosen row", await lit());
  say(await js(`document.activeElement.matches(".pick-search")`), "a long list has a search, and the focus is in it");
  await key("ArrowDown", 2); const third = await lit(); await key("ArrowUp"); say(third !== await lit() && !!await lit(), "the arrows move", [third, await lit()]);
  for (const c of "shop") await key(c); await sleep(150); await png("search");
  say(await js(`[...document.querySelectorAll(".pick-row")].every(r => /shop/i.test(r.textContent))`) && await lit() !== null, "typing leaves the rows that match, the first lit");
  const want = await lit(); await key("Enter"); await sleep(400);
  say(!await js(`!!${PANEL}`) && await js(`${BTN}.innerText.trim()`) === want && await js(`document.activeElement === ${BTN}`), "Return chooses; the focus is back on the button", [want, await js(`${BTN}.innerText`)]);
  say(await js(`document.querySelector(".proj-pick").matches(".on")`), "the board is narrowed to it");
  await key("Enter"); await sleep(150); say(await js(`document.querySelector('.pick-row[aria-selected=true] .pick-tick').textContent`) === "\u2713", "the tick is on the chosen row");
  for (const c of "zzz") await key(c); say(await js(`document.querySelector(".pick-none").textContent.startsWith("Nothing matches")`), "nothing matches, and it says so"); await png("nothing");
  await key("Escape"); say(!await js(`!!${PANEL}`) && await js(`document.activeElement === ${BTN}`), "Escape closes, the focus is back");
  await key("Enter"); await sleep(150); await key("Tab");
  say(await js(`document.activeElement.matches(".capture-btn")`) && await js(`!!${PANEL}`), "Tab goes to the camera, the menu still open"); await png("tab-camera");
  await key("Enter"); say(await until(q("board.captureSheet")), "Return there takes the picture"); await key("Escape"); await sleep(300);
  // a press outside: only closes it
  await press(BTN); const tab = `document.querySelector(".tabs .tab-todos")`, was = await js(`${tab}.getAttribute("aria-pressed")`);
  await press(tab); say(!await js(`!!${PANEL}`) && await js(`${tab}.getAttribute("aria-pressed")`) === was, "a press outside closes it and does nothing else");
  await sleep(500); await press(tab); say(await js(`${tab}.getAttribute("aria-pressed")`) !== was, "the next press works"); await press(tab);

  // the camera with the board's other panels open: the header's notices, and Work's filter
  for (const [what, btn, panel] of [["the notices", ".notice-open", ".notices-list"], ["Work's filter", ".work-filter", ".work-filter-menu"]]) {
    await press(`document.querySelector("${btn}")`); const up = await js(`!!document.querySelector("${panel}")`);
    await press(`document.querySelector(".tabs > .capture-btn")`);
    say(up && await until(q("board.captureSheet")), `one press on the camera with ${what} open takes the picture`, up); await key("Escape"); await sleep(300); await key("Escape"); await sleep(200);
  }

  // the menus in Settings, each opened: whole, and off the camera
  for (const [w, h, touch] of process.env.KEYS_ONLY ? [] : [[320, 568, true], [402, 874, true], [1376, 919, true]]) for (const size of ["default", "huge"]) {
    await open({w, h, touch, size});
    await press(q("board.settingsBtn"), touch); await until(`document.querySelector(".settings")`); await sleep(400);
    const tabs = await js(`[...document.querySelectorAll('.settings [data-testid^="board.settingsTab."]')].map(e => e.dataset.testid)`);
    let n = 0;
    for (const t of tabs.length ? tabs : [""]) {
      if (t) { await b.evalJs(`${q(t)}.click()`); await sleep(500); }
      for (const id of await js(`[...document.querySelectorAll(".settings .pick")].filter(e => e.getClientRects().length && !e.hasAttribute("off")).map(e => e.dataset.testid)`)) {
        await b.evalJs(`${q(id)}.scrollIntoView({block: ${JSON.stringify(["center", "end", "start"][n % 3])}})`); await sleep(120);
        await press(`${q(id)}.querySelector("button")`, touch);
        if (!await js(`!!${PANEL}`)) { say(false, `${w} ${size} ${id}: opens`); continue; }
        const s = await spot(); n++;
        if (!whole(s) || !apart(s.p, s.c)) say(false, `${w} ${size} ${id}: whole and off the camera`, s);
        if (n < 4) await png(`settings-${w}-${size}-${n}`);
        await pressAt({x: 3, y: s.p[1] > 60 ? 30 : s.h - 4}, touch); await sleep(450);
        if (await js(`!!${PANEL}`)) { say(false, `${w} ${size} ${id}: closes on a press outside`); await key("Escape"); }
      }
    }
    say(n > 0, `${w} ${size}: ${n} menus in Settings opened, whole, and closed`);
  }
  // to-do #3603: Tab and Shift+Tab stay in Settings, all the way round (Shift+Tab on Screenshot went to the board behind it)
  await open({w: 1376, h: 919, touch: false, size: "default"});
  await press(q("board.settingsBtn")); await until(`document.querySelector(".settings")`); await sleep(400);
  const inside = () => js(`!!document.activeElement.closest(".settings")`), name = () => js(`document.activeElement.innerText || document.activeElement.className`);
  await js(`document.querySelector(".settings .capture-btn").focus()`);
  await key("Tab", 1, 8); say(await inside(), "Shift+Tab on Screenshot stays in Settings", await name()); const end = await name();
  await key("Tab"); say(await js(`document.activeElement.matches(".settings .capture-btn")`), "Tab on the last control goes to Screenshot", [end, await name()]);
  let out1 = null;
  for (let i = 0; i < 60 && out1 === null; i++) { await key("Tab", 1, 8); if (!await inside()) out1 = [i, await name()]; }
  say(out1 === null, "60 times Shift+Tab never leaves Settings", out1);
  await key("Escape"); await sleep(300); say(!await js(`!!document.querySelector(".settings")`), "Escape closes Settings");

  const bad = b.events.filter(e => e.method === "Runtime.exceptionThrown");
  say(bad.length === 0, "no script error", bad.map(e => e.params.exceptionDetails.exception?.description).slice(0, 3));
} finally { await b.close(); }
console.log(failed ? `${failed} FAILED` : "all ok"); process.exit(failed ? 1 : 0);
