// board/tools/message-box.mjs (#527): the message box that shows formatting as you type, on the real page. Starts a
// THROWAWAY bridge (its own port and temp state; never 8787 or 8788) and types, pastes, composes, undoes and sends in
// headless Chrome with real key events, at 1400 and 1024 px with a mouse and 390 px touch; then the same with the
// setting off, which must be the plain text box and send the same words. Measures typing with 5,000 characters in it.
//   node board/tools/message-box.mjs [port=24661] [out dir=message-box-shots] [--serve]
// Exit 1 on a failure. --serve: the bridge alone, for a reviewer to walk.
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24661), out = path.resolve(args[1] || "message-box-shots");
if (port === 8787 || port === 8788) { console.error("message-box.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-msgbox-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(0));

function startBridge() {
  return new Promise((ok, bad) => {
    const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
    let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 60000);
    const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
    c.stdout.on("data", on); c.stderr.on("data", on);
    c.on("exit", code => { clearTimeout(t); if (!/jobs:/.test(text)) bad(new Error("bridge exited " + code + ": " + text.slice(-400))); });
  });
}
const cli = (...a) => { const r = spawnSync(process.execPath, [RUN, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };

const fails = [];
let errors = () => 0, seen = 0; // a page error is said at the step it came with
const check = (ok, what, got) => { console.log((ok ? "ok   " : "FAIL ") + what + (ok || got === undefined ? "" : ": " + JSON.stringify(got))); if (!ok) fails.push(what); const n = errors(); if (n > seen) console.log(`     (${n - seen} page errors by here)`); seen = n; };
const same = (got, want, what) => check(got === want, what, {got, want});
const TERMINAL = "$ npm test\n\n  PASS  tests/one.test.mjs   (12 ms)\n  FAIL  tests/two.test.mjs\n\n        expected   **a**\n        received   `b`\n";
const FENCE = "```";

async function main() {
  child = await startBridge();
  cli("--say", "The nightly build is green. Paste the output of the failing test here and I will look at it.", "--app", "chat");
  const url = `http://127.0.0.1:${port}/board/`;
  if (process.argv.includes("--serve")) { console.log(`board: ${url}`); await new Promise(() => {}); }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  await b.send("Network.enable");
  const pageErrors = () => b.events.filter(e => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && e.params.entry.level === "error" && !/404|Failed to load/.test(e.params.entry.text)));
  errors = () => pageErrors().length;
  const ev = s => b.evalJs(s), J = JSON.stringify;
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from(s.data, "base64")); console.log("     " + f); };
  const BOX = `document.getElementById("composer")`;
  const val = () => ev(`${BOX}.value`), sel = () => ev(`[${BOX}.selectionStart, ${BOX}.selectionEnd].join()`);
  const KEYS = {Enter: [13, "\r"], Backspace: [8], Delete: [46], ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Escape: [27], Home: [36], End: [35], Tab: [9]};
  // a real key: mods 1 Alt, 2 Control, 4 Command, 8 Shift
  const key = async (k, mods = 0, commands) => {
    const [code, text] = KEYS[k] || [k.toUpperCase().charCodeAt(0), k];
    const p = {key: k, code: KEYS[k] ? k : "Key" + k.toUpperCase(), windowsVirtualKeyCode: code, modifiers: mods, ...(commands ? {commands} : {})};
    await b.send("Input.dispatchKeyEvent", {type: text && !(mods & 6) ? "keyDown" : "rawKeyDown", ...p, ...(text && !(mods & 6) ? {text} : {})});
    await b.send("Input.dispatchKeyEvent", {type: "keyUp", ...p});
    await sleep(15);
  };
  const type = async s => { for (const c of s) { if (c === "\n") await key("Enter", 8); else await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: c, text: c, unmodifiedText: c}).then(() => b.send("Input.dispatchKeyEvent", {type: "keyUp", key: c})); } await sleep(40); };
  const undo = () => key("z", 4), redo = () => key("z", 12);
  const look = () => ev(`(() => { const b = ${BOX}; return [...b.querySelectorAll(".fmt, .bullet, .number, .code.ln")].map(e => (e.className.match(/strong|em|bullet|number|ln code|code/) || [""])[0] + ":" + e.innerText.replace(/\\n$/, "")).join("|"); })()`);
  const paste = (t, more = {}) => ev(`(() => { const d = new DataTransfer(); ${t == null ? "" : `d.setData("text/plain", ${J(t)});`} ${more.html ? `d.setData("text/html", ${J(more.html)});` : ""} ${more.file ? `d.items.add(new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), c => c.charCodeAt(0))], "shot.png", {type: "image/png"}));` : ""} return ${BOX}.dispatchEvent(new ClipboardEvent("paste", {clipboardData: d, bubbles: true, cancelable: true})); })()`).then(r => sleep(150).then(() => r));
  const press = async (sel_, touch) => {
    const r = JSON.parse(await ev(`(() => { const e = document.querySelector(${J(sel_)}); if (!e) return "null"; const r = e.getBoundingClientRect(); return JSON.stringify({x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height, w: r.width}); })()`));
    if (!r) { check(false, "on the page: " + sel_); return null; }
    if (touch) { await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: r.x, y: r.y}]}); await sleep(30); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); }
    else for (const t of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", {type: t, x: r.x, y: r.y, button: "left", clickCount: 1});
    await sleep(150);
    return r;
  };
  const clear = async () => { await ev(`(() => { const x = ${BOX}; x.focus(); x.value = ""; x.dispatchEvent(new Event("input", {bubbles: true})); })()`); await sleep(60); };
  const sent = () => { const out = []; for (const e of b.events) if (e.method === "Network.requestWillBeSent" && e.params.request.method === "POST" && /\/v1\/terminal$/.test(e.params.request.url)) { try { out.push(JSON.parse(e.params.request.postData).text); } catch {} } return out; };
  const open = async (w, h, touch, rich = true) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Emulation.setFocusEmulationEnabled", {enabled: true});
    await b.send("Page.navigate", {url}); await sleep(800);
    await ev(`(() => { localStorage.clear(); localStorage.setItem("board.chat", "1"); ${rich === null ? "" : `localStorage.setItem("board.richBox", "${rich ? "on" : "off"}");`} })()`);
    await b.send("Page.reload", {ignoreCache: true});
    for (let i = 0; i < 150 && !await ev(`!!${BOX}`).catch(() => false); i++) await sleep(100);
    await sleep(1200);
    await ev(`(() => { const t = document.querySelector(".tab-chat"); if (t && !${BOX}.offsetParent) t.click(); })()`); await sleep(300); // (a click on a lane that shows would hide it)
    await press("#composer", touch);
  };
  const compose = async (steps, last) => { for (const s of steps) { await b.send("Input.imeSetComposition", {text: s, selectionStart: s.length, selectionEnd: s.length}); await sleep(20); } await b.send("Input.insertText", {text: last}); await sleep(60); };

  // the same strokes in either box: what is in it and what is sent
  const WORDS = "Look at **this** and `that`, *please*: 2 * 3 * 4 [a](https://a.b/c)";
  const sends = {};
  const everyBox = async (name, touch) => {
    await clear(); await type(WORDS); same(await val(), WORDS, `${name}: what was typed is what it holds`);
    await compose(["n", "ni", "nih"], "日本"); await compose(["´"], "é"); await b.send("Input.insertText", {text: " and dictated words."}); await sleep(60);
    same(await val(), WORDS + "日本é and dictated words.", `${name}: composed and dictated text`);
    await key("Enter", touch ? 0 : 8); await type("last");
    same(await val(), WORDS + "日本é and dictated words.\nlast", `${name}: ${touch ? "Return" : "Shift-Return"} is a new line`);
    const n = sent().length;
    if (touch) await press(".compose-row .send", true); else await key("Enter");
    await sleep(500);
    (sends[name.includes("plain") ? "plain" : "rich"] ||= []).push(sent()[n]);
    same(await val(), "", `${name}: sent, and the box is empty`);
    same(await ev(`document.activeElement === ${BOX}`), true, `${name}: he can type on after a send`);
    await type("half a thought"); await b.send("Page.reload"); await sleep(2500);
    same(await val(), "half a thought", `${name}: the draft is there after a reload`);
    await press("#composer", touch); await clear();
    check(await paste(null, {file: true}) === false, `${name}: a pasted picture is the board's`); await sleep(300);
    same(await ev(`document.querySelectorAll(".shot-tray .shot").length`), 1, `${name}: and is in the tray`);
    await press(".shot-remove", touch);
  };

  try {
    for (const [w, h, touch] of [[1400, 900, false], [1024, 768, false], [390, 700, true]]) {
      const at = `${w}${touch ? " touch" : ""}`, RET = touch ? 0 : 8;
      await open(w, h, touch);
      same(await ev(`${BOX}.localName`), "message-box", `${at}: the box that shows formatting`);
      await shot(`${w}-empty`);
      // AC2
      await type("**bold** then *it* and `code` done");
      same(await look(), "strong:bold|em:it|code:code", `${at}: bold, italic and code words have their look, their marks hidden`);
      await clear(); await type("**bold**");
      same(await look(), "strong:**bold**", `${at}: the marks show while the caret is beside them`);
      await undo(); same(await look() + "/" + await val(), "/**bold**", `${at}: undo brings the plain characters back`);
      await type(" x"); same(await look(), "", `${at}: and they stay plain as he types on`);
      await undo(); await undo(); await undo(); same(await val(), "", `${at}: undo to the start`);
      await redo(); await redo(); same(await look() + "/" + await val(), "/**bold** x", `${at}: redo`);
      await clear(); await type("- one"); await key("Enter", RET); await type("two"); await key("Enter", RET); await key("Enter", RET); await type("1. first"); await key("Enter", RET); await type("second");
      same(await val(), "- one\n- two\n1. first\n2. second", `${at}: lists go on by themselves, an empty item ends one`);
      same(await look(), "bullet:one|bullet:two|number:1. first|number:2. second", `${at}: bullets and numbers`);
      await shot(`${w}-lists`);
      await clear(); await type("- "); same(await look(), "bullet:", `${at}: a bullet at once`);
      await type("é"); await compose(["o", "ok"], "ok"); same(await val(), "- éok", `${at}: the first letters of an item, typed and composed`);
      await key("Home"); await key("Backspace"); same(await val(), "éok", `${at}: Backspace at its start takes the bullet off`);
      // AC1
      await clear(); const n = sent().length; await type("see:"); await key("Enter", RET); await type(FENCE); await key("Enter");
      same(await val(), `see:\n${FENCE}\n\n${FENCE}\n`, `${at}: three backticks and Return open a block`);
      await type("if (a) {"); await key("Enter"); await type("  b();"); await key("Enter"); await type("}");
      same(await val(), `see:\n${FENCE}\nif (a) {\n  b();\n}\n${FENCE}\n`, `${at}: Return adds a line in it`);
      await shot(`${w}-code`);
      await key("ArrowDown"); await type("under"); same(await val(), `see:\n${FENCE}\nif (a) {\n  b();\n}\n${FENCE}\nunder`, `${at}: the arrow key leaves it`);
      await key("ArrowUp"); await key("End", 0, ["moveToEndOfLine"]); await key("Enter"); same(await val(), `see:\n${FENCE}\nif (a) {\n  b();\n}\n\n${FENCE}\nunder`, `${at}: and goes back in`);
      await key("Enter"); await type("out "); same(await val(), `see:\n${FENCE}\nif (a) {\n  b();\n}\n${FENCE}\nout under`, `${at}: Return on an empty last line leaves it`);
      same(sent().length, n, `${at}: nothing was sent by those Returns`);
      if (!touch) { await key("ArrowUp"); await key("Enter", 4); await sleep(400); same(sent().length, n + 1, `${at}: Command-Return sends from inside a block`); same(await val(), "", `${at}: and empties the box`); }
      await clear(); await type(FENCE); await key("Enter"); await undo(); same(await val(), FENCE, `${at}: undo after opening a block: the three backticks`);
      await key("Enter"); await compose(["a", "ab"], "ab"); await type("c"); same(await val(), `${FENCE}\nabc\n${FENCE}\n`, `${at}: composed text in a block`);
      await key("Home"); await key("Backspace"); same(await val(), "abc\n", `${at}: Backspace at its start takes the block off`);
      await undo(); same(await val(), `${FENCE}\nabc\n${FENCE}\n`, `${at}: undo puts it back`);
      await key("a", 4, ["selectAll"]); await key("Backspace"); same(await val(), "", `${at}: select all and Backspace: nothing left behind`);
      // AC3
      await type("Output: "); await paste(TERMINAL);
      same(await val(), "Output: " + TERMINAL, `${at}: pasted output keeps its lines and spaces`);
      const chip = await ev(`!!document.querySelector('[data-testid="ai.chat.codeOffer.make"]')`); check(chip, `${at}: it offers a code block`);
      await shot(`${w}-paste`);
      const r = await press('[data-testid="ai.chat.codeOffer.make"]', touch); if (touch) check(r && r.h >= 44, `${at}: the offer is 44 px under a finger`, r);
      same(await val(), `Output: \n${FENCE}\n${TERMINAL}${FENCE}\n`, `${at}: one tap makes it a code block, unchanged`);
      same(await ev(`!!document.querySelector('[data-testid="ai.chat.codeOffer"]')`), false, `${at}: the offer goes`);
      same(await ev(`document.activeElement === ${BOX}`), true, `${at}: he is still in the box`);
      await shot(`${w}-paste-code`);
      await undo(); same(await val(), "Output: " + TERMINAL, `${at}: undo makes it plain again`);
      await clear(); await paste("one plain line"); same(await ev(`!!document.querySelector('[data-testid="ai.chat.codeOffer"]')`), false, `${at}: no offer for one plain line`);
      await clear(); await paste("a\r\nb"); same(await val(), "a\nb", `${at}: Windows line ends`);
      await press('[data-testid="ai.chat.codeOffer.close"]', touch); same(await ev(`!!document.querySelector('[data-testid="ai.chat.codeOffer"]')`) + await val(), "falsea\nb", `${at}: the offer turned down`);
      await clear(); await paste("a <b>", {html: "<b>a</b> &lt;b&gt;"}); same(await val(), "a <b>", `${at}: rich text pastes as its words`);
      // a selection over marks, cut and typed over
      await clear(); await type("a **b** c"); await key("a", 4, ["selectAll"]); await type("z"); same(await val(), "z", `${at}: typing over everything`);
      await undo(); same(await val(), "a **b** c", `${at}: undo brings it back`);
      await clear(); await type("one"); await key("Enter", RET); await type("two"); await key("Home"); await key("Backspace"); same(await val() + " " + await sel(), "onetwo 3,3", `${at}: Backspace joins two lines`);
      await key("Backspace", 1, ["deleteWordBackward"]); same(await val(), "two", `${at}: a whole word back`);
      // review round 1
      const size = () => ev(`(() => { const r = ${BOX}.getBoundingClientRect(), s = document.querySelector(".compose-row .send").getBoundingClientRect(); return [r.width, s.width].map(Math.round).join(); })()`), tall = () => ev(`Math.round(${BOX}.getBoundingClientRect().height)`);
      await clear(); const h0 = await tall(), w0 = await size(); await type("a"); same(await tall(), h0, `${at}: an empty box is as tall as one line`);
      await type(" word".repeat(40)); same(await size(), w0, `${at}: a long message leaves the box and Send as wide as they were`);
      await clear(); await type("Sizes 2*3*4 and a*b*c"); same(await look(), "", `${at}: stars inside words stay stars`);
      await clear(); await type("a **b** c"); await ev(`${BOX}.setSelectionRange(0, 0)`); await key("Delete"); await key("Delete"); same(await val(), "**b** c", `${at}: Delete takes one letter a press`);
      await clear(); await type("- one"); await key("Home"); await key("Delete"); same(await val(), "- ne", `${at}: and never a bullet's hidden mark`);
      await clear(); await type(FENCE); await key("Enter"); await type("x"); await key("ArrowUp"); same(await val(), `\n${FENCE}\nx\n${FENCE}\n`, `${at}: up out of a block at the top`);
      await key("ArrowDown"); await sleep(60); same(await val(), `${FENCE}\nx\n${FENCE}\n`, `${at}: that line goes again when he leaves it empty`);
      await key("Home"); await key("Tab"); await type("y"); same(await val(), `${FENCE}\n  yx\n${FENCE}\n`, `${at}: Tab in code is an indent`);
      // review round 2
      await clear(); await type(FENCE); await key("Enter"); await type("x"); await key("ArrowUp"); await type("hi"); await key("Backspace"); await key("Backspace"); await key("ArrowDown"); await sleep(60); same(await val(), `\n${FENCE}\nx\n${FENCE}\n`, `${at}: words he deleted on that line never come back`);
      for (const [t, w] of [["a *i*.", "a *i*"], ["a **b**c", "a **b**"], ["a `c`d", "a `c`"]]) { await clear(); await type(t); await key("Backspace"); same(await val(), w, `${at}: Backspace after ${t} takes one letter`); }
      // dragged words
      await clear(); await type("one two three"); await ev(`${BOX}.setSelectionRange(0, 4)`);
      await ev(`(() => { const x = ${BOX}, d = new DataTransfer(), t = x.querySelector(".ln").firstChild, r = document.createRange(); r.setStart(t, 8); r.collapse(true); const c = r.getClientRects()[0]; x.dispatchEvent(new DragEvent("dragstart", {dataTransfer: d, bubbles: true})); x.dispatchEvent(new DragEvent("drop", {dataTransfer: d, bubbles: true, cancelable: true, clientX: c.left, clientY: c.top + c.height / 2})); x.dispatchEvent(new DragEvent("dragend", {bubbles: true})); })()`); await sleep(60);
      same(await val(), "two one three", `${at}: words dragged to another place`); await undo(); same(await val(), "one two three", `${at}: and one undo puts them back`);
      // read-only while the app dictates: its writes show, keys do nothing
      await clear(); await ev(`(() => { const x = ${BOX}; x.readOnly = true; x.value = "words the app hears"; })()`); await type("x"); same(await val(), "words the app hears", `${at}: while the app dictates the box is its own`);
      await ev(`(() => { ${BOX}.readOnly = false; })()`); await press("#composer", touch); await clear();
      await everyBox(`${at}`, touch);
      if (touch) same(await ev(`document.scrollingElement.scrollWidth - innerWidth <= 0 && parseFloat(getComputedStyle(${BOX}).fontSize) >= 16`), true, `${at}: 16 px text, no sideways scroll`);
      // the box grows and then scrolls, the caret in view
      await clear(); await paste(Array.from({length: 60}, (_, i) => "line " + i).join("\n")); await type("!");
      const g = JSON.parse(await ev(`JSON.stringify((() => { const x = ${BOX}, r = x.getBoundingClientRect(), l = x.lastElementChild.getBoundingClientRect(); return {h: r.height, vh: innerHeight, in: l.bottom <= r.bottom + 1 && l.top >= r.top}; })())`));
      check(g.h <= g.vh * 0.41 && g.in, `${at}: a long message scrolls inside, its end in view`, g);
      await clear();
    }

    // where it starts, and that his own choice wins
    const boxNow = () => ev(`${BOX}.localName`), set = async (on, touch) => { // the switch itself, in Settings
      await ev(`document.activeElement.blur()`); await sleep(300); // on a phone the header is away while he types
      await press(".gear-btn", touch); await sleep(400);
      const t = '[data-testid="board.messageBox.rich"]';
      same(await ev(`document.querySelector(${J(t)}).checked`), !on, `the switch says ${on ? "off" : "on"} before`);
      await ev(`document.querySelector(${J(t)}).scrollIntoView({block: "center"})`); await shot(`setting-${touch ? "touch" : "wide"}`); await press(t, touch);
      await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
    };
    for (const [w, h, touch] of [[1400, 900, false], [390, 700, true], [1024, 1366, true]]) {
      const at = `${w}${touch ? " touch" : ""}`, mac = process.platform === "darwin", plain = touch || mac, first = plain ? "textarea" : "message-box", other = plain ? "message-box" : "textarea"; // #3114: plain on a Mac too
      await open(w, h, touch, null); same(await boxNow(), first, `${at}: never set: ${plain ? "the plain text box" : "the box that shows formatting"}`);
      if (w === 1024) continue;
      await set(plain, touch); same(await boxNow(), other, `${at}: set by hand, his choice is kept after a reload`);
    }

    // AC6: the setting, on the page itself
    await open(1400, 900, false); await type("**kept**");
    await press(".gear-btn"); await sleep(400);
    const toggle = '[data-testid="board.messageBox.rich"]';
    if (await ev(`!!document.querySelector(${J(toggle)})`)) {
      await ev(`document.querySelector(${J(toggle)}).scrollIntoView({block: "center"})`); await shot("setting"); await press(toggle);
      same(await ev(`${BOX}.localName`) + (await val()), "textarea**kept**", "the setting off: the plain text box, the words kept");
      await b.send("Page.reload"); await sleep(2500);
      same(await ev(`${BOX}.localName`), "textarea", "and after a reload");
    } else check(false, "the setting is on Settings > General");
    for (const [w, h, touch] of [[1400, 900, false], [390, 700, true]]) { await open(w, h, touch, false); await everyBox(`${w}${touch ? " touch" : ""} plain`, touch); }
    same(J([...new Set(sends.rich)]), J([...new Set(sends.plain)]), "both boxes sent the same text");

    // the box failing: the plain one takes over with the same words
    await open(1400, 900, false); await type("do not lose ");
    await ev(`(() => { ${BOX}.draw = () => { throw new Error("made to fail"); }; })()`); await type("t"); await sleep(400);
    same(await ev(`${BOX}.localName`) + "/" + await val(), "textarea/do not lose t", "a box that fails is replaced by the plain one, no letter lost");

    // typing with 5,000 characters in it
    const speed = async rich => {
      await open(1400, 900, false, rich); await clear();
      const long = Array.from({length: 100}, (_, i) => i % 10 === 3 ? "- an item with `code` and **bold** in it, number " + i : "A line of words, about fifty characters long, " + i).join("\n").slice(0, 5000);
      await ev(`(() => { const x = ${BOX}; x.value = ${J(long)}; x.dispatchEvent(new Event("input", {bubbles: true})); x.setSelectionRange(2500, 2500); })()`); await sleep(500);
      await ev(`(() => { window.__t = []; const x = ${BOX}; addEventListener("keydown", () => { const t = performance.now(); requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => window.__t.push(performance.now() - t); c.port2.postMessage(0); }); }, true); let s = 0; window.__w = []; x.addEventListener("beforeinput", () => { s = performance.now(); }, true); document.addEventListener("input", () => window.__w.push(performance.now() - s)); })()`);
      for (let i = 0; i < 60; i++) { await type("abc *d* `e` "[i % 12]); await sleep(20); }
      const [t, w] = JSON.parse(await ev(`JSON.stringify([window.__t, window.__w])`)).map(x => x.sort((p, q) => p - q));
      const q = (x, p) => +x[Math.min(x.length - 1, Math.floor(x.length * p))].toFixed(1);
      return {n: t.length, frame50: q(t, .5), frame95: q(t, .95), work50: q(w, .5), work95: q(w, .95)};
    };
    const on = await speed(true), off = await speed(false);
    console.log("typing with 5,000 characters, ms: formatting " + J(on) + ", plain " + J(off));
    check(on.work95 < 50, "a key with 5,000 characters in the box takes under 50 ms of work", on);
    const bad = pageErrors().map(e => { const x = e.params.entry || e.params; return [x.url, x.lineNumber, x.stackTrace && x.stackTrace.callFrames.slice(0, 3).map(f => f.functionName + ":" + f.lineNumber).join(" < "), J(x).slice(0, 80)]; });
    check(bad.length === 0, "no error in the page's console", bad.slice(0, 3));
  } finally { await b.close(); }
  console.log(fails.length ? `${fails.length} FAILED` : "all passed");
  process.exitCode = fails.length ? 1 : 0;
}
main().then(() => process.exit(), e => { console.error(e); process.exit(1); });
