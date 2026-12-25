// board/tools/message-box-mac.mjs (to-do #3114): what another Mac app is told about the message box, on the real page.
// A dictation app puts its words on the clipboard, presses Command-V, asks macOS what the focused box holds and, when that
// is not what it expected, presses Command-V again: the words land twice, or an old copy lands after them. This starts a
// THROWAWAY bridge (its own port and temp state) and a headless browser with the board in one window and the browser's own
// chrome://accessibility in another, which prints the Mac's answers (AXValue, AXSelectedTextRange); then it plays such an
// app against the plain box and the one that shows formatting, and presses Command-V twice in each. The app here is a stand-in with the plainest
// rule (the caret moved on by what was pasted, within 300 ms), not a copy of any real one. The pastes are made in the
// page: the Mac's clipboard is never read or written.
//   node board/tools/message-box-mac.mjs [port=24667]      Exit 1 on a failure. macOS only.
import {spawn} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

if (process.platform !== "darwin") { console.log("message-box-mac: not a Mac, nothing to check"); process.exit(0); }
const port = +(process.argv[2] || 24667);
if (port === 8787 || port === 8788) { console.error("message-box-mac.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const BIN = ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(b => fs.existsSync(b));
if (!BIN) { console.error("no Brave or Chrome in /Applications"); process.exit(1); }
const sleep = ms => new Promise(r => setTimeout(r, ms)), J = JSON.stringify;
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-msgmac-")), kids = [];
process.on("exit", () => { for (const k of kids) try { k.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(1));
const until = async (f, what, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const x = await f(); if (x) return x; } throw new Error("waited too long for " + what); };

const fails = [];
const same = (got, want, what) => { const ok = J(got) === J(want); console.log((ok ? "ok   " : "FAIL ") + what + (ok ? "" : ": " + J({got, want}))); if (!ok) fails.push(what); };

async function main() {
  let said = "";
  const bridge = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  kids.push(bridge); bridge.stdout.on("data", d => { said += d; }); bridge.stderr.on("data", d => { said += d; });
  await until(() => /jobs:/.test(said), "the bridge");
  const profile = path.join(dir, "profile"), portFile = path.join(profile, "DevToolsActivePort");
  kids.push(spawn(BIN, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--mute-audio", "--force-renderer-accessibility", "about:blank"], {stdio: "ignore"}));
  await until(() => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").includes("\n"), "the browser");
  const base = `http://127.0.0.1:${fs.readFileSync(portFile, "utf8").split("\n")[0]}`;
  const wire = async url => {
    const ws = new WebSocket(url), wait = new Map(); let id = 0;
    await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
    ws.onmessage = m => { const d = JSON.parse(m.data), w = wait.get(d.id); if (w) { wait.delete(d.id); d.error ? w[1](new Error(J(d.error))) : w[0](d.result); } };
    const send = (method, params = {}) => new Promise((ok, bad) => { wait.set(++id, [ok, bad]); ws.send(J({id, method, params})); });
    return {send, js: async e => { const r = await send("Runtime.evaluate", {expression: e, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw new Error(J(r.exceptionDetails).slice(0, 600)); return r.result.value; }};
  };
  const browser = await wire((await (await fetch(`${base}/json/version`)).json()).webSocketDebuggerUrl);
  const open = async url => { // a window of its own: a tab behind another is not drawn, and tells the Mac nothing
    const {targetId} = await browser.send("Target.createTarget", {url, newWindow: true});
    return wire((await (await fetch(`${base}/json/list`)).json()).find(t => t.id === targetId).webSocketDebuggerUrl);
  };

  const board = await open(`http://127.0.0.1:${port}/board/`);
  await board.send("Emulation.setFocusEmulationEnabled", {enabled: true});
  const BOX = `document.getElementById("composer")`;
  const ready = () => until(() => board.js(`!!${BOX}`).catch(() => false), "the board");
  const load = async rich => {
    await ready();
    await board.js(`(() => { localStorage.clear(); localStorage.setItem("board.chat", "1"); ${`localStorage.setItem("board.richBox", "${rich ? "on" : "off"}");`} window.old = 1; })()`);
    await board.send("Page.reload", {ignoreCache: true});
    await until(() => board.js(`!window.old`).catch(() => false), "the reload"); await ready(); await sleep(1200);
    await board.js(`(() => { const t = document.querySelector(".tab-chat"); if (t && !${BOX}.offsetParent) t.click(); })()`); await sleep(200);
    await board.js(`${BOX}.focus()`);
    return board.js(`${BOX}.localName`);
  };
  await ready();

  const inspector = await open("chrome://accessibility"); await until(() => inspector.js(`!!document.body`).catch(() => false), "chrome://accessibility");
  const row = `[...document.querySelectorAll(".row")].find(r => /^page_/.test(r.id) && r.innerText.includes(":${port}/board"))`;
  const look = async () => { // its list of pages is made when it opens: again after the board loads
    await inspector.js("window.old = 1"); await inspector.send("Page.reload");
    await until(() => inspector.js(`!window.old && !!document.getElementById("apiType") && !!(${row})`).catch(() => false), "chrome://accessibility"); await sleep(300);
    await inspector.js(`(() => { for (const [id, v] of [["apiType", "mac"], ["filter-allow", "*"]]) { const x = document.getElementById(id); x.value = v; x.dispatchEvent(new Event("change", {bubbles: true})); } })()`);
  };
  // what the Mac would answer about the box now: its words, and where the caret is
  const mac = async () => {
    const tree = await inspector.js(`new Promise((ok, bad) => { const late = setTimeout(() => bad(new Error("no tree")), 10000);
      const o = new MutationObserver(ms => { if (ms.some(m => [...m.addedNodes].some(n => /AXWebArea/.test(n.textContent)))) { clearTimeout(late); o.disconnect(); ok((${row}).textContent); } });
      o.observe(document.body, {childList: true, subtree: true}); (${row}).querySelector("[id$=showOrRefreshTree]").click(); })`);
    const line = tree.split(/\+\++/).find(l => l.includes("AXDOMIdentifier='composer'"));
    if (!line) return null;
    const value = (line.match(/ AXValue='(.*?)' AX/) || ["", ""])[1].replaceAll("<newline>", "\n"), at = line.match(/ AXSelectedTextRange={loc: (\d+), len: (\d+)}/);
    return {value, caret: at ? +at[1] : null, role: (line.match(/^\w+/) || [""])[0]};
  };

  const val = () => board.js(`${BOX}.value`);
  const clear = async () => { await board.js(`(() => { const x = ${BOX}; x.focus(); x.value = ""; x.dispatchEvent(new Event("input", {bubbles: true})); })()`); await sleep(100); };
  // Command-V as the page meets it: a paste event, and the browser's own typing when nobody took it
  const paste = async t => {
    const left = await board.js(`(() => { const d = new DataTransfer(); d.setData("text/plain", ${J(t)}); return ${BOX}.dispatchEvent(new ClipboardEvent("paste", {clipboardData: d, bubbles: true, cancelable: true})); })()`);
    if (left) await board.js(`document.execCommand("insertText", false, ${J(t)})`); // (not Input.insertText: the page takes that for his own typing)
  };
  const dictate = async (t, old = t) => { // `old`: what is on the clipboard by the time it presses Command-V again
    await sleep(700); const from = await mac(); let presses = 1; // nobody says the next words sooner
    await paste(t);
    const landed = async () => { for (const end = Date.now() + 300; ;) { const now = await mac(); if (now && now.caret === from.caret + t.length) return true; if (Date.now() > end) return false; } };
    if (!await landed()) { presses++; await paste(old); }
    return presses;
  };

  // Command-V twice, `gap` ms apart (0: both handled in one go, as on a busy page), `then` on the clipboard by the second
  const twice = async (t, gap, then = t) => {
    const press = x => `{ const b = document.activeElement; b.dispatchEvent(new KeyboardEvent("keydown", {key: "v", code: "KeyV", metaKey: true, bubbles: true, cancelable: true})); const d = new DataTransfer(); d.setData("text/plain", ${J(x)}); if (b.dispatchEvent(new ClipboardEvent("paste", {clipboardData: d, bubbles: true, cancelable: true}))) document.execCommand("insertText", false, ${J(x)}); }`;
    await board.js(`(async () => { ${press(t)} ${gap ? `await new Promise(r => setTimeout(r, ${gap}));` : ""} ${press(then)} })()`);
  };

  for (const rich of [false, true]) {
    const kind = await load(rich), at = rich ? "the box that shows formatting" : "the plain box";
    await look(); await until(mac, "the box in the Mac's tree");
    same(kind, rich ? "message-box" : "textarea", `${at}: is the one on the page`);
    await clear(); const empty = await mac();
    same([empty.role, empty.value.trim(), empty.caret], ["AXTextArea", "", 0], `${at}: empty, it says it is empty (its hint is not its text)`);
    same([await dictate("Short words. "), await val()], [1, "Short words. "], `${at}: dictated words land once`);
    same([await dictate("And some more."), await val()], [1, "Short words. And some more."], `${at}: and so do the next ones`);
    await clear(); same([await dictate("New words.", "an old copy"), await val()], [1, "New words."], `${at}: no old copy after them`);
    for (const gap of [0, 150, 350]) { await clear(); await twice("One.\nTwo. ", gap); same(await val(), "One.\nTwo. ", `${at}: Command-V twice, ${gap} ms apart: once`); }
    await clear(); await twice("What he said.", 350, "an old copy"); same(await val(), "What he said.", `${at}: the old clipboard 350 ms later: not taken`);
    await clear(); await twice("again ", 1100); same(await val(), "again again ", `${at}: the same words again on purpose, 1.1 s later: twice`);
    await clear(); await paste("a "); await board.send("Input.insertText", {text: "b "}); await paste("a "); same(await val(), "a b a ", `${at}: typing in between: both`);
    if (rich) continue; // that box draws lists, blank lines and marks its own way: why it is not the default on a Mac
    await clear(); const LONG = "- one\n- two **bold**\n\nlast line";
    same([await dictate(LONG), await dictate(" and on"), await val()], [1, 1, LONG + " and on"], `${at}: lines, a list and marks land once`);
    same((await mac()).value, LONG + " and on", `${at}: and the Mac is told every character`);
  }
  // every other text box of the board (Reply, a to-do's comment) is a textarea or an input in the same page
  for (const tag of ["textarea", "input"]) {
    await board.js(`(() => { const x = document.createElement("${tag}"); x.id = "other"; document.body.append(x); x.focus(); })()`);
    await twice("A comment. ", 150); same(await board.js(`document.getElementById("other").value`), "A comment. ", `another ${tag}: Command-V twice: once`);
    await board.js(`document.getElementById("other").remove()`);
  }
}

main().then(() => { console.log(fails.length ? `\n${fails.length} failed` : "\nall ok"); process.exit(fails.length ? 1 : 0); }, e => { console.error(e); process.exit(1); });
